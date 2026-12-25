use rune::Tx;
use sakuban_core::{RunScope, RunTarget, RunVerdict};

use crate::state::AppState;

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

pub fn open_run(_state: &mut AppState, _tx: &mut Tx, _id: Option<&str>) {
    todo!()
}

pub fn checkpoint(_state: &mut AppState, _tx: &mut Tx, _message: &str, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}
