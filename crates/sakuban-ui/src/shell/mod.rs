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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SideColumns {
    #[default]
    AsKept,
    Fitted,
}

#[derive(Default)]
pub struct State {
    side_columns: SideColumns,
    finder: switcher::Finder,
}

pub fn follow(_state: &mut AppState, _now: f64, _tx: &mut Tx) -> bool {
    false
}

fn fit_side_columns(state: &mut AppState, [_, _, width, _]: [f32; 4]) {
    if state.shell_ui.side_columns == SideColumns::AsKept {
        state.shell_ui.side_columns = SideColumns::Fitted;
        store::fit_width(state, &mut Tx::default(), width);
    }
}

pub fn view(state: &AppState, cx: &mut Cx<AppState>) -> El {
    let look = state.look(cx);
    let mut frame = col().key("frame").w_full().h_full();
    if !state.capabilities.browser_files && !cx.has_native_menubar() {
        frame = frame.on_menu_shortcut(shortcuts::in_place_of_a_menu_bar);
    }
    if state.phase == Phase::Welcome {
        return frame.child(welcome::view(state, look));
    }
    let overlay = match state.overlay {
        Some(Overlay::Switcher) => Some(switcher::view(state, look)),
        Some(Overlay::Shortcuts) => Some(sheet::view(state, cx, look)),
        None => None,
    };
    frame.child(top_bar::view(state, cx, look).on_layout(fit_side_columns)).child(frame::view(state, cx, look)).children(overlay)
}
