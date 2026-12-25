use std::rc::Rc;

use rune::{El, Icon, TextEdit, Tx, col, el, icon, row, text};
use rune_kit::{Dialog, Menu, MenuCheckPlacement, MenuEntry, MenuItem, Placement, Popover};

use super::{Act, DIALOGS, POPUPS, Variant, button, icon_button, icons, text_field};
use crate::state::{AppState, Notice, NoticeKind};
use crate::store;
use crate::theme::Look;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Tick {
    #[default]
    None,
    Check(bool),
    Radio(bool),
}

#[must_use]
#[derive(Clone)]
pub struct Item {
    key: String,
    label: String,
    icon: Option<&'static Icon>,
    shortcut: Option<String>,
    tick: Tick,
    danger: bool,
    disabled: bool,
    children: Vec<Entry>,
    act: Option<Act>,
}

#[derive(Clone)]
pub enum Entry {
    Item(Item),
    Section(String),
    Rule,
}

pub fn item(key: impl Into<String>, label: impl Into<String>, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> Item {
    Item {
        key: key.into(),
        label: label.into(),
        icon: None,
        shortcut: None,
        tick: Tick::None,
        danger: false,
        disabled: false,
        children: Vec::new(),
        act: Some(Rc::new(act)),
    }
}

pub fn submenu(key: impl Into<String>, label: impl Into<String>, children: Vec<Entry>) -> Item {
    Item { act: None, children, ..item(key, label, |_, _| {}) }
}

impl Item {
    pub fn icon(self, icon: &'static Icon) -> Self {
        Self { icon: Some(icon), ..self }
    }

    pub fn shortcut(self, shortcut: impl Into<String>) -> Self {
        Self { shortcut: Some(shortcut.into()), ..self }
    }

    pub fn checked(self, checked: bool) -> Self {
        Self { tick: Tick::Check(checked), ..self }
    }

    pub fn radio(self, chosen: bool) -> Self {
        Self { tick: Tick::Radio(chosen), ..self }
    }

    pub fn danger(self) -> Self {
        Self { danger: true, ..self }
    }

    pub fn disabled(self, disabled: bool) -> Self {
        Self { disabled, ..self }
    }
}

impl From<Item> for Entry {
    fn from(item: Item) -> Self {
        Self::Item(item)
    }
}

pub fn section(label: impl Into<String>) -> Entry {
    Entry::Section(label.into())
}

fn entry(state: &AppState, menu: &str, entry: Entry) -> MenuEntry {
    match entry {
        Entry::Rule => MenuEntry::Separator,
        Entry::Section(label) => MenuEntry::Label(label.to_uppercase()),
        Entry::Item(item) => {
            let key = format!("{menu}/{}", item.key);
            let mut built = MenuItem::new(item.label).key(key.clone()).danger(item.danger).aria_disabled(item.disabled);
            if let Some(icon) = item.icon {
                built = built.icon(icon);
            }
            if let Some(shortcut) = item.shortcut {
                built = built.shortcut(shortcut);
            }
            built = match item.tick {
                Tick::None => built,
                Tick::Check(on) => built.checked(on),
                Tick::Radio(on) => built.radio(on),
            };
            if !item.children.is_empty() {
                let open = state.popup_open(&key);
                let children = item.children.into_iter().map(|child| self::entry(state, &key, child)).collect();
                built = built.submenu(children, open).on_submenu(
                    move |state: &mut AppState, open| {
                        if open { state.open_popup(&key) } else { state.close_popup(&key) }
                    },
                );
            } else if let Some(act) = item.act {
                let menu = menu.to_owned();
                built = built.on_select_tx(move |state: &mut AppState, tx: &mut Tx| {
                    state.close_popup(menu.split('/').next().unwrap_or(&menu));
                    act(state, tx);
                });
            }
            MenuEntry::item(built)
        }
    }
}

pub fn menu(look: &'static Look, state: &AppState, key: &str, trigger: El, align: Align, entries: Vec<Entry>) -> El {
    let look = look.on_page();
    let mut layer = Vec::new();
    let [toggled, closed] = [(); 2].map(|()| key.to_owned());
    let mut menu = Menu::new(key)
        .trigger(trigger)
        .open(state.popup_open(key))
        .placement(align.placement())
        .gutter(4.0)
        .min_width(208.0)
        .check_placement(MenuCheckPlacement::Leading)
        .on_toggle_tx(move |state: &mut AppState, _: &mut Tx| state.toggle_popup(&toggled))
        .on_close_tx(move |state: &mut AppState, _: &mut Tx| state.close_popup(&closed));
    for item in entries {
        menu = match entry(state, key, item) {
            MenuEntry::Item(item) => menu.item(*item),
            MenuEntry::Separator => menu.separator(),
            MenuEntry::Label(label) => menu.group_label(label),
            MenuEntry::Custom(row) => menu.custom(row),
        };
    }
    let mut kit = look.kit.clone();
    kit.ty.small_medium = look.text.label;
    let trigger = menu.build(&kit, &mut layer);
    layer.into_iter().fold(trigger, |trigger, overlay| trigger.portal(POPUPS, overlay))
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Align {
    #[default]
    Start,
    End,
}

impl Align {
    const fn placement(self) -> Placement {
        match self {
            Self::Start => Placement::BottomStart,
            Self::End => Placement::BottomEnd,
        }
    }
}

pub fn popover(look: &'static Look, state: &AppState, key: &str, label: &str, trigger: El, align: Align, content: impl FnOnce(&'static Look) -> El) -> El {
    let look = look.on_page();
    let mut layer = Vec::new();
    let [toggled, closed] = [(); 2].map(|()| key.to_owned());
    let open = state.popup_open(key);
    let mut popover = Popover::new(key)
        .label(label)
        .trigger(trigger.on_press(move |state: &mut AppState, _: &mut Tx| state.toggle_popup(&toggled)))
        .open(open)
        .placement(align.placement())
        .surface_fill(look.color.pop)
        .shadows(look.shadow.pop.to_vec())
        .on_close(move |state: &mut AppState| state.close_popup(&closed));
    if open {
        popover = popover.child(content(look));
    }
    let trigger = popover.build(&look.kit, &mut layer);
    layer.into_iter().fold(trigger, |trigger, overlay| trigger.portal(POPUPS, overlay))
}

pub fn tooltip(target: El, text: impl Into<String>) -> El {
    target.help(text.into())
}

pub struct Sheet {
    pub title: String,
    pub description: Option<String>,
    pub width: f32,
    pub body: El,
    pub actions: Vec<El>,
}

pub fn dialog(look: &'static Look, key: &str, sheet: Sheet, on_close: impl Fn(&mut AppState, &mut Tx) + 'static) -> El {
    let look = look.on_page();
    let mut layer = Vec::new();
    let mut dialog = Dialog::new(key, sheet.title).open(true).fit().width(sheet.width).close_label("Close").on_close_tx(on_close).child(sheet.body);
    if let Some(description) = sheet.description {
        dialog = dialog.description(description);
    }
    if !sheet.actions.is_empty() {
        dialog = dialog.footer(actions(sheet.actions));
    }
    dialog.build(&look.kit, &mut layer);
    layer.into_iter().fold(el().key(format!("{key}-host")), |host, overlay| host.portal(DIALOGS, overlay))
}

fn actions(actions: Vec<El>) -> El {
    row().w_full().justify_end().gap(8.0).px(21.6).pb(20.0).children(actions)
}

pub struct Question {
    title: String,
    body: String,
    confirm: String,
    cancel: String,
    danger: bool,
    then: Act,
}

impl Question {
    pub fn new(title: impl Into<String>, body: impl Into<String>, confirm: impl Into<String>, then: impl Fn(&mut AppState, &mut Tx) + 'static) -> Self {
        Self { title: title.into(), body: body.into(), confirm: confirm.into(), cancel: "Cancel".into(), danger: false, then: Rc::new(then) }
    }

    #[must_use]
    pub fn danger(self) -> Self {
        Self { danger: true, ..self }
    }

    #[must_use]
    pub fn cancel(self, cancel: impl Into<String>) -> Self {
        Self { cancel: cancel.into(), ..self }
    }
}

impl AppState {
    pub fn ask(&mut self, question: Question) {
        self.kit_ui.question = Some(question);
    }
}

pub(super) fn question_dialog(look: &'static Look, question: &Question) -> El {
    let look = look.on_page();
    let mut layer = Vec::new();
    let then = Rc::clone(&question.then);
    let dismiss = |state: &mut AppState, _: &mut Tx| state.kit_ui.question = None;
    let confirm = button(look, "question-confirm", question.confirm.clone())
        .variant(if question.danger { Variant::DangerFilled } else { Variant::Primary })
        .on_press(move |state, tx| {
            state.kit_ui.question = None;
            then(state, tx);
        })
        .el();
    let cancel = button(look, "question-cancel", question.cancel.clone()).on_press(dismiss).el();
    Dialog::alert("question", question.title.clone())
        .description(question.body.clone())
        .open(true)
        .fit()
        .width(420.0)
        .close_button(false)
        .on_close_tx(dismiss)
        .footer(actions(vec![cancel, confirm]))
        .build(&look.kit, &mut layer);
    layer.into_iter().fold(el().key("question-host"), |host, overlay| host.portal(DIALOGS, overlay))
}

pub(super) fn toasts(look: &'static Look, notices: &[Notice]) -> El {
    let look = look.on_page();
    let c = &look.color;
    let mut stack = col().key("toasts").role("region").label("Notifications").w(560.0).max_w_full().gap(8.0);
    for notice in notices {
        let id = notice.id;
        let failed = notice.kind == NoticeKind::Error;
        let mut toast = row()
            .key(format!("toast-{id}"))
            .role(if failed { "alert" } else { "status" })
            .w_full()
            .items_start()
            .gap(10.0)
            .px(12.8)
            .py(10.4)
            .radius(look.radius.card)
            .fill(c.pop)
            .border(1.0, if failed { c.bad.alpha(0.55) } else { c.pop_border })
            .box_shadow(look.shadow.pop[0])
            .box_shadow(look.shadow.pop[1]);
        if failed {
            toast = toast.child(icon(&icons::CIRCLE_ALERT, 15.0).color(c.bad).mt(2.0).a11y_hidden());
        }
        stack = stack.child(toast.child(text(notice.text.clone()).font(look.text.ui).color(c.ink).wrap().grow(1.0).selectable(true)).child(
            icon_button(look, format!("toast-{id}-dismiss"), &icons::X, "Dismiss").small().on_press(move |state, tx| store::dismiss_notice(state, tx, id)).el(),
        ));
    }
    col().key("toast-layer").pin(Some(0.0), None, Some(0.0), Some(20.0)).items_center().px(16.0).child(stack)
}

#[derive(Clone)]
pub struct Found {
    pub key: String,
    pub label: String,
    pub detail: Option<String>,
    pub icon: Option<&'static Icon>,
    pub act: Act,
}

pub fn found(key: impl Into<String>, label: impl Into<String>, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> Found {
    Found { key: key.into(), label: label.into(), detail: None, icon: None, act: Rc::new(act) }
}

pub struct Palette<'a> {
    pub key: &'a str,
    pub label: &'a str,
    pub placeholder: &'a str,
    pub empty: &'a str,
    pub query: &'a TextEdit,
    pub results: Vec<(String, Vec<Found>)>,
}

pub fn palette(
    look: &'static Look,
    state: &AppState,
    palette: Palette,
    lens: impl for<'s> Fn(&'s mut AppState) -> &'s mut TextEdit + 'static,
    on_close: impl Fn(&mut AppState, &mut Tx) + 'static,
) -> El {
    let look = look.on_page();
    let c = &look.color;
    let count = palette.results.iter().map(|(_, found)| found.len()).sum::<usize>();
    let highlighted = state.kit_ui.highlighted.min(count.saturating_sub(1));
    let on_close: Act = Rc::new(on_close);
    let chosen = palette.results.iter().flat_map(|(_, found)| found).nth(highlighted).map(|found| Rc::clone(&found.act));
    let close = Rc::clone(&on_close);
    let field = text_field(look, format!("{}-query", palette.key), palette.label, palette.query, lens)
        .bare()
        .autofocus()
        .placeholder(palette.placeholder)
        .on_change(|state, _| state.kit_ui.highlighted = 0)
        .on_key(move |state, event, tx| match event.key {
            rune::Key::Down => step(state, count, 1),
            rune::Key::Up => step(state, count, count.saturating_sub(1)),
            rune::Key::Enter => {
                if let Some(act) = &chosen {
                    close(state, tx);
                    act(state, tx);
                }
                true
            }
            _ => false,
        })
        .el();
    let search = row()
        .w_full()
        .h(44.0)
        .px(13.6)
        .gap(9.6)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], c.rule)
        .child(icon(&icons::SEARCH, 15.0).color(c.ink_3).a11y_hidden())
        .child(field);
    let mut list = col().key(format!("{}-list", palette.key)).role("listbox").label(palette.label).w_full().padding(6.0);
    let mut at = 0;
    for (section, found) in palette.results {
        if !section.is_empty() && !found.is_empty() {
            list = list.child(super::label(look, section).px(10.4).pt(6.0).pb(3.0));
        }
        for Found { key, label, detail, icon: glyph, act } in found {
            let on = at == highlighted;
            let close = Rc::clone(&on_close);
            list = list.child(
                row()
                    .key(format!("{}-{key}", palette.key))
                    .role("option")
                    .label(label.clone())
                    .a11y_selected(on)
                    .position_in_set(at + 1, count)
                    .w_full()
                    .px(10.4)
                    .py(8.0)
                    .gap(8.0)
                    .center_y()
                    .radius(look.radius.control)
                    .fill(if on { c.quiet_active } else { rune::Color::TRANSPARENT })
                    .hover_fill(c.quiet_hover)
                    .on_press(move |state: &mut AppState, tx: &mut Tx| {
                        close(state, tx);
                        act(state, tx);
                    })
                    .children(glyph.map(|glyph| icon(glyph, 14.0).color(c.ink_3).a11y_hidden()))
                    .child(text(label).font(look.text.ui).color(c.ink).truncate().grow(1.0).a11y_hidden())
                    .children(detail.map(|detail| text(detail).font(look.text.small).color(c.ink_3))),
            );
            at += 1;
        }
    }
    if count == 0 {
        list = list.child(text(palette.empty).font(look.text.ui).color(c.ink_3).px(10.4).py(12.0).role("status"));
    }
    let panel = col()
        .key(palette.key.to_owned())
        .role("dialog")
        .label(palette.label)
        .w(600.0)
        .max_h_frac(0.64)
        .radius(look.radius.pop)
        .fill(c.pop)
        .border(1.0, c.pop_border)
        .box_shadow(look.shadow.pop[0])
        .box_shadow(look.shadow.pop[1])
        .child(search)
        .child(super::scroll_area(look, &format!("{}-results", palette.key), list));
    let shut = Rc::clone(&on_close);
    let layer = col()
        .key(format!("{}-layer", palette.key))
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .items_center()
        .fill(c.scrim)
        .child(el().h_frac(0.14))
        .child(panel.modal_tx(true, move |state: &mut AppState, tx: &mut Tx| shut(state, tx)));
    el().key(format!("{}-host", palette.key)).portal(DIALOGS, layer)
}

fn step(state: &mut AppState, count: usize, by: usize) -> bool {
    if count > 0 {
        state.kit_ui.highlighted = (state.kit_ui.highlighted + by) % count;
    }
    true
}
