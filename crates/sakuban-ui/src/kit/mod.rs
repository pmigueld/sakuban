mod controls;
mod display;
mod fields;
pub mod gallery;
pub mod icons;
mod layout;
mod markdown;
mod overlays;

use std::collections::BTreeMap;
use std::rc::Rc;

use rune::{Cursor, Cx, El, HelpLook, OverlayTarget, Tx, col, el};

pub use controls::*;
pub use display::*;
pub use fields::*;
pub use layout::*;
pub use markdown::*;
pub use overlays::*;

use crate::state::{AppState, ViewFn};

pub(crate) type Act = Rc<dyn Fn(&mut AppState, &mut Tx)>;

pub(crate) const DIALOGS: OverlayTarget = OverlayTarget::new("dialogs");
pub(crate) const POPUPS: OverlayTarget = OverlayTarget::new("popups");

#[derive(Default)]
pub struct State {
    open: Vec<String>,
    folded: BTreeMap<String, bool>,
    question: Option<Question>,
    copied: Option<Copied>,
    highlighted: Option<(u64, usize)>,
    gallery: Option<gallery::Gallery>,
}

impl AppState {
    pub fn popup_open(&self, key: &str) -> bool {
        self.kit_ui.open.iter().any(|open| open == key)
    }

    pub fn any_popup_open(&self) -> bool {
        !self.kit_ui.open.is_empty() || self.kit_ui.question.is_some()
    }

    pub fn open_popup(&mut self, key: &str) {
        if !self.popup_open(key) {
            self.kit_ui.open.push(key.into());
        }
    }

    pub fn close_popup(&mut self, key: &str) {
        if let Some(at) = self.kit_ui.open.iter().position(|open| open == key) {
            self.kit_ui.open.truncate(at);
        }
    }

    pub fn toggle_popup(&mut self, key: &str) {
        if self.popup_open(key) { self.close_popup(key) } else { self.open_popup(key) }
    }

    pub fn is_unfolded(&self, key: &str, by_default: bool) -> bool {
        self.kit_ui.folded.get(key).map_or(by_default, |folded| !folded)
    }

    pub fn set_unfolded(&mut self, key: &str, open: bool) {
        self.kit_ui.folded.insert(key.into(), !open);
    }
}

pub fn root(state: &AppState, cx: &mut Cx<AppState>, view: ViewFn) -> El {
    let look = state.look(cx);
    cx.foreground(look.color.ink);
    cx.focus_ring(2.0, 2.0, look.color.focus);
    cx.press_on_return();
    cx.press_cursor(Cursor::Pointer);
    cx.disabled_cursor(Cursor::NotAllowed);
    cx.focus_into_popovers();
    cx.tab_into_view();
    cx.help_look(
        HelpLook::system(look.dark)
            .fill(look.color.ink)
            .ink(look.color.page)
            .radius(look.radius.control)
            .padding(7.0, 3.0)
            .font(look.text.small)
            .on_focus(true),
    );
    let body = match &state.kit_ui.gallery {
        Some(gallery) => gallery::view(state, look, gallery),
        None => view(state, cx),
    };
    let layer = |key: &str, target| el().key(key).pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).overlay_target(target);
    let question = state.kit_ui.question.as_ref().map(|question| question_dialog(look, question));
    col()
        .key("app")
        .w_full()
        .h_full()
        .font(look.text.ui)
        .color(look.color.ink)
        .fill(look.color.desk)
        .child(body)
        .children(question)
        .child(layer("dialog-layer", DIALOGS))
        .child(layer("popup-layer", POPUPS))
        .child(toasts(look, &state.notices))
}
