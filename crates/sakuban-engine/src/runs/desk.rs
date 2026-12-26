use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use sakuban_core::{
    ApiError, Run, RunEndReason, RunEnding, RunEvent, RunEventKind, RunIsolation, RunOutcome, RunStatus, RunUsage, RunsAvailability, RunsBlocker, ScriptResult,
    ServerEvent,
};

use super::checkout::{folder_in, repository_of};
use super::engine::RunObserver;
use super::follow::{self, Order};
use super::lifecycle::{Begin, Effect, Ending, Event, Lifecycle, StopReason, Unstarted};
use super::lock::{self, LockFile};
use super::origin::{Origin, Stage};
use super::processes::{self, Ask, Process};
use super::scripts::{self, ScriptHandle};
use super::store::{ProcInfo, RunStore, ScriptKind};
use super::{clock, command, work};
use crate::context::Context;
use crate::git::RepoPaths;
use crate::parsers::ParsedEvent;
use crate::places::Places;
use crate::{Fallible, failed};

const KILLED_WAIT: Duration = Duration::from_secs(2);
const GROUP_POLL: Duration = Duration::from_millis(20);
const SAVE_EVERY: Duration = Duration::from_secs(1);
const GONE: &str = "Sakuban has closed this workspace.";
const UNANSWERED: &str = "Sakuban could not finish this request.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Flight {
    Recovering,
    Making,
    Launching,
    Command,
    Collecting,
    Continuing,
    Removing,
    Deleting,
}

const HOLDS: [Flight; 4] = [Flight::Continuing, Flight::Removing, Flight::Deleting, Flight::Collecting];

impl Flight {
    const fn why_not(self) -> &'static str {
        match self {
            Self::Continuing => "This run is already being continued or resumed.",
            Self::Removing => "The run’s worktree is being removed. Wait for that to finish.",
            Self::Deleting => "This run is being deleted. Wait for that to finish.",
            Self::Collecting => "The run’s work is being brought out. Wait for that to finish.",
            Self::Recovering | Self::Making | Self::Launching | Self::Command => "The run is still in progress.",
        }
    }
}

type Task = Box<dyn FnOnce(&mut Desk) + Send>;

pub(crate) enum Message {
    Do(Task),
    Tell(String, Event),
    Landed(Flight, String),
}

pub(crate) struct Shared {
    pub ctx: Context,
    pub places: Arc<dyn Places>,
    pub wrapper: Vec<String>,
    pub grace: Duration,
    pub step: RunObserver,
    pub instance: String,
    pub lock_file: PathBuf,
    pub takeover: Mutex<()>,
}

#[derive(Clone)]
pub(crate) struct Link {
    pub shared: Arc<Shared>,
    desk: Sender<Message>,
}

impl Link {
    pub fn ctx(&self) -> &Context {
        &self.shared.ctx
    }

    pub fn ask<T: Send + 'static>(&self, task: impl FnOnce(&mut Desk) -> Fallible<T> + Send + 'static) -> Fallible<T> {
        let (answer, answered) = mpsc::channel();
        let task: Task = Box::new(move |desk| {
            let _ = answer.send(task(desk));
        });
        self.desk.send(Message::Do(task)).map_err(|_| failed(GONE))?;
        answered.recv().map_err(|_| failed(UNANSWERED))?
    }

    pub fn look<T: Send + 'static>(&self, task: impl FnOnce(&mut Desk) -> T + Send + 'static) -> Fallible<T> {
        self.ask(move |desk| Ok(task(desk)))
    }

    pub fn tell(&self, id: &str, event: Event) {
        let _ = self.desk.send(Message::Tell(id.to_owned(), event));
    }

    pub fn say(&self, id: &str, text: impl Into<String>) {
        self.write_log(id, text.into(), false);
    }

    pub fn say_error(&self, id: &str, text: impl Into<String>) {
        self.write_log(id, text.into(), true);
    }

    fn write_log(&self, id: &str, text: String, is_error: bool) {
        let id = id.to_owned();
        let _ = self.look(move |desk| desk.status(&id, text, is_error));
    }

    pub fn run(&self, id: &str) -> Fallible<Option<Run>> {
        let id = id.to_owned();
        self.look(move |desk| desk.store.get(&id).cloned())
    }

    pub fn change(&self, id: &str, change: impl FnOnce(&mut Run) + Send + 'static) -> Fallible<()> {
        let id = id.to_owned();
        self.ask(move |desk| {
            if let Some(run) = desk.store.get_mut(&id) {
                change(run);
                desk.keep(&id)?;
            }
            Ok(())
        })
    }
}

pub(crate) struct Landing {
    link: Link,
    flight: Flight,
    id: Option<String>,
}

impl Drop for Landing {
    fn drop(&mut self) {
        if let Some(id) = self.id.take() {
            let _ = self.link.desk.send(Message::Landed(self.flight, id));
        }
    }
}

#[derive(Debug)]
pub(crate) enum Ownership {
    Standing(Option<LockFile>),
    Recovering,
    Owner,
}

enum Door {
    Open,
    Closing(Vec<Sender<()>>),
}

struct Life {
    machine: Lifecycle,
    kill_at: Option<Instant>,
    script: Option<ScriptHandle>,
    waiting: Vec<Sender<()>>,
}

struct Agent {
    pid: u32,
    process: Option<Process>,
    proc: Option<ProcInfo>,
    orders: Sender<Order>,
    saved_at: Option<Instant>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Told {
    ToStop,
    Killed,
}

struct Straggler {
    pid: u32,
    leader: Option<Process>,
    told: Told,
    until: Instant,
}

impl Straggler {
    fn is_gone(&self) -> bool {
        self.leader.as_ref().is_some_and(Process::was_replaced) || !processes::group_alive(self.pid)
    }

    fn is_waited_for(&mut self, now: Instant) -> bool {
        if self.is_gone() || (self.told == Told::Killed && self.until <= now) {
            return false;
        }
        if self.until <= now {
            processes::ask_group(self.pid, Ask::Kill);
            (self.told, self.until) = (Told::Killed, now + KILLED_WAIT);
        }
        true
    }
}

pub(crate) struct Output {
    pub events: Vec<ParsedEvent>,
    pub offsets: (u64, u64),
    pub report: Report,
    pub last: bool,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Report {
    pub usage: RunUsage,
    pub session_id: Option<String>,
    pub session_saved: Option<bool>,
    pub resolved_model: Option<String>,
}

impl Report {
    pub fn adopt_into(self, run: &mut Run) {
        run.usage = self.usage;
        if run.session_id.is_none() {
            run.session_id = self.session_id;
        }
        if self.session_saved.is_some() && run.parent_run_id.is_none() {
            run.session_saved = self.session_saved;
        }
        if self.resolved_model.is_some() {
            run.resolved_model = self.resolved_model;
        }
    }
}

pub(crate) enum Cancelling {
    Over(Box<Run>),
    Waiting(Receiver<()>),
}

pub(crate) struct Desk {
    link: Link,
    pub store: RunStore,
    pub ownership: Ownership,
    door: Door,
    lives: HashMap<String, Life>,
    agents: HashMap<String, Agent>,
    in_flight: HashMap<(Flight, String), Vec<Sender<()>>>,
    stragglers: Vec<Straggler>,
    pub prefix: String,
}

pub(crate) fn open(shared: Shared) -> Fallible<Link> {
    let (desk, inbox) = mpsc::channel();
    let link = Link { shared: Arc::new(shared), desk };
    let ctx = link.ctx();
    let desk = Desk {
        store: RunStore::new(ctx.data_dir.join("runs"), ctx.state_dir.clone(), ctx.worktree_dir.clone()),
        ownership: Ownership::Standing(None),
        door: Door::Open,
        lives: HashMap::new(),
        agents: HashMap::new(),
        in_flight: HashMap::new(),
        stragglers: Vec::new(),
        prefix: String::new(),
        link: link.clone(),
    };
    thread::Builder::new().name("sakuban-runs".into()).spawn(move || desk.work(inbox)).map_err(failed)?;
    Ok(link)
}

impl Desk {
    fn work(mut self, inbox: Receiver<Message>) {
        loop {
            let message = match self.next_wake() {
                None => inbox.recv().map_err(|_| RecvTimeoutError::Disconnected),
                Some(at) => inbox.recv_timeout(at.saturating_duration_since(Instant::now())),
            };
            match message {
                Ok(message) => {
                    let _ = catch_unwind(AssertUnwindSafe(|| self.take(message)));
                }
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break,
            }
            self.look_at_the_clock();
            if matches!(self.door, Door::Closing(_)) && self.in_flight.is_empty() && self.lives.is_empty() && self.stragglers.is_empty() {
                break;
            }
        }
        if !matches!(self.ownership, Ownership::Standing(_)) {
            self.ownership = Ownership::Standing(None);
            lock::release(&self.link.shared.lock_file, &self.link.shared.instance);
        }
        drop(inbox);
        self.door = Door::Closing(Vec::new());
    }

    fn take(&mut self, message: Message) {
        match message {
            Message::Do(task) => task(self),
            Message::Tell(id, event) => self.advance(&id, event),
            Message::Landed(flight, id) => {
                self.in_flight.remove(&(flight, id));
            }
        }
    }

    fn next_wake(&self) -> Option<Instant> {
        let is_watched = !self.is_open() && !self.stragglers.is_empty();
        let soon = is_watched.then(|| Instant::now() + GROUP_POLL);
        self.lives.values().filter_map(|life| life.kill_at).chain(self.stragglers.iter().map(|straggler| straggler.until)).chain(soon).min()
    }

    fn look_at_the_clock(&mut self) {
        let now = Instant::now();
        let due = self.lives.iter().filter(|(_, life)| life.kill_at.is_some_and(|at| at <= now)).map(|(id, _)| id.clone()).collect::<Vec<_>>();
        for id in due {
            let Some(life) = self.lives.get_mut(&id) else { continue };
            life.kill_at = None;
            if life.machine.was_killed() {
                self.lives.remove(&id);
                self.leave(&id);
            } else {
                self.advance(&id, Event::GraceOver);
            }
        }
        self.stragglers.retain_mut(|straggler| straggler.is_waited_for(now));
    }

    pub const fn is_owner(&self) -> bool {
        !matches!(self.ownership, Ownership::Standing(_))
    }

    pub const fn is_open(&self) -> bool {
        matches!(self.door, Door::Open)
    }

    pub fn close(&mut self) -> Receiver<()> {
        let (done, closed) = mpsc::channel();
        match &mut self.door {
            Door::Closing(waiting) => waiting.push(done),
            Door::Open => self.door = Door::Closing(vec![done]),
        }
        for (_, life) in self.lives.extract_if(|_, life| !life.machine.is_stopping()) {
            if let Some(script) = life.script {
                script.stop(scripts::Because::Shutdown);
            }
        }
        for life in self.lives.values_mut().filter(|life| life.machine.was_killed()) {
            life.kill_at = Instant::now().checked_add(KILLED_WAIT);
        }
        for id in self.agents.keys().filter(|id| !self.lives.contains_key(*id)).cloned().collect::<Vec<_>>() {
            self.leave(&id);
        }
        closed
    }

    fn leave(&mut self, id: &str) {
        if let Some(agent) = self.agents.remove(id) {
            let _ = agent.orders.send(Order::Leave);
        }
    }

    pub fn not_owner_reason(&self) -> String {
        let process = match &self.ownership {
            Ownership::Standing(Some(holder)) => format!(" (process {})", holder.pid),
            _ => String::new(),
        };
        format!("Another Sakuban{process} has this workspace open and manages its runs. Use that one, or close it first.")
    }

    pub fn standing_by(&self) -> RunsAvailability {
        RunsAvailability { available: false, reason: Some(self.not_owner_reason()), blocker: Some(RunsBlocker::OtherServer) }
    }

    pub fn reread(&mut self) {
        if !self.is_owner() {
            self.store.load(true);
        }
    }

    pub fn take_off(&mut self, flight: Flight, id: &str) -> Landing {
        self.in_flight.entry((flight, id.to_owned())).or_default();
        Landing { link: self.link.clone(), flight, id: Some(id.to_owned()) }
    }

    pub fn reserve(&mut self, flight: Flight, id: &str) -> Fallible<Landing> {
        if !self.is_open() {
            return Err(ApiError::Refused("Sakuban is closing this workspace.".into()));
        }
        let holds = |other: &String| HOLDS.into_iter().find(|hold| self.is_under_way(*hold, other) && !(*hold == Flight::Collecting && self.has_life(other)));
        match self.store.sharing(id).iter().find_map(holds) {
            Some(hold) => Err(ApiError::Refused(hold.why_not().into())),
            None => Ok(self.take_off(flight, id)),
        }
    }

    pub fn land(&mut self, mut landing: Landing) {
        if let Some(id) = landing.id.take() {
            self.in_flight.remove(&(landing.flight, id));
        }
    }

    pub fn is_under_way(&self, flight: Flight, id: &str) -> bool {
        self.in_flight.contains_key(&(flight, id.to_owned()))
    }

    pub fn landing_of(&mut self, flight: Flight, id: &str) -> Option<Receiver<()>> {
        let waiting = self.in_flight.get_mut(&(flight, id.to_owned()))?;
        let (landed, landing) = mpsc::channel();
        waiting.push(landed);
        Some(landing)
    }

    pub fn has_life(&self, id: &str) -> bool {
        self.lives.contains_key(id)
    }

    pub fn in_use(&self, run: &Run) -> bool {
        run.is_active() || self.has_life(&run.id)
    }

    fn workdir(&self, id: &str) -> Fallible<PathBuf> {
        let worktree = self.store.get(id).and_then(work::worktree_at).ok_or_else(|| failed("the run's worktree is missing"))?;
        folder_in(worktree, &self.prefix)
    }

    pub fn work_in(&mut self, repo: &RepoPaths) {
        self.prefix.clone_from(&repo.prefix);
        self.store.work_in(repository_of(repo));
    }

    pub fn settle_place(&mut self, id: &str, place: Option<RunIsolation>) -> Fallible<()> {
        self.store.note(id, |origin| origin.place.clone_from(&place))?;
        if let Some(run) = self.store.get_mut(id) {
            run.isolation = place;
        }
        Ok(())
    }

    pub fn saw(&mut self, id: &str, commits: &[String]) {
        for other in self.store.sharing(id) {
            if let Err(error) = self.store.note(&other, |origin| commits.iter().for_each(|commit| origin.see(commit))) {
                complain(&other, "the last commit of its branch could not be noted", &error);
            }
        }
    }

    pub fn settle_outcome(&mut self, id: &str, outcome: Option<RunOutcome>) {
        let result = outcome.as_ref().and_then(|outcome| outcome.head_commit.clone());
        if let Err(error) = self.store.note(id, |origin| origin.result = result) {
            complain(id, "the commit it ended with could not be noted", &error);
        }
        if let Some(run) = self.store.get_mut(id) {
            run.outcome = outcome;
        }
    }

    pub fn announce(&self, event: ServerEvent) {
        self.link.ctx().publish(event);
    }

    pub fn publish(&self, id: &str) {
        if let Some(run) = self.store.get(id) {
            self.link.ctx().publish(ServerEvent::Run(Box::new(run.clone())));
        }
    }

    pub fn keep(&self, id: &str) -> Fallible<()> {
        self.store.save(id)?;
        self.publish(id);
        Ok(())
    }

    pub fn keep_or_complain(&self, id: &str) {
        if let Err(error) = self.store.save(id) {
            complain(id, "its record could not be saved", &error);
        }
        self.publish(id);
    }

    pub fn status(&mut self, id: &str, text: impl Into<String>, is_error: bool) {
        let kind = if is_error { RunEventKind::Error } else { RunEventKind::Status };
        self.emit(id, vec![ParsedEvent { kind, text: text.into(), tool: None, detail: None, is_error: is_error.then_some(true) }]);
    }

    pub fn emit(&mut self, id: &str, events: Vec<ParsedEvent>) {
        let at = clock::now();
        let stamped = events.into_iter().map(|event| {
            let ParsedEvent { kind, text, tool, detail, is_error } = event;
            Ok(RunEvent { seq: self.store.next_seq(id)?, at: at.clone(), kind, text, tool, detail, is_error })
        });
        let written = stamped.collect::<Fallible<Vec<_>>>().and_then(|events| self.store.append_events(id, &events).map(|()| events));
        match written {
            Ok(events) => {
                for event in events {
                    self.link.ctx().publish(ServerEvent::RunEvent { run_id: id.to_owned(), event });
                }
            }
            Err(error) => complain(id, "its log could not be written", &error),
        }
    }

    pub fn begin(&mut self, id: &str, from: Begin, setup: bool) -> Receiver<()> {
        let (ended, end) = mpsc::channel();
        if self.is_open() {
            let (machine, effects) = Lifecycle::start(from, setup);
            self.lives.insert(id.to_owned(), Life { machine, kill_at: None, script: None, waiting: vec![ended] });
            self.perform(id, effects);
        }
        end
    }

    pub fn advance(&mut self, id: &str, event: Event) {
        let Some(life) = self.lives.get_mut(id) else { return };
        let effects = life.machine.on(event);
        let ended = life.machine.has_ended();
        self.perform(id, effects);
        if ended {
            self.lives.remove(id);
            self.pump();
        }
    }

    pub fn pump(&mut self) {
        if !self.is_owner() || !self.is_open() {
            return;
        }
        let taken = self.lives.values().filter(|life| life.machine.holds_slot()).count();
        let free = self.link.ctx().config.max_parallel_runs.saturating_sub(taken);
        let mut waiting = self
            .lives
            .iter()
            .filter(|(_, life)| life.machine.is_waiting())
            .filter_map(|(id, _)| self.store.get(id).map(|run| (run.created_at.clone(), id.clone())))
            .collect::<Vec<_>>();
        waiting.sort_unstable();
        for (_, id) in waiting.into_iter().take(free) {
            self.advance(&id, Event::Launch);
        }
    }

    pub fn cancel(&mut self, id: &str) -> Fallible<Cancelling> {
        let run = self.store.require(id)?;
        let Some(life) = self.lives.get_mut(id) else {
            if run.is_active() {
                return Err(ApiError::Refused("This run is not being followed by this Sakuban".into()));
            }
            return Ok(Cancelling::Over(Box::new(run.clone())));
        };
        let (ended, end) = mpsc::channel();
        life.waiting.push(ended);
        self.advance(id, Event::Cancel);
        Ok(Cancelling::Waiting(end))
    }

    fn perform(&mut self, id: &str, effects: Vec<Effect>) {
        for effect in effects {
            match effect {
                Effect::Launch => {
                    let landing = self.take_off(Flight::Launching, id);
                    follow::start_agent(&self.link, id, landing);
                }
                Effect::AnnounceStop(reason) => {
                    let text = match reason {
                        StopReason::Timeout => format!("Stopping: the run exceeded {} minutes", self.link.ctx().user.run_timeout_minutes),
                        StopReason::Cancelled => "Cancelling".into(),
                    };
                    self.status(id, text, false);
                }
                Effect::AskToStop => {
                    self.signal(id, Ask::Stop);
                    if let Some(life) = self.lives.get_mut(id) {
                        life.kill_at = Instant::now().checked_add(self.link.shared.grace);
                    }
                }
                Effect::Kill => {
                    self.signal(id, Ask::Kill);
                    let is_open = self.is_open();
                    if let Some(life) = self.lives.get_mut(id).filter(|_| !is_open) {
                        life.kill_at = Instant::now().checked_add(KILLED_WAIT);
                    }
                }
                Effect::RunScript(kind) => self.run_script(id, kind),
                Effect::StopScript => {
                    if let Some(script) = self.lives.get(id).and_then(|life| life.script.as_ref()) {
                        script.stop(scripts::Because::Cancelled);
                    }
                }
                Effect::Finish(ending) => self.finish(id, ending),
            }
        }
    }

    fn signal(&self, id: &str, ask: Ask) {
        let Some(agent) = self.agents.get(id) else { return };
        if !agent.process.as_ref().is_some_and(Process::was_replaced) {
            processes::ask_group(agent.pid, ask);
        }
    }

    fn finish(&mut self, id: &str, ending: Ending) {
        if let Some(life) = self.lives.get_mut(id) {
            life.kill_at = None;
        }
        let stop = match &ending {
            Ending::AgentEnded(stop) => *stop,
            Ending::NeverStarted(_) => None,
        };
        let landing = self.take_off(Flight::Collecting, id);
        if let Some(agent) = self.agents.get(id) {
            let _ = agent.orders.send(Order::Finish(stop, landing));
            return;
        }
        let how = match ending {
            Ending::NeverStarted(how) => how,
            Ending::AgentEnded(_) => Unstarted::unexplained(),
        };
        follow::finish_unstarted(&self.link, id, how, landing);
    }

    pub fn track(&mut self, id: &str, pid: u32, process: Option<Process>, proc: Option<ProcInfo>, orders: Sender<Order>) {
        self.agents.insert(id.to_owned(), Agent { pid, process, proc, orders, saved_at: None });
        if !self.is_open() && !self.has_life(id) {
            self.leave(id);
        }
    }

    pub fn forget_agent(&mut self, id: &str) {
        self.agents.remove(id);
        if let Err(error) = self.store.remove_proc(id) {
            complain(id, "what was kept of its process could not be removed", &error);
        }
    }

    pub fn kill_later(&mut self, pid: u32, leader: Option<Process>) {
        if let Some(until) = Instant::now().checked_add(self.link.shared.grace) {
            self.stragglers.push(Straggler { pid, leader, told: Told::ToStop, until });
        }
    }

    pub fn take_output(&mut self, id: &str, output: Output) {
        if !output.last && !self.agents.contains_key(id) {
            return;
        }
        self.emit(id, output.events);
        let Some(agent) = self.agents.get_mut(id) else { return };
        if let Some(proc) = &mut agent.proc {
            (proc.stdout_offset, proc.stderr_offset) = output.offsets;
            if let Err(error) = self.store.write_proc(id, proc) {
                complain(id, "how far its output was read could not be kept", &error);
            }
        }
        let due = output.last || agent.saved_at.is_none_or(|at| at.elapsed() > SAVE_EVERY);
        if due {
            agent.saved_at = Some(Instant::now());
        }
        let Some(run) = self.store.get_mut(id) else { return };
        output.report.adopt_into(run);
        if due {
            self.keep_or_complain(id);
        }
    }

    fn run_script(&mut self, id: &str, kind: ScriptKind) {
        let scripts = &self.link.ctx().scripts;
        let config = match kind {
            ScriptKind::Setup => scripts.setup.clone(),
            ScriptKind::Check => scripts.check.clone(),
        };
        let ready = config.ok_or_else(|| failed("it is no longer set")).and_then(|config| Ok((config, self.workdir(id)?, self.store.paths(id)?)));
        let (config, cwd, paths) = match ready {
            Ok(ready) => ready,
            Err(why) => {
                let error = format!("The {} command could not run: {why}", kind.as_str());
                return self.link.tell(id, Event::ScriptDone { passed: false, error: Some(error) });
            }
        };
        if kind == ScriptKind::Check
            && let Err(error) = self.store.note(id, begin_checking)
        {
            let error = format!("The check was not run: what it starts from could not be noted: {error}");
            self.status(id, error.clone(), true);
            self.link.tell(id, Event::ScriptDone { passed: false, error: Some(error) });
            return;
        }
        let landing = self.take_off(Flight::Command, id);
        let handle = command::start(&self.link, id, kind, config, cwd, paths.log(kind).to_path_buf(), landing);
        let told = format!("{}: {}", kind.label(), handle.started.command.join(" "));
        self.record_script(id, kind, handle.started.clone());
        self.status(id, told, false);
        if let Some(life) = self.lives.get_mut(id) {
            life.script = Some(handle);
        }
    }

    pub fn record_script(&mut self, id: &str, kind: ScriptKind, result: ScriptResult) {
        let Some(run) = self.store.get_mut(id) else { return };
        match kind {
            ScriptKind::Setup => run.setup = Some(result),
            ScriptKind::Check => run.check = Some(result),
        }
        self.keep_or_complain(id);
    }

    pub fn abandon(&mut self, id: &str, message: String) {
        eprintln!("[sakuban] run {id}: {message}");
        let Some(run) = self.store.get_mut(id).filter(|run| run.is_active()) else { return };
        run.status = RunStatus::Failed;
        run.end_reason = Some(RunEndReason::Interrupted);
        run.finished_at = Some(clock::now());
        let place = run.isolation.as_ref().filter(|_| run.started_at.is_some()).map(follow::mode_of);
        if let Some(place) = place {
            let error = Some(format!("{}. Its work may still be in its {place}; bring it out again to have it here.", message.trim_end_matches('.')));
            run.agent_ending = Some(RunEnding { status: RunStatus::Failed, end_reason: run.end_reason, error: Some(message), resets_at: None, summary: None });
            (run.end_reason, run.error) = (Some(RunEndReason::BringOutFailed), error);
        } else {
            run.error = Some(message);
        }
        self.keep_or_complain(id);
    }

    pub fn give_up(&mut self, id: &str, message: String) {
        if let Some(agent) = self.agents.remove(id)
            && !agent.process.as_ref().is_some_and(Process::was_replaced)
        {
            processes::ask_group(agent.pid, Ask::Stop);
            self.kill_later(agent.pid, agent.process);
        }
        self.abandon(id, message);
        self.forget_agent(id);
        self.lives.remove(id);
        self.pump();
    }
}

fn begin_checking(origin: &mut Origin) {
    if let Some(from) = origin.result.clone() {
        origin.stage = Stage::Checking { from };
    }
}

pub(crate) fn complain(id: &str, what: &str, error: &ApiError) {
    eprintln!("[sakuban] run {id}: {what}: {error}");
}

pub(crate) fn on_a_thread(name: &str, work: impl FnOnce() + Send + 'static) -> Fallible<()> {
    thread::Builder::new().name(name.to_owned()).spawn(work).map(drop).map_err(failed)
}

pub(crate) fn turn(lock: &Mutex<()>) -> std::sync::MutexGuard<'_, ()> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}
