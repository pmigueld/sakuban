use std::fs;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use sakuban_core::{ApiError, ApiResult, Reply, Request, RunsAvailability, RunsBlocker, ServerEvent};
use sakuban_engine::EventSink;
use sakuban_ui::store::UnsavedDraft;
use sakuban_ui::{HostReply, Inbound, Inbox, Opening, RecentFolder, Ticket};

use crate::drafts::Drafts;
use crate::folders::{Current, Folders, Found};
use crate::held;
use crate::project::{Opened, Projects};
use crate::recent::{Recents, name_of};
use crate::workers::Lane;

const ANOTHER: &str = "Another folder was opened in the meantime.";
const NO_ANSWER: &str = "Sakuban left this unanswered. Try it again.";
const NOT_OFFERED: &str = "That folder is no longer in the list.";

pub trait Window: Send + Sync {
    fn show(&self, name: Option<&str>, recent: &[RecentFolder]);
}

#[derive(Clone, Copy, Debug)]
pub struct Waits {
    pub look_again: Duration,
    pub closing: Duration,
}

#[derive(Default)]
enum Door {
    #[default]
    Open,
    Closing {
        until: Instant,
    },
}

#[derive(Default)]
enum Opener {
    #[default]
    Following,
    Done,
}

enum Wanted {
    Last(PathBuf),
    Named(PathBuf),
}

#[derive(Default)]
struct State {
    folders: Folders,
    openings: u64,
    wanted: Option<Wanted>,
    named: bool,
    leaving: Vec<PathBuf>,
    opener: Opener,
    door: Door,
}

impl State {
    fn is_closing(&self) -> bool {
        matches!(self.door, Door::Closing { .. })
    }

    fn has_closed(&self) -> bool {
        self.leaving.is_empty() && matches!(self.opener, Opener::Done)
    }
}

struct Shared {
    projects: Box<dyn Projects>,
    window: Arc<dyn Window>,
    recents: Recents,
    drafts: Drafts,
    inbox: Inbox,
    waits: Waits,
    state: Mutex<State>,
    changed: Condvar,
}

pub struct Desk {
    shared: Arc<Shared>,
}

struct Answer {
    inbox: Inbox,
    ticket: Ticket,
    given: bool,
}

impl Answer {
    fn give(mut self, result: ApiResult) {
        self.given = true;
        self.inbox.push(Inbound::Reply { ticket: self.ticket, result });
    }
}

impl Drop for Answer {
    fn drop(&mut self) {
        if !self.given {
            self.inbox.push(Inbound::Reply { ticket: self.ticket, result: Err(ApiError::Failed(NO_ANSWER.into())) });
        }
    }
}

fn stands_by(runs: &RunsAvailability) -> bool {
    runs.blocker == Some(RunsBlocker::OtherServer)
}

fn seen_in_event(event: &ServerEvent) -> Option<bool> {
    match event {
        ServerEvent::Files { runs, .. } | ServerEvent::Git { runs, .. } => runs.as_ref().map(stands_by),
        _ => None,
    }
}

impl Shared {
    fn wait<'a>(&self, state: MutexGuard<'a, State>) -> MutexGuard<'a, State> {
        self.changed.wait(state).unwrap_or_else(PoisonError::into_inner)
    }

    fn show_what_is_open(&self) -> Vec<RecentFolder> {
        let recent = self.recents.offered();
        let name = held(&self.state).folders.shown().map(|shown| shown.name.clone());
        self.window.show(name.as_deref(), &recent);
        recent
    }

    fn announce(&self, change: impl FnOnce(&mut HostReply)) {
        let mut reply = HostReply { recent: Some(self.show_what_is_open()), ..HostReply::default() };
        change(&mut reply);
        self.inbox.push(Inbound::Host(reply));
    }

    fn note(&self, standing_by: &AtomicBool, stands: Option<bool>) {
        if stands.is_some_and(|stands| standing_by.swap(stands, Ordering::Relaxed) != stands) {
            drop(held(&self.state));
            self.changed.notify_all();
        }
    }

    fn sink(self: &Arc<Self>, opening: Opening, standing_by: Arc<AtomicBool>) -> EventSink {
        let shared = Arc::downgrade(self);
        Arc::new(move |event| {
            let Some(shared) = shared.upgrade() else { return };
            shared.note(&standing_by, seen_in_event(&event));
            shared.inbox.push(Inbound::Event { opening, event });
        })
    }

    fn ask(self: &Arc<Self>, current: &Current, request: Request, answer: impl FnOnce(ApiResult) + Send + 'static) -> bool {
        let (shared, project, standing_by) = (Arc::clone(self), Arc::clone(&current.project), Arc::clone(&current.standing_by));
        current.workers.send(Lane::of(&request), move || {
            let result = project.handle(request);
            if let Ok(Reply::Workspace(snapshot)) = &result {
                shared.note(&standing_by, Some(stands_by(&snapshot.runs)));
            }
            answer(result);
        })
    }

    fn open(self: &Arc<Self>, path: &Path) {
        let clock = Instant::now();
        let opened = self.try_to_open(path);
        if crate::debugging() {
            eprintln!("[sakuban] {} {} after {:?}", path.display(), if opened.is_ok() { "opened" } else { "was not opened" }, clock.elapsed());
        }
        if let Err(error) = opened {
            self.announce(|reply| reply.problem = Some(format!("{} could not be opened. {error}", name_of(path))));
        }
    }

    fn try_to_open(self: &Arc<Self>, path: &Path) -> Result<(), String> {
        let chosen = fs::canonicalize(path).map_err(|_| format!("{} could not be found.", path.display()))?;
        if !chosen.is_dir() {
            return Err(format!("{} is not a folder.", chosen.display()));
        }
        let root = self.projects.root_of(&chosen);
        let opening = {
            let mut state = held(&self.state);
            if let Some(Found { folder, left }) = state.folders.already_open(&root) {
                self.let_go(&mut state, left);
                drop(state);
                self.opened(&folder, &chosen);
                return Ok(());
            }
            while state.leaving.contains(&root) && !state.is_closing() {
                state = self.wait(state);
            }
            if state.is_closing() {
                return Ok(());
            }
            state.openings += 1;
            Opening(state.openings)
        };
        let standing_by = Arc::<AtomicBool>::default();
        let Opened { project, root, name } = self.projects.open(&root, self.sink(opening, Arc::clone(&standing_by)))?;
        let current = Current { opening, root, name, project, workers: Arc::default(), standing_by };
        let mut state = held(&self.state);
        if state.is_closing() {
            self.let_go(&mut state, Some(current));
            return Ok(());
        }
        let left = state.folders.opened(current.clone());
        self.let_go(&mut state, left);
        drop(state);
        self.opened(&current, &chosen);
        Ok(())
    }

    fn opened(&self, current: &Current, chosen: &Path) {
        self.recents.remember(&current.root, chosen);
        self.announce(|reply| {
            reply.open = Some(current.root.to_string_lossy().into_owned());
            reply.opening = current.opening;
            reply.drafts = self.drafts.of(&current.root);
            if current.root != chosen {
                reply.notice = Some(format!("Opened {}: the folder you chose, {}, is its specification folder.", current.name, name_of(chosen)));
            }
        });
        self.inbox.push(Inbound::Connected(true));
    }

    fn let_go(self: &Arc<Self>, state: &mut State, left: Option<Current>) {
        let Some(left) = left else { return };
        let (shared, root) = (Arc::clone(self), left.root.clone());
        state.leaving.push(root.clone());
        thread::spawn(move || {
            let _ = catch_unwind(AssertUnwindSafe(move || left.close()));
            held(&shared.state).leaving.retain(|leaving| *leaving != root);
            shared.changed.notify_all();
        });
    }

    fn answering(self: &Arc<Self>, opening: Opening) -> Option<Current> {
        let mut state = held(&self.state);
        let Found { folder, left } = state.folders.answering(opening)?;
        let moved_on = left.is_some();
        self.let_go(&mut state, left);
        drop(state);
        if moved_on {
            self.changed.notify_all();
            self.show_what_is_open();
        }
        Some(folder)
    }

    fn take_over_when_free(self: &Arc<Self>, current: &Current) {
        if current.project.is_free_to_manage() {
            self.ask(current, Request::Workspace, |_| {});
        }
    }

    fn follow(self: &Arc<Self>) {
        let mut state = held(&self.state);
        loop {
            if state.is_closing() {
                return;
            }
            if let Some(Wanted::Last(path) | Wanted::Named(path)) = state.wanted.take() {
                drop(state);
                self.open(&path);
                state = held(&self.state);
                continue;
            }
            let standing = state.folders.shown().filter(|shown| shown.standing_by.load(Ordering::Relaxed)).cloned();
            let Some(standing) = standing else {
                state = self.wait(state);
                continue;
            };
            let (waited, looked) = self.changed.wait_timeout(state, self.waits.look_again).unwrap_or_else(PoisonError::into_inner);
            state = waited;
            if looked.timed_out() {
                drop(state);
                self.take_over_when_free(&standing);
                state = held(&self.state);
            }
        }
    }
}

impl Desk {
    pub fn new(projects: impl Projects + 'static, window: Arc<dyn Window>, inbox: Inbox, home: &Path, waits: Waits) -> Self {
        let shared = Arc::new(Shared {
            projects: Box::new(projects),
            window,
            recents: Recents::new(home),
            drafts: Drafts::new(home),
            inbox,
            waits,
            state: Mutex::default(),
            changed: Condvar::new(),
        });
        let opener = Arc::clone(&shared);
        thread::spawn(move || {
            let _ = catch_unwind(AssertUnwindSafe(|| opener.follow()));
            held(&opener.state).opener = Opener::Done;
            opener.changed.notify_all();
        });
        Self { shared }
    }

    pub fn open(&self, path: PathBuf) {
        let mut state = held(&self.shared.state);
        state.named = true;
        state.wanted = Some(Wanted::Named(path));
        self.shared.changed.notify_all();
    }

    pub fn recent(&self) -> Vec<RecentFolder> {
        self.shared.recents.offered()
    }

    pub fn open_last(&self) {
        let Some(last) = self.recent().into_iter().next() else { return self.welcome() };
        let mut state = held(&self.shared.state);
        if !state.named {
            state.wanted = Some(Wanted::Last(last.path.into()));
            self.shared.changed.notify_all();
        }
    }

    pub fn open_recent(&self, id: &str) {
        match self.shared.recents.offered().into_iter().find(|folder| folder.id == id) {
            Some(folder) => self.open(folder.path.into()),
            None => self.tell(NOT_OFFERED),
        }
    }

    pub fn welcome(&self) {
        self.shared.announce(|_| {});
    }

    pub fn tell(&self, problem: &str) {
        self.shared.announce(|reply| reply.problem = Some(problem.into()));
    }

    pub fn clear_recent(&self) {
        self.shared.recents.clear();
        self.welcome();
    }

    pub fn send(&self, opening: Opening, ticket: Ticket, request: Request) {
        let answer = Answer { inbox: self.shared.inbox.clone(), ticket, given: false };
        match self.shared.answering(opening) {
            Some(current) => {
                self.shared.ask(&current, request, move |result| answer.give(result));
            }
            None => answer.give(Err(ApiError::Refused(ANOTHER.into()))),
        }
    }

    pub fn keep_draft(&self, opening: Opening, unsaved: &UnsavedDraft, replaces: Option<&str>) {
        let root = held(&self.shared.state).folders.root_of(opening);
        if let Some(Err(error)) = root.map(|root| self.shared.drafts.keep(&root, unsaved, replaces)) {
            eprintln!("[sakuban] the text being written could not be kept: {error}");
        }
    }

    pub fn forget_draft(&self, opening: Opening, id: &str) {
        if let Some(root) = held(&self.shared.state).folders.root_of(opening) {
            self.shared.drafts.forget(&root, id);
        }
    }

    pub fn close(&self) {
        let shared = &self.shared;
        let mut state = held(&shared.state);
        let until = match state.door {
            Door::Closing { until } => until,
            Door::Open => Instant::now() + shared.waits.closing,
        };
        state.door = Door::Closing { until };
        for open in std::mem::take(&mut state.folders).all() {
            shared.let_go(&mut state, Some(open));
        }
        shared.changed.notify_all();
        let left = until.saturating_duration_since(Instant::now());
        drop(shared.changed.wait_timeout_while(state, left, |state| !state.has_closed()).unwrap_or_else(PoisonError::into_inner));
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        self.close();
    }
}
