use rune::{El, col, row, text};

use super::*;
use crate::state::AppState;
use crate::theme::Look;

pub type Scene = (&'static str, fn(&mut AppState));

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Page {
    Buttons,
}

pub const SCENES: &[Scene] = &[("kit-buttons", |state| state.kit_ui.gallery = Some(Page::Buttons))];

pub(super) fn view(state: &AppState, look: &'static Look, page: Page) -> El {
    let content = match page {
        Page::Buttons => buttons(state, look),
    };
    col().w_full().h_full().fill(look.color.page).padding(24.0).gap(20.0).child(content)
}

fn specimen(look: &Look, name: &str, parts: Vec<El>) -> El {
    col().gap(8.0).child(label(look, name)).child(row().gap(10.0).center_y().children(parts))
}

fn buttons(_state: &AppState, look: &'static Look) -> El {
    let press = |_: &mut AppState, _: &mut Tx| {};
    let make = |key: &str, name: &str| button(look, key, name).on_press(press);
    col()
        .gap(20.0)
        .child(text("Buttons").font(look.text.title))
        .child(specimen(
            look,
            "Medium",
            vec![
                make("plain", "Plain").el(),
                make("primary", "Primary").primary().icon(&icons::PLAY).el(),
                make("quiet", "Quiet").quiet().el(),
                make("danger", "Danger").danger().el(),
                make("disabled", "Disabled").disabled(true).el(),
            ],
        ))
        .child(specimen(look, "Small", vec![make("small", "Plain").small().el(), make("small-primary", "Primary").small().primary().el()]))
        .child(specimen(look, "Icons", vec![icon_button(look, "copy", &icons::COPY, "Copy").on_press(press).el()]))
}
