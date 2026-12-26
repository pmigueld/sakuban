use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;

use rune::Tx;
use rune::machine::Effects;
use sakuban_core::{ApiError, ApiResult, IncomingListing, Reply, Request, Run, ServerEvent, WorkspaceSnapshot};

use super::files::apply_files;
use super::notices::notify;
use super::opening::say_what_is_lost;
use super::selection::select;
use super::session::{SessionEffect, SessionEvent};
use crate::backend::HostReply;
use crate::state::{AgentDiscovery, AppState, NoticeKind, Phase, RunRecord, WorkspaceInfo};

const NO_ANSWER: &str = "Sakuban did not answer.";

pub fn receive_event(state: &mut AppState, tx: &mut Tx, event: ServerEvent) {
    session(state, tx, SessionEvent::Server(event));
}

pub fn set_connected(state: &mut AppState, tx: &mut Tx, connected: bool) {
    session(state, tx, SessionEvent::Connected(connected));
}

pub fn load_workspace(state: &mut AppState, tx: &mut Tx) {
    session(state, tx, SessionEvent::Load);
}

pub fn load_runs_and_agents(state: &mut AppState, tx: &mut Tx) {
    session(state, tx, SessionEvent::SyncRuns);
}

pub fn load_incoming(state: &mut AppState, _tx: &mut Tx) {
    if !state.capabilities.queue {
        return;
    }
    state.request(Request::Incoming, |state, _, result| {
        if let Ok(Reply::Incoming(listing)) = result {
            apply_incoming(state, listing);
        }
    });
}

pub(crate) fn apply_incoming(state: &mut AppState, listing: IncomingListing) {
    if state.incoming.as_deref() != Some(&listing.entries) {
        state.incoming = Some(Arc::new(listing.entries));
    }
    if *state.incoming_decisions != listing.decisions {
        state.incoming_decisions = Arc::new(listing.decisions);
    }
}

pub fn host_answered(state: &mut AppState, tx: &mut Tx, reply: HostReply) {
    let HostReply { open, opening, recent, problem, notice } = reply;
    if let Some(text) = notice {
        notify(state, tx, NoticeKind::Info, text);
    }
    if !recent.is_empty() {
        state.host.recent = recent;
    }
    let Some(root) = open else {
        match problem {
            Some(text) if state.host.open.is_some() => notify(state, tx, NoticeKind::Error, text),
            problem => state.host.problem = problem,
        }
        return;
    };
    state.host.problem = problem;
    if state.host.open.as_ref() != Some(&root) || state.host.opening != opening {
        if state.host.open.is_some() {
            say_what_is_lost(state, tx);
            state.leave_workspace();
        }
        state.host.open = Some(root);
        state.host.opening = opening;
        session(state, tx, SessionEvent::Open);
    } else if matches!(state.phase, Phase::Failed(_)) {
        load_workspace(state, tx);
    }
}

pub fn handle_server_event(state: &mut AppState, tx: &mut Tx, event: ServerEvent) {
    match event {
        ServerEvent::Files { changed, removed, git, runs } => {
            state.edits.overtaken_by(&changed, &removed);
            apply_files(state, tx, changed, &removed);
            state.git = git;
            state.runs_available = runs.unwrap_or_else(|| state.runs_available.clone());
        }
        ServerEvent::Git { git, runs } => {
            state.git = git;
            state.runs_available = runs.unwrap_or_else(|| state.runs_available.clone());
        }
        ServerEvent::Run(run) => put_run(state, *run),
        ServerEvent::RunRemoved { id } => forget_run(state, &id),
        ServerEvent::RunEvent { run_id, event } => {
            if state.runs.iter().any(|run| run.id == run_id && !run.is_active()) {
                return;
            }
            let events = state.live_events.entry(run_id).or_default();
            if events.last().is_none_or(|last| last.seq < event.seq) {
                events.push(event);
            }
        }
        ServerEvent::Incoming => load_incoming(state, tx),
        ServerEvent::IncomingLost { path, reason, rescued_path } => {
            let rescued = rescued_path.map(|path| format!(" Its text is in {path}.")).unwrap_or_default();
            let text = format!("A program changed {path} while Sakuban saved, and the queue could not keep it: {reason}{rescued}");
            notify(state, tx, NoticeKind::Error, text);
        }
    }
}

pub(crate) fn put_run(state: &mut AppState, run: Run) {
    if !run.is_active() {
        state.live_events.remove(&run.id);
    }
    match state.runs.iter_mut().find(|known| known.id == run.id) {
        Some(known) if **known == run => {}
        Some(known) => *known = Arc::new(run),
        None => state.runs.insert(0, Arc::new(run)),
    }
}

pub(crate) fn forget_run(state: &mut AppState, id: &str) {
    state.runs.retain(|run| run.id != id);
    state.compare_ids.retain(|known| known != id);
    state.live_events.remove(id);
    if state.open_run.as_deref() == Some(id) {
        state.open_run = None;
    }
}

pub(crate) fn reason_of(error: &ApiError, fallback: &str) -> String {
    let text = error.to_string();
    if text.is_empty() { fallback.into() } else { text }
}

fn answer<T>(result: ApiResult, read: impl FnOnce(Reply) -> Option<T>, fallback: &str) -> Result<T, String> {
    match result {
        Ok(reply) => read(reply).ok_or_else(|| fallback.into()),
        Err(error) => Err(reason_of(&error, fallback)),
    }
}

fn session(state: &mut AppState, tx: &mut Tx, event: SessionEvent) {
    let effects = state.session.on(event);
    perform(state, tx, effects);
}

fn perform(state: &mut AppState, tx: &mut Tx, effects: Effects<SessionEffect>) {
    for effect in effects {
        match effect {
            SessionEffect::ShowConnected(connected) => state.connected = connected,
            SessionEffect::ShowOpening => state.phase = Phase::Loading,
            SessionEffect::ShowFailed(reason) => state.phase = Phase::Failed(reason),
            SessionEffect::ReadSnapshot(attempt) => state.request(Request::Workspace, move |state, tx, result| {
                let read = |reply| if let Reply::Workspace(snapshot) = reply { Some(snapshot) } else { None };
                let result = answer(result, read, "Could not load the workspace");
                session(state, tx, SessionEvent::Snapshot { attempt, result });
            }),
            SessionEffect::ReadRuns(attempt) => state.request(Request::Runs, move |state, tx, result| {
                let result = answer(result, |reply| if let Reply::Runs(runs) = reply { Some(runs) } else { None }, NO_ANSWER);
                session(state, tx, SessionEvent::Runs { attempt, result });
            }),
            SessionEffect::ReadAgents(attempt) => {
                if !matches!(state.agents, AgentDiscovery::Ready(_)) {
                    state.agents = AgentDiscovery::Loading;
                }
                state.request(Request::Agents, move |state, tx, result| {
                    let read = |reply| if let Reply::Agents(agents) = reply { Some(agents) } else { None };
                    let result = answer(result, read, "The agent list could not be read.");
                    session(state, tx, SessionEvent::Agents { attempt, result });
                });
            }
            SessionEffect::Apply(event) => handle_server_event(state, tx, event),
            SessionEffect::ApplySnapshot { snapshot, replay, first } => apply_snapshot(state, tx, *snapshot, replay, first),
            SessionEffect::ApplyRuns { runs, replay } => apply_runs(state, tx, runs, replay),
            SessionEffect::RunsUnread(reason) => state.run_record = RunRecord::Unread(reason),
            SessionEffect::ApplyAgents(agents) if agents.is_empty() => state.agents = AgentDiscovery::Empty,
            SessionEffect::ApplyAgents(agents) => state.agents = AgentDiscovery::Ready(agents),
            SessionEffect::AgentsUnread(reason) => {
                if !matches!(state.agents, AgentDiscovery::Ready(_)) {
                    state.agents = AgentDiscovery::Failed(reason);
                }
            }
        }
    }
}

fn apply_snapshot(state: &mut AppState, tx: &mut Tx, snapshot: WorkspaceSnapshot, replay: Vec<ServerEvent>, first: bool) {
    let WorkspaceSnapshot { name, root, spec_dir, mut git, mut files, runs: mut available, run_mode } = snapshot;
    if first {
        state.history.clear();
    }
    for event in replay {
        match event {
            ServerEvent::Files { changed, removed, git: now, runs } => {
                let replaced: HashSet<&str> = removed.iter().chain(changed.iter().map(|file| &file.path)).map(String::as_str).collect();
                files.retain(|file| !replaced.contains(file.path.as_str()));
                files.extend(changed);
                git = now;
                available = runs.unwrap_or(available);
            }
            ServerEvent::Git { git: now, runs } => {
                git = now;
                available = runs.unwrap_or(available);
            }
            _ => {}
        }
    }
    let there: HashSet<&str> = files.iter().map(|file| file.path.as_str()).collect();
    let gone: Vec<String> = state.files.iter().filter(|known| !there.contains(known.path.as_str())).map(|known| known.path.clone()).collect();
    let empty = files.is_empty();
    apply_files(state, tx, files, &gone);
    state.phase = Phase::Ready;
    state.info = Some(WorkspaceInfo { name, root, spec_dir });
    state.git = git;
    state.runs_available = available;
    state.run_mode = run_mode;
    if first && empty {
        state.contents_open = false;
        state.margin_open = false;
    }
    if first && let Some(reference) = state.backend.address().filter(|reference| state.spec.section(reference).is_some()) {
        select(state, tx, Some(&reference), true);
    }
    load_incoming(state, tx);
}

fn apply_runs(state: &mut AppState, tx: &mut Tx, runs: Vec<Run>, replay: Vec<ServerEvent>) {
    let known = std::mem::take(&mut state.runs);
    let known: HashMap<&str, &Arc<Run>> = known.iter().map(|run| (run.id.as_str(), run)).collect();
    let kept = |run: Run| match known.get(run.id.as_str()) {
        Some(known) if ***known == run => Arc::clone(known),
        _ => Arc::new(run),
    };
    state.runs = runs.into_iter().map(kept).collect();
    state.runs_read += 1;
    state.run_record = RunRecord::Read;
    for event in replay {
        if matches!(event, ServerEvent::Run(_) | ServerEvent::RunRemoved { .. }) {
            handle_server_event(state, tx, event);
        }
    }
    let known: BTreeSet<&str> = state.runs.iter().map(|run| run.id.as_str()).collect();
    let active: BTreeSet<&str> = state.runs.iter().filter(|run| run.is_active()).map(|run| run.id.as_str()).collect();
    state.live_events.retain(|id, _| active.contains(id.as_str()));
    state.open_run.take_if(|id| !known.contains(id.as_str()));
    state.compare_ids.retain(|id| known.contains(id.as_str()));
}
