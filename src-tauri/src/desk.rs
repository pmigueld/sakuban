//! The open workspace and the helper that serves it.
//!
//! One workspace is open at a time. Opening another stops the first helper and starts a new one;
//! runs in progress are not affected, because agents run apart from the helper.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::{oneshot, watch, Mutex, OnceCell};

use crate::helper::{Helper, Link};
use crate::{shell_env, window};

const MAX_RECENT: usize = 10;
/// A helper that keeps dying is not restarted for ever.
const MAX_RESTARTS: usize = 3;
const RESTART_WINDOW: Duration = Duration::from_secs(60);

#[derive(Clone, Serialize)]
pub struct Workspace {
    pub name: String,
    pub root: String,
}

#[derive(Clone, Serialize)]
pub struct Recent {
    name: String,
    path: String,
}

impl Recent {
    pub fn path(&self) -> &str {
        &self.path
    }

    /// How the folder is named in a menu: its name, and where it is.
    pub fn label(&self) -> String {
        format!("{}  —  {}", self.name, self.path)
    }
}

#[derive(Serialize)]
pub struct DesktopState {
    workspace: Option<Workspace>,
    recent: Vec<Recent>,
    /// Why the last attempt to open a workspace failed, if it did.
    error: Option<String>,
    /// Something the author should know about what was opened, such as that it is not the folder they chose.
    note: Option<String>,
    /// Names what is open right now. The page sends it back with every request, see `Desk::link`.
    session: u64,
}

/// Why a request could not be forwarded.
#[derive(Debug, PartialEq)]
pub enum Unreachable {
    /// What is open has changed since the page that is asking was loaded.
    Changed,
    /// The helper is not running at this moment; it may be about to be restarted.
    Down,
}

impl std::fmt::Display for Unreachable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Changed => "Another folder was opened in the meantime",
            Self::Down => "The Sakuban helper is not running",
        })
    }
}

#[derive(Default)]
struct Inner {
    helper: Option<Helper>,
    workspace: Option<Workspace>,
    error: Option<String>,
    note: Option<String>,
    restarts: Vec<Instant>,
    /// Whether anything has been opened, or tried, since the app started.
    asked: bool,
    /// Counts every change of what is open. A page is told the number when it loads and must send
    /// it with each request, so a request from a page showing one workspace can never land in
    /// another: it is refused the moment a change begins, however long it then waits.
    session: u64,
}

impl Inner {
    fn link(&self, session: u64) -> Result<Link, Unreachable> {
        if session != self.session {
            return Err(Unreachable::Changed);
        }
        self.helper.as_ref().map(Helper::link).ok_or(Unreachable::Down)
    }
}

/// The lists of recent folders as they were shown, so that "the second one" means the second one
/// the author saw and not the second one that happens to exist now.
#[derive(Default)]
struct Offered {
    /// What the page was given, and the session it was given in. It does not change for as long as
    /// that session lasts, however often the page asks: asking again is not showing again.
    page: Option<(u64, Vec<Recent>)>,
    menu: Vec<Recent>,
}

pub struct Desk {
    inner: Mutex<Inner>,
    /// Becomes true once the first attempt to open a workspace has finished, either way.
    started: watch::Sender<bool>,
    env: OnceCell<HashMap<String, String>>,
    helper_binary: PathBuf,
    /// The author's Sakuban folder: `SAKUBAN_HOME`, or `.sakuban` in their home folder.
    home: PathBuf,
    /// The running app, once there is one: needed to show the author that a helper was given up on.
    app: OnceLock<AppHandle>,
    offered: std::sync::Mutex<Offered>,
}

impl Desk {
    pub fn new(helper_binary: PathBuf, home: PathBuf) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::default(),
            started: watch::channel(false).0,
            env: OnceCell::new(),
            helper_binary,
            home,
            app: OnceLock::new(),
            offered: std::sync::Mutex::default(),
        })
    }

    pub fn attach(&self, app: AppHandle) {
        let _ = self.app.set(app);
    }

    /// How to reach the helper, for a page that was loaded when `session` was current.
    pub async fn link(&self, session: u64) -> Result<Link, Unreachable> {
        self.inner.lock().await.link(session)
    }

    pub async fn workspace(&self) -> Option<Workspace> {
        self.inner.lock().await.workspace.clone()
    }

    /// The environment the helper, and through it every agent, is started with.
    async fn env(&self) -> &HashMap<String, String> {
        self.env.get_or_init(shell_env::load).await
    }

    /// Marks the first attempt to open a workspace as finished, so the page stops waiting for it.
    pub fn mark_started(&self) {
        self.started.send_replace(true);
    }

    async fn wait_started(&self) {
        let mut started = self.started.subscribe();
        let _ = started.wait_for(|done| *done).await;
    }

    /// Opens `path` as the workspace, replacing whatever was open. On failure nothing is open and
    /// the reason is kept for the page to show.
    pub async fn open(self: &Arc<Self>, path: &Path) -> Result<(), String> {
        self.open_unless(path, |_| false).await
    }

    /// Opens what was open last time, unless the author has asked for a folder in the meantime: a
    /// folder dropped on the app's icon as it starts must not be replaced by an older one.
    pub async fn restore(self: &Arc<Self>, path: &Path) -> Result<(), String> {
        self.open_unless(path, |inner| inner.asked).await
    }

    async fn open_unless(self: &Arc<Self>, path: &Path, skip: impl FnOnce(&Inner) -> bool) -> Result<(), String> {
        let clock = Instant::now();
        let env = self.env().await;
        let env_ready = clock.elapsed();
        let mut inner = self.inner.lock().await;
        if skip(&inner) {
            return Ok(());
        }
        inner.asked = true;
        // From here on, requests from the page that is still on screen are refused.
        inner.session += 1;
        if let Some(old) = inner.helper.take() {
            old.stop().await;
        }
        inner.workspace = None;
        inner.note = None;
        inner.restarts.clear();

        let started = async {
            let root = std::fs::canonicalize(path).map_err(|_| format!("{} could not be found", path.display()))?;
            if !root.is_dir() {
                return Err(format!("{} is not a folder", root.display()));
            }
            let (helper, ready) = Helper::start(&self.helper_binary, &root, env).await?;
            Ok((root, helper, ready))
        }
        .await;

        if crate::debugging() {
            eprintln!("[sakuban] environment ready after {env_ready:?}, helper {} after {:?}", if started.is_ok() { "ready" } else { "failed" }, clock.elapsed());
        }
        match started {
            Ok((root, helper, ready)) => {
                self.supervise(&helper);
                inner.helper = Some(helper);
                // The helper opens the project a specification folder belongs to. What it opened is
                // what is shown, remembered and restarted, and the author is told when it differs.
                let opened = PathBuf::from(&ready.root);
                if opened != root {
                    let chosen = root.file_name().map_or_else(|| root.to_string_lossy().into_owned(), |name| name.to_string_lossy().into_owned());
                    inner.note = Some(format!("Opened {}: the folder you chose, {chosen}, is its specification folder.", ready.name));
                }
                inner.workspace = Some(Workspace { name: ready.name, root: ready.root });
                inner.error = None;
                drop(inner);
                remember(&self.home, &opened, &root);
                Ok(())
            }
            Err(error) => {
                let name = path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |name| name.to_string_lossy().into_owned());
                let error = format!("{name} could not be opened. {error}");
                inner.error = Some(error.clone());
                Err(error)
            }
        }
    }

    /// Watches a helper. If it ends without having been asked to, a new one is started for the same
    /// workspace; the page's event stream reconnects by itself and reloads what it shows.
    fn supervise(self: &Arc<Self>, helper: &Helper) {
        let desk = self.clone();
        let id = helper.id;
        let mut exited = helper.exited();
        tokio::spawn(async move {
            let _ = exited.wait_for(|done| *done).await;
            let mut inner = desk.inner.lock().await;
            // Stopped on purpose, or already replaced: nothing to do.
            if inner.helper.as_ref().map(|current| current.id) != Some(id) {
                return;
            }
            inner.helper = None;
            let Some(workspace) = inner.workspace.clone() else { return };
            eprintln!("[sakuban] the helper for {} stopped unexpectedly", workspace.root);

            let now = Instant::now();
            inner.restarts.retain(|at| now.duration_since(*at) < RESTART_WINDOW);
            let restarted = if inner.restarts.len() >= MAX_RESTARTS {
                Err("its helper keeps stopping".to_string())
            } else {
                inner.restarts.push(now);
                tokio::time::sleep(Duration::from_millis(400)).await;
                let env = desk.env().await;
                Helper::start(&desk.helper_binary, Path::new(&workspace.root), env).await
            };
            match restarted {
                Ok((helper, _)) => {
                    desk.supervise(&helper);
                    inner.helper = Some(helper);
                }
                // Given up: nothing is open any more, and the welcome page says why.
                Err(error) => {
                    inner.workspace = None;
                    inner.session += 1;
                    inner.error = Some(format!("{} was closed: {error}. Open the folder again to retry.", workspace.name));
                    drop(inner);
                    if let Some(app) = desk.app.get() {
                        window::refresh(app, true).await;
                    }
                }
            }
        });
    }

    /// Stops the helper. Called once, when the app exits.
    pub async fn shutdown(&self) {
        let mut inner = self.inner.lock().await;
        if let Some(helper) = inner.helper.take() {
            helper.stop().await;
        }
    }

    pub fn recent(&self) -> Vec<Recent> {
        read_recent(&self.home)
            .into_iter()
            .filter(|path| Path::new(path).is_dir())
            .map(|path| Recent { name: Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.clone()), path })
            .collect()
    }

    /// Forgets the recent folders, including the list the page was given: it is about to be loaded again.
    pub fn clear_recent(&self) {
        write_recent(&self.home, &[]);
        self.offered.lock().unwrap().page = None;
    }

    /// The recent folders as the page of this session shows them: read once, then the same answer.
    fn offer_to_page(&self, session: u64) -> Vec<Recent> {
        let mut offered = self.offered.lock().unwrap();
        if let Some((shown_in, list)) = &offered.page {
            if *shown_in == session {
                return list.clone();
            }
        }
        let list = self.recent();
        offered.page = Some((session, list.clone()));
        list
    }

    /// The recent folders, noted as what the menu is about to show.
    pub fn offer_in_menu(&self) -> Vec<Recent> {
        let recent = self.recent();
        self.offered.lock().unwrap().menu = recent.clone();
        recent
    }

    /// The folder shown in that place to the page of that session. A page of an earlier session
    /// gets nothing: its list is not the one being kept.
    fn offered_to_page(&self, session: u64, index: usize) -> Option<Recent> {
        match &self.offered.lock().unwrap().page {
            Some((shown_in, list)) if *shown_in == session => list.get(index).cloned(),
            _ => None,
        }
    }

    pub fn offered_in_menu(&self, index: usize) -> Option<Recent> {
        self.offered.lock().unwrap().menu.get(index).cloned()
    }
}

// ───────────────────────────── Recently opened folders ─────────────────────────────

#[derive(Default, Serialize, Deserialize)]
struct DesktopFile {
    #[serde(default)]
    recent: Vec<String>,
}

fn desktop_file(home: &Path) -> PathBuf {
    home.join("desktop.json")
}

fn read_recent(home: &Path) -> Vec<String> {
    std::fs::read_to_string(desktop_file(home))
        .ok()
        .and_then(|text| serde_json::from_str::<DesktopFile>(&text).ok())
        .map(|file| file.recent)
        .unwrap_or_default()
}

/// Written through a temporary file, so a crash never leaves half a list.
fn write_recent(home: &Path, recent: &[String]) {
    let file = desktop_file(home);
    let temp = file.with_extension("json.tmp");
    let Ok(text) = serde_json::to_string_pretty(&DesktopFile { recent: recent.to_vec() }) else { return };
    if std::fs::create_dir_all(home).is_ok() && std::fs::write(&temp, text).is_ok() {
        let _ = std::fs::rename(&temp, &file);
    }
}

/// Puts `root` first in the list of recently opened folders. `chosen` is the folder the author
/// picked; when that was a specification folder inside `root`, it is not kept as an entry of its own.
fn remember(home: &Path, root: &Path, chosen: &Path) {
    let root = root.to_string_lossy().into_owned();
    let chosen = chosen.to_string_lossy().into_owned();
    let mut recent = read_recent(home);
    recent.retain(|path| *path != root && *path != chosen);
    recent.insert(0, root);
    recent.truncate(MAX_RECENT);
    write_recent(home, &recent);
}

// ───────────────────────────── What the page may ask ─────────────────────────────

/// What is open and what was open before. Waits for the first attempt to open a workspace, so the
/// page is never told "nothing is open" a moment before something is.
#[tauri::command]
pub async fn desktop_state(desk: State<'_, Arc<Desk>>) -> Result<DesktopState, String> {
    desk.wait_started().await;
    let inner = desk.inner.lock().await;
    if crate::debugging() {
        eprintln!("[sakuban] the page asked what is open: {}", inner.workspace.as_ref().map_or("nothing", |open| open.root.as_str()));
    }
    Ok(DesktopState {
        workspace: inner.workspace.clone(),
        recent: desk.offer_to_page(inner.session),
        error: inner.error.clone(),
        note: inner.note.clone(),
        session: inner.session,
    })
}

/// Opens a folder and shows it, or shows why it could not be opened.
pub async fn open_and_show(app: &AppHandle, path: &Path) -> Result<(), String> {
    let desk = app.state::<Arc<Desk>>().inner().clone();
    let result = desk.open(path).await;
    window::refresh(app, true).await;
    result
}

/// Lets the author choose a folder. The page cannot name one: it can only ask for the chooser.
pub async fn choose_folder(app: &AppHandle, parent: Option<&WebviewWindow>) -> Option<PathBuf> {
    let (chosen, choice) = oneshot::channel();
    let mut dialog = app.dialog().file().set_title("Open a project folder");
    if let Some(parent) = parent {
        dialog = dialog.set_parent(parent);
    }
    dialog.pick_folder(move |folder| {
        let _ = chosen.send(folder);
    });
    choice.await.ok().flatten().and_then(|folder| folder.into_path().ok())
}

/// Shows the folder chooser and opens what the author picks. Answers whether a folder was opened.
#[tauri::command]
pub async fn open_folder(app: AppHandle, window: WebviewWindow) -> Result<bool, String> {
    let Some(path) = choose_folder(&app, Some(&window)).await else { return Ok(false) };
    open_and_show(&app, &path).await.map(|()| true)
}

/// Opens one of the recently opened folders, named by its place in the list the page was given
/// and by the session it was given in.
#[tauri::command]
pub async fn open_recent(app: AppHandle, desk: State<'_, Arc<Desk>>, session: u64, index: usize) -> Result<(), String> {
    let entry = desk.offered_to_page(session, index).ok_or("That folder is no longer in the list")?;
    open_and_show(&app, Path::new(&entry.path)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_home(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sakuban-desk-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn remembers_folders_most_recent_first_without_repeats() {
        let home = temp_home("recent");
        let remember = |path: &str| remember(&home, Path::new(path), Path::new(path));
        remember("/a");
        remember("/b");
        remember("/a");
        assert_eq!(read_recent(&home), vec!["/a", "/b"]);
        for n in 0..20 {
            remember(&format!("/many/{n}"));
        }
        let recent = read_recent(&home);
        assert_eq!(recent.len(), MAX_RECENT);
        assert_eq!(recent[0], "/many/19");
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_specification_folder_is_remembered_as_its_project() {
        let home = temp_home("project");
        // Opened before the project was recognised: the specification folder is in the list by itself.
        remember(&home, Path::new("/work/demo/spec"), Path::new("/work/demo/spec"));
        remember(&home, Path::new("/work/other"), Path::new("/work/other"));
        // The same folder is chosen again, and this time the project is what was opened.
        remember(&home, Path::new("/work/demo"), Path::new("/work/demo/spec"));
        assert_eq!(read_recent(&home), vec!["/work/demo", "/work/other"]);
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_damaged_list_reads_as_empty() {
        let home = temp_home("damaged");
        std::fs::write(desktop_file(&home), "{ not json").unwrap();
        assert!(read_recent(&home).is_empty());
        remember(&home, Path::new("/a"), Path::new("/a"));
        assert_eq!(read_recent(&home), vec!["/a"]);
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_place_in_the_list_means_the_folder_that_was_shown_there() {
        let home = temp_home("shown");
        for name in ["a", "b", "c"] {
            std::fs::create_dir_all(home.join(name)).unwrap();
        }
        for name in ["c", "b", "a"] {
            remember(&home, &home.join(name), &home.join(name));
        }
        let desk = Desk::new(PathBuf::from("/nonexistent/helper"), home.clone());
        let names = |list: Vec<Recent>| list.into_iter().map(|recent| recent.name).collect::<Vec<_>>();
        assert_eq!(names(desk.offer_to_page(4)), ["a", "b", "c"]);
        assert_eq!(desk.offer_in_menu().len(), 3);

        // The first folder goes away while the list is still on screen. The second entry is still "b".
        std::fs::remove_dir_all(home.join("a")).unwrap();
        assert_eq!(desk.offered_to_page(4, 1).unwrap().name, "b");
        assert_eq!(desk.offered_in_menu(1).unwrap().name, "b");
        assert!(desk.offered_to_page(4, 3).is_none());

        // The page asking again is not the page showing a new list: the answer and the places stay.
        assert_eq!(names(desk.offer_to_page(4)), ["a", "b", "c"]);
        assert_eq!(desk.offered_to_page(4, 1).unwrap().name, "b");

        // A page loaded after a change gets the list as it is now, and the old page's places are void.
        assert_eq!(names(desk.offer_to_page(5)), ["b", "c"]);
        assert_eq!(desk.offered_to_page(5, 1).unwrap().name, "c");
        assert!(desk.offered_to_page(4, 1).is_none());

        // Clearing the list voids what was shown, even within a session.
        desk.clear_recent();
        assert!(desk.offered_to_page(5, 0).is_none());
        assert!(desk.offer_to_page(5).is_empty());
        std::fs::remove_dir_all(&home).unwrap();
    }

    #[test]
    fn a_request_is_refused_once_what_is_open_has_changed() {
        let mut inner = Inner::default();
        // Nothing running yet: the page's number is right, there is just no helper.
        assert_eq!(inner.link(0).err(), Some(Unreachable::Down));
        // A change begins. The page that was on screen holds the old number.
        inner.session += 1;
        assert_eq!(inner.link(0).err(), Some(Unreachable::Changed));
        assert_eq!(inner.link(1).err(), Some(Unreachable::Down));
        assert_eq!(inner.link(2).err(), Some(Unreachable::Changed));
    }

    #[test]
    fn only_folders_that_still_exist_are_offered() {
        let home = temp_home("offered");
        let here = home.join("project");
        std::fs::create_dir_all(&here).unwrap();
        remember(&home, Path::new("/no/such/folder"), Path::new("/no/such/folder"));
        remember(&home, &here, &here);
        let desk = Desk::new(PathBuf::from("/nonexistent/helper"), home.clone());
        let recent = desk.recent();
        assert_eq!(recent.len(), 1);
        assert_eq!(recent[0].name, "project");
        std::fs::remove_dir_all(&home).unwrap();
    }
}
