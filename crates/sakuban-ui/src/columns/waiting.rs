use rune::{Cx, El, col, row, text};

use super::card::label;
use crate::document::{EditorPlace, draft_editor};
use crate::state::AppState;
use crate::store::{self, edit_session::Editing};
use crate::theme::Look;

pub fn waits(state: &AppState) -> bool {
    state.editing.as_ref().is_some_and(|session| matches!(session.what(), Editing::FirstCard))
}

fn first_card(state: &AppState, cx: &mut Cx<AppState>, look: &'static Look) -> El {
    let spec_dir = state.info.as_ref().map_or("spec", |info| &info.spec_dir);
    let title = store::section_draft::title_text(&state.draft.title.text);
    let path = if title.is_empty() { "00-….md".to_owned() } else { store::suggest_chapter_path(state, &title) };
    let card = col().key("first-card").role("article").w_full().min_w(0.0).pt(11.2).pr(16.8).pb(12.8).pl(20.0).radius(look.radius.card).fill(look.color.card);
    let card = look.shadow.card_selected.into_iter().fold(card, El::box_shadow).child(draft_editor(state, cx, EditorPlace::Card));
    let label = row()
        .w_full()
        .gap(6.3)
        .pl(3.0)
        .pb(4.0)
        .child(label(look, format!("{spec_dir}/{path}")).key("first-path").min_w(0.0).shrink())
        .child(label(look, "· not saved yet").key("first-state"));
    col().w_full().child(label).child(card)
}

pub fn view(state: &AppState, cx: &mut Cx<AppState>, look: &'static Look) -> El {
    let (window_width, _) = cx.window_size();
    let width = super::canvas::column_width(cx.layout_size("waiting").map_or(window_width, |[width, _]| width));
    let note = || {
        let note = "Nothing is written here yet. Leave reading mode to write the first card.";
        text(note)
            .key("waiting-note")
            .font(rune::TextStyle { line_height: 20.8, ..look.text.ui })
            .color(look.color.desk_ink)
            .wrap()
            .align(rune::Align::Center)
            .min_w(0.0)
            .shrink()
            .max_w(352.0)
            .px(24.0)
    };
    let inside = match (state.read_only, waits(state)) {
        (true, _) => Some(row().w_full().justify_center().child(note())),
        (false, true) => Some(first_card(state, cx, look)),
        (false, false) => None,
    };
    let column = col()
        .key("column-0")
        .w(width)
        .h_full()
        .scroll(rune::ScrollSpec { stick_bottom: false })
        .child(col().w_full().min_h_frac(1.0).justify_center().py(32.0).children(inside));
    col()
        .key("waiting")
        .grow(1.0)
        .min_w(0.0)
        .min_h(0.0)
        .fill(look.color.desk)
        .child(row().h(36.0))
        .child(row().w_full().grow(1.0).min_h(0.0).justify_center().child(column))
}
