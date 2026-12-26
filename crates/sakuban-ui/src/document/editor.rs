use rune::{Cx, El, Key, KeyEvent, TextStyle, Tx, col, row, text};
use sakuban_core::text::is_blank;

use super::links::{self, Links};
use super::section::{SIDE, heading_font, heading_ink, heading_space};
use crate::kit;
use crate::state::{AppState, DraftField};
use crate::store::{self, EditEvent, EditSession, Editing};
use crate::theme::Look;

pub(super) const LOST: &str = "draft-lost";
const REFUSED: &str = "draft-note";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum EditorPlace {
    Page,
    Card,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Ground {
    Page,
    Card { narrow: bool },
    Raw,
    Apart { narrow: bool },
}

impl Ground {
    fn is_page(self) -> bool {
        !matches!(self, Self::Card { .. })
    }
}

pub(super) struct Subject<'a> {
    level: Option<u8>,
    links: bool,
    closable: bool,
    title: &'a str,
    body: &'a str,
}

pub(super) fn subject(state: &AppState, session: &EditSession) -> Option<Subject<'static>> {
    match session.what() {
        Editing::Section { reference } => {
            let section = state.spec.section(reference);
            let level = section.map(|section| section.level);
            Some(Subject { level, links: section.is_some(), closable: true, title: "Section title", body: "What this part should do…" })
        }
        Editing::FirstCard => {
            Some(Subject { level: None, links: false, closable: false, title: "Title of your specification…", body: "Start describing what to build…" })
        }
        Editing::Chapter { .. } => None,
    }
}

pub fn draft_editor(state: &AppState, cx: &mut Cx<AppState>, place: EditorPlace) -> El {
    let look = state.look(cx);
    let ground = match place {
        EditorPlace::Page => Ground::Page,
        EditorPlace::Card => Ground::Card { narrow: cx.layout_size("draft").is_some_and(|[width, _]| width < links::NARROW) },
    };
    links::offered_beside(editor(state, look, ground), state, cx, look)
}

pub(super) fn editor(state: &AppState, look: &'static Look, ground: Ground) -> El {
    let session = state.editing.as_ref().filter(|_| !state.document_ui.home.is_returning());
    let shown = session.and_then(|session| Some((session, subject(state, session)?)));
    let Some((session, subject)) = shown else { return col().key("draft") };
    let hints = subject.links.then(|| hint(look, &["[["], "link"));
    let bar = Bar { look, session, ground, save: Save::in_place("Save"), closable: subject.closable, hints, notes: Vec::new() };
    col().key("draft").w_full().min_w(0.0).children(fields(state, look, ground, session, &subject)).child(bar.el()).on_key(leave_or_save)
}

pub(super) fn fields(state: &AppState, look: &'static Look, ground: Ground, session: &EditSession, subject: &Subject<'static>) -> [El; 2] {
    let c = &look.color;
    let level = subject.level.unwrap_or(1);
    let on_page = ground.is_page();
    let (title_font, body_font) = if on_page { (heading_font(look, level), look.text.document) } else { (look.text.card_title, look.text.card) };
    let (above, below) = if on_page { heading_space(level) } else { (0.0, 0.0) };

    let title = kit::text_area(look, DraftField::Title.key(), "Title", &state.draft.title, |state| &mut state.draft.title)
        .font(title_font)
        .rows(1.0, f32::INFINITY)
        .bare()
        .placeholder(subject.title)
        .invalid(session.wants_a_title())
        .on_change(|state, tx| {
            let title = &mut state.draft.title;
            if title.text.contains('\n') {
                title.amend_text(title.text.replace("\r\n", " ").replace('\n', " "));
            }
            store::draft_changed(state, tx);
        })
        .el()
        .mt(above)
        .mb(below)
        .chain_on_input_key(title_key);
    let title = if session.wants_a_title() { title.placeholder(subject.title, c.bad) } else { title.placeholder(subject.title, c.ink_3) };
    let title = if on_page { title.color(heading_ink(look, level)) } else { title };
    let body = kit::text_area(look, DraftField::Body.key(), "Text", &state.draft.body, |state| &mut state.draft.body)
        .font(body_font)
        .rows(2.0, f32::INFINITY)
        .bare()
        .placeholder(subject.body)
        .on_change(|state, tx| {
            state.document_ui.links = Links::default();
            store::draft_changed(state, tx);
        })
        .el()
        .chain_on_input_key(body_key)
        .on_input_selection(|state: &mut AppState, tx: &mut Tx| {
            if !state.draft.body.text.contains("[[") {
                tx.live_only();
            }
        });
    let body = if on_page { body } else { body.mt(4.8) };
    let body = match links::picked_key(state) {
        Some(option) => body.active_descendant(option),
        None => body,
    };

    let label = subject.level.map(|level| {
        text(format!("H{level}")).font(look.text.code_small).color(c.ink_3).help(format!("Heading level {level}. It follows the section's place in the tree."))
    });
    let head = row().w_full().child(field(title, DraftField::Title, state, session)).children(label);
    let head = if on_page { head.items_baseline().gap(12.0) } else { head.items_start().gap(8.0) };
    [head, field(body, DraftField::Body, state, session)]
}

pub(super) fn field(field: El, which: DraftField, state: &AppState, session: &EditSession) -> El {
    let lost = state.orphaned_draft().is_some();
    let field = if lost { field.described_by(if session.refusal().is_some() { REFUSED } else { LOST }) } else { field };
    field.read_only(session.is_saving()).reveal_caret_on_focus(lost).on_focus_change(move |state: &mut AppState, focused, _: &mut Tx| {
        if focused {
            state.draft.last = which;
        }
    })
}

fn go(state: &mut AppState, tx: &mut Tx, field: DraftField) {
    match field {
        DraftField::Title => state.draft.title.set_caret(state.draft.title.text.len()),
        DraftField::Body => state.draft.body.set_caret(0),
    }
    state.draft.last = field;
    tx.focus(field.key(), true);
}

fn title_key(state: &mut AppState, event: &KeyEvent, tx: &mut Tx) -> bool {
    let (range, end) = (state.draft.title.range(), state.draft.title.text.len());
    let onward = match event.key {
        Key::Enter => !event.mods.cmd && !event.mods.ctrl,
        Key::Down => range == (end, end),
        _ => false,
    };
    if onward {
        go(state, tx, DraftField::Body);
        return true;
    }
    leave_or_save(state, event, tx)
}

fn body_key(state: &mut AppState, event: &KeyEvent, tx: &mut Tx) -> bool {
    if links::key(state, event, tx) {
        return true;
    }
    let back = match event.key {
        Key::Up => state.draft.body.range() == (0, 0),
        Key::Backspace => state.draft.body.text.is_empty(),
        _ => false,
    };
    if back {
        go(state, tx, DraftField::Title);
        return true;
    }
    leave_or_save(state, event, tx)
}

pub(super) fn leave_or_save(state: &mut AppState, event: &KeyEvent, tx: &mut Tx) -> bool {
    let mods = event.mods;
    match event.key {
        Key::Enter if mods.cmd || mods.ctrl => store::edit(state, tx, EditEvent::Save),
        Key::Command('s') if !mods.shift && !mods.alt => store::edit(state, tx, EditEvent::Save),
        Key::Escape => {
            if may_leave(state) {
                leave(state, tx, EditEvent::Escape);
            }
        }
        _ => return false,
    }
    true
}

fn may_leave(state: &AppState) -> bool {
    let Some(session) = &state.editing else { return false };
    *session.what() != Editing::FirstCard || session.has_unsaved_text() || state.orphaned_draft().is_some()
}

fn leave(state: &mut AppState, tx: &mut Tx, event: EditEvent) {
    store::edit(state, tx, event);
    if state.editing.as_ref().is_some_and(EditSession::asks_to_discard) {
        tx.focus(state.draft.last.key(), true);
    }
}

pub(super) fn side(narrow: bool) -> f32 {
    if narrow { 24.0 } else { SIDE }
}

fn hint(look: &'static Look, keys: &[&str], what: &str) -> El {
    row().gap(3.6).center_y().child(kit::key_hint(look, keys)).child(text(what.to_owned()).color(look.color.ink_3))
}

pub(super) struct Save {
    pub label: &'static str,
    pub act: fn(&mut AppState, &mut Tx),
    pub by_key: bool,
}

impl Save {
    pub fn in_place(label: &'static str) -> Self {
        Self { label, act: |state, tx| store::edit(state, tx, EditEvent::Save), by_key: true }
    }
}

pub(super) struct Bar<'a> {
    pub look: &'static Look,
    pub session: &'a EditSession,
    pub ground: Ground,
    pub save: Save,
    pub closable: bool,
    pub hints: Option<El>,
    pub notes: Vec<El>,
}

impl Bar<'_> {
    pub fn el(self) -> El {
        let Bar { look, session, ground, save, closable, hints, notes } = self;
        let c = &look.color;
        let small = TextStyle { size: if matches!(ground, Ground::Card { .. }) { 11.5 } else { 12.0 }, ..look.text.small };
        let bar = row().key("draft-bar").w_full().flex_wrap().center_y().gaps(6.4, 8.0).font(small).color(c.ink_3).border_sides([1.0, 0.0, 0.0, 0.0], c.rule);
        let bar = match ground {
            Ground::Page => bar.mt(9.6).pt(8.0).mb(14.4),
            Ground::Card { .. } => bar.mt(9.6).pt(8.0),
            Ground::Raw => bar.pt(8.8).pb(10.4).px(SIDE).fill(c.page),
            Ground::Apart { narrow } => bar.pt(8.8).pb(10.4).px(side(narrow)),
        };
        if session.asks_to_discard() {
            let question = row()
                .w_full()
                .flex_wrap()
                .center_y()
                .gaps(2.0, 4.0)
                .child(text("Discard what you wrote?").font(TextStyle { weight: 600.0, ..small }).color(c.ink))
                .child(kit::key_hint(look, &["Esc"]))
                .child(text("again discards it.").color(c.ink_2));
            return bar
                .role("alert")
                .label("Discard what you wrote? Esc again discards it.")
                .child(question)
                .child(kit::button(look, "draft-discard-now", "Discard").danger().small().on_press(|state, tx| store::edit(state, tx, EditEvent::Discard)).el())
                .child(kit::button(look, "draft-keep", "Keep writing").quiet().small().on_press(|state, tx| store::edit(state, tx, EditEvent::Keep)).el());
        }
        let (saving, by_key) = (session.is_saving(), save.by_key);
        let leavable = closable || session.has_unsaved_text();
        let save = kit::button(look, "draft-save", if saving { "Saving…" } else { save.label }).primary().small().disabled(saving).on_press(save.act);
        let discard = leavable.then(|| {
            kit::button(look, "draft-discard", "Discard").quiet().small().disabled(saving).on_press(|state, tx| leave(state, tx, EditEvent::Discard)).el()
        });
        let keys = row()
            .flex_wrap()
            .gaps(3.2, 9.6)
            .children(by_key.then(|| hint(look, &["⌘", "Enter"], "save")))
            .children(leavable.then(|| hint(look, &["Esc"], "discard")))
            .children(hints);
        let keys = if matches!(ground, Ground::Card { narrow: true } | Ground::Apart { narrow: true }) { keys.w_full() } else { keys.grow(1.0).justify_end() };
        let wrong =
            if session.wants_a_title() { Some("Give it a title first.".to_owned()) } else { session.refusal().map(|reason| format!("Not saved. {reason}")) };
        bar.child(save.el())
            .children(discard)
            .child(keys)
            .children(notes)
            .children(wrong.filter(|wrong| !is_blank(wrong)).map(|wrong| note(look, &wrong).role("alert").key(REFUSED)))
    }
}

pub(super) fn note(look: &Look, what: &str) -> El {
    text(what.to_owned()).wrap().w_full().color(look.color.bad)
}
