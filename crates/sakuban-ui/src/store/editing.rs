use rune::Tx;

use super::edit_session::{EditEvent, SaveOutcome};
use crate::state::AppState;

pub fn start_editing(_state: &mut AppState, _tx: &mut Tx, _reference: &str) {
    todo!()
}

pub fn open_first_card(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}

pub fn open_raw_chapter(_state: &mut AppState, _tx: &mut Tx, _key: Option<&str>) {
    todo!()
}

pub fn edit(_state: &mut AppState, _tx: &mut Tx, _event: EditEvent) {
    todo!()
}

pub fn draft_changed(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}

pub fn settle_editing(_state: &mut AppState, _tx: &mut Tx, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}

pub fn set_read_only(_state: &mut AppState, _tx: &mut Tx, _read_only: bool) {
    todo!()
}

pub fn save_section_source(
    _state: &mut AppState,
    _tx: &mut Tx,
    _reference: &str,
    _base_source: &str,
    _source: &str,
    _then: impl FnOnce(&mut AppState, &mut Tx, SaveOutcome) + 'static,
) {
    todo!()
}
