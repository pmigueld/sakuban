use rune::{El, TextStyle, col, el, text, text_input};

use super::editor::{Bar, Ground, field, leave_or_save, note};
use super::section::rail;
use crate::state::{AppState, DraftField};
use crate::store::{self, EditSession, Editing};
use crate::theme::Look;

const CHANGED: &str =
    "This file has changed on disk since you opened it, so saving will be refused. Copy what you wrote, discard, and edit again.";

pub(super) fn raw_editor(state: &AppState, look: &'static Look) -> El {
    let Some((session, key, base_hash)) = state.editing.as_ref().and_then(|session| match session.what() {
        Editing::Chapter { key, base_hash } => Some((session, key, base_hash)),
        _ => None,
    }) else {
        return el();
    };
    let c = &look.color;
    let changed = state.spec.chapter(key).is_some_and(|chapter| chapter.hash != *base_hash);
    let quiet = !session.is_saving() && EditSession::refusal(session).is_none();
    let source = text_input(&state.draft.body, TextStyle { size: 13.5, line_height: 22.275, ..look.text.code })
        .key(DraftField::Body.key())
        .label("Chapter source")
        .w_full()
        .wrap()
        .return_inserts_newline(true)
        .indent_with_tab(false)
        .spellcheck(false)
        .no_focus_ring()
        .color(c.ink)
        .caret(c.ink, c.selection)
        .on_edit(|state: &mut AppState| &mut state.draft.body)
        .on_input_change(store::draft_changed)
        .on_input_key(leave_or_save);
    let mut notes = vec![text("The whole file, exactly as it is on disk.").key("draft-aside").color(c.ink_3)];
    notes.extend((changed && quiet).then(|| note(look, CHANGED).role("status").key("draft-changed")));
    let bar = Bar { look, session, ground: Ground::Raw, save: "Save chapter", closable: true, hints: None, notes };
    col()
        .key("draft")
        .w_full()
        .child(rail(c.accent, None).w(3.0))
        .child(col().w_full().px(56.0).pt(4.0).pb(12.0).child(field(source, DraftField::Body, session)))
        .child(bar.el().sticky_bottom(0.0))
        .on_key(leave_or_save)
}
