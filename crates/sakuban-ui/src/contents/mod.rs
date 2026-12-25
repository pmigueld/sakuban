use rune::{Cx, El, col};

use crate::state::AppState;

#[derive(Default)]
pub struct State {}

pub fn view(_state: &AppState, _cx: &mut Cx<AppState>) -> El {
    col().key("contents").grow(1.0).min_h(0.0)
}
