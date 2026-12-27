mod actions;
mod editor;
mod links;
mod orphan;
mod raw;
mod reveal;
mod rows;
mod section;

use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use rune::{Cx, El, GrowthSpec, ScrollPos, ScrollSource, ScrollSpec, Shadow, TextStyle, Tx, col, el, row, text};
use rune_kit::ScrollBarStyle;
use sakuban_core::{Chapter, LineageStep};

pub use actions::{SECTION_ACTIONS, section_menu};
pub use editor::{EditorPlace, draft_editor};
pub use links::{LinkQuery, link_query_at, match_sections};
pub use orphan::orphan;
pub use reveal::{Need, Place, READING_LINE, Reveal, RevealEffect, RevealEvent};
pub use rows::{DocumentRow, document_rows, section_key};

use crate::incoming;
use crate::kit::{self, icons};
use crate::state::{AppState, Layout, View};
use crate::store::{self, Editing};
use crate::theme::Look;
use links::Links;
use reveal::{DOCUMENT, tell};
use rows::{Kept, rule_key, viewed_section};
use section::{Draw, Mark, SIDE, prose, section_block};

const ROWS: &str = "document-rows";
const ESTIMATE: f32 = 140.0;
const SHEET: f32 = 864.0;
const VIEWED_LINE: f64 = 96.0;
const MOST_IN_VIEW: usize = 200;

#[derive(Default)]
pub struct State {
    pub mark_builds: std::cell::Cell<usize>,
    rows: Kept,
    drawing: std::cell::RefCell<Option<Rc<Draw>>>,
    links: Links,
    edited: Option<Editing>,
    reveal: Reveal,
    shown: Option<u64>,
    menu: bool,
    home: orphan::Home,
}

pub fn focus_selected(state: &AppState, tx: &mut Tx) {
    if let Some(selected) = &state.selected {
        tx.focus_when_shown(section_key(selected), true);
    }
}

fn is_shown(state: &AppState) -> bool {
    state.view == View::Document && state.layout == Layout::Page
}

pub fn follow(state: &mut AppState, now: f64, tx: &mut Tx) -> bool {
    let edited = state.editing.as_ref().map(|session| session.what());
    let opened = edited != state.document_ui.edited.as_ref();
    if opened {
        state.document_ui.edited = edited.cloned();
        state.document_ui.links = Links::default();
    }
    let moved = orphan::follow(state, now, tx);
    if !is_shown(state) {
        state.document_ui.shown = None;
        state.document_ui.reveal = Reveal::Resting;
        return moved;
    }
    if matches!(state.document_ui.reveal, Reveal::Asked { .. }) {
        tell(state, tx, RevealEvent::Drawn);
    }
    let (menu, was_open) = (state.popup_open(SECTION_ACTIONS), state.document_ui.menu);
    state.document_ui.menu = menu;
    let menu_opened = menu && !was_open;
    if was_open && !menu && state.editing.is_none() && !state.any_popup_open() && tx.focused().is_none_or(|key| key == section::MORE) {
        focus_selected(state, tx);
    }
    let scrolled = state.document_ui.shown.replace(state.scroll_nonce) != Some(state.scroll_nonce) && state.scroll_nonce != 0;
    let selected = || state.selected.as_deref().map(section_key);
    let edited = match &state.document_ui.edited {
        Some(Editing::Section { reference }) => Some(section_key(reference)),
        Some(Editing::Chapter { key, .. }) => Some(rule_key(key)),
        _ => None,
    };
    let rows = state.document_ui.rows.of(state);
    let is_drawn = |key: &String| rows.index(key).is_some();
    let wanted = (scrolled.then(selected).flatten().filter(is_drawn).map(|key| (key, Need::AtReadingLine)))
        .or_else(|| edited.filter(|_| opened || moved).filter(is_drawn).map(|key| (key, Need::InSight)))
        .or_else(|| menu_opened.then(selected).flatten().filter(is_drawn).map(|key| (key, Need::InSight)));
    let Some((key, need)) = wanted else { return moved };
    tell(state, tx, RevealEvent::Ask { key, need });
    tx.wake_at(now);
    true
}

fn marks(state: &AppState) -> HashMap<String, Mark> {
    state.document_ui.mark_builds.set(state.document_ui.mark_builds.get() + 1);
    let mut marks = HashMap::new();
    let Some(selected) = state.selected.as_deref().and_then(|reference| state.spec.section(reference)) else { return marks };
    for step in state.spec.lineage(selected) {
        if let LineageStep::Section(above) = step {
            marks.insert(above.reference.clone(), Mark::Lineage);
        }
    }
    marks.extend(state.spec.descendants(selected).into_iter().map(|below| (below.reference.clone(), Mark::Within)));
    marks.insert(selected.reference.clone(), Mark::Selected);
    marks
}

fn lit(state: &AppState) -> Option<HashSet<String>> {
    let selected = state.selected.as_deref().filter(|_| state.context_highlight)?;
    let context = state.context_of(selected, state.scope)?;
    let openings = context.parts.iter().filter(|p| p.role == sakuban_core::ContextRole::Preamble).map(|p| p.reference.clone());
    Some(context.included_refs.iter().cloned().chain(openings).collect())
}

pub fn view(state: &AppState, cx: &mut Cx<AppState>) -> El {
    let look = state.look(cx);
    let (_, window) = cx.window_size();
    let rows = state.document_ui.rows.of(state);
    let (count, revision) = (rows.rows.len(), rows.revision);
    let drawn = {
        let mut cache = state.document_ui.drawing.borrow_mut();
        let highlight = state.context_highlight.then_some(state.scope);
        if let Some(last) = cache.as_ref()
            && last.revision == revision
            && last.selected == state.selected
            && last.highlight == highlight
            && last.look.id == look.id
        {
            last.clone()
        } else {
            let next = Rc::new(Draw { look, revision, selected: state.selected.clone(), highlight, marks: marks(state), lit: lit(state) });
            *cache = Some(next.clone());
            next
        }
    };
    let named = Rc::clone(&rows);
    let list = col()
        .key(ROWS)
        .w_full()
        .growth(GrowthSpec::default())
        .instant_changes()
        .selection_group(true)
        .virtual_rows(count, ESTIMATE, move |_: &AppState, at| named.keys[at].clone().into(), move |state: &AppState, at| draw(state, &drawn, &rows.rows[at]))
        .virtual_rows_version(revision);
    let sheet = col()
        .key("sheet")
        .w_full()
        .max_w(SHEET)
        .self_center()
        .min_h_frac(1.0)
        .pt(24.0)
        .pb(0.4 * window)
        .fill(look.color.page)
        .box_shadow(Shadow { spread: 1.0, color: look.color.rule, ..Shadow::default() })
        .child(list)
        .children(incoming::new_chapters(state, look, EditorPlace::Page));
    let page = col()
        .key(DOCUMENT)
        .w_full()
        .grow(1.0)
        .min_h(0.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .scroll_margin(80.0)
        .on_scroll_offset_state(scrolled)
        .child(sheet);
    let bar = rune_kit::scroll_bar(&look.kit, DOCUMENT, "document-bar", el());
    let framed = col().key("document-view").w_full().grow(1.0).min_h(0.0).child(ScrollBarStyle::from_kit(&look.kit).fill_viewport(page)).child(bar);
    if state.editing_ref().is_some() { links::offered_beside(framed, state, cx, look) } else { framed }
}

fn scrolled(state: &mut AppState, at: ScrollPos, tx: &mut Tx) {
    tx.live_only();
    if at.source == ScrollSource::Direct {
        state.document_ui.reveal = Reveal::Resting;
    }
    tx.read_anchors(ROWS, MOST_IN_VIEW, |state: &mut AppState, anchors, tx| {
        let rows = state.document_ui.rows.of(state);
        let held = anchors.iter().take_while(|anchor| anchor.viewport_relative_start() <= VIEWED_LINE).last();
        let viewed = held.and_then(|anchor| rows.index(anchor.key())).and_then(|at| viewed_section(&rows.rows, at));
        if state.viewed.as_deref() == viewed {
            tx.live_only();
        } else {
            state.viewed = viewed.map(Into::into);
        }
    });
}

fn draw(state: &AppState, draw: &Draw, row: &DocumentRow) -> El {
    let look = draw.look;
    let chapter = |key: &str| state.spec.chapter(key);
    match row {
        DocumentRow::Rule { chapter: key, first } => chapter(key).map_or_else(el, |chapter| rule(state, look, chapter, *first)),
        DocumentRow::Preamble { chapter: key } => {
            let opening = col().w_full().px(SIDE).pb(8.0).children(chapter(key).map(|chapter| prose(state, draw, key, &chapter.preamble)));
            if draw.lit.as_ref().is_some_and(|lit| !lit.contains(key)) {
                col().w_full().hover_group().child(opening.key(format!("dim-opening:{}", key.replace('%', "%25").replace('/', "%2F"))).group_opacity(0.28, 0.6))
            } else {
                opening
            }
        }
        DocumentRow::Section { reference } => state.spec.section(reference).map_or_else(el, |section| section_block(state, draw, section)),
        DocumentRow::Empty { chapter: key } => {
            let added = key.clone();
            let add = kit::button(look, "add-section", "Add a section").small().icon(&icons::PLUS);
            col().w_full().items_start().px(SIDE).py(8.0).child(add.on_press(move |state, tx| store::add_first_section(state, tx, &added)).el())
        }
        DocumentRow::Raw { .. } => col().w_full().child(raw::raw_editor(state, look)),
    }
}

fn rule(state: &AppState, look: &'static Look, chapter: &Chapter, first: bool) -> El {
    let c = &look.color;
    let raw = state.raw_chapter_key() == Some(&chapter.key);
    let key = chapter.key.clone();
    let toggle = (!state.read_only).then(|| {
        let button = kit::icon_button(look, "raw-text", &icons::FILE_CODE_2, "Edit this chapter as raw text")
            .small()
            .pressed(raw)
            .tip(if raw { "Save and close the raw text" } else { "Edit this chapter as raw text" })
            .on_press(move |state, tx| store::open_raw_chapter(state, tx, (!raw).then_some(key.as_str())));
        row().key("chapter-actions").group_opacity(0.0, 1.0).group_focus_within("chapter-actions").child(button.el())
    });
    let path = TextStyle { size: 11.0, line_height: 16.5, ..look.text.code_small }.tracking(0.33);
    row()
        .w_full()
        .hover_group_pointer()
        .center_y()
        .gap(12.0)
        .px(SIDE)
        .pt(if first { 16.0 } else { 72.0 })
        .pb(20.0)
        .child(text(chapter.path.clone()).key("path").font(path).color(c.ink_3).truncate().shrink().help(chapter.path.clone()))
        .children(incoming::chapter_incoming(state, look, &chapter.path))
        .child(el().grow(1.0).min_w(24.0).h(1.0).fill(c.rule).a11y_hidden())
        .children(toggle)
}
