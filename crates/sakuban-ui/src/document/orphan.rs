use rune::{Cx, El, ScrollSpec, Tx, col};

use super::editor::{Bar, Ground, LOST, Save, fields, leave_or_save, note, side, subject};
use super::section::rail;
use super::{SHEET, raw};
use crate::state::AppState;
use crate::store::{self, Editing};

const PANEL: &str = "orphan";
const WITHIN: &str = "/orphan/";
const TEXT: &str = "orphan-text";
const NARROW: f32 = 620.0;
const SHARE: f32 = 0.55;
const AROUND_TEXT: f32 = 132.0;
const LEAST_TEXT: f32 = 84.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Home {
    #[default]
    InPlace,
    Lost(&'static str),
    Returning(&'static str),
}

impl Home {
    pub fn is_returning(self) -> bool {
        matches!(self, Self::Returning(_))
    }
}

pub(super) fn follow(state: &mut AppState, now: f64, tx: &mut Tx) -> bool {
    let covered = state.overlay.is_some() || state.any_popup_open();
    let home = match (state.document_ui.home, state.orphaned_draft()) {
        _ if state.editing.is_none() => Home::InPlace,
        (Home::InPlace, Some(_)) if covered => Home::InPlace,
        (_, Some(why)) => Home::Lost(why),
        (Home::Lost(why), None) => Home::Returning(why),
        (was, None) => was,
    };
    let moved = std::mem::replace(&mut state.document_ui.home, home) != home;
    match home {
        Home::Lost(_) if moved => take_the_keys(state, tx),
        Home::Returning(_) => {
            if let Some(reference) = state.editing_ref().filter(|_| moved).map(str::to_owned) {
                store::select(state, tx, Some(&reference), true);
            }
            tx.read_elements(|state: &mut AppState, elements, tx| {
                if elements.iter().any(|element| element.key.as_deref() == Some("draft") && !element.path.contains(WITHIN)) {
                    state.document_ui.home = Home::InPlace;
                    take_the_keys(state, tx);
                }
            });
            tx.wake_at(now);
        }
        _ => {}
    }
    moved && state.editing.is_some()
}

fn take_the_keys(state: &AppState, tx: &mut Tx) {
    if !tx.text_focused() || tx.focus_within("draft") {
        tx.focus(state.draft.last.key(), true);
    }
}

pub fn orphan(state: &AppState, cx: &mut Cx<AppState>) -> Option<El> {
    let why = match state.document_ui.home {
        Home::Lost(why) | Home::Returning(why) => why,
        Home::InPlace => state.orphaned_draft()?,
    };
    let session = state.editing.as_ref()?;
    let look = state.look(cx);
    let c = &look.color;
    let (window_width, window_height) = cx.window_size();
    let narrow = cx.layout_size(PANEL).map_or(window_width, |[width, _]| width) < NARROW;
    let ground = Ground::Apart { narrow };
    let written = match subject(state, session) {
        Some(subject) => col().w_full().children(fields(state, look, ground, session, &subject)),
        None => col().w_full().pt(16.0).child(raw::source(state, look, session)),
    };
    let label = match session.what() {
        Editing::Section { .. } => "Save as a new chapter",
        Editing::FirstCard => "Save as another chapter",
        Editing::Chapter { key, .. } if state.spec.chapter(key).is_some() => "Save as a new chapter",
        Editing::Chapter { .. } => "Save as a chapter again",
    };
    let save = Save { label, act: store::save_as_chapter, by_key: *session.what() == Editing::FirstCard };
    let notes = session.refusal().is_none().then(|| note(look, why).key(LOST)).into_iter().collect();
    let bar = Bar { look, session, ground, save, closable: true, hints: None, notes };
    let most = (window_height * SHARE - AROUND_TEXT).max(LEAST_TEXT);
    let viewport = col().key(TEXT).w_full().shrink().min_h(0.0).scroll(ScrollSpec { stick_bottom: false }).child(written.px(side(narrow)).pb(12.0));
    let text = rune_kit::scroll_bar(&look.kit, "orphan-area", TEXT, viewport).w_full().max_h(most);
    let draft = col()
        .key("draft")
        .w_full()
        .max_w(SHEET)
        .self_center()
        .child(rail(c.accent, None).w(3.0).pin(Some(side(narrow) / 2.2), Some(0.0), None, Some(0.0)))
        .child(text)
        .child(bar.el())
        .on_key(leave_or_save);
    Some(col().key(PANEL).role("region").label("Unsaved text").w_full().fill(c.page).border_sides([0.0, 0.0, 1.0, 0.0], c.rule).child(draft))
}
