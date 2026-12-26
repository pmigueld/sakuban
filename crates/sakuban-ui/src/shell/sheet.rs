use rune::{Cx, El, GridTrack, TextStyle, col, row, text};

use super::shortcuts::{Group, Shortcut, shortcut_groups};
use crate::kit::{Sheet, dialog, key_hint, label};
use crate::state::AppState;
use crate::store;
use crate::theme::Look;

const WIDTH: f32 = 600.0;
const INSIDE: f32 = 43.2;
const GROUP: f32 = 230.0;
const GAP: f32 = 25.6;

pub(super) fn view(state: &AppState, cx: &Cx<AppState>, look: &'static Look) -> El {
    let look = look.on_page();
    let room = WIDTH.min(cx.window_width() - 32.0) - INSIDE;
    let across = if room >= 2.0 * GROUP + GAP { 2 } else { 1 };
    let mut groups = shortcut_groups(state.read_only);
    if !state.capabilities.agents {
        for (_, items) in &mut groups {
            items.retain(|item| item.id != "run")
        }
    }
    let bands = groups.chunks(across).map(|band| {
        let missing = across - band.len();
        row()
            .w_full()
            .items_start()
            .gap(GAP)
            .children(band.iter().map(|(group, rows)| shortcut_group(look, *group, rows)))
            .children((0..missing).map(|_| col().grow(1.0).w(0.0)))
    });
    let note = text("⌘ is Cmd on macOS and Ctrl elsewhere.").font(look.text.small).color(look.color.ink_3).wrap().mt(-8.0).pb(14.4);
    let body = col().w_full().child(note).child(col().w_full().gap(16.0).children(bands));
    let sheet = Sheet { title: "Keyboard shortcuts".into(), description: None, width: WIDTH, body, actions: Vec::new() };
    dialog(look, "shortcut-sheet", sheet, |state, tx| store::set_shortcut_sheet_open(state, tx, false))
}

fn shortcut_group(look: &'static Look, group: Group, rows: &[&'static Shortcut]) -> El {
    let c = &look.color;
    let cells = rows.iter().flat_map(|shortcut| {
        let mut keys = row().center_y().gap(4.0).a11y_hidden();
        for (at, combo) in shortcut.keys().iter().enumerate() {
            if at > 0 {
                keys = keys.child(text("or").font(look.text.tiny).color(c.ink_3));
            }
            keys = keys.child(key_hint(look, &[combo]));
        }
        let what = text(shortcut.label)
            .key(format!("shortcut-{}", shortcut.id))
            .role("listitem")
            .label(format!("{}: {}", shortcut.keys().join(" or "), shortcut.label))
            .font(TextStyle { size: 12.0, line_height: 17.4, ..look.text.ui })
            .color(c.ink_2)
            .wrap()
            .min_w(0.0);
        [keys, what]
    });
    let rows =
        row().role("list").label(group.name()).w_full().grid_columns(&[GridTrack::auto(), GridTrack::fr(1.0)]).items_baseline().gaps(4.8, 9.6).children(cells);
    col().grow(1.0).w(0.0).min_w(0.0).child(label(look, group.name()).a11y_hidden().pb(5.6)).child(rows)
}
