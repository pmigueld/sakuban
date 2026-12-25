use rune::Tx;
use sakuban_core::{MoveDirection, Placement, SectionStatus};

use crate::state::AppState;

pub fn set_status(_state: &mut AppState, _tx: &mut Tx, _reference: &str, _status: Option<SectionStatus>) {
    todo!()
}

pub fn ensure_marker(_state: &mut AppState, _tx: &mut Tx, _reference: &str, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}

pub fn add_section(_state: &mut AppState, _tx: &mut Tx, _reference: &str, _as_child: bool) {
    todo!()
}

pub fn add_section_above(_state: &mut AppState, _tx: &mut Tx, _reference: &str) {
    todo!()
}

pub fn add_first_section(_state: &mut AppState, _tx: &mut Tx, _key: &str) {
    todo!()
}

pub fn remove_section(_state: &mut AppState, _tx: &mut Tx, _reference: &str) {
    todo!()
}

pub fn reorder_section(_state: &mut AppState, _tx: &mut Tx, _reference: &str, _direction: MoveDirection) {
    todo!()
}

pub fn shift_level(_state: &mut AppState, _tx: &mut Tx, _reference: &str, _delta: i8) {
    todo!()
}

pub fn drop_section(
    _state: &mut AppState,
    _tx: &mut Tx,
    _reference: &str,
    _target: &str,
    _placement: Placement,
    _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    todo!()
}

pub fn undo(_state: &mut AppState, _tx: &mut Tx, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}

pub fn redo(_state: &mut AppState, _tx: &mut Tx, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}
