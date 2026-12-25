use rune::{Cx, El, col, row};

use crate::kit;
use crate::state::{AppState, DraftField};
use crate::store::{self, Destination, EditEvent};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum EditorPlace {
    Page,
    Card,
}

pub fn draft_editor(state: &AppState, cx: &mut Cx<AppState>, place: EditorPlace) -> El {
    let look = state.look(cx);
    let (title_font, body_font) = match place {
        EditorPlace::Page => (look.text.headings[0], look.text.document),
        EditorPlace::Card => (look.text.card_title, look.text.card),
    };
    let title = kit::text_field(look, DraftField::Title.key(), "Title", &state.draft.title, |state| &mut state.draft.title)
        .font(title_font)
        .bare()
        .placeholder("Section title")
        .on_change(store::draft_changed)
        .el();
    let body = kit::text_area(look, DraftField::Body.key(), "Text", &state.draft.body, |state| &mut state.draft.body)
        .font(body_font)
        .bare()
        .placeholder("What this part should do…")
        .on_change(store::draft_changed)
        .el();
    let bar = row()
        .key("draft-bar")
        .gap(8.0)
        .child(kit::button(look, "draft-save", "Save").primary().small().on_press(|state, tx| store::edit(state, tx, EditEvent::Save)).el())
        .child(
            kit::button(look, "draft-discard", "Discard")
                .quiet()
                .small()
                .on_press(|state, tx| store::edit(state, tx, EditEvent::Leave(Destination::Rest)))
                .el(),
        );
    col().key("draft").w_full().min_w(0.0).gap(8.0).child(title).child(body).child(bar)
}
