use rune::Tx;
use sakuban_core::{MoveDirection, NavDirection, RunScope, column_neighbor};

use super::edit_session::{Destination, EditEvent, Editing};
use super::editing::{edit, settle_editing};
use super::preferences::{CONTENTS_OPEN, LAYOUT, MARGIN_OPEN, keep};
use crate::state::{AppState, Layout, MarginTab, Overlay, View};

const CONTENTS_NEED: f32 = 860.0;
const MARGIN_NEEDS: f32 = 1140.0;

fn leaves_the_editor(state: &AppState, reference: Option<&str>) -> bool {
    match state.editing.as_ref().map(|session| session.what()) {
        None | Some(Editing::Chapter { .. }) => false,
        Some(Editing::FirstCard) => reference.is_some(),
        Some(Editing::Section { reference: edited }) => reference != Some(edited),
    }
}

pub fn select(state: &mut AppState, tx: &mut Tx, reference: Option<&str>, scroll: bool) {
    if leaves_the_editor(state, reference) {
        edit(state, tx, EditEvent::Leave(Destination::Section { reference: reference.map(Into::into), scroll }));
    } else {
        select_now(state, reference, scroll);
    }
}

pub fn go_to_section(state: &mut AppState, tx: &mut Tx, reference: &str, there: impl FnOnce(&mut AppState, &mut Tx) + 'static) {
    let (chosen, seen) = (reference.to_owned(), state.renamed.len());
    let go = move |state: &mut AppState, tx: &mut Tx, may_go: bool| {
        let reference = state.renamed_since(seen, chosen);
        if may_go && state.spec.section(&reference).is_some() {
            select_now(state, Some(&reference), true);
            there(state, tx);
        }
    };
    if leaves_the_editor(state, Some(reference)) { settle_editing(state, tx, go) } else { go(state, tx, true) }
}

pub(crate) fn select_now(state: &mut AppState, reference: Option<&str>, scroll: bool) {
    if state.selected.as_deref() != reference {
        state.open_run = None;
        state.compare_ids.clear();
        state.selected = reference.map(Into::into);
    }
    state.view = View::Document;
    if scroll {
        state.scroll_nonce += 1;
    }
}

pub fn move_selection(state: &mut AppState, tx: &mut Tx, direction: NavDirection) {
    if let Some(next) = state.spec.navigate(state.selected.as_deref(), direction) {
        select(state, tx, Some(&next), true);
    }
}

pub fn move_in_column(state: &mut AppState, tx: &mut Tx, direction: MoveDirection) {
    if let Some(next) = column_neighbor(&state.spec, state.selected.as_deref(), direction) {
        select(state, tx, Some(&next), true);
    }
}

pub fn set_view(state: &mut AppState, tx: &mut Tx, view: View) {
    if view != View::Document && state.editing.is_some() {
        edit(state, tx, EditEvent::Leave(Destination::View(view)));
    } else {
        state.view = view;
    }
}

pub fn set_layout(state: &mut AppState, tx: &mut Tx, layout: Layout) {
    if layout != Layout::Page && state.raw_chapter_key().is_some() {
        edit(state, tx, EditEvent::Leave(Destination::Layout(layout)));
    } else {
        show_layout(state, tx, layout);
    }
}

pub(crate) fn show_layout(state: &mut AppState, tx: &mut Tx, layout: Layout) {
    state.view = View::Document;
    state.layout = layout;
    state.scroll_nonce += 1;
    keep(
        state,
        tx,
        LAYOUT,
        match layout {
            Layout::Page => "page",
            Layout::Columns => "columns",
        },
    );
}

pub fn fit_width(state: &mut AppState, _tx: &mut Tx, width: f32) {
    state.contents_open &= width >= CONTENTS_NEED;
    state.margin_open &= width >= MARGIN_NEEDS;
}

pub fn open_margin(state: &mut AppState, tx: &mut Tx, tab: Option<MarginTab>) {
    state.margin_tab = tab.unwrap_or(state.margin_tab);
    state.view = View::Document;
    state.margin_open = true;
    keep(state, tx, MARGIN_OPEN, "true");
}

pub fn set_margin_tab(state: &mut AppState, _tx: &mut Tx, tab: MarginTab) {
    state.margin_tab = tab;
    state.open_run = None;
}

pub fn toggle_contents(state: &mut AppState, tx: &mut Tx) {
    state.contents_open = !state.contents_open;
    keep(state, tx, CONTENTS_OPEN, state.contents_open.to_string());
}

pub fn toggle_margin(state: &mut AppState, tx: &mut Tx) {
    state.margin_open = !state.margin_open;
    keep(state, tx, MARGIN_OPEN, state.margin_open.to_string());
}

pub fn set_scope(state: &mut AppState, _tx: &mut Tx, scope: RunScope) {
    state.scope = scope;
}

pub fn toggle_context_highlight(state: &mut AppState, _tx: &mut Tx) {
    state.context_highlight = !state.context_highlight;
}

pub fn toggle_compare(state: &mut AppState, _tx: &mut Tx, run_id: &str) {
    match state.compare_ids.iter().position(|id| id == run_id) {
        Some(at) => drop(state.compare_ids.remove(at)),
        None => state.compare_ids.push(run_id.into()),
    }
}

pub fn set_switcher_open(state: &mut AppState, _tx: &mut Tx, open: bool) {
    set_overlay(state, Overlay::Switcher, open);
}

pub fn set_shortcut_sheet_open(state: &mut AppState, _tx: &mut Tx, open: bool) {
    set_overlay(state, Overlay::Shortcuts, open);
}

fn set_overlay(state: &mut AppState, overlay: Overlay, open: bool) {
    if open {
        state.overlay = Some(overlay);
    } else {
        state.overlay.take_if(|shown| *shown == overlay);
    }
}
