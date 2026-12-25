use rune::Tx;
use sakuban_core::{RunScope, RunTarget, RunVerdict};

use super::edit_session::{Destination, EditEvent, Editing};
use super::editing::edit;
use crate::state::{AppState, MarginTab, View};

pub fn start_runs(
    _state: &mut AppState,
    _tx: &mut Tx,
    _section_ref: &str,
    _scope: RunScope,
    _targets: Vec<RunTarget>,
    _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    todo!()
}

pub fn continue_run(_state: &mut AppState, _tx: &mut Tx, _id: &str) {
    todo!()
}

pub fn resume_run(_state: &mut AppState, _tx: &mut Tx, _id: &str) {
    todo!()
}

pub fn bring_out_again(_state: &mut AppState, _tx: &mut Tx, _id: &str, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}

pub fn set_verdict(_state: &mut AppState, _tx: &mut Tx, _id: &str, _verdict: Option<RunVerdict>) {
    todo!()
}

pub fn apply_run_code(_state: &mut AppState, _tx: &mut Tx, _id: &str, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}

pub fn cancel_run(_state: &mut AppState, _tx: &mut Tx, _id: &str) {
    todo!()
}

pub fn remove_run_worktree(_state: &mut AppState, _tx: &mut Tx, _id: &str) {
    todo!()
}

pub fn delete_run(_state: &mut AppState, _tx: &mut Tx, _id: &str) {
    todo!()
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

pub fn checkpoint(_state: &mut AppState, _tx: &mut Tx, _message: &str, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}
