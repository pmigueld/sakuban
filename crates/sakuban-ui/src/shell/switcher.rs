use std::cell::RefCell;
use std::rc::Rc;
use std::sync::Arc;

use rune::{El, TextEdit, Tx};
use sakuban_core::SpecWorkspace;

use super::search::{Hit, Kind, search_spec};
use crate::kit::{Found, Palette, found, palette, start_palette};
use crate::state::AppState;
use crate::store;
use crate::theme::Look;

const MOST: usize = 12;

struct Known {
    spec: Arc<SpecWorkspace>,
    query: String,
    hits: Rc<[Hit]>,
}

#[derive(Default)]
pub(super) struct Finder {
    query: TextEdit,
    known: RefCell<Option<Known>>,
}

impl Finder {
    fn hits(&self, spec: &Arc<SpecWorkspace>) -> Rc<[Hit]> {
        let query = self.query.text.as_str();
        let mut known = self.known.borrow_mut();
        match &*known {
            Some(known) if Arc::ptr_eq(&known.spec, spec) && known.query == query => known.hits.clone(),
            _ => {
                let hits: Rc<[Hit]> = search_spec(spec, query, MOST).into();
                *known = Some(Known { spec: spec.clone(), query: query.into(), hits: hits.clone() });
                hits
            }
        }
    }
}

pub(super) fn set_open(state: &mut AppState, tx: &mut Tx, open: bool) {
    if open {
        state.shell_ui.finder = Finder::default();
        start_palette(state);
    }
    store::set_switcher_open(state, tx, open);
}

pub(super) fn view(state: &AppState, look: &'static Look) -> El {
    let finder = &state.shell_ui.finder;
    let results = finder.hits(&state.spec).iter().map(row).collect();
    let palette_of = Palette {
        key: "switcher",
        label: "Find a chapter or section",
        placeholder: "Find a chapter, a section, or some text",
        empty: "Nothing in the specification matches.",
        query: &finder.query,
        results: vec![(String::new(), results)],
    };
    palette(look, state, palette_of, |state| &mut state.shell_ui.finder.query, |state, tx| set_open(state, tx, false))
}

fn focus_selected(state: &AppState, tx: &mut Tx) {
    let selected = state.selected.as_deref();
    let in_the_editor = match state.raw_chapter_key() {
        Some(raw) => selected.and_then(|reference| state.spec.section(reference)).is_some_and(|section| section.chapter_key == raw),
        None => selected.is_some() && state.editing_ref() == selected,
    };
    if in_the_editor { tx.focus_when_shown(state.draft.last.key(), true) } else { super::shortcuts::follow_with_focus(state, tx) }
}

fn row(hit: &Hit) -> Found {
    let reference = hit.reference.clone();
    let kind = match hit.kind {
        Kind::Chapter => "chapter",
        Kind::Section => "section",
        Kind::Text => "text",
    };
    let key = format!("{kind}:{}", reference.replace('%', "%25").replace('/', "%2F"));
    let place = if hit.kind == Kind::Chapter { "Chapter" } else { &hit.chapter };
    let row = found(key, hit.title.clone(), move |state, tx| store::go_to_section(state, tx, &reference, |state, tx| focus_selected(state, tx))).tag(place);
    if hit.kind == Kind::Text { row.beneath(hit.context.clone()) } else { row.beneath_mono(hit.context.clone()) }
}
