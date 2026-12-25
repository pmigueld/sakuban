mod frame;
mod scenes;
mod search;
mod sheet;
mod shortcuts;
mod switcher;
mod top_bar;
mod welcome;

use rune::{Cx, El, Tx, col};

pub use scenes::SCENES;
pub use search::{Hit, Kind, plain_line, search_spec};
pub use shortcuts::{Combo, Group, Held, Press, SHORTCUTS, Shortcut, on_key, on_key_capture, shortcut, shortcut_groups, shortcut_key, shortcut_keys};

use crate::state::{AppState, Overlay, Phase};
use crate::store;

pub(crate) const FRAME: &str = "frame";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Fit {
    #[default]
    Unasked,
    Asked,
}

#[derive(Default)]
pub struct State {
    fit: Fit,
    finder: switcher::Finder,
}

pub fn follow(state: &mut AppState, _now: f64, tx: &mut Tx) -> bool {
    if state.shell_ui.fit == Fit::Unasked {
        state.shell_ui.fit = Fit::Asked;
        tx.read_layout(FRAME, |state: &mut AppState, rect, tx| {
            if let Some([_, _, width, _]) = rect {
                store::fit_width(state, tx, width);
            }
        });
    }
    false
}

pub fn view(state: &AppState, cx: &mut Cx<AppState>) -> El {
    let look = state.look(cx);
    let frame = col().key(FRAME).w_full().h_full();
    if state.phase == Phase::Welcome {
        return frame.child(welcome::view(state, look));
    }
    let overlay = match state.overlay {
        Some(Overlay::Switcher) => Some(switcher::view(state, look)),
        Some(Overlay::Shortcuts) => Some(sheet::view(state, cx, look)),
        None => None,
    };
    frame.child(top_bar::view(state, cx, look)).child(frame::view(state, cx, look)).children(overlay)
}
