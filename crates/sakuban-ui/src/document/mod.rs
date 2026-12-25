mod actions;
mod editor;
mod stand_in;

use rune::{Cx, El, Tx, col};

pub use actions::{SECTION_ACTIONS, section_menu};
pub use editor::{EditorPlace, draft_editor};

use crate::state::AppState;

#[derive(Default)]
pub struct State {}

pub fn follow(_state: &mut AppState, _now: f64, _tx: &mut Tx) -> bool {
    false
}

pub fn view(_state: &AppState, _cx: &mut Cx<AppState>) -> El {
    col().key("document").grow(1.0).min_h(0.0)
}
