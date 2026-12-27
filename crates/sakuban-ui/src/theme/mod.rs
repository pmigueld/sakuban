pub mod colors;
pub mod fonts;
pub mod look;
pub mod preferences;

use rune::{ColorScheme, Cx, Tx};

pub use colors::{Colors, Ground};
pub use look::Look;
pub use preferences::{Accent, Mode, Palette, PreferenceEvent, Preferences};

use crate::backend::{Backend, HostRequest};
use crate::state::AppState;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct State {
    pub preferences: Preferences,
    chrome: Mode,
}

impl State {
    pub fn read(backend: &dyn Backend) -> Self {
        Self { preferences: Preferences::from_backend(backend), chrome: Mode::default() }
    }

    pub fn look(&self, system_is_dark: bool) -> &'static Look {
        let Preferences { mode, palette, accent } = self.preferences;
        Look::of(palette, mode.is_dark(system_is_dark), accent, Ground::Page)
    }
}

impl AppState {
    pub fn look(&self, cx: &Cx<Self>) -> &'static Look {
        self.theme.look(cx.system_dark())
    }

    pub fn prefer(&mut self, event: PreferenceEvent) {
        let stored = self.theme.preferences.on(event);
        self.backend.host(HostRequest::StorePreference { key: stored.key.into(), value: stored.value.into() });
    }
}

pub(crate) fn follow(state: &mut AppState, _now: f64, tx: &mut Tx) -> bool {
    let mode = state.theme.preferences.mode;
    if state.theme.chrome != mode {
        state.theme.chrome = mode;
        tx.set_color_scheme(match mode {
            Mode::System => ColorScheme::System,
            Mode::Light => ColorScheme::Light,
            Mode::Dark => ColorScheme::Dark,
        });
    }
    false
}
