use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, OnceLock, mpsc};
use std::thread;
use std::time::Duration;

use rune::{AppHandle, Chrome, FileDialogOptions, LaunchArgs, QuitCleanup, Tx, WindowPlacement};
use sakuban_ui::state::NoticeKind;
use sakuban_ui::store::notify;
use sakuban_ui::{AppState, Inbox, RecentFolder};
use serde::{Deserialize, Serialize};

use crate::desk::{Desk, Waits, Window};
use crate::host::{Desktop, Host, Screen};
use crate::leaving::{Saved, leave_at_once, saves_before_quitting};
use crate::links::Links;
use crate::preferences::Preferences;
use crate::project::Engines;
use crate::{APP_ID, args, menu, pictures, running, signals};

const TITLE: &str = "Sakuban";
const LAST_WINDOW: &str = "sakuban_window";
const CLOSING: Duration = Duration::from_secs(10);
const SESSION_END: Duration = Duration::from_secs(3);
const WAITS: Waits = Waits { look_again: Duration::from_secs(2), closing: Duration::from_secs(30 * 60) };

static HOST: OnceLock<Arc<Host>> = OnceLock::new();

pub(crate) fn host() -> Option<&'static Arc<Host>> {
    HOST.get()
}

#[derive(Default)]
struct RuneScreen {
    app: OnceLock<AppHandle<AppState>>,
}

impl RuneScreen {
    fn update(&self, change: impl FnOnce(&mut AppState, &mut Tx) + Send + 'static) {
        if let Some(app) = self.app.get() {
            app.update(change);
        }
    }
}

pub fn title(name: Option<&str>) -> String {
    name.map_or_else(|| TITLE.into(), |name| format!("{name} — {TITLE}"))
}

impl Window for RuneScreen {
    fn show(&self, name: Option<&str>, recent: &[RecentFolder]) {
        let title = title(name);
        self.update(move |_, tx| tx.set_title(title));
        if let Some(app) = self.app.get() {
            let _ = app.set_menu(menu::items(name.is_some(), recent));
        }
    }
}

impl Screen for RuneScreen {
    fn choose_folder(&self) {
        self.update(|_, tx| {
            let options = FileDialogOptions { title: "Open a project folder".into(), ..FileDialogOptions::default() };
            tx.open_folder(options, |state: &mut AppState, chosen, tx| match (chosen, host()) {
                (Ok(Some(folder)), Some(host)) => host.choose(folder),
                (Err(error), _) => {
                    notify(state, tx, NoticeKind::Error, format!("The folder chooser could not be shown: {error}"));
                }
                _ => {}
            });
        });
    }

    fn come_forward(&self) {
        if let Some(app) = self.app.get() {
            app.open();
        }
    }

    fn open_link(&self, link: String) {
        self.update(move |state, tx| {
            if let Err(error) = tx.open_url(&link) {
                notify(state, tx, NoticeKind::Error, format!("The link could not be opened: {error}"));
            }
        });
    }
}

#[derive(Serialize, Deserialize)]
struct Place {
    position: (i32, i32),
    content_position: (i32, i32),
    content_size: (u32, u32),
    scale: f64,
    maximized: bool,
}

pub fn place_text(place: &WindowPlacement) -> Option<String> {
    let WindowPlacement { position, content_position, content_size, scale, maximized, minimized, full_screen, .. } = *place;
    if minimized || full_screen || content_size.0 == 0 || content_size.1 == 0 {
        return None;
    }
    serde_json::to_string(&Place { position, content_position, content_size, scale, maximized }).ok()
}

pub fn place_from(text: &str) -> Option<WindowPlacement> {
    let Place { position, content_position, content_size, scale, maximized } = serde_json::from_str(text).ok()?;
    let position = if cfg!(target_os = "macos") { content_position } else { position };
    let sound = content_size.0 > 0 && content_size.1 > 0 && scale.is_finite() && scale > 0.0;
    sound.then(|| WindowPlacement { position, content_position, content_size, scale, maximized, ..WindowPlacement::default() })
}

fn on_placement(_: &mut AppState, place: WindowPlacement, _: &mut Tx) -> bool {
    if let (Some(host), Some(text)) = (host(), place_text(&place)) {
        host.preferences.keep(LAST_WINDOW, &text);
    }
    false
}

fn on_open_files(_: &mut AppState, paths: &[PathBuf], _: &mut Tx) {
    if let (Some(host), Some(folder)) = (host(), paths.iter().find(|path| path.is_dir())) {
        host.choose(folder.clone());
        host.screen.come_forward();
    }
}

fn on_open_args(_: &mut AppState, launch: &LaunchArgs) {
    let Some(host) = host() else { return };
    if let Some(folder) = args::folder(&launch.args, launch.cwd.as_deref().unwrap_or(Path::new("/"))) {
        host.choose(folder);
    }
    host.screen.come_forward();
}

fn on_quit(state: &mut AppState, tx: &mut Tx) {
    if let (Some(host), true) = (host(), rune::session_ending()) {
        leave_at_once(state, tx, &host.desk, SESSION_END);
        host.preferences.flush();
    }
}

fn on_quit_cleanup(_: &mut AppState, cleanup: QuitCleanup, _: &mut Tx) {
    thread::spawn(move || {
        if let Some(host) = host() {
            host.close();
        }
        cleanup.finish();
    });
}

fn stop(app: &AppHandle<AppState>) {
    let (tell, told) = mpsc::channel();
    app.update(move |state, tx| {
        let Some(host) = host() else { return };
        let saved = leave_at_once(state, tx, &host.desk, SESSION_END);
        let _ = tell.send(saved);
        if saved == Saved::Everything {
            tx.quit();
        }
    });
    if told.recv_timeout(SESSION_END + SESSION_END) == Ok(Saved::Everything) {
        thread::sleep(CLOSING);
    }
    if let Some(host) = host() {
        host.close();
    }
    std::process::exit(1);
}

fn instance_id(home: &Path) -> String {
    match std::env::var_os("SAKUBAN_HOME").filter(|given| !given.is_empty()) {
        Some(_) => format!("{APP_ID}.{}", &sakuban_core::hash_text(&home.to_string_lossy())[..8]),
        None => APP_ID.into(),
    }
}

pub fn draw() {
    let inbox = Inbox::default();
    sakuban_ui::app(Rc::new(Drawing), inbox).run();
}

struct Drawing;

impl sakuban_ui::Backend for Drawing {
    fn capabilities(&self) -> sakuban_ui::Capabilities {
        sakuban_ui::Capabilities::DESKTOP
    }

    fn send(&self, _: sakuban_ui::Opening, _: sakuban_ui::Ticket, _: sakuban_core::Request) {}

    fn host(&self, _: sakuban_ui::HostRequest) {}

    fn preference(&self, _: &str) -> Option<String> {
        None
    }
}

pub fn run(folder: Option<PathBuf>) {
    let home = sakuban_engine::context::sakuban_home();
    rune::set_app_id(APP_ID);
    if !rune::single_instance(&instance_id(&home)) {
        return;
    }
    let claim = running::claim(&home);
    if cfg!(target_os = "macos") && running::handed_over(&claim, folder.as_deref()) {
        return;
    }
    rune::prewarm_gpu();
    let (inbox, screen) = (Inbox::default(), Arc::new(RuneScreen::default()));
    let window = Arc::clone(&screen) as Arc<dyn Window>;
    let host = Arc::new(Host {
        desk: Desk::new(Engines { home: home.clone() }, window, inbox.clone(), &home, WAITS),
        preferences: Preferences::open(&home),
        links: Links::default(),
        screen: Arc::clone(&screen) as Arc<dyn Screen>,
        web: Arc::new(pictures::transport()),
        inbox: inbox.clone(),
    });
    let last_place = host.preferences.get(LAST_WINDOW).as_deref().and_then(place_from);
    let _ = HOST.set(Arc::clone(&host));
    let mut app = sakuban_ui::app(Rc::new(Desktop(Arc::clone(&host))), inbox);
    for item in menu::items(false, &host.desk.recent()) {
        app = app.menu_item(item);
    }
    let _ = screen.app.set(app.handle());
    match folder {
        Some(folder) => host.desk.open(folder),
        None => host.desk.open_last(),
    }
    if let Some(place) = last_place {
        app = app.window_placement(place);
    }
    if cfg!(target_os = "macos") {
        app = app.keep_running();
    }
    if !cfg!(debug_assertions) {
        app = app.args([]);
    }
    let (woken, stopped) = (app.handle(), app.handle());
    if let Err(error) = signals::on_stop(move || stop(&stopped)) {
        eprintln!("[sakuban] a signal to stop will not wait for unsaved text: {error}");
    }
    saves_before_quitting(app)
        .chrome(Chrome { full_size_content: false, ..Chrome::DEFAULT })
        .on_placement(on_placement)
        .on_open_files(on_open_files)
        .on_open_args(|state, launch, _| on_open_args(state, &launch))
        .on_quit(on_quit)
        .on_quit_cleanup(CLOSING, on_quit_cleanup)
        .on_ready(move |_| woken.wake())
        .run();
    host.close();
    drop(claim);
}
