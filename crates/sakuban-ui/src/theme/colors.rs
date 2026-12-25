use rune::Color;

use super::preferences::{Accent, Palette};

macro_rules! colors {
    ($($name:ident),+ $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq)]
        pub struct Colors {
            $(pub $name: Color,)+
        }

        impl Colors {
            pub fn named(&self) -> Vec<(&'static str, Color)> {
                vec![$((stringify!($name), self.$name),)+]
            }
        }
    };
}

colors! {
    desk, desk_ink, page, panel, raised,
    ink, ink_2, ink_3, rule, rule_strong,
    chrome, code_bg,
    ok, warn, bad, info, viz,
    on_accent, accent, accent_ink, accent_wash, focus, selection,
    card, card_near, card_far, card_ink_far, card_border,
    pop, pop_border, well, well_border, track,
    control, control_hover, control_active, control_ink, control_border,
    primary, primary_hover, danger, danger_hover,
    quiet_hover, quiet_active, thumb, scrim,
}

#[derive(Clone, Copy)]
pub(super) struct Set {
    desk: u32,
    desk_ink: u32,
    page: u32,
    panel: u32,
    raised: u32,
    ink: [u32; 3],
    rule: u32,
    rule_strong: u32,
    chrome: u32,
    chrome_ink: [u32; 3],
    chrome_rule: u32,
    chrome_tint: (u32, f32, f32),
    code_bg: u32,
    ok: u32,
    warn: u32,
    bad: u32,
    info: u32,
    viz: u32,
    on_accent: u32,
    accents: [(u32, u32); 4],
    edge: u32,
    thumb: Option<u32>,
    scrim: (u32, f32),
    pub(super) shade: Shade,
}

#[derive(Clone, Copy)]
pub(super) struct Shade {
    pub color: u32,
    pub control: f32,
    pub primary: f32,
    pub thumb: f32,
    pub card: f32,
    pub pop_near: (u32, f32),
    pub pop_far: (f32, f32, f32, f32),
}

const NEUTRAL_LIGHT: Set = Set {
    desk: 0xe6e9ef,
    desk_ink: 0x4b515e,
    page: 0xffffff,
    panel: 0xf8f9fa,
    raised: 0xffffff,
    ink: [0x0f1115, 0x454b58, 0x5c6370],
    rule: 0xe5e7eb,
    rule_strong: 0xcfd3da,
    chrome: 0xfbfbfc,
    chrome_ink: [0x0f1115, 0x454b58, 0x636a77],
    chrome_rule: 0xe5e7eb,
    chrome_tint: (0x0f1115, 0.05, 0.09),
    code_bg: 0xf3f4f6,
    ok: 0x147237,
    warn: 0x945301,
    bad: 0xba2e24,
    info: 0x1c64c4,
    viz: 0x2a78d6,
    on_accent: 0xffffff,
    accents: [(0x2563eb, 0x1d4fc4), (0x0d7f57, 0x0b6e4b), (0x7048e8, 0x5a36c9), (0xa95c08, 0x8f4c05)],
    edge: 0x7a808c,
    thumb: None,
    scrim: (0x0f1115, 0.38),
    shade: Shade { color: 0x0f1115, control: 0.04, primary: 0.1, thumb: 0.16, card: 0.28, pop_near: (0x0f1115, 0.06), pop_far: (14.0, 36.0, -10.0, 0.24) },
};

const NEUTRAL_DARK: Set = Set {
    desk: 0x0a0b0d,
    desk_ink: 0x9297a3,
    page: 0x111215,
    panel: 0x0d0e11,
    raised: 0x1d2026,
    ink: [0xececef, 0xadb1bb, 0x9095a2],
    rule: 0x252830,
    rule_strong: 0x3a3e49,
    chrome: 0x0d0e11,
    chrome_ink: [0xececef, 0xadb1bb, 0x858a97],
    chrome_rule: 0x212329,
    chrome_tint: (0xffffff, 0.06, 0.11),
    code_bg: 0x191b20,
    ok: 0x5fc08a,
    warn: 0xe0a94d,
    bad: 0xef7f73,
    info: 0x74acec,
    viz: 0x3987e5,
    on_accent: 0x0b0d12,
    accents: [(0x6ea5ff, 0x8db8ff), (0x4fd1a1, 0x74dcb6), (0xa78bfa, 0xbda8fc), (0xe6a23c, 0xf0b860)],
    edge: 0x757b88,
    thumb: Some(0x2a2d34),
    scrim: (0x000000, 0.55),
    shade: Shade { color: 0x000000, control: 0.3, primary: 0.4, thumb: 0.5, card: 0.65, pop_near: (0x000000, 0.4), pop_far: (18.0, 44.0, -10.0, 0.75) },
};

const CATPPUCCIN_LIGHT: Set = Set {
    desk: 0xdce0e8,
    desk_ink: 0x54576f,
    page: 0xeff1f5,
    panel: 0xe6e9ef,
    raised: 0xf9fafc,
    ink: [0x4c4f69, 0x595c74, 0x5c5f76],
    rule: 0xccd0da,
    rule_strong: 0xbcc0cc,
    chrome: 0xe6e9ef,
    chrome_ink: [0x4c4f69, 0x585b73, 0x5d6076],
    chrome_rule: 0xccd0da,
    chrome_tint: (0x4c4f69, 0.07, 0.12),
    code_bg: 0xdfe3eb,
    ok: 0x0c6d00,
    warn: 0x8d4e00,
    bad: 0xbe022e,
    info: 0x1159e8,
    viz: 0x1e66f5,
    on_accent: 0xffffff,
    accents: [(0x1e66f5, 0x1058e7), (0x288813, 0x157500), (0x8839ef, 0x8132e8), (0xcd4a03, 0xb53b00)],
    edge: 0x7c7f93,
    thumb: None,
    scrim: (0x4c4f69, 0.4),
    shade: Shade { color: 0x4c4f69, control: 0.06, primary: 0.14, thumb: 0.2, card: 0.32, pop_near: (0x4c4f69, 0.08), pop_far: (14.0, 36.0, -10.0, 0.28) },
};

const CATPPUCCIN_DARK: Set = Set {
    desk: 0x11111b,
    desk_ink: 0x9399b2,
    page: 0x1e1e2e,
    panel: 0x181825,
    raised: 0x313244,
    ink: [0xcdd6f4, 0xbac2de, 0xa6adc8],
    rule: 0x45475a,
    rule_strong: 0x585b70,
    chrome: 0x181825,
    chrome_ink: [0xcdd6f4, 0xbac2de, 0xa6adc8],
    chrome_rule: 0x313244,
    chrome_tint: (0xcdd6f4, 0.07, 0.12),
    code_bg: 0x11111b,
    ok: 0xa6e3a1,
    warn: 0xf9e2af,
    bad: 0xfc94b1,
    info: 0x89b4fa,
    viz: 0x89b4fa,
    on_accent: 0x11111b,
    accents: [(0x89b4fa, 0x89b4fa), (0xa6e3a1, 0xa6e3a1), (0xcba6f7, 0xcba6f7), (0xfab387, 0xfab387)],
    edge: 0x7f849c,
    thumb: Some(0x45475a),
    scrim: (0x11111b, 0.6),
    shade: Shade { color: 0x11111b, control: 0.35, primary: 0.45, thumb: 0.55, card: 0.7, pop_near: (0x11111b, 0.45), pop_far: (18.0, 44.0, -10.0, 0.8) },
};

const SOLARIZED_LIGHT: Set = Set {
    desk: 0xeee8d5,
    desk_ink: 0x4b6168,
    page: 0xfdf6e3,
    panel: 0xf5eedb,
    raised: 0xfffdf5,
    ink: [0x073642, 0x36545e, 0x52686f],
    rule: 0xe6dfc9,
    rule_strong: 0xd3cbb3,
    chrome: 0xf5eedb,
    chrome_ink: [0x073642, 0x36545e, 0x52686f],
    chrome_rule: 0xddd6c0,
    chrome_tint: (0x073642, 0.06, 0.11),
    code_bg: 0xf3ecd8,
    ok: 0x526600,
    warn: 0x7e5700,
    bad: 0xbe0f11,
    info: 0x016fb6,
    viz: 0x1f84cb,
    on_accent: 0xfdf6e3,
    accents: [(0x0d75bc, 0x006ab0), (0x057e75, 0x04746b), (0x6368bb, 0x5a5fb2), (0x926a06, 0x876000)],
    edge: 0x7d8b8b,
    thumb: None,
    scrim: (0x073642, 0.4),
    shade: Shade { color: 0x073642, control: 0.06, primary: 0.14, thumb: 0.2, card: 0.32, pop_near: (0x073642, 0.1), pop_far: (12.0, 32.0, -8.0, 0.25) },
};

const SOLARIZED_DARK: Set = Set {
    desk: 0x001f27,
    desk_ink: 0x859698,
    page: 0x002b36,
    panel: 0x012730,
    raised: 0x073642,
    ink: [0xc9d5d6, 0xabb8b9, 0x99a7a7],
    rule: 0x0c3c49,
    rule_strong: 0x1a5261,
    chrome: 0x00242d,
    chrome_ink: [0xc9d5d6, 0xabb8b9, 0x93a1a1],
    chrome_rule: 0x0a3541,
    chrome_tint: (0x93a1a1, 0.08, 0.15),
    code_bg: 0x00222b,
    ok: 0xa5b92f,
    warn: 0xd5a92f,
    bad: 0xff8f87,
    info: 0x47acf3,
    viz: 0x278cd3,
    on_accent: 0x002b36,
    accents: [(0x2f94db, 0x3ba0e7), (0x2aa198, 0x33aaa1), (0x8287da, 0x8d92e5), (0xb58900, 0xbf9318)],
    edge: 0x687e85,
    thumb: Some(0x114a58),
    scrim: (0x000a0e, 0.6),
    shade: Shade { color: 0x000a0e, control: 0.35, primary: 0.45, thumb: 0.55, card: 0.7, pop_near: (0x000000, 0.4), pop_far: (16.0, 40.0, -8.0, 0.75) },
};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Ground {
    #[default]
    Page,
    Chrome,
}

pub(super) fn set(palette: Palette, dark: bool) -> &'static Set {
    match (palette, dark) {
        (Palette::Neutral, false) => &NEUTRAL_LIGHT,
        (Palette::Neutral, true) => &NEUTRAL_DARK,
        (Palette::Catppuccin, false) => &CATPPUCCIN_LIGHT,
        (Palette::Catppuccin, true) => &CATPPUCCIN_DARK,
        (Palette::Solarized, false) => &SOLARIZED_LIGHT,
        (Palette::Solarized, true) => &SOLARIZED_DARK,
    }
}

pub fn share(color: Color, percent: f32, with: Color) -> Color {
    let part = percent / 100.0;
    let (a, b) = (color.to_oklab(), with.to_oklab());
    let alpha = a[3] * part + b[3] * (1.0 - part);
    if alpha <= f32::EPSILON {
        return Color::TRANSPARENT;
    }
    let lane = |at: usize| (a[at] * a[3] * part + b[at] * b[3] * (1.0 - part)) / alpha;
    Color::from_oklab([lane(0), lane(1), lane(2), alpha])
}

impl Colors {
    pub fn of(palette: Palette, dark: bool, accent: Accent, ground: Ground) -> Self {
        let set = set(palette, dark);
        let rgb = Color::srgb;
        let [ink, ink_2, ink_3] = set.ink.map(rgb);
        let raised = rgb(set.raised);
        let desk = rgb(set.desk);
        let page = rgb(set.page);
        let bad = rgb(set.bad);
        let (accent, accent_ink) = set.accents[accent as usize];
        let (accent, accent_ink) = (rgb(accent), rgb(accent_ink));
        let rule_strong = rgb(set.rule_strong);
        let on_page = Self {
            desk,
            desk_ink: rgb(set.desk_ink),
            page,
            panel: rgb(set.panel),
            raised,
            ink,
            ink_2,
            ink_3,
            rule: rgb(set.rule),
            rule_strong,
            chrome: rgb(set.chrome),
            code_bg: rgb(set.code_bg),
            ok: rgb(set.ok),
            warn: rgb(set.warn),
            bad,
            info: rgb(set.info),
            viz: rgb(set.viz),
            on_accent: rgb(set.on_accent),
            accent,
            accent_ink,
            accent_wash: share(accent, 11.0, page),
            focus: accent,
            selection: accent.alpha(0.28),
            card: raised,
            card_near: share(raised, 56.0, desk),
            card_far: share(raised, 26.0, desk),
            card_ink_far: ink_2,
            card_border: rgb(set.rule),
            pop: raised,
            pop_border: if dark { rule_strong } else { rgb(set.rule) },
            well: if dark { rgb(set.panel) } else { raised },
            well_border: rgb(set.edge),
            track: ink.alpha(0.07),
            control: raised,
            control_hover: share(ink, 4.0, raised),
            control_active: share(ink, 9.0, raised),
            control_ink: ink,
            control_border: rgb(set.edge),
            primary: accent,
            primary_hover: share(accent, 88.0, ink),
            danger: bad,
            danger_hover: share(bad, 88.0, ink),
            quiet_hover: ink.alpha(0.06),
            quiet_active: ink.alpha(0.11),
            thumb: set.thumb.map_or(raised, rgb),
            scrim: rgb(set.scrim.0).alpha(set.scrim.1),
        };
        match ground {
            Ground::Page => on_page,
            Ground::Chrome => {
                let [ink, ink_2, ink_3] = set.chrome_ink.map(rgb);
                let (tint, hover, active) = set.chrome_tint;
                Self {
                    ink,
                    ink_2,
                    ink_3,
                    rule: rgb(set.chrome_rule),
                    rule_strong: rgb(set.chrome_rule),
                    quiet_hover: rgb(tint).alpha(hover),
                    quiet_active: rgb(tint).alpha(active),
                    ..on_page
                }
            }
        }
    }

    pub fn accents(palette: Palette, dark: bool) -> [Color; 4] {
        set(palette, dark).accents.map(|(fill, _)| Color::srgb(fill))
    }
}
