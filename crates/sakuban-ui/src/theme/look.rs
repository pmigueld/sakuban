use std::sync::OnceLock;

use rune::{Color, Family, Shadow, TextStyle};
use rune_kit::{
    ButtonMetrics, BySize, CheckboxColors, DialogMetrics, FieldMetrics, FocusRingMetrics, Glyphs, IconButtonMetrics, Kit, MenuMetrics, PaletteFocus,
    PaletteSeed, PopoverMetrics, PopupRowMetrics, Radius, StateColors,
};

use super::colors::{self, Colors, Ground, share};
use super::fonts;
use super::preferences::{Accent, Palette};
use crate::kit::icons;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Type {
    pub ui: TextStyle,
    pub ui_strong: TextStyle,
    pub control: TextStyle,
    pub control_small: TextStyle,
    pub small: TextStyle,
    pub tiny: TextStyle,
    pub label: TextStyle,
    pub title: TextStyle,
    pub card_title: TextStyle,
    pub card: TextStyle,
    pub document: TextStyle,
    pub headings: [TextStyle; 6],
    pub code: TextStyle,
    pub code_small: TextStyle,
    pub figure: TextStyle,
}

const SERIF: Family = Family::Named(fonts::SERIF);

const TYPE: Type = Type {
    ui: TextStyle::new(13.0, 400.0).lh(19.5),
    ui_strong: TextStyle::new(13.0, 600.0).lh(19.5),
    control: TextStyle::new(12.5, 500.0).lh(16.25),
    control_small: TextStyle::new(11.5, 500.0).lh(15.0),
    small: TextStyle::new(11.5, 400.0).lh(17.0),
    tiny: TextStyle::new(10.0, 400.0).lh(14.0),
    label: TextStyle::new(10.5, 600.0).lh(15.75).tracking(0.735),
    title: TextStyle::new(15.0, 600.0).lh(19.5).tracking(-0.075),
    card_title: TextStyle::new(15.68, 650.0).lh(20.4),
    card: TextStyle::new(13.12, 400.0).lh(20.34),
    document: TextStyle::new(17.0, 400.0).lh(28.56).family(SERIF),
    headings: [
        TextStyle::new(35.2, 600.0).lh(40.5).tracking(-0.42).family(SERIF),
        TextStyle::new(24.0, 600.0).lh(30.0).tracking(-0.144).family(SERIF),
        TextStyle::new(19.2, 600.0).lh(25.0).family(SERIF),
        TextStyle::new(16.8, 600.0).lh(22.7).family(SERIF),
        TextStyle::new(15.2, 600.0).lh(21.3).tracking(0.304),
        TextStyle::new(15.2, 600.0).lh(21.3).tracking(0.304),
    ],
    code: TextStyle::new(11.5, 400.0).lh(18.4).mono(),
    code_small: TextStyle::new(10.5, 400.0).lh(15.75).mono(),
    figure: TextStyle::new(13.0, 400.0).lh(19.5).mono(),
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Space {
    pub hair: f32,
    pub xs: f32,
    pub sm: f32,
    pub md: f32,
    pub lg: f32,
    pub xl: f32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Radii {
    pub xs: f32,
    pub sm: f32,
    pub control: f32,
    pub card: f32,
    pub pop: f32,
    pub pill: f32,
}

const SPACE: Space = Space { hair: 2.0, xs: 4.0, sm: 8.0, md: 12.0, lg: 16.0, xl: 24.0 };

const RADIUS: Radii = Radii { xs: 2.0, sm: 4.0, control: 6.0, card: 8.0, pop: 10.0, pill: 999.0 };

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Shadows {
    pub control: [Shadow; 1],
    pub primary: [Shadow; 1],
    pub thumb: [Shadow; 1],
    pub pop: [Shadow; 2],
    pub card_selected: [Shadow; 3],
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct LookId {
    pub palette: Palette,
    pub dark: bool,
    pub accent: Accent,
    pub ground: Ground,
}

#[derive(Debug)]
pub struct Look {
    pub id: LookId,
    pub dark: bool,
    pub color: Colors,
    pub accents: [Color; 4],
    pub text: Type,
    pub space: Space,
    pub radius: Radii,
    pub shadow: Shadows,
    pub kit: Kit,
}

const COUNT: usize = 3 * 2 * 4 * 2;

static LOOKS: [OnceLock<Look>; COUNT] = [const { OnceLock::new() }; COUNT];

impl Look {
    pub fn of(palette: Palette, dark: bool, accent: Accent, ground: Ground) -> &'static Self {
        let id = LookId { palette, dark, accent, ground };
        LOOKS[id.index()].get_or_init(|| Self::build(id))
    }

    pub fn on_chrome(&self) -> &'static Self {
        self.on(Ground::Chrome)
    }

    pub fn on_page(&self) -> &'static Self {
        self.on(Ground::Page)
    }

    pub fn on(&self, ground: Ground) -> &'static Self {
        Self::of(self.id.palette, self.id.dark, self.id.accent, ground)
    }

    fn build(id: LookId) -> Self {
        let color = Colors::of(id.palette, id.dark, id.accent, id.ground);
        let shadow = Shadows::of(id, &color);
        Self {
            id,
            dark: id.dark,
            accents: Colors::accents(id.palette, id.dark),
            text: TYPE,
            space: SPACE,
            radius: RADIUS,
            kit: kit(id.dark, &color, &shadow),
            shadow,
            color,
        }
    }
}

impl LookId {
    fn index(self) -> usize {
        ((self.palette as usize * 2 + usize::from(self.dark)) * 4 + self.accent as usize) * 2 + self.ground as usize
    }
}

impl Shadows {
    fn of(id: LookId, color: &Colors) -> Self {
        let shade = colors::set(id.palette, id.dark).shade;
        let of = |alpha: f32| Color::srgb(shade.color).alpha(alpha);
        let drop = |y: f32, blur: f32, spread: f32, color: Color| Shadow { y, blur, spread, color, ..Shadow::default() };
        let (near, near_alpha) = shade.pop_near;
        let (y, blur, spread, alpha) = shade.pop_far;
        Self {
            control: [drop(1.0, 1.0, 0.0, of(shade.control))],
            primary: [drop(1.0, 1.0, 0.0, of(shade.primary))],
            thumb: [drop(1.0, 2.0, 0.0, of(shade.thumb))],
            pop: [drop(1.0, 2.0, 0.0, Color::srgb(near).alpha(near_alpha)), drop(y, blur, spread, of(alpha))],
            card_selected: [
                Shadow { x: 3.0, color: color.accent, inset: true, ..Shadow::default() },
                Shadow { spread: 1.0, color: color.accent, inset: true, ..Shadow::default() },
                drop(8.0, 20.0, -12.0, of(shade.card)),
            ],
        }
    }
}

fn kit(dark: bool, c: &Colors, shadow: &Shadows) -> Kit {
    let mut kit = Kit::from_palette_focus(PaletteSeed { bg: c.pop, fg: c.ink, accent: c.accent }, PaletteFocus::Accent);
    kit.dark = dark;
    kit.radius = Radius { xs: RADIUS.xs, sm: RADIUS.sm, md: RADIUS.control, lg: RADIUS.card, xl: RADIUS.pop };

    let state = |ink: Color| StateColors { bg: share(ink, 12.0, c.pop), fg: ink, border: share(ink, 55.0, c.rule), icon: ink };
    let p = &mut kit.c;
    p.page = c.page;
    p.bg_base = c.pop;
    p.bg_deep = c.panel;
    p.bg_button_neutral = c.control;
    p.bg_accent = c.accent;
    p.submit_fg = c.on_accent;
    p.submit_icon = c.on_accent;
    p.text_base = c.ink;
    p.text_muted = c.ink_2;
    p.text_faint = c.ink_3;
    p.text_contrast = c.on_accent;
    p.text_accent = c.accent_ink;
    p.icon_base = c.ink;
    p.icon_muted = c.ink_2;
    p.icon_faint = c.ink_3;
    p.icon_contrast = c.on_accent;
    p.icon_accent = c.accent_ink;
    p.border_muted = c.rule;
    p.border_base = c.pop_border;
    p.border_strong = c.control_border;
    p.border_focus = c.focus;
    p.hover = c.quiet_hover;
    p.pressed = c.quiet_active;
    p.scrim = c.scrim;
    p.success = state(c.ok);
    p.warning = state(c.warn);
    p.danger = state(c.bad);
    p.info = state(c.info);
    p.text_strong = c.ink;
    p.text_weak = c.ink_2;

    kit.popover_escape = true;
    let ty = &mut kit.ty;
    ty.ui = TYPE.control;
    ty.ui_medium = TYPE.control;
    ty.ui_compact = TextStyle { weight: 400.0, ..TYPE.control };
    ty.small = TYPE.small;
    ty.small_medium = TYPE.control_small;
    ty.body = TYPE.ui;
    ty.body_medium = TYPE.ui_strong;
    ty.text_small = TYPE.ui;
    ty.text_small_medium = TYPE.ui_strong;
    ty.text_xsmall = TYPE.small;
    ty.text_xsmall_medium = TYPE.control_small;
    ty.mono = TYPE.code;

    kit.elevation.overlay = shadow.pop.to_vec();
    kit.elevation.floating = shadow.pop.to_vec();
    kit.elevation.md = shadow.pop.to_vec();
    kit.elevation.raised = shadow.control.to_vec();
    kit.elevation.button_neutral = shadow.control.to_vec();
    kit.elevation.button_contrast = shadow.primary.to_vec();
    let edge = Shadow { spread: 1.0, color: c.control_border, inset: true, ..Shadow::default() };
    kit.elevation = kit.elevation.clone().with_input(vec![edge, shadow.control[0]]);
    kit.ring = None;
    kit.glyph = Glyphs {
        check: &icons::CHECK,
        check_small: &icons::CHECK,
        chevron_down: &icons::CHEVRON_DOWN,
        chevron_up: &icons::CHEVRON_UP,
        caret_right: &icons::CHEVRON_RIGHT,
        close: &icons::X,
        copy: &icons::COPY,
        search: &icons::SEARCH,
        ..kit.glyph
    };

    let button = |height, padding_x| ButtonMetrics { height, padding_x, radius: RADIUS.control, icon: 14.0 };
    let square = |size, icon| IconButtonMetrics { size, radius: RADIUS.control, icon };
    let m = &mut kit.metrics;
    m.button = Some(BySize {
        mini: button(20.0, 6.0),
        small: button(24.0, 8.0),
        regular: button(30.0, 11.2),
        large: button(34.0, 12.0),
        extra_large: button(38.0, 14.0),
    });
    m.icon_button = Some(BySize {
        mini: square(20.0, 12.0),
        small: square(24.0, 14.0),
        regular: square(28.0, 15.0),
        large: square(32.0, 16.0),
        extra_large: square(36.0, 18.0),
    });
    m.focus_ring = Some(FocusRingMetrics { width: 2.0, offset: 2.0 });
    m.checkbox = Some(CheckboxColors {
        fill: c.primary,
        border: c.primary,
        mark: c.on_accent,
        unchecked_fill: Some(c.well),
        unchecked_border: Some(c.well_border),
        size: 16.0,
        radius: RADIUS.sm,
        border_width: 1.0,
    });
    m.popup_row = Some(PopupRowMetrics { height: 29.0, radius: RADIUS.control, selected_fill: Some(c.quiet_hover) });
    let field = FieldMetrics { height: 30.0, padding_x: 9.6, radius: RADIUS.control, focus_width: 2.0, focus_offset: 0.0, ..FieldMetrics::kit(&kit) };
    let dialog = DialogMetrics {
        radius: RADIUS.pop,
        title: Some(TYPE.title),
        fill: Some(c.pop),
        border_width: 1.0,
        border_color: Some(c.pop_border),
        ..DialogMetrics::kit(&kit)
    };
    let popover = PopoverMetrics { border_width: 1.0, border_color: Some(c.pop_border), ..PopoverMetrics::kit(&kit) };
    let menu = MenuMetrics {
        padding: 4.0,
        separator_above: 4.0,
        separator_below: 4.0,
        border_width: 1.0,
        border_color: Some(c.pop_border),
        fill: Some(c.pop),
        check_color: Some(c.accent_ink),
        selected_fill: Some(c.quiet_hover),
        ..MenuMetrics::kit(&kit)
    };
    let m = &mut kit.metrics;
    m.field = Some(field);
    m.dialog = Some(dialog);
    m.popover = Some(popover);
    m.menu = Some(menu);
    kit
}
