use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use rune::{El, ScrollSpec, TextStyle, Tx, col, el, icon, row, text};
use rune_kit::{Placement, Popover};
use sakuban_core::{INCOMING_BEYOND, IncomingEntry, ProposalDecision, ProposalFile, ProposalKind, SpecWorkspace, chapter_key_of};

use crate::document::EditorPlace;
use crate::kit::{self, icons};
use crate::runs::path_key;
use crate::runs::review::{Offered, Reviews, Source, proposal_list};
use crate::state::{AppState, Decisions, MarginTab};
use crate::store;
use crate::theme::Look;

const REVIEW_WIDTH: f32 = 560.0;
const REVIEW_HEIGHT: f32 = 440.0;

#[derive(Default)]
pub struct State {
    entries: Option<Arc<Vec<IncomingEntry>>>,
    spec: Option<Arc<SpecWorkspace>>,
    decisions: Arc<Decisions>,
    offered: Vec<Offered>,
    sections: HashMap<String, Vec<usize>>,
    chapters: BTreeMap<String, Vec<usize>>,
    created: Vec<String>,
    now: i64,
    pub reviews: Reviews,
}

impl State {
    pub fn count(&self, reference: &str) -> usize {
        self.sections.get(reference).map_or(0, Vec::len)
    }

    pub fn chapter_count(&self, path: &str) -> usize {
        self.chapters.get(path).map_or(0, Vec::len)
    }

    pub fn created(&self) -> &[String] {
        &self.created
    }

    fn is_of(&self, state: &AppState) -> bool {
        let same_entries = match (&self.entries, &state.incoming) {
            (Some(kept), Some(entries)) => Arc::ptr_eq(kept, entries),
            (None, None) => true,
            _ => false,
        };
        same_entries && self.spec.as_ref().is_some_and(|spec| Arc::ptr_eq(spec, &state.spec)) && Arc::ptr_eq(&self.decisions, &state.incoming_decisions)
    }

    fn place(&mut self, at: usize, entry: &IncomingEntry, offered: &Offered, in_folder: bool) {
        let decided = self.decisions.get(&entry.id);
        let is_open = |key: &str| !decided.is_some_and(|decided| decided.contains_key(key));
        let mut on_chapter = !offered.beyond.is_empty() && is_open(INCOMING_BEYOND);
        let mut beside = Vec::new();
        for proposal in offered.proposals.iter().filter(|proposal| is_open(&proposal.key)) {
            let section = if proposal.kind == ProposalKind::Add { &proposal.before_id } else { &proposal.section_id };
            match section {
                Some(id) if in_folder => beside.push(format!("{}#{id}", chapter_key_of(&proposal.path))),
                _ => on_chapter = true,
            }
        }
        for reference in beside {
            let waiting = self.sections.entry(reference).or_default();
            if waiting.last() != Some(&at) {
                waiting.push(at);
            }
        }
        if on_chapter {
            self.chapters.entry(entry.path.clone()).or_default().push(at);
            if !in_folder && entry.proposed.is_some() && !self.created.contains(&entry.path) {
                self.created.push(entry.path.clone());
            }
        }
    }
}

fn popup(path: &str) -> String {
    format!("queued-{}", path_key(path))
}

pub fn follow(state: &mut AppState, _now: f64, tx: &mut Tx) -> bool {
    state.incoming_ui.now = tx.unix_ms();
    if state.incoming_ui.is_of(state) {
        return false;
    }
    let before = std::mem::take(&mut state.incoming_ui);
    let entries = state.incoming.clone();
    let mut next = State {
        entries: entries.clone(),
        spec: Some(state.spec.clone()),
        decisions: state.incoming_decisions.clone(),
        now: before.now,
        reviews: before.reviews,
        ..State::default()
    };
    for (at, entry) in entries.iter().flat_map(|entries| entries.iter()).enumerate() {
        let file = ProposalFile { path: entry.path.clone(), base: entry.base.clone(), proposed: entry.proposed.clone() };
        let offered = Offered::of(vec![file], &state.files);
        let in_folder = state.files.iter().any(|file| file.path == entry.path);
        next.place(at, entry, &offered, in_folder);
        next.offered.push(offered);
    }
    let known: HashSet<&str> = entries.iter().flat_map(|entries| entries.iter()).map(|entry| entry.id.as_str()).collect();
    next.reviews.retain(|(source, id, _), _| *source == Source::Run || known.contains(id.as_str()));
    for path in before.chapters.keys().filter(|path| !next.chapters.contains_key(*path)) {
        state.close_popup(&popup(path));
    }
    state.incoming_ui = next;
    true
}

fn pill(look: &'static Look, words: String) -> El {
    let warn = look.color.warn;
    row()
        .center_y()
        .gap(4.0)
        .px(6.4)
        .py(1.0)
        .radius(look.radius.pill)
        .hover_fill(look.color.quiet_hover)
        .role("button")
        .focusable(true)
        .press_on_return()
        .child(icon(&icons::INBOX, 11.0).color(warn).a11y_hidden())
        .child(text(words).font(look.text.code_small).color(warn).a11y_hidden())
}

pub fn section_badge(state: &AppState, look: &'static Look, reference: &str, place: EditorPlace) -> Option<El> {
    let count = state.incoming_ui.count(reference);
    let reference = reference.to_owned();
    (count > 0).then(|| {
        let words = format!("{} queued from a program and waiting for review. Show them.", store::plural(count, "change"));
        let name = if place == EditorPlace::Page { "page" } else { "card" };
        pill(look, count.to_string()).key(format!("queued-{name}-{}", path_key(&reference))).label(words.clone()).help(words).on_press(
            move |state: &mut AppState, tx: &mut Tx| {
                store::select(state, tx, Some(&reference), false);
                store::open_margin(state, tx, Some(MarginTab::Runs));
            },
        )
    })
}

fn entry(state: &AppState, look: &'static Look, at: usize, on_chapter: bool) -> Option<El> {
    let entry = state.incoming.as_ref()?.get(at)?;
    let offered = state.incoming_ui.offered.get(at)?;
    let nothing_decided = BTreeMap::new();
    let decisions = state.incoming_decisions.get(&entry.id).unwrap_or(&nothing_decided);
    let c = &look.color;
    let small = look.text.small;
    let from = row()
        .w_full()
        .min_w(0.0)
        .child(text("From ").font(small).color(c.ink_3))
        .child(text(entry.who.clone()).font(TextStyle { weight: 600.0, ..small }).color(c.ink_2).truncate().shrink())
        .child(text(format!(" · {}", store::format_ago(Some(&entry.when), state.incoming_ui.now))).font(small).color(c.ink_3));
    let may = !state.read_only;
    let keeps = on_chapter && may && !offered.beyond.is_empty() && !decisions.contains_key(INCOMING_BEYOND);
    let id = entry.id.clone();
    let keep = keeps.then(|| {
        kit::button(look, "queued-keep", "Keep my chapter as it is")
            .small()
            .tip("Decline the chapter-wide part and keep your text")
            .on_press(move |state, tx| store::decide_incoming(state, tx, &id, INCOMING_BEYOND, Some(ProposalDecision::Declined), store::done))
            .el()
    });
    let list = proposal_list(look, state, (Source::Queued, &entry.id), offered, decisions, may);
    Some(col().key(format!("entry-{}", path_key(&entry.id))).w_full().min_w(0.0).items_start().gap(8.0).child(from).child(list).children(keep))
}

fn entries(state: &AppState, look: &'static Look, waiting: &[usize], on_chapter: bool) -> El {
    let line = || el().w_full().h(1.0).fill(look.color.rule).a11y_hidden();
    let shown = waiting.iter().filter_map(|at| entry(state, look, *at, on_chapter)).enumerate();
    col().w_full().min_w(0.0).gap(12.0).children(shown.flat_map(|(at, entry)| (at > 0).then(line).into_iter().chain([entry])))
}

pub fn incoming_section(state: &AppState, look: &'static Look, reference: &str) -> Option<El> {
    let waiting = state.incoming_ui.sections.get(reference)?;
    let label = kit::label(look, "Queued from outside Sakuban");
    Some(col().key("queued-section").w_full().min_w(0.0).gap(10.0).child(label).child(entries(state, look, waiting, false)))
}

pub fn chapter_incoming(state: &AppState, look: &'static Look, path: &str) -> Option<El> {
    let waiting = state.incoming_ui.chapters.get(path)?;
    let label = format!("{} queued from a program", store::plural(waiting.len(), "chapter-wide change"));
    let trigger = pill(look, format!("{} chapter-wide", waiting.len())).key(format!("{}-open", popup(path))).label(label.clone());
    Some(review_popover(state, look, &popup(path), &label, trigger, |look| entries(state, look, waiting, true).padding(4.0)))
}

fn review_popover(state: &AppState, look: &'static Look, key: &str, label: &str, trigger: El, list: impl FnOnce(&'static Look) -> El) -> El {
    let look = look.on_page();
    let [toggled, closed] = [(); 2].map(|()| key.to_owned());
    let open = state.popup_open(key);
    let mut popover = Popover::new(key)
        .label(label)
        .trigger(trigger.on_press(move |state: &mut AppState, _: &mut Tx| state.toggle_popup(&toggled)))
        .open(open)
        .width(REVIEW_WIDTH)
        .placement(Placement::BottomStart)
        .surface_fill(look.color.pop)
        .shadows(look.shadow.pop.to_vec())
        .on_close(move |state: &mut AppState| state.close_popup(&closed));
    if open {
        popover = popover
            .child(col().key("queued-review").w_full().shrink().min_h(0.0).max_h(REVIEW_HEIGHT).scroll(ScrollSpec { stick_bottom: false }).child(list(look)));
    }
    let mut layer = Vec::new();
    let trigger = popover.build(&look.kit, &mut layer);
    layer.into_iter().fold(trigger, |trigger, overlay| trigger.portal(kit::POPUPS, overlay))
}

pub fn new_chapters(state: &AppState, look: &'static Look, place: EditorPlace) -> Option<El> {
    let created = &state.incoming_ui.created;
    let chapter = |path: &String| {
        let words = format!("{} · not in your folder yet", store::plural(state.incoming_ui.chapter_count(path), "queued chapter"));
        row()
            .key(format!("queued-chapter-{}", path_key(path)))
            .center_y()
            .flex_wrap()
            .gap(8.0)
            .child(text(path.clone()).font(look.text.code).color(look.color.ink_2))
            .child(text(words).font(look.text.small).color(look.color.ink_3))
            .children(chapter_incoming(state, look, path))
    };
    (!created.is_empty()).then(|| {
        let list = col().key("queued-chapters").gap(16.0).children(created.iter().map(chapter));
        match place {
            EditorPlace::Page => list.w_full().py(24.0),
            EditorPlace::Card => list.px(16.0).pt(8.0).pb(24.0),
        }
    })
}
