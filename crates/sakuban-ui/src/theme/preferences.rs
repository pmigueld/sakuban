use crate::backend::Backend;

pub const MODE_KEY: &str = "sakuban_mode";
pub const PALETTE_KEY: &str = "sakuban_palette";
pub const ACCENT_KEY: &str = "sakuban_active_highlight_style";
pub const READ_ONLY_KEY: &str = "sakuban_read_only";
pub const LEGACY_THEME_KEY: &str = "sakuban_canvas_theme";

macro_rules! choices {
    ($name:ident { $($variant:ident = $id:literal, $label:literal;)+ }) => {
        #[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
        pub enum $name {
            #[default]
            $($variant,)+
        }

        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant,)+];

            pub fn id(self) -> &'static str {
                match self { $(Self::$variant => $id,)+ }
            }

            pub fn name(self) -> &'static str {
                match self { $(Self::$variant => $label,)+ }
            }

            pub fn from_id(id: &str) -> Option<Self> {
                match id { $($id => Some(Self::$variant),)+ _ => None }
            }
        }
    };
}

choices! { Mode { System = "system", "Auto"; Light = "light", "Light"; Dark = "dark", "Dark"; } }
choices! { Palette { Neutral = "neutral", "Neutral"; Catppuccin = "catppuccin", "Catppuccin"; Solarized = "solarized", "Solarized"; } }
choices! { Accent { Blue = "blue", "Blue"; Emerald = "emerald", "Emerald"; Violet = "violet", "Violet"; Amber = "amber", "Amber"; } }

impl Mode {
    pub fn is_dark(self, system_is_dark: bool) -> bool {
        match self {
            Self::System => system_is_dark,
            Self::Light => false,
            Self::Dark => true,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PreferenceEvent {
    SetMode(Mode),
    SetPalette(Palette),
    SetAccent(Accent),
    SetReadOnly(bool),
    ToggleReadOnly,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Stored {
    pub key: &'static str,
    pub value: &'static str,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Preferences {
    pub mode: Mode,
    pub palette: Palette,
    pub accent: Accent,
    pub read_only: bool,
}

fn mode_from_legacy_theme(legacy: Option<&str>) -> Mode {
    match legacy {
        Some("dark" | "solarized-dark") => Mode::Dark,
        Some("paper" | "solarized-light" | "ocean") => Mode::Light,
        _ => Mode::System,
    }
}

fn palette_from_legacy_theme(legacy: Option<&str>) -> Palette {
    match legacy {
        Some("solarized-dark" | "solarized-light") => Palette::Solarized,
        _ => Palette::Neutral,
    }
}

impl Preferences {
    pub fn read(stored: impl Fn(&str) -> Option<String>) -> Self {
        let legacy = stored(LEGACY_THEME_KEY);
        let legacy = legacy.as_deref();
        Self {
            mode: stored(MODE_KEY).and_then(|id| Mode::from_id(&id)).unwrap_or_else(|| mode_from_legacy_theme(legacy)),
            palette: match stored(PALETTE_KEY) {
                Some(id) => Palette::from_id(&id).unwrap_or_default(),
                None => palette_from_legacy_theme(legacy),
            },
            accent: stored(ACCENT_KEY).and_then(|id| Accent::from_id(&id)).unwrap_or_default(),
            read_only: stored(READ_ONLY_KEY).as_deref() == Some("true"),
        }
    }

    pub fn from_backend(backend: &dyn Backend) -> Self {
        Self::read(|key| backend.preference(key))
    }

    pub fn on(&mut self, event: PreferenceEvent) -> Stored {
        match event {
            PreferenceEvent::SetMode(mode) => {
                self.mode = mode;
                Stored { key: MODE_KEY, value: mode.id() }
            }
            PreferenceEvent::SetPalette(palette) => {
                self.palette = palette;
                Stored { key: PALETTE_KEY, value: palette.id() }
            }
            PreferenceEvent::SetAccent(accent) => {
                self.accent = accent;
                Stored { key: ACCENT_KEY, value: accent.id() }
            }
            PreferenceEvent::SetReadOnly(read_only) => {
                self.read_only = read_only;
                Stored { key: READ_ONLY_KEY, value: if read_only { "true" } else { "false" } }
            }
            PreferenceEvent::ToggleReadOnly => self.on(PreferenceEvent::SetReadOnly(!self.read_only)),
        }
    }
}
