use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use sakuban_core::{ApiError, ApiResult, Reply, Request, RunsAvailability, RunsBlocker, ServerEvent};
use sakuban_engine::EventSink;
use sakuban_ui::{HostReply, Inbound, Inbox, Opening, RecentFolder, Ticket};

use crate::held;
use crate::project::{Opened, Project, Projects};
use crate::recent::{Recents, name_of};
use crate::workers::{Lane, Workers};

const ANOTHER: &str = "Another folder was opened in the meantime.";
const NO_ANSWER: &str = "Sakuban left this unanswered. Try it again.";
const NOT_OFFERED: &str = "That folder is no longer in the list.";

pub trait Window: Send + Sync {
    fn show(&self, name: Option<&str>, recent: &[RecentFolder]);
}

#[derive(Clone)]
struct Current {
    opening: Opening,
    root: PathBuf,
    name: String,
    project: Arc<dyn Project>,
    workers: Arc<Workers>,
    standing_by: Arc<AtomicBool>,
}

impl Current {
    fn close(&self) {
        self.workers.close();
        self.project.close();
    }
}

enum Wanted {
    Last(PathBuf),
    Named(PathBuf),
}

#[derive(Default)]
struct State {
    current: Option<Current>,
    openings: u64,
    wanted: Option<Wanted>,
    named: bool,
    leaving: Vec<PathBuf>,
    closing: bool,
}

struct Shared {
    projects: Box<dyn Projects>,
    window: Arc<dyn Window>,
    recents: Recents,
    inbox: Inbox,
    look_again: Duration,
    state: Mutex<State>,
    changed: Condvar,
}

pub struct Desk {
    shared: Arc<Shared>,
    opener: Mutex<Option<JoinHandle<()>>>,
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

    fn announce(&self, change: impl FnOnce(&mut HostReply)) {
        let recent = self.recents.offered();
        let current = held(&self.state).current.clone();
        self.window.show(current.as_ref().map(|current| current.name.as_str()), &recent);
        let opening = current.map(|current| current.opening).unwrap_or_default();
        let mut reply = HostReply { opening, recent, ..HostReply::default() };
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
            if let Some(current) = state.current.clone().filter(|current| current.root == root) {
                drop(state);
                self.opened(&current, &chosen);
                return Ok(());
            }
            while state.leaving.contains(&root) {
                state = self.wait(state);
            }
            state.openings += 1;
            Opening(state.openings)
        };
        let standing_by = Arc::<AtomicBool>::default();
        let Opened { project, root, name } = self.projects.open(&root, self.sink(opening, Arc::clone(&standing_by)))?;
        let current = Current { opening, root, name, project, workers: Arc::default(), standing_by };
        let mut state = held(&self.state);
        if state.closing {
            drop(state);
            current.close();
            return Ok(());
        }
        if let Some(left) = state.current.replace(current.clone()) {
            state.leaving.push(left.root.clone());
            let shared = Arc::clone(self);
            thread::spawn(move || shared.leave(&left));
        }
        drop(state);
        self.opened(&current, &chosen);
        Ok(())
    }

    fn opened(&self, current: &Current, chosen: &Path) {
        self.recents.remember(&current.root, chosen);
        self.announce(|reply| {
            reply.open = Some(current.root.to_string_lossy().into_owned());
            if current.root != chosen {
                reply.notice = Some(format!("Opened {}: the folder you chose, {}, is its specification folder.", current.name, name_of(chosen)));
            }
        });
        self.inbox.push(Inbound::Connected(true));
    }

    fn leave(&self, left: &Current) {
        left.close();
        held(&self.state).leaving.retain(|root| *root != left.root);
        self.changed.notify_all();
    }

    fn take_over_when_free(self: &Arc<Self>, current: &Current) {
        if current.project.is_free_to_manage() {
            self.ask(current, Request::Workspace, |_| {});
        }
    }

    fn follow(self: &Arc<Self>) {
        let mut state = held(&self.state);
        loop {
            if state.closing {
                return;
            }
            if let Some(Wanted::Last(path) | Wanted::Named(path)) = state.wanted.take() {
                drop(state);
                self.open(&path);
                state = held(&self.state);
                continue;
            }
            let standing = state.current.clone().filter(|current| current.standing_by.load(Ordering::Relaxed));
            let Some(standing) = standing else {
                state = self.wait(state);
                continue;
            };
            let (waited, looked) = self.changed.wait_timeout(state, self.look_again).unwrap_or_else(PoisonError::into_inner);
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
    pub fn new(projects: impl Projects + 'static, window: Arc<dyn Window>, inbox: Inbox, home: &Path, look_again: Duration) -> Self {
        let shared = Arc::new(Shared {
            projects: Box::new(projects),
            window,
            recents: Recents::new(home),
            inbox,
            look_again,
            state: Mutex::default(),
            changed: Condvar::new(),
        });
        let opener = {
            let shared = Arc::clone(&shared);
            thread::spawn(move || shared.follow())
        };
        Self { shared, opener: Mutex::new(Some(opener)) }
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
        let current = held(&self.shared.state).current.clone().filter(|current| current.opening == opening);
        match current {
            Some(current) => {
                self.shared.ask(&current, request, move |result| answer.give(result));
            }
            None => answer.give(Err(ApiError::Refused(ANOTHER.into()))),
        }
    }

    pub fn finish_writing(&self, longest: Duration) -> bool {
        let current = held(&self.shared.state).current.clone();
        current.is_none_or(|current| current.workers.finish_writing(Some(longest)))
    }

    pub fn close(&self) {
        let current = {
            let mut state = held(&self.shared.state);
            state.closing = true;
            state.current.take()
        };
        self.shared.changed.notify_all();
        if let Some(current) = current {
            current.close();
        }
        if let Some(opener) = held(&self.opener).take() {
            let _ = opener.join();
        }
        let mut state = held(&self.shared.state);
        while !state.leaving.is_empty() {
            state = self.shared.wait(state);
        }
    }
}

impl Drop for Desk {
    fn drop(&mut self) {
        self.close();
    }
}
