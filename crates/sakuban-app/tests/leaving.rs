use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rune::{Env, QuitReason, QuitResponse, Runtime};
use sakuban_app::desk::Desk;
use sakuban_app::leaving::{Saved, leave_at_once, saves_before_quitting};
use sakuban_app::project::{Engines, Opened, Projects};
use sakuban_core::Request;
use sakuban_engine::EventSink;
use sakuban_ui::state::Phase;
use sakuban_ui::store::{EditEvent, edit, has_unsaved_text, start_editing};
use sakuban_ui::{AppState, Backend, Capabilities, DraftCopy, HostRequest, Inbox, Opening, Ticket, WINDOW_SIZE};

use super::support::{Folder, Gate, PATIENCE, Titles, looking_every};

const GOALS: &str = "01-intro#goals";
const CHAPTER: &str = "# Intro\n\n## Goals\n\nBe useful.\n";

type Late = Rc<RefCell<Vec<(Opening, Ticket, Request)>>>;

struct Slow {
    desk: Arc<Desk>,
    holds: Arc<Mutex<bool>>,
    late: Late,
}

impl Backend for Slow {
    fn capabilities(&self) -> Capabilities {
        Capabilities::DESKTOP
    }

    fn send(&self, opening: Opening, ticket: Ticket, request: Request) {
        if *self.holds.lock().unwrap() && matches!(request, Request::WriteFile { .. }) {
            self.late.borrow_mut().push((opening, ticket, request));
        } else {
            self.desk.send(opening, ticket, request);
        }
    }

    fn host(&self, request: HostRequest) {
        match request {
            HostRequest::OpenFolder(folder) => self.desk.open(folder),
            HostRequest::DiscardDraft { opening, draft: DraftCopy::Kept { id } } => self.desk.forget_draft(opening, &id),
            _ => {}
        }
    }

    fn preference(&self, _: &str) -> Option<String> {
        None
    }
}

struct Window {
    rt: Runtime<AppState>,
    desk: Arc<Desk>,
    holds: Arc<Mutex<bool>>,
    late: Late,
    now: f64,
    chapter: PathBuf,
}

struct SlowToOpen {
    engines: Engines,
    gate: Arc<Gate>,
}

impl Projects for SlowToOpen {
    fn root_of(&self, folder: &Path) -> PathBuf {
        self.engines.root_of(folder)
    }

    fn open(&self, root: &Path, events: EventSink) -> Result<Opened, String> {
        if root.ends_with("slow") {
            self.gate.pass();
        }
        self.engines.open(root, events)
    }
}

impl Window {
    fn over(temp: &Folder) -> Self {
        Self::waiting_at(temp, Arc::default())
    }

    fn waiting_at(temp: &Folder, gate: Arc<Gate>) -> Self {
        temp.write("project/spec/01-intro.md", CHAPTER);
        Self::again(temp, gate)
    }

    fn again(temp: &Folder, gate: Arc<Gate>) -> Self {
        let chapter = temp.path.join("project/spec/01-intro.md");
        let (inbox, home) = (Inbox::default(), temp.folder("home"));
        let projects = SlowToOpen { engines: Engines { home: home.clone() }, gate };
        let desk = Arc::new(Desk::new(projects, Arc::new(Titles::default()), inbox.clone(), &home, looking_every(Duration::from_secs(5))));
        let (holds, late) = (Arc::new(Mutex::new(false)), Late::default());
        let backend = Slow { desk: desk.clone(), holds: holds.clone(), late: late.clone() };
        let rt = saves_before_quitting(sakuban_ui::app(Rc::new(backend), inbox)).headless_runtime(WINDOW_SIZE, Env::default());
        desk.open(temp.path.join("project"));
        let mut window = Self { rt, desk, holds, late, now: 0.0, chapter };
        window.until("the folder to open", |state| state.phase == Phase::Ready);
        window
    }

    fn until(&mut self, what: &str, look: impl Fn(&AppState) -> bool) {
        let until = std::time::Instant::now() + PATIENCE;
        loop {
            self.now += 0.016;
            self.rt.frame(self.now);
            if look(&self.rt.state) {
                return;
            }
            assert!(std::time::Instant::now() < until, "waited too long for {what}");
            std::thread::sleep(Duration::from_millis(2));
        }
    }

    fn type_text(&mut self, text: &str) {
        let mut tx = rune::Tx::default();
        start_editing(&mut self.rt.state, &mut tx, GOALS);
        self.until("the editor", |state| state.editing.is_some());
        edit(&mut self.rt.state, &mut tx, EditEvent::Body(text.into()));
        assert!(has_unsaved_text(&self.rt.state));
    }

    fn leave_at_once(&mut self) -> Saved {
        leave_at_once(&mut self.rt.state, &mut rune::Tx::default(), &self.desk, PATIENCE)
    }

    fn body(&self) -> Option<&str> {
        self.rt.state.editing.as_ref().map(|session| session.draft().body.as_str())
    }

    fn text(&self) -> String {
        fs::read_to_string(&self.chapter).unwrap()
    }
}

impl Drop for Window {
    fn drop(&mut self) {
        self.desk.close();
    }
}

fn home_of(chapter: &Path) -> PathBuf {
    chapter.parent().unwrap().to_owned()
}

#[test]
fn quitting_with_nothing_unsaved_quits_at_once() {
    let temp = Folder::new();
    let mut window = Window::over(&temp);
    assert_eq!(window.rt.request_quit(QuitReason::User), QuitResponse::Quit);
}

#[test]
fn quitting_saves_the_text_being_written_first() {
    let temp = Folder::new();
    let mut window = Window::over(&temp);
    window.type_text("Be kind.");
    *window.holds.lock().unwrap() = true;
    assert_eq!(window.rt.request_quit(QuitReason::User), QuitResponse::Defer);
    let late = window.late.clone();
    window.until("the text to be sent", |_| !late.borrow().is_empty());
    assert!(window.rt.state.is_writing());
    assert!(window.text().contains("Be useful."));
    *window.holds.lock().unwrap() = false;
    let late = window.late.borrow_mut().drain(..).collect::<Vec<_>>();
    assert_eq!(late.len(), 1);
    late.into_iter().for_each(|(opening, ticket, request)| window.desk.send(opening, ticket, request));
    window.until("the text to be saved", |state| !state.is_writing());
    assert!(window.text().contains("Be kind."));
    assert_eq!(window.rt.request_quit(QuitReason::User), QuitResponse::Quit);
}

#[test]
fn text_that_cannot_be_saved_is_not_thrown_away() {
    let temp = Folder::new();
    let mut window = Window::over(&temp);
    window.type_text("Be kind.");
    fs::remove_dir_all(home_of(&window.chapter)).unwrap();
    fs::write(home_of(&window.chapter), "in the way").unwrap();
    assert_eq!(window.rt.request_quit(QuitReason::User), QuitResponse::Defer);
    window.until("the reason", |state| state.notices.iter().any(|notice| notice.text.contains("could not be saved")));
    assert!(has_unsaved_text(&window.rt.state));
}

#[test]
fn a_folder_dropped_on_the_window_opens_after_the_text_is_saved() {
    let temp = Folder::new();
    let mut window = Window::over(&temp);
    window.type_text("Be kind.");
    let (file, other) = (temp.write("note.txt", ""), temp.folder("other"));
    let at = Some((500.0, 300.0));
    window.rt.drop_files(vec![file], at);
    window.rt.drop_files(vec![other.clone()], at);
    window.until("the other folder", |state| state.host.open.as_deref() == other.to_str());
    assert!(window.text().contains("Be kind."));
}

#[test]
fn text_typed_while_another_folder_opens_is_saved_in_the_folder_it_was_typed_in() {
    let temp = Folder::new();
    let gate = Arc::new(Gate::default());
    let mut window = Window::waiting_at(&temp, gate.clone());
    let slow = temp.folder("slow");
    window.rt.drop_files(vec![slow.clone()], Some((500.0, 300.0)));
    window.until("the other folder to be asked for", |_| gate.is_reached());
    window.type_text("Be kind.");
    gate.open();
    window.until("the other folder", |state| state.host.open.as_deref() == slow.to_str());
    assert!(window.text().contains("Be kind."));
    window.until("the other folder to be read", |state| state.phase == Phase::Ready);
    assert!(window.rt.state.notices.is_empty(), "{:?}", window.rt.state.notices);
}

#[test]
fn everything_is_written_at_once_when_the_computer_shuts_down() {
    let temp = Folder::new();
    let mut window = Window::over(&temp);
    window.type_text("Be kind.");
    assert_eq!(window.leave_at_once(), Saved::Everything);
    assert!(window.text().contains("Be kind.") && copies(&temp).is_empty());
}

fn copies(temp: &Folder) -> Vec<PathBuf> {
    let workspaces = fs::read_dir(temp.path.join("home/state")).into_iter().flatten().flatten();
    workspaces.flat_map(|workspace| fs::read_dir(workspace.path().join("drafts")).into_iter().flatten().flatten()).map(|copy| copy.path()).collect()
}

fn stopped_with(temp: &Folder, text: &str) {
    let mut window = Window::over(temp);
    window.type_text(text);
    fs::remove_dir_all(home_of(&window.chapter)).unwrap();
    fs::write(home_of(&window.chapter), "in the way").unwrap();
    assert_eq!(window.leave_at_once(), Saved::NotTheText);
    drop(window);
    fs::remove_file(temp.path.join("project/spec")).unwrap();
}

#[test]
fn text_that_cannot_be_saved_when_the_computer_shuts_down_is_there_the_next_time() {
    let temp = Folder::new();
    stopped_with(&temp, "Be kind.");
    assert_eq!(copies(&temp).len(), 1);
    temp.write("project/spec/01-intro.md", CHAPTER);
    let mut window = Window::again(&temp, Arc::default());
    window.until("the text to come back", |state| state.editing.is_some());
    assert_eq!((window.body(), copies(&temp).len()), (Some("Be kind."), 1));
    edit(&mut window.rt.state, &mut rune::Tx::default(), EditEvent::Save);
    window.until("the text to be saved", |state| state.editing.is_none());
    assert!(window.text().contains("Be kind.") && copies(&temp).is_empty());
}

#[test]
fn text_kept_from_the_last_time_goes_when_it_is_discarded_and_stays_when_sakuban_stops_again() {
    let temp = Folder::new();
    stopped_with(&temp, "Be kind.");
    temp.write("project/spec/01-intro.md", "# Intro\n");
    let mut window = Window::again(&temp, Arc::default());
    window.until("the text to come back", |state| state.editing.is_some());
    edit(&mut window.rt.state, &mut rune::Tx::default(), EditEvent::Body("Be kind, always.".into()));
    assert_eq!((window.leave_at_once(), copies(&temp).len()), (Saved::NotTheText, 1));
    drop(window);

    let mut window = Window::again(&temp, Arc::default());
    window.until("the text to come back", |state| state.editing.is_some());
    assert_eq!((window.body(), window.text().as_str()), (Some("Be kind, always."), "# Intro\n"));
    edit(&mut window.rt.state, &mut rune::Tx::default(), EditEvent::Close);
    assert!(window.rt.state.editing.is_none() && copies(&temp).is_empty());
}
