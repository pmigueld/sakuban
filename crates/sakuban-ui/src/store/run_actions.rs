use std::sync::Arc;

use rune::Tx;
use sakuban_core::{ApiError, Reply, Request, Run, RunEndReason, RunScope, RunTarget, RunVerdict};

use super::edit_session::{Destination, EditEvent, Editing};
use super::editing::{edit, settle_editing};
use super::format::plural;
use super::notices::notify;
use super::sections::ensure_marker;
use super::sync::{forget_run, load_workspace, put_run, reason_of};
use crate::state::{AppState, MarginTab, NoticeKind, View};

const NOT_SETTLED: &str = "The text being edited could not be saved, so no run was started. The editor says why.";
const SPEC_CHANGED: &str = "The specification changed on disk just as the run was starting, so nothing was started. Check the text and run again.";
const SECTION_GONE: &str = "That section is no longer in the file, so no run was started.";
const NOT_STARTED: &str = "The run could not be started";

pub(crate) fn attempt<T: 'static>(
    state: &mut AppState,
    request: Request,
    fallback: &'static str,
    read: fn(Reply) -> Option<T>,
    then: impl FnOnce(&mut AppState, &mut Tx, Option<T>) + 'static,
) {
    state.call(request, move |state, tx, result| {
        let answer = match result {
            Ok(reply) => read(reply).ok_or_else(|| fallback.to_owned()),
            Err(error) => Err(reason_of(&error, fallback)),
        };
        if let Err(reason) = &answer {
            notify(state, tx, NoticeKind::Error, reason.as_str());
        }
        then(state, tx, answer.ok());
    });
}

fn a_run(reply: Reply) -> Option<Box<Run>> {
    if let Reply::Run(run) = reply { Some(run) } else { None }
}

fn change_run(state: &mut AppState, request: Request, fallback: &'static str, then: impl FnOnce(&mut AppState, &mut Tx, Option<&Run>) + 'static) {
    attempt(state, request, fallback, a_run, |state, tx, run| {
        if let Some(run) = &run {
            replace_run(state, run);
        }
        then(state, tx, run.as_deref());
    });
}

fn replace_run(state: &mut AppState, run: &Run) {
    if state.runs.iter().any(|known| known.id == run.id) {
        put_run(state, run.clone());
    }
}

pub(crate) fn decide_about_run(state: &mut AppState, request: Request, fallback: &'static str, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    change_run(state, request, fallback, |state, tx, run| then(state, tx, run.is_some()));
}

pub fn start_runs(
    state: &mut AppState,
    tx: &mut Tx,
    section_ref: &str,
    scope: RunScope,
    targets: Vec<RunTarget>,
    then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    let (section_ref, seen) = (section_ref.to_owned(), state.renamed.len());
    settle_editing(state, tx, move |state, tx, closed| {
        if !closed {
            notify(state, tx, NoticeKind::Error, NOT_SETTLED);
            then(state, tx, false);
            return;
        }
        let section_ref = state.renamed_since(seen, section_ref);
        if targets.is_empty() || !is_still_there(state, tx, &section_ref) {
            then(state, tx, false);
            return;
        }
        ensure_marker(state, tx, &section_ref.clone(), move |state, tx, marked| {
            if marked && is_still_there(state, tx, &section_ref) {
                start_marked(state, section_ref, scope, targets, then);
            } else {
                then(state, tx, false);
            }
        });
    });
}

fn is_still_there(state: &mut AppState, tx: &mut Tx, section_ref: &str) -> bool {
    let there = state.spec.section(section_ref).is_some();
    if !there {
        notify(state, tx, NoticeKind::Error, SECTION_GONE);
    }
    there
}

fn start_marked(
    state: &mut AppState,
    section_ref: String,
    scope: RunScope,
    targets: Vec<RunTarget>,
    then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    let expected_revision = state.current_revision(&section_ref, scope);
    state.call(Request::StartRuns { section_ref, scope, targets, expected_revision }, |state, tx, result| {
        let refusal = match result {
            Ok(Reply::Runs(runs)) => {
                let new: Vec<Arc<Run>> = runs.into_iter().filter(|run| !state.runs.iter().any(|known| known.id == run.id)).map(Arc::new).collect();
                state.runs.splice(0..0, new);
                then(state, tx, true);
                return;
            }
            Err(ApiError::Outdated { .. }) => {
                load_workspace(state, tx);
                SPEC_CHANGED.into()
            }
            Ok(_) => NOT_STARTED.into(),
            Err(error) => reason_of(&error, NOT_STARTED),
        };
        notify(state, tx, NoticeKind::Error, refusal);
        then(state, tx, false);
    });
}

fn start_from(state: &mut AppState, tx: &mut Tx, id: &str, resume: bool) {
    let id = id.to_owned();
    let editing = state.editing.is_some();
    settle_editing(state, tx, move |state, tx, closed| {
        if !closed {
            return notify(state, tx, NoticeKind::Error, NOT_SETTLED);
        }
        if editing {
            let Some(parent) = state.runs.iter().find(|r| r.id == id) else { return };
            let stale = state.staleness(parent);
            if !matches!((resume, stale), (true, super::Staleness::Current) | (false, super::Staleness::Stale)) {
                return notify(state, tx, NoticeKind::Info, "The specification changed. Check the run before continuing.");
            }
        }
        let (request, fallback) = if resume {
            (Request::ResumeRun { id: id.clone() }, "The run could not be resumed")
        } else {
            (Request::ContinueRun { id: id.clone() }, "The run could not be continued")
        };
        attempt(state, request, fallback, a_run, move |state, _, run| {
            if let Some(run) = run {
                if state.open_run.as_ref() == Some(&id) && state.margin_open && state.margin_tab == MarginTab::Runs && state.view == View::Document {
                    state.open_run = Some(run.id.clone());
                }
                if !state.runs.iter().any(|known| known.id == run.id) {
                    put_run(state, *run);
                }
            }
        });
    });
}
pub fn continue_run(state: &mut AppState, tx: &mut Tx, id: &str) {
    start_from(state, tx, id, false)
}
pub fn resume_run(state: &mut AppState, tx: &mut Tx, id: &str) {
    start_from(state, tx, id, true)
}

pub fn bring_out_again(state: &mut AppState, _tx: &mut Tx, id: &str, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    change_run(state, Request::BringOutRun { id: id.into() }, "The work could not be brought out", |state, tx, run| {
        let brought_out = run.is_some_and(|run| run.end_reason != Some(RunEndReason::BringOutFailed));
        then(state, tx, brought_out);
    });
}

pub fn set_verdict(state: &mut AppState, _tx: &mut Tx, id: &str, verdict: Option<RunVerdict>) {
    decide_about_run(state, Request::SetVerdict { id: id.into(), verdict }, "The verdict could not be saved", |_, _, _| {});
}

pub fn apply_run_code(state: &mut AppState, _tx: &mut Tx, id: &str, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    let read = |reply| if let Reply::Applied { run, files, branch } = reply { Some((run, files, branch)) } else { None };
    attempt(state, Request::ApplyRun { id: id.into() }, "The run’s code could not be applied", read, |state, tx, applied| {
        if let Some((run, files, branch)) = &applied {
            replace_run(state, run);
            let files = plural(*files, "changed file");
            let to = branch.as_deref().unwrap_or("your checkout");
            notify(state, tx, NoticeKind::Info, format!("{files} applied to {to} and staged. Review them with git before you commit."));
        }
        then(state, tx, applied.is_some());
    });
}

pub fn cancel_run(state: &mut AppState, _tx: &mut Tx, id: &str) {
    attempt(state, Request::CancelRun { id: id.into() }, "The run could not be cancelled", Some, |_, _, _| {});
}

pub fn remove_run_worktree(state: &mut AppState, _tx: &mut Tx, id: &str) {
    decide_about_run(state, Request::RemoveWorktree { id: id.into() }, "The worktree could not be removed", |_, _, _| {});
}

pub fn delete_run(state: &mut AppState, _tx: &mut Tx, id: &str) {
    let gone = id.to_owned();
    attempt(state, Request::DeleteRun { id: id.into() }, "The run could not be deleted", Some, move |state, _, deleted| {
        if deleted.is_some() {
            forget_run(state, &gone);
        }
    });
}

pub fn open_run(state: &mut AppState, tx: &mut Tx, id: Option<&str>) {
    let Some(id) = id else {
        state.open_run = None;
        return;
    };
    let Some(run) = state.runs.iter().find(|run| run.id == id) else { return };
    let elsewhere = match state.editing.as_ref().map(|session| session.what()) {
        None => false,
        Some(Editing::Chapter { .. }) => state.selected.as_ref() != Some(&run.section_ref) && state.spec.section(&run.section_ref).is_some(),
        Some(_) => state.editing_ref() != Some(&run.section_ref),
    };
    if elsewhere {
        edit(state, tx, EditEvent::Leave(Destination::Run { id: id.into() }));
    } else {
        show_run(state, id);
    }
}

pub(crate) fn show_run(state: &mut AppState, id: &str) {
    let Some(run) = state.runs.iter().find(|run| run.id == id).cloned() else { return };
    if state.spec.section(&run.section_ref).is_some() && state.selected.as_ref() != Some(&run.section_ref) {
        state.selected = Some(run.section_ref.clone());
        state.scroll_nonce += 1;
        state.compare_ids.clear();
    }
    state.view = View::Document;
    state.margin_open = true;
    state.margin_tab = MarginTab::Runs;
    state.open_run = Some(id.into());
}

pub fn checkpoint(state: &mut AppState, _tx: &mut Tx, message: &str, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    let (git, available) = (state.git.clone(), state.runs_available.clone());
    let read = |reply| if let Reply::Checkpointed { state, .. } = reply { Some(state) } else { None };
    attempt(state, Request::Checkpoint { message: message.into() }, "The checkpoint could not be made", read, move |state, tx, made| {
        let done = made.is_some();
        if let Some(made) = made
            && state.git == git
            && state.runs_available == available
        {
            state.git = made.git;
            state.runs_available = made.runs;
        }
        then(state, tx, done);
    });
}
