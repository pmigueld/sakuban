use std::hash::{DefaultHasher, Hash, Hasher};
use std::rc::Rc;

use rune::{Color, Curve, Easing, El, Icon, Key, KeyEvent, PointerEvent, ScrollSpec, Shadow, TextEdit, TextStyle, Transition, Tx, col, el, icon, row, text};
use rune_kit::{Menu, MenuCheckPlacement, MenuEntry, MenuItem, Placement, Popover};

use super::{Act, DIALOGS, POPUPS, Variant, button, icon_button, icons, text_field};
use crate::state::{AppState, Notice, NoticeKind};
use crate::store;
use crate::theme::Look;
use crate::theme::colors::share;

const FADE: Curve = Curve::tween(0.14, Easing::EASE);
const TOAST: Curve = Curve::tween(0.2, Easing::EASE);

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
    stays: bool,
    swatch: Option<Color>,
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
        stays: false,
        swatch: None,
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

    pub fn stays(self) -> Self {
        Self { stays: true, ..self }
    }

    pub fn swatch(self, swatch: Color) -> Self {
        Self { swatch: Some(swatch), ..self }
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

fn entry(look: &Look, state: &AppState, menu: &str, entry: Entry) -> MenuEntry {
    match entry {
        Entry::Rule => MenuEntry::Separator,
        Entry::Section(label) => MenuEntry::Label(label.to_uppercase()),
        Entry::Item(item) => {
            let key = format!("{menu}/{}", item.key);
            let mut built = MenuItem::new(item.label).key(key.clone()).danger(item.danger).aria_disabled(item.disabled);
            if let Some(icon) = item.icon {
                built = built.icon(icon);
            }
            if let Some(swatch) = item.swatch {
                let edge = Shadow { spread: 1.0, color: look.color.rule_strong, inset: true, ..Shadow::default() };
                built = built.lead(el().size(12.0, 12.0).radius(look.radius.pill).fill(swatch).box_shadow(edge).a11y_hidden());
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
                let children = item.children.into_iter().map(|child| self::entry(look, state, &key, child)).collect();
                built = built.submenu(children, open).on_submenu(
                    move |state: &mut AppState, open| {
                        if open { state.open_popup(&key) } else { state.close_popup(&key) }
                    },
                );
            } else if let Some(act) = item.act {
                let menu = (!item.stays).then(|| menu.split('/').next().unwrap_or(menu).to_owned());
                built = built.close_on_select(!item.stays).on_select_tx(move |state: &mut AppState, tx: &mut Tx| {
                    if let Some(menu) = &menu {
                        state.close_popup(menu);
                    }
                    act(state, tx);
                });
            }
            MenuEntry::item(built)
        }
    }
}

pub fn menu(look: &'static Look, state: &AppState, key: &str, trigger: El, align: Align, entries: Vec<Entry>) -> El {
    menu_returning_to(look, state, key, trigger, align, entries, None)
}
pub fn menu_returning_to(look: &'static Look, state: &AppState, key: &str, trigger: El, align: Align, entries: Vec<Entry>, focus: Option<String>) -> El {
    let look = look.on_page();
    let mut layer = Vec::new();
    let [toggled, closed, opened] = [(); 3].map(|()| key.to_owned());
    let name = trigger.label_ref().unwrap_or_default().to_owned();
    let trigger = trigger.chain_on_key(move |state: &mut AppState, event: &KeyEvent, _: &mut Tx| {
        let opens = event.key == Key::Down && !state.popup_open(&opened);
        if opens {
            state.open_popup(&opened);
        }
        opens
    });
    let mut menu = Menu::new(key)
        .label(name)
        .trigger(trigger)
        .open(state.popup_open(key))
        .placement(align.placement())
        .gutter(4.0)
        .min_width(208.0)
        .check_placement(MenuCheckPlacement::Leading)
        .on_toggle_tx(move |state: &mut AppState, _: &mut Tx| state.toggle_popup(&toggled))
        .on_close_tx(move |state: &mut AppState, _: &mut Tx| state.close_popup(&closed));
    if let Some(key) = focus {
        menu = menu.focus_return(key)
    }
    for item in entries {
        menu = match entry(look, state, key, item) {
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
    let panel = panel(look, key, "dialog", &sheet.title, sheet.description.as_deref(), Some(sheet.body), sheet.actions);
    modal(look, key, panel.w(sheet.width), true, Rc::new(on_close))
}

fn panel(look: &Look, key: &str, role: &'static str, title: &str, description: Option<&str>, body: Option<El>, actions: Vec<El>) -> El {
    let c = &look.color;
    let [named, described] = ["title", "description"].map(|part| format!("{key}-{part}"));
    let heading = text(title).key(named.clone()).role("heading").level(2).font(look.text.title).color(c.ink).wrap();
    let inside = col()
        .w_full()
        .px(21.6)
        .pt(20.0)
        .pb(17.6)
        .child(heading)
        .children(description.map(|body| text(body).key(described.clone()).font(TextStyle { line_height: 19.5, ..look.text.ui }).color(c.ink_2).wrap().pt(6.4)))
        .children(body.map(|body| col().w_full().pt(14.4).child(body)))
        .children((!actions.is_empty()).then(|| row().w_full().flex_wrap().justify_end().gap(8.0).pt(17.6).children(actions)));
    let panel = col().role(role).labelled_by(named).shrink().min_h(0.0).scroll(ScrollSpec { stick_bottom: false }).child(inside);
    if description.is_some() { panel.described_by(described) } else { panel }
}

fn modal(look: &Look, key: &str, panel: El, click_outside: bool, on_close: Act) -> El {
    let c = &look.color;
    let panel = panel
        .key(key.to_owned())
        .max_w_full()
        .radius(look.radius.pop)
        .clip_rounded(look.radius.pop)
        .fill(c.pop)
        .border(1.0, c.pop_border)
        .box_shadow(look.shadow.pop[0])
        .box_shadow(look.shadow.pop[1])
        .transition(Transition::scale(0.96))
        .transition_motion(FADE, FADE)
        .modal_tx(click_outside, move |state: &mut AppState, tx: &mut Tx| on_close(state, tx));
    let layer = col()
        .key(format!("{key}-layer"))
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .items_center()
        .px(16.0)
        .pb(16.0)
        .fill(c.scrim)
        .transition_motion(FADE, FADE)
        .child(el().h_frac(0.14))
        .child(panel);
    el().key(format!("{key}-host")).portal(DIALOGS, layer)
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
    let then = Rc::clone(&question.then);
    let dismiss = |state: &mut AppState, _: &mut Tx| state.kit_ui.question = None;
    let confirm = button(look, "question-confirm", question.confirm.clone())
        .variant(if question.danger { Variant::DangerFilled } else { Variant::Primary })
        .on_press(move |state, tx| {
            state.kit_ui.question = None;
            then(state, tx);
        })
        .el();
    let cancel = button(look, "question-cancel", question.cancel.clone()).on_press(dismiss).el().autofocus();
    let body = (!question.body.is_empty()).then_some(question.body.as_str());
    let panel = panel(look, "question", "alertdialog", &question.title, body, None, vec![cancel, confirm]);
    modal(look, "question", panel.w(420.0), false, Rc::new(dismiss))
}

pub(super) fn toasts(look: &'static Look, notices: &[Notice]) -> El {
    let look = look.on_page();
    let c = &look.color;
    let edge = Shadow { x: 3.0, color: c.bad, inset: true, ..Shadow::default() };
    let toast = |notice: &Notice| {
        let id = notice.id;
        let failed = notice.kind == NoticeKind::Error;
        let toast = row()
            .key(format!("toast-{id}"))
            .w_full()
            .center_y()
            .gap(12.0)
            .px(12.8)
            .py(10.4)
            .radius(look.radius.pop)
            .fill(c.pop)
            .border(1.0, if failed { share(c.bad, 55.0, c.rule) } else { c.pop_border })
            .box_shadow(look.shadow.pop[0])
            .box_shadow(look.shadow.pop[1])
            .transition(Transition::offset(0.0, 8.0))
            .transition_motion(TOAST, TOAST)
            .children(failed.then(|| icon(&icons::CIRCLE_ALERT, 15.0).color(c.bad).a11y_hidden()))
            .child(text(notice.text.clone()).font(look.text.ui).color(c.ink).role(if failed { "alert" } else { "status" }).wrap().grow(1.0).selectable(true))
            .child(
                icon_button(look, format!("toast-{id}-dismiss"), &icons::X, "Dismiss")
                    .small()
                    .on_press(move |state, tx| store::dismiss_notice(state, tx, id))
                    .el(),
            );
        if failed { toast.box_shadow(edge) } else { toast }
    };
    let stack = col().key("toasts").role("region").label("Notifications").w(560.0).max_w_full().gap(8.0).children(notices.iter().map(toast));
    col().key("toast-layer").pin(Some(0.0), None, Some(0.0), Some(20.0)).items_center().px(16.0).children((!notices.is_empty()).then_some(stack))
}

#[derive(Clone)]
pub struct Found {
    pub key: String,
    pub label: String,
    pub detail: Option<String>,
    pub beneath: Option<Beneath>,
    pub tag: Option<String>,
    pub icon: Option<&'static Icon>,
    pub act: Act,
}

#[derive(Clone)]
pub enum Beneath {
    Words(String),
    Code(String),
}

impl Found {
    pub fn beneath(self, words: impl Into<String>) -> Self {
        Self { beneath: Some(Beneath::Words(words.into())), ..self }
    }

    pub fn beneath_mono(self, code: impl Into<String>) -> Self {
        Self { beneath: Some(Beneath::Code(code.into())), ..self }
    }

    pub fn tag(self, tag: impl Into<String>) -> Self {
        Self { tag: Some(tag.into()), ..self }
    }
}

pub fn found(key: impl Into<String>, label: impl Into<String>, act: impl Fn(&mut AppState, &mut Tx) + 'static) -> Found {
    Found { key: key.into(), label: label.into(), detail: None, beneath: None, tag: None, icon: None, act: Rc::new(act) }
}

pub struct Palette<'a> {
    pub key: &'a str,
    pub label: &'a str,
    pub placeholder: &'a str,
    pub empty: &'a str,
    pub query: &'a TextEdit,
    pub results: Vec<(String, Vec<Found>)>,
}

pub fn start_palette(state: &mut AppState) {
    state.kit_ui.highlighted = None;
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
    let Palette { key: name, label, placeholder, empty, query, results } = palette;
    let keys: Rc<[String]> = results.iter().flat_map(|(_, found)| found).map(|found| format!("{name}-{}", found.key)).collect();
    let count = keys.len();
    let listed = listing(&keys);
    let highlighted = state.kit_ui.highlighted.filter(|(list, _)| *list == listed).map_or(0, |(_, at)| at);
    let on_close: Act = Rc::new(on_close);
    let list_key = format!("{name}-list");
    let chosen = results.iter().flat_map(|(_, found)| found).nth(highlighted).map(|found| Rc::clone(&found.act));
    let close = Rc::clone(&on_close);
    let mut field = text_field(look, format!("{name}-query"), placeholder, query, lens)
        .bare()
        .font(TextStyle { size: 14.0, ..look.text.ui })
        .autofocus()
        .placeholder(placeholder)
        .on_key({
            let keys = Rc::clone(&keys);
            move |state, event, tx| match event.key {
                Key::Down => step(state, (listed, highlighted + 1), &keys, tx),
                Key::Up => step(state, (listed, highlighted + count.saturating_sub(1)), &keys, tx),
                Key::Enter => {
                    if let Some(act) = &chosen {
                        close(state, tx);
                        act(state, tx);
                    }
                    true
                }
                _ => false,
            }
        })
        .el()
        .role("combobox")
        .expanded(count > 0)
        .controls(list_key.clone());
    if let Some(key) = keys.get(highlighted) {
        field = field.active_descendant(key.clone());
    }
    let search = row()
        .w_full()
        .h(44.0)
        .px(13.6)
        .gap(9.6)
        .center_y()
        .border_sides([0.0, 0.0, 1.0, 0.0], c.rule)
        .child(icon(&icons::SEARCH, 15.0).color(c.ink_3).a11y_hidden())
        .child(field);
    let mut list = col().key(list_key).role("listbox").label(label).w_full().padding(6.0);
    let mut at = 0;
    for (section, found) in results {
        if !section.is_empty() && !found.is_empty() {
            list = list.child(super::label(look, section).px(10.4).pt(6.0).pb(3.0));
        }
        for found in found {
            list = list.child(option(look, &keys[at], found, (at, count), (listed, at == highlighted), Rc::clone(&on_close)));
            at += 1;
        }
    }
    let results = if count == 0 {
        text(empty).role("status").font(look.text.ui).color(c.ink_3).wrap().align(rune::Align::Center).w_full().px(12.0).py(16.0)
    } else {
        col().key(format!("{name}-results")).w_full().shrink().min_h(0.0).scroll(ScrollSpec { stick_bottom: false }).child(list)
    };
    let panel = col().role("dialog").label(label).w(600.0).shrink().min_h(0.0).max_h_frac(0.56).child(search).child(results);
    modal(look, name, panel, true, on_close)
}

fn option(look: &Look, key: &str, found: Found, (at, count): (usize, usize), (listed, on): (u64, bool), on_close: Act) -> El {
    let c = &look.color;
    let Found { label, detail, beneath, tag, icon: glyph, act, .. } = found;
    let under = beneath.as_ref().map(|beneath| match beneath {
        Beneath::Words(words) | Beneath::Code(words) => words,
    });
    let name = [Some(&label), under, detail.as_ref(), tag.as_ref()].into_iter().flatten().cloned().collect::<Vec<_>>().join(", ");
    let ink = if on { c.ink } else { c.ink_2 };
    let title = text(label).font(if beneath.is_some() { TextStyle { weight: 500.0, ..look.text.ui } } else { look.text.ui }).color(ink).truncate();
    let title = match beneath {
        None => title.grow(1.0),
        Some(beneath) => {
            let (words, font) = match beneath {
                Beneath::Words(words) => (words, look.text.small),
                Beneath::Code(words) => (words, TextStyle { family: look.text.code.family, ..look.text.small }),
            };
            col().grow(1.0).min_w(0.0).child(title).child(text(words).font(font).color(c.ink_3).truncate())
        }
    };
    row()
        .key(key.to_owned())
        .role("option")
        .label(name)
        .a11y_selected(on)
        .position_in_set(at + 1, count)
        .w_full()
        .px(10.4)
        .py(8.0)
        .gap(9.6)
        .center_y()
        .radius(look.radius.control)
        .fill(if on { c.quiet_hover } else { Color::TRANSPARENT })
        .on_pointer_move_local(move |state: &mut AppState, _: PointerEvent, tx: &mut Tx| {
            if on {
                tx.live_only();
            }
            state.kit_ui.highlighted = Some((listed, at));
        })
        .on_press(move |state: &mut AppState, tx: &mut Tx| {
            on_close(state, tx);
            act(state, tx);
        })
        .children(glyph.map(|glyph| icon(glyph, 14.0).color(c.ink_3).a11y_hidden()))
        .child(title.a11y_hidden())
        .children(detail.map(|detail| text(detail).font(look.text.small).color(c.ink_3).a11y_hidden()))
        .children(tag.map(|tag| super::label(look, tag).a11y_hidden()))
}

fn listing(keys: &[String]) -> u64 {
    let mut hasher = DefaultHasher::new();
    keys.hash(&mut hasher);
    hasher.finish()
}

fn step(state: &mut AppState, (listed, to): (u64, usize), keys: &[String], tx: &mut Tx) -> bool {
    if !keys.is_empty() {
        let at = to % keys.len();
        state.kit_ui.highlighted = Some((listed, at));
        tx.scroll_into_view(keys[at].clone());
    }
    true
}
