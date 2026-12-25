use rune::{Cx, El, Tx, col};

use crate::state::AppState;

#[derive(Default)]
pub struct State {}

pub fn follow(_state: &mut AppState, _now: f64, _tx: &mut Tx) -> bool {
    false
}

pub fn view(_state: &AppState, _cx: &mut Cx<AppState>) -> El {
    col().key("incoming").grow(1.0).min_h(0.0)
}
