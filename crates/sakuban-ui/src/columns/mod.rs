use rune::{Cx, El, Tx, col};

use crate::state::AppState;

#[derive(Default)]
pub struct State {}

pub fn card_key(reference: &str) -> String {
    format!("card:{}", reference.replace('%', "%25").replace('/', "%2F"))
}

pub fn focus_selected(state: &AppState, tx: &mut Tx) {
    if let Some(selected) = &state.selected {
        tx.focus_when_shown(card_key(selected), true);
    }
}

pub fn follow(_state: &mut AppState, _now: f64, _tx: &mut Tx) -> bool {
    false
}

pub fn view(_state: &AppState, _cx: &mut Cx<AppState>) -> El {
    col().key("columns").grow(1.0).min_h(0.0)
}
