use rune::{Align, Cx, El, KeyEvent, Side, TextStyle, Tx, col, row, text};
use sakuban_core::text::trim;
use sakuban_core::{Section, SpecWorkspace};

use crate::kit::POPUPS;
use crate::state::{AppState, DraftField};
use crate::store::{self, EditSession, Editing};
use crate::theme::Look;

const MOST: usize = 8;
const WIDTH: f32 = 416.0;
const LIST: &str = "draft-links";
pub(super) const NARROW: f32 = 304.0;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LinkQuery {
    pub start: usize,
    pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Links {
    Offered { picked: usize },
    Dismissed,
}

impl Default for Links {
    fn default() -> Self {
        Self::Offered { picked: 0 }
    }
}

pub fn link_query_at(value: &str, caret: usize) -> Option<LinkQuery> {
    let before = value.get(..caret)?;
    let start = before.rfind("[[")?;
    let text = &before[start + 2..];
    (!text.contains([']', '\n', '|'])).then(|| LinkQuery { start, text: text.into() })
}

pub fn match_sections<'a>(spec: &'a SpecWorkspace, query: &str) -> Vec<&'a Section> {
    let query = trim(query).to_lowercase();
    if query.is_empty() {
        return spec.sections().take(MOST).collect();
    }
    let mut found: Vec<(u8, &Section)> = spec
        .sections()
        .filter_map(|section| {
            let title = section.title.to_lowercase();
            let score = match title.find(&query) {
                Some(0) => 0,
                Some(_) => 1,
                None if section.id.to_lowercase().contains(&query) => 2,
                None => return None,
            };
            Some((score, section))
        })
        .collect();
    found.sort_by_key(|(score, _)| *score);
    found.into_iter().take(MOST).map(|(_, section)| section).collect()
}

struct Offer<'a> {
    query: LinkQuery,
    chapter: &'a str,
    found: Vec<&'a Section>,
    picked: usize,
}

fn offer(state: &AppState) -> Option<Offer<'_>> {
    let Links::Offered { picked } = state.document_ui.links else { return None };
    let session = state.editing.as_ref().filter(|session| !session.is_saving())?;
    let Editing::Section { reference } = EditSession::what(session) else { return None };
    if state.draft.last != DraftField::Body {
        return None;
    }
    let query = link_query_at(&state.draft.body.text, state.draft.body.range().0)?;
    let chapter = &state.spec.section(reference)?.chapter_key;
    let found = match_sections(&state.spec, &query.text);
    (!found.is_empty()).then(|| Offer { picked: picked.min(found.len() - 1), query, chapter, found })
}

fn insert(state: &mut AppState, tx: &mut Tx, at: usize) {
    let Some(offer) = offer(state) else { return };
    let Some(section) = offer.found.get(at) else { return };
    let target = if section.chapter_key == offer.chapter { format!("#{}", section.id) } else { section.reference.clone() };
    let link = format!("[[{target}|{}]]", section.title.replace(['|', ']'], ""));
    let (start, unmarked) = (offer.query.start, (!section.has_marker).then(|| section.reference.clone()));
    let body = &mut state.draft.body;
    let caret = body.range().0;
    body.set_selection(start, caret);
    body.insert(&link);
    state.document_ui.links = Links::default();
    store::draft_changed(state, tx);
    tx.focus(DraftField::Body.key(), true);
    if let Some(reference) = unmarked {
        store::ensure_marker(state, tx, &reference, store::done);
    }
}

pub(super) fn key(state: &mut AppState, event: &KeyEvent, tx: &mut Tx) -> bool {
    let Some(offer) = offer(state) else { return false };
    let (picked, count) = (offer.picked, offer.found.len());
    match event.key {
        rune::Key::Down => state.document_ui.links = Links::Offered { picked: (picked + 1) % count },
        rune::Key::Up => state.document_ui.links = Links::Offered { picked: (picked + count - 1) % count },
        rune::Key::Enter | rune::Key::Tab => insert(state, tx, picked),
        rune::Key::Escape => state.document_ui.links = Links::Dismissed,
        _ => return false,
    }
    true
}

fn option_key(at: usize) -> String {
    format!("draft-link-{at}")
}

pub(super) fn picked_key(state: &AppState) -> Option<String> {
    offer(state).map(|offer| option_key(offer.picked))
}

pub(super) fn list(state: &AppState, cx: &Cx<AppState>, look: &'static Look) -> Option<El> {
    let offer = offer(state)?;
    let [x, _, width, _] = cx.window_layout(DraftField::Body.key())?;
    let [_, y, _, height] = cx.caret(DraftField::Body.key())?;
    let look = look.on_page();
    let c = &look.color;
    let title = TextStyle { weight: 400.0, line_height: 18.75, ..look.text.control };
    let reference = TextStyle { size: 11.0, line_height: 16.5, ..look.text.code_small };
    let narrow = width < NARROW;
    let options = offer.found.iter().enumerate().map(|(at, section)| {
        let picked = at == offer.picked;
        let parts = [
            text(section.title.clone()).font(title).color(c.ink).truncate(),
            text(section.reference.clone()).font(reference).color(c.ink_3).truncate(),
        ];
        let option = if narrow {
            col().children(parts)
        } else {
            let [title, reference] = parts;
            row().center_y().gap(8.8).child(title.grow(1.0).min_w(0.0)).child(reference.shrink())
        };
        option
            .key(option_key(at))
            .role("option")
            .label(format!("{} {}", section.title, section.reference))
            .focus_selected(picked)
            .w_full()
            .px(10.4)
            .py(6.4)
            .radius(look.radius.control)
            .fill(if picked { c.quiet_hover } else { rune::Color::TRANSPARENT })
            .hover_fill(c.quiet_hover)
            .on_press(move |state: &mut AppState, tx: &mut Tx| insert(state, tx, at))
            .focusable(false)
    });
    let list = col()
        .key(LIST)
        .role("listbox")
        .label("Link to a section")
        .w(WIDTH.min(width))
        .px(4.0)
        .py(4.0)
        .radius(look.radius.pop)
        .fill(c.pop)
        .border(1.0, c.pop_border)
        .box_shadow(look.shadow.pop[0])
        .box_shadow(look.shadow.pop[1])
        .preserve_focus_on_press(true)
        .children(options)
        .anchored_rect([x, y, width, height], Side::Bottom, Align::Start, 4.0)
        .anchored_scope(DraftField::Body.key());
    Some(list)
}

pub(super) fn offered_beside(editor: El, state: &AppState, cx: &Cx<AppState>, look: &'static Look) -> El {
    match list(state, cx, look) {
        Some(list) => editor.portal(POPUPS, list),
        None => editor,
    }
}
