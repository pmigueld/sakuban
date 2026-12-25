use std::rc::Rc;

use rune::{Color, Curve, El, Icon, Side, TextStyle, Tx, el, icon, row, text};
use rune_kit::{SegmentedControl, SegmentedLook, SegmentedMetrics};

use super::{Act, icons};
use crate::state::AppState;
use crate::theme::Look;

const SLIDE: Curve = Curve::ease_in_out(0.15);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Variant {
    #[default]
    Plain,
    Primary,
    Quiet,
    Danger,
    DangerFilled,
    Chip,
    ToggleChip,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Size {
    #[default]
    Medium,
    Small,
}

#[must_use]
pub struct Button {
    look: &'static Look,
    key: String,
    label: String,
    leading: Option<El>,
    icon: Option<&'static Icon>,
    trailing: Option<El>,
    icon_only: bool,
    variant: Variant,
    ink: Option<Color>,
    size: Size,
    pressed: Option<bool>,
    lit: bool,
    disabled: bool,
    tip: Option<String>,
    shortcut: Option<String>,
    fill_width: bool,
    act: Option<Act>,
}

pub fn button(look: &'static Look, key: impl Into<String>, label: impl Into<String>) -> Button {
    Button {
        look,
        key: key.into(),
        label: label.into(),
        leading: None,
        icon: None,
        trailing: None,
        icon_only: false,
        variant: Variant::Plain,
        ink: None,
        size: Size::Medium,
        pressed: None,
        lit: false,
        disabled: false,
        tip: None,
        shortcut: None,
        fill_width: false,
        act: None,
    }
}

pub fn icon_button(look: &'static Look, key: impl Into<String>, icon: &'static Icon, label: impl Into<String>) -> Button {
    let label = label.into();
    Button { icon: Some(icon), icon_only: true, variant: Variant::Quiet, tip: Some(label.clone()), ..button(look, key, label) }
}

pub fn toggle_chip(look: &'static Look, key: impl Into<String>, label: impl Into<String>, on: bool) -> Button {
    Button { variant: Variant::ToggleChip, pressed: Some(on), ..button(look, key, label) }
}

impl Button {
    pub fn variant(self, variant: Variant) -> Self {
        Self { variant, ..self }
    }

    pub fn primary(self) -> Self {
        self.variant(Variant::Primary)
    }

    pub fn quiet(self) -> Self {
        self.variant(Variant::Quiet)
    }

    pub fn danger(self) -> Self {
        self.variant(Variant::Danger)
    }

    pub fn chip(self) -> Self {
        self.variant(Variant::Chip)
    }

    pub fn small(self) -> Self {
        Self { size: Size::Small, ..self }
    }

    pub fn ink(self, ink: Color) -> Self {
        Self { ink: Some(ink), ..self }
    }

    pub fn icon(self, icon: &'static Icon) -> Self {
        Self { icon: Some(icon), ..self }
    }

    pub fn leading(self, leading: El) -> Self {
        Self { leading: Some(leading), ..self }
    }

    pub fn trailing(self, trailing: El) -> Self {
        Self { trailing: Some(trailing), ..self }
    }

    pub fn pressed(self, pressed: bool) -> Self {
        Self { pressed: Some(pressed), ..self }
    }

    pub fn lit(self, lit: bool) -> Self {
        Self { lit, ..self }
    }

    pub fn disabled(self, disabled: bool) -> Self {
        Self { disabled, ..self }
    }

    pub fn tip(self, tip: impl Into<String>) -> Self {
        Self { tip: Some(tip.into()), ..self }
    }

    pub fn shortcut(self, shortcut: impl Into<String>) -> Self {
        Self { shortcut: Some(shortcut.into()), ..self }
    }

    pub fn fill_width(self) -> Self {
        Self { fill_width: true, ..self }
    }

    pub fn on_press(self, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> Self {
        Self { act: Some(Rc::new(act)), ..self }
    }

    pub fn el(self) -> El {
        let look = self.look;
        let c = &look.color;
        let on = self.lit || self.pressed == Some(true);
        let small = self.size == Size::Small;
        let Skin { fill, hover, press, ink, ink_hover, border } = skin(look, self.variant, on);
        let [ink, ink_hover] = [ink, ink_hover].map(|ink| self.ink.unwrap_or(ink));
        let chip = matches!(self.variant, Variant::Chip | Variant::ToggleChip);
        let (height, padding, font) = match (self.variant, self.size) {
            (Variant::Chip, _) => (26.0, 8.0, look.text.control_small),
            (Variant::ToggleChip, _) => (24.0, 8.8, TextStyle { size: 12.0, weight: if on { 600.0 } else { 500.0 }, ..look.text.control }),
            (_, Size::Medium) => (30.0, 11.2, look.text.control),
            (_, Size::Small) => (24.0, 8.0, look.text.control_small),
        };
        let glyph = match (self.icon_only, small) {
            (true, false) => 15.0,
            (true, true) => 14.0,
            (false, false) => 14.0,
            (false, true) => 13.0,
        };
        let mut button = row()
            .key(self.key)
            .role("button")
            .label(self.label.clone())
            .focusable(true)
            .press_on_return()
            .center()
            .gap(if chip { 5.6 } else { 6.4 })
            .radius(if chip { look.radius.pill } else { look.radius.control })
            .fill(fill)
            .hover_group();
        button = if self.icon_only {
            let side = if small { 24.0 } else { 28.0 };
            button.size(side, side)
        } else {
            button.h(height).px(padding)
        };
        if self.fill_width {
            button = button.w_full();
        }
        if let Some(border) = border {
            button = button.border(1.0, border);
        }
        button = match self.variant {
            Variant::Plain | Variant::Danger if !on => button.box_shadow(look.shadow.control[0]),
            Variant::Primary | Variant::DangerFilled => button.box_shadow(look.shadow.primary[0]),
            _ => button,
        };
        if let Some(pressed) = self.pressed {
            button = button.checked(pressed);
        }
        if let Some(shortcut) = self.shortcut {
            button = button.shortcut_hint(shortcut);
        }
        if let Some(tip) = self.tip {
            button = button.help(tip).help_side(Side::Bottom);
        }
        button = if self.disabled {
            button.aria_disabled(true).layer_opacity(0.5)
        } else {
            if self.variant == Variant::Danger {
                button = button.hover_border(c.bad);
            }
            button = button.hover_fill(hover).press_fill(press);
            match self.act {
                Some(act) => button.on_press(move |state: &mut AppState, tx: &mut Tx| act(state, tx)),
                None => button,
            }
        };
        let inked = |el: El| if self.disabled || ink == ink_hover { el.color(ink) } else { el.color(ink).group_color(ink_hover) };
        button = button.children(self.leading);
        if let Some(glyph_of) = self.icon {
            button = button.child(inked(icon(glyph_of, glyph).a11y_hidden()));
        }
        if !self.icon_only {
            button = button.child(inked(text(self.label).font(font).truncate().a11y_hidden()));
        }
        button.children(self.trailing)
    }
}

struct Skin {
    fill: Color,
    hover: Color,
    press: Color,
    ink: Color,
    ink_hover: Color,
    border: Option<Color>,
}

fn skin(look: &Look, variant: Variant, on: bool) -> Skin {
    let c = &look.color;
    let clear = Color::TRANSPARENT;
    match variant {
        Variant::Plain | Variant::Danger => {
            let ink = if variant == Variant::Danger { c.bad } else { c.control_ink };
            let fill = if on { c.control_active } else { c.control };
            Skin { fill, hover: if on { fill } else { c.control_hover }, press: c.control_active, ink, ink_hover: ink, border: Some(c.control_border) }
        }
        Variant::Primary => Skin { fill: c.primary, hover: c.primary_hover, press: c.primary_hover, ink: c.on_accent, ink_hover: c.on_accent, border: None },
        Variant::DangerFilled => Skin { fill: c.danger, hover: c.danger_hover, press: c.danger_hover, ink: c.on_accent, ink_hover: c.on_accent, border: None },
        Variant::Quiet => Skin {
            fill: if on { c.quiet_active } else { clear },
            hover: if on { c.quiet_active } else { c.quiet_hover },
            press: c.quiet_active,
            ink: if on { c.ink } else { c.ink_2 },
            ink_hover: c.ink,
            border: None,
        },
        Variant::Chip => Skin { fill: clear, hover: c.quiet_hover, press: c.quiet_active, ink: c.ink_2, ink_hover: c.ink_2, border: Some(c.rule) },
        Variant::ToggleChip if on => {
            Skin { fill: c.accent_wash, hover: c.accent_wash, press: c.accent_wash, ink: c.accent_ink, ink_hover: c.accent_ink, border: Some(c.accent) }
        }
        Variant::ToggleChip => {
            Skin { fill: c.control, hover: c.control_hover, press: c.control_active, ink: c.ink_2, ink_hover: c.ink, border: Some(c.control_border) }
        }
    }
}

#[derive(Clone, Debug)]
pub struct Choice<T> {
    pub value: T,
    pub label: String,
    pub icon: Option<&'static Icon>,
    pub tip: Option<String>,
}

pub fn choice<T>(value: T, label: impl Into<String>) -> Choice<T> {
    Choice { value, label: label.into(), icon: None, tip: None }
}

impl<T> Choice<T> {
    pub fn icon(self, icon: &'static Icon) -> Self {
        Self { icon: Some(icon), ..self }
    }

    pub fn tip(self, tip: impl Into<String>) -> Self {
        Self { tip: Some(tip.into()), ..self }
    }
}

pub fn segmented<T: Clone + PartialEq + 'static>(
    look: &'static Look,
    key: impl Into<String>,
    label: impl Into<String>,
    choices: Vec<Choice<T>>,
    value: Option<&T>,
    size: Size,
    on_change: impl Fn(&mut AppState, T, &mut Tx) + 'static,
) -> El {
    let c = &look.color;
    let key = key.into();
    let small = size == Size::Small;
    let labels: Vec<&str> = choices.iter().map(|choice| choice.label.as_str()).collect();
    let selected = value.and_then(|value| choices.iter().position(|choice| choice.value == *value));
    let mut control = SegmentedControl::new(&labels, selected).key(key.clone()).label(label).fit();
    for (at, choice) in choices.iter().enumerate() {
        control = control.segment_key(at, format!("{key}-{at}"));
        if let Some(icon) = choice.icon {
            control = control.icon(at, icon);
        }
        if let Some(tip) = &choice.tip {
            control = control.help(at, tip.clone());
        }
    }
    let values: Rc<[T]> = choices.into_iter().map(|choice| choice.value).collect();
    let on_change = Rc::new(on_change);
    let mut kit = look.kit.clone();
    kit.ty.ui_medium.size = if small { 11.5 } else { 12.0 };
    kit.ty.ui.size = kit.ty.ui_medium.size;
    kit.metrics.segmented = Some(SegmentedMetrics {
        height: if small { 24.0 } else { 28.0 },
        padding_x: if small { 7.2 } else { 9.6 },
        radius: look.radius.control,
        inset: 2.0,
        ..SegmentedMetrics::kit(&kit)
    });
    kit.metrics.segmented_look = Some(SegmentedLook {
        track_fill: c.track,
        track_border_width: 0.0,
        indicator_fill: c.thumb,
        indicator_border_width: 0.0,
        indicator_elevated: true,
        hover_fill: Color::TRANSPARENT,
        active_ink: c.ink,
        inactive_ink: c.ink_2,
        ..SegmentedLook::kit(&kit)
    });
    control
        .on_pick(move |state: &mut AppState, at, tx| {
            if let Some(value) = values.get(at) {
                on_change(state, value.clone(), tx);
            }
        })
        .build(&kit)
}

pub fn tabs<T: Clone + PartialEq + 'static>(
    look: &'static Look,
    key: impl Into<String>,
    label: impl Into<String>,
    choices: Vec<Choice<T>>,
    value: &T,
    on_change: impl Fn(&mut AppState, T, &mut Tx) + 'static,
) -> El {
    let c = &look.color;
    let key = key.into();
    let on_change = Rc::new(on_change);
    let count = choices.len();
    let mut strip =
        row().key(key.clone()).role("tablist").label(label).focus_group().focus_follows().w_full().gap(2.4).px(12.0).border_sides([0.0, 0.0, 1.0, 0.0], c.rule);
    for (at, Choice { value: choice, label, icon: glyph, tip }) in choices.into_iter().enumerate() {
        let selected = choice == *value;
        let on_change = Rc::clone(&on_change);
        let ink = if selected { c.ink } else { c.ink_3 };
        let mut tab = row()
            .key(format!("{key}-{at}"))
            .role("tab")
            .label(label.clone())
            .a11y_selected(selected)
            .focus_selected(selected)
            .position_in_set(at + 1, count)
            .focusable(true)
            .focus_ring(2.0, -2.0, c.focus)
            .corners([look.radius.control, look.radius.control, 0.0, 0.0])
            .hover_group()
            .center_y()
            .gap(5.0)
            .h(34.0)
            .px(9.6)
            .on_press(move |state: &mut AppState, tx: &mut Tx| on_change(state, choice.clone(), tx))
            .children(glyph.map(|glyph| icon(glyph, 13.0).color(ink).group_color(c.ink).a11y_hidden()))
            .child(text(label).font(look.text.control).color(ink).group_color(c.ink).a11y_hidden());
        if selected {
            tab = tab.child(el().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(2.0).fill(c.accent));
        }
        if let Some(tip) = tip {
            tab = tab.help(tip);
        }
        strip = strip.child(tab);
    }
    strip
}

struct Toggle {
    key: String,
    role: &'static str,
    label: String,
    on: bool,
    disabled: bool,
    part: El,
}

fn toggle(look: &Look, toggle: Toggle, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> El {
    let Toggle { key, role, label, on, disabled, part } = toggle;
    let row = row()
        .key(key)
        .role(role)
        .label(label.clone())
        .checked(on)
        .focusable(true)
        .center_y()
        .gap(7.2)
        .radius(look.radius.sm)
        .child(part.a11y_hidden())
        .child(text(label).font(TextStyle { weight: 400.0, ..look.text.control }).color(look.color.ink).a11y_hidden());
    if disabled { row.aria_disabled(true).layer_opacity(0.5) } else { row.on_press(act) }
}

pub fn switch(
    look: &'static Look,
    key: impl Into<String>,
    label: impl Into<String>,
    on: bool,
    disabled: bool,
    on_change: impl Fn(&mut AppState, bool, &mut Tx) + 'static,
) -> El {
    let c = &look.color;
    let thumb = el().size(14.0, 14.0).radius(look.radius.pill).fill(c.thumb).box_shadow(look.shadow.thumb[0]);
    let track = row()
        .size(30.0, 18.0)
        .center_y()
        .pl(2.0)
        .radius(look.radius.pill)
        .fill(if on { c.primary } else { c.track })
        .border(1.0, if on { c.primary } else { c.well_border })
        .child(thumb.offset(if on { 12.0 } else { 0.0 }, 0.0).offset_motion(SLIDE));
    toggle(look, Toggle { key: key.into(), role: "switch", label: label.into(), on, disabled, part: track }, move |state, tx| on_change(state, !on, tx))
}

pub fn checkbox(
    look: &'static Look,
    key: impl Into<String>,
    label: impl Into<String>,
    checked: bool,
    disabled: bool,
    on_change: impl Fn(&mut AppState, bool, &mut Tx) + 'static,
) -> El {
    let c = &look.color;
    let square = el()
        .size(16.0, 16.0)
        .center()
        .radius(look.radius.sm)
        .fill(if checked { c.primary } else { c.well })
        .border(1.0, if checked { c.primary } else { c.well_border })
        .children(checked.then(|| icon(&icons::CHECK, 12.0).color(c.on_accent)));
    toggle(look, Toggle { key: key.into(), role: "checkbox", label: label.into(), on: checked, disabled, part: square }, move |state, tx| {
        on_change(state, !checked, tx)
    })
}
