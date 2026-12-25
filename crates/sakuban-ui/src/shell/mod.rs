use rune::tok::{self, type_};
use rune::{Cx, El, col, text};

use crate::state::AppState;

#[derive(Default)]
pub struct State {}

pub fn view(_state: &AppState, cx: &mut Cx<AppState>) -> El {
    let theme = tok::theme(cx.system_dark());
    col().w_full().h_full().center().fill(theme.bg).child(text("Sakuban").key("title").font(type_::TITLE).color(theme.text))
}
