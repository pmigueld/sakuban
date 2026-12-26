use rune::{Cx, El, TextStyle, col, row, text};

use super::welcome::{note, seal_title};
use crate::kit::button;
use crate::state::{AppState, Layout, Phase, View};
use crate::theme::Look;
use crate::{HostRequest, columns, compare, contents, document, margin, store};

const CONTENTS_WIDTH: f32 = 256.0;
const MARGIN_WIDTH: f32 = 392.0;
const CONTENTS_FLOATS_BELOW: f32 = 860.0;
const MARGIN_FLOATS_BELOW: f32 = 1140.0;

pub(super) fn view(state: &AppState, cx: &mut Cx<AppState>, look: &'static Look) -> El {
    match &state.phase {
        Phase::Ready => workspace(state, cx, look),
        Phase::Failed(reason) => apart(look).child(failed(state, look, reason)),
        Phase::Welcome | Phase::Loading => {
            apart(look).child(text("Opening the workspace…").role("status").font(TextStyle { size: 13.5, line_height: 20.25, ..look.text.ui }))
        }
    }
}

fn apart(look: &Look) -> El {
    col().key("standing").w_full().grow(1.0).min_h(0.0).center().px(24.0).fill(look.color.desk).color(look.color.desk_ink)
}

fn failed(state: &AppState, look: &'static Look, reason: &str) -> El {
    let c = &look.color;
    let again = button(look, "try-again", "Try again").on_press(store::load_workspace).el();
    let another = state
        .capabilities
        .open_folder
        .then(|| button(look, "open-another", "Open another folder…").on_press(|state, tx| store::open_another(state, tx, HostRequest::ChooseFolder)).el());
    note(look)
        .key("could-not-open")
        .role("alert")
        .child(seal_title(look, "The workspace could not be opened", 20.0))
        .child(text(reason).font(TextStyle { size: 13.5, line_height: 21.9, ..look.text.ui }).color(c.ink_2).align(rune::Align::Center).wrap().pt(8.0))
        .child(row().w_full().flex_wrap().justify_center().gap(8.0).pt(16.0).child(again).children(another))
}

fn workspace(state: &AppState, cx: &mut Cx<AppState>, look: &'static Look) -> El {
    let width = cx.window_width();
    let left = state.contents_open.then(|| {
        let column = col().key("contents-column").w(CONTENTS_WIDTH).child(contents::view(state, cx));
        if width < CONTENTS_FLOATS_BELOW { floating(look, column).pin(Some(0.0), Some(0.0), None, Some(0.0)) } else { column.h_full() }
    });
    let right = (state.margin_open && state.view == View::Document).then(|| {
        let column = col()
            .key("margin-column")
            .w(MARGIN_WIDTH.min(width))
            .fill(look.color.panel)
            .border_sides([0.0, 0.0, 0.0, 1.0], look.color.rule)
            .child(margin::view(state, cx));
        if width < MARGIN_FLOATS_BELOW { floating(look, column).pin(None, Some(0.0), Some(0.0), Some(0.0)) } else { column.h_full() }
    });
    let middle = match state.view {
        View::Compare => compare::view(state, cx),
        View::Document if state.layout == Layout::Page && !state.spec.chapters.is_empty() => document::view(state, cx),
        View::Document => columns::view(state, cx),
    };
    row()
        .key("workspace")
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .children(left)
        .child(col().key("middle").role("main").h_full().grow(1.0).min_w(0.0).children(document::orphan(state, cx)).child(middle))
        .children(right)
}

fn floating(look: &Look, column: El) -> El {
    column.paint_order(1).box_shadow(look.shadow.pop[0]).box_shadow(look.shadow.pop[1])
}
