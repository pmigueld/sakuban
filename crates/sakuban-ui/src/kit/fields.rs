use std::rc::Rc;

use rune::{El, KeyEvent, TextEdit, TextStyle, Tx, col, text, text_input};
use rune_kit::{ControlSize, Placement, Select, SelectAppearance, SelectOption};

use super::{Act, POPUPS, Size};
use crate::state::AppState;
use crate::theme::Look;

type Lens = Rc<dyn for<'a> Fn(&'a mut AppState) -> &'a mut TextEdit>;
type Keys = Rc<dyn Fn(&mut AppState, &KeyEvent, &mut Tx) -> bool>;

#[must_use]
pub struct TextField<'a> {
    look: &'static Look,
    key: String,
    label: String,
    edit: &'a TextEdit,
    lens: Lens,
    font: TextStyle,
    height: f32,
    rows: Option<(f32, f32)>,
    placeholder: String,
    invalid: bool,
    disabled: bool,
    bare: bool,
    autofocus: bool,
    described_by: Option<String>,
    on_change: Option<Act>,
    on_submit: Option<Act>,
    on_escape: Option<Act>,
    on_key: Option<Keys>,
}

pub fn text_field<'a>(
    look: &'static Look,
    key: impl Into<String>,
    label: impl Into<String>,
    edit: &'a TextEdit,
    lens: impl for<'s> Fn(&'s mut AppState) -> &'s mut TextEdit + 'static,
) -> TextField<'a> {
    TextField {
        look,
        key: key.into(),
        label: label.into(),
        edit,
        lens: Rc::new(lens),
        font: look.text.ui,
        height: 30.0,
        rows: None,
        placeholder: String::new(),
        invalid: false,
        disabled: false,
        bare: false,
        autofocus: false,
        described_by: None,
        on_change: None,
        on_submit: None,
        on_escape: None,
        on_key: None,
    }
}

pub fn text_area<'a>(
    look: &'static Look,
    key: impl Into<String>,
    label: impl Into<String>,
    edit: &'a TextEdit,
    lens: impl for<'s> Fn(&'s mut AppState) -> &'s mut TextEdit + 'static,
) -> TextField<'a> {
    TextField { rows: Some((3.0, f32::INFINITY)), ..text_field(look, key, label, edit, lens) }
}

impl TextField<'_> {
    pub fn small(self) -> Self {
        Self { height: 26.0, ..self }
    }

    pub fn mono(self) -> Self {
        let font = TextStyle { family: self.look.text.code.family, ..self.font };
        Self { font, ..self }
    }

    pub fn font(self, font: TextStyle) -> Self {
        Self { font, ..self }
    }

    pub fn rows(self, least: f32, most: f32) -> Self {
        Self { rows: Some((least, most)), ..self }
    }

    pub fn placeholder(self, placeholder: impl Into<String>) -> Self {
        Self { placeholder: placeholder.into(), ..self }
    }

    pub fn invalid(self, invalid: bool) -> Self {
        Self { invalid, ..self }
    }

    pub fn disabled(self, disabled: bool) -> Self {
        Self { disabled, ..self }
    }

    pub fn bare(self) -> Self {
        Self { bare: true, ..self }
    }

    pub fn autofocus(self) -> Self {
        Self { autofocus: true, ..self }
    }

    pub fn described_by(self, key: impl Into<String>) -> Self {
        Self { described_by: Some(key.into()), ..self }
    }

    pub fn on_change(self, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> Self {
        Self { on_change: Some(Rc::new(act)), ..self }
    }

    pub fn on_submit(self, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> Self {
        Self { on_submit: Some(Rc::new(act)), ..self }
    }

    pub fn on_escape(self, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> Self {
        Self { on_escape: Some(Rc::new(act)), ..self }
    }

    pub fn on_key(self, keys: impl Fn(&mut AppState, &KeyEvent, &mut Tx) -> bool + 'static) -> Self {
        Self { on_key: Some(Rc::new(keys)), ..self }
    }

    pub fn el(self) -> El {
        let look = self.look;
        let c = &look.color;
        let lens = self.lens;
        let mut field = text_input(self.edit, self.font)
            .key(self.key)
            .label(self.label)
            .color(c.ink)
            .caret(c.ink, c.selection)
            .placeholder(self.placeholder, c.ink_3)
            .w_full()
            .shrink()
            .on_edit(move |state: &mut AppState| lens(state));
        let line = self.font.line_px();
        field = match self.rows {
            Some((least, most)) => {
                let field = field.wrap().return_inserts_newline(true).indent_with_tab(false).min_h(line * least + if self.bare { 0.0 } else { 16.0 });
                if most.is_finite() { field.max_h(line * most + 16.0) } else { field }
            }
            None => field.single_line().h(if self.bare { line } else { self.height }),
        };
        field = if self.bare {
            field.no_focus_ring()
        } else {
            let edge = if self.invalid { c.bad } else { c.well_border };
            let field = field.px(9.6).radius(look.radius.control).fill(c.well).border(1.0, edge).focus_border(c.focus).focus_ring(2.0, 0.0, c.focus);
            if self.rows.is_some() { field.py(8.0) } else { field.py(((self.height - line) / 2.0).max(0.0)) }
        };
        if self.invalid {
            field = field.invalid(true);
        }
        if self.disabled {
            field = field.disabled(true).layer_opacity(0.5);
        }
        if self.autofocus {
            field = field.autofocus();
        }
        if let Some(key) = self.described_by {
            field = field.described_by(key);
        }
        if let Some(act) = self.on_change {
            field = field.on_input_change(move |state: &mut AppState, tx: &mut Tx| act(state, tx));
        }
        if let Some(act) = self.on_submit {
            field = field.on_submit(move |state: &mut AppState, tx: &mut Tx| act(state, tx));
        }
        if let Some(act) = self.on_escape {
            field = field.chain_on_input_key(move |state: &mut AppState, event: &KeyEvent, tx: &mut Tx| {
                let escaped = event.key == rune::Key::Escape;
                if escaped {
                    act(state, tx);
                }
                escaped
            });
        }
        if let Some(keys) = self.on_key {
            field = field.on_key_preview(move |state: &mut AppState, event: &KeyEvent, tx: &mut Tx| keys(state, event, tx));
        }
        field
    }
}

pub fn field(look: &'static Look, label: impl Into<String>, control: El, description: Option<&str>, error: Option<&str>) -> El {
    let c = &look.color;
    let label = label.into();
    let [described, wrong] = ["note", "error"].map(|part| format!("{label}-{part}"));
    let note = |key: &str, body: &str, color| text(body).key(key.to_owned()).font(look.text.small).color(color).wrap();
    let control = match (error, description) {
        (Some(_), _) => control.described_by(wrong.clone()),
        (None, Some(_)) => control.described_by(described.clone()),
        (None, None) => control,
    };
    col()
        .w_full()
        .min_w(0.0)
        .gap(4.0)
        .child(text(label).font(TextStyle { size: 12.0, weight: 600.0, ..look.text.control }).color(c.ink_2).a11y_hidden())
        .child(control)
        .children(description.map(|body| note(&described, body, c.ink_3)))
        .children(error.map(|body| note(&wrong, body, c.bad).role("alert")))
}

pub struct Options<'a> {
    pub key: &'a str,
    pub label: &'a str,
    pub options: &'a [(String, String)],
    pub value: &'a str,
    pub size: Size,
    pub disabled: bool,
}

pub fn select(look: &'static Look, state: &AppState, choice: Options, on_change: impl Fn(&mut AppState, &str, &mut Tx) + 'static) -> El {
    let Options { key, label, options, value, size, disabled } = choice;
    let look = look.on_page();
    let on_change = Rc::new(on_change);
    let mut layer = Vec::new();
    let [toggled, closed, chosen] = [(); 3].map(|()| key.to_owned());
    let mut select = Select::options(key, options.iter().map(|(id, name)| SelectOption::new(id.clone(), name.clone())))
        .label(label)
        .appearance(SelectAppearance::Field)
        .control_size(if size == Size::Small { ControlSize::Small } else { ControlSize::Regular })
        .fill()
        .placement(Placement::BottomStart)
        .match_trigger_width()
        .surface_fill(look.color.pop)
        .current(Some(value))
        .open(state.popup_open(key))
        .on_toggle(move |state: &mut AppState| state.toggle_popup(&toggled))
        .on_close(move |state: &mut AppState| state.close_popup(&closed))
        .on_choose(move |state: &mut AppState, value: &str, tx: &mut Tx| {
            state.close_popup(&chosen);
            on_change(state, value, tx);
        });
    if disabled {
        select = select.state(rune_kit::State::Disabled);
    }
    let trigger = select.build(&look.kit, &mut layer);
    layer.into_iter().fold(trigger, |trigger, overlay| trigger.portal(POPUPS, overlay))
}
