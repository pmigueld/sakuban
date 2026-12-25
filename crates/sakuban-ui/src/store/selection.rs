use rune::Tx;
use sakuban_core::{MoveDirection, NavDirection, RunScope};

use crate::state::{AppState, Layout, MarginTab, View};

pub fn select(_state: &mut AppState, _tx: &mut Tx, _reference: Option<&str>, _scroll: bool) {
    todo!()
}

pub fn move_selection(_state: &mut AppState, _tx: &mut Tx, _direction: NavDirection) {
    todo!()
}

pub fn move_in_column(_state: &mut AppState, _tx: &mut Tx, _direction: MoveDirection) {
    todo!()
}

pub fn set_view(_state: &mut AppState, _tx: &mut Tx, _view: View) {
    todo!()
}

pub fn set_layout(_state: &mut AppState, _tx: &mut Tx, _layout: Layout) {
    todo!()
}

pub fn fit_width(_state: &mut AppState, _tx: &mut Tx, _width: f32) {
    todo!()
}

pub fn open_margin(_state: &mut AppState, _tx: &mut Tx, _tab: Option<MarginTab>) {
    todo!()
}

pub fn set_margin_tab(_state: &mut AppState, _tx: &mut Tx, _tab: MarginTab) {
    todo!()
}

pub fn toggle_contents(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}

pub fn toggle_margin(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}

pub fn set_scope(_state: &mut AppState, _tx: &mut Tx, _scope: RunScope) {
    todo!()
}

pub fn toggle_context_highlight(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}

pub fn toggle_compare(_state: &mut AppState, _tx: &mut Tx, _run_id: &str) {
    todo!()
}

pub fn set_switcher_open(_state: &mut AppState, _tx: &mut Tx, _open: bool) {
    todo!()
}

pub fn set_shortcut_sheet_open(_state: &mut AppState, _tx: &mut Tx, _open: bool) {
    todo!()
}
