use std::cell::OnceCell;

use rune::{El, TextStyle, col, row, text};

use crate::kit::button;
use crate::state::AppState;
use crate::store::legacy::{LegacyDocument, pending_legacy};
use crate::store::{self, plural};
use crate::theme::Look;

fn put_away(state: &mut AppState) {
    state.contents_ui.legacy = OnceCell::from(None);
}

pub(super) fn view(state: &AppState, look: &'static Look) -> Option<El> {
    let LegacyDocument { title, cards } = state.contents_ui.legacy.get_or_init(|| pending_legacy(state.backend.as_ref())).as_ref()?;
    let c = &look.color;
    let held = format!("This browser still holds “{title}” from the earlier card version of Sakuban ({}).", plural(cards.len(), "card"));
    let import = button(look, "import-legacy", "Import as a chapter").small().on_press(|state, tx| {
        store::import_legacy(state, tx, |state, _, imported| {
            if imported {
                put_away(state);
            }
        });
    });
    let later = button(look, "dismiss-legacy", "Not now").small().quiet().on_press(|state, tx| {
        store::dismiss_legacy(state, tx);
        put_away(state);
    });
    let card = col()
        .key("legacy")
        .role("group")
        .label("From the earlier version")
        .w_full()
        .padding(10.0)
        .radius(look.radius.card)
        .border(1.0, c.rule)
        .child(text(held).font(TextStyle { size: 12.0, line_height: 16.8, ..look.text.ui }).color(c.ink_2).wrap())
        .child(row().flex_wrap().gap(6.0).pt(8.0).child(import.el()).child(later.el()));
    Some(col().w_full().padding(8.0).child(card))
}
