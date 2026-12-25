use rune::tok::{self, type_};
use rune::{Cx, El, Tx, col, text};

use crate::state::AppState;

#[derive(Default)]
pub struct State {}

pub fn follow(_state: &mut AppState, _now: f64, _tx: &mut Tx) -> bool {
    false
}

pub fn view(_state: &AppState, cx: &mut Cx<AppState>) -> El {
    let theme = tok::theme(cx.system_dark());
    col().w_full().h_full().center().fill(theme.bg).child(text("Sakuban").key("title").font(type_::TITLE).color(theme.text))
}
