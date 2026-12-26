use rune::Tx;
use sakuban_core::{section_source, split_ref};

use super::edit_session::{EditSession, Editing, Kept};
use super::editing::show_editor;
use super::notices::notify;
use super::section_draft::{SectionDraft, draft_source, first_chapter_source, open_section};
use super::selection::{select_now, show_layout};
use crate::backend::{DraftCopy, HostRequest};
use crate::state::{AppState, Layout, NoticeKind, Phase};

const BACK: &str = "What you were writing when Sakuban stopped was not saved then. It is in the editor again: save it or discard it.";
const WAITS: &str = "Text that was not saved when Sakuban stopped is still here. Leave reading mode to see it.";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct UnsavedDraft {
    pub what: Editing,
    pub source: String,
    pub draft: SectionDraft,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeptDraft {
    pub id: String,
    pub unsaved: UnsavedDraft,
}

enum Place {
    AsItWas { opened: SectionDraft },
    Changed,
    Saved,
}

pub fn unsaved_draft(state: &AppState) -> Option<(UnsavedDraft, Option<&str>)> {
    let session = state.editing.as_ref().filter(|session| session.has_unsaved_text())?;
    let unsaved = UnsavedDraft { what: session.what().clone(), source: session.source().into(), draft: session.draft().clone() };
    Some((unsaved, session.kept().id()))
}

pub(crate) fn take_in(state: &mut AppState, tx: &mut Tx, drafts: Vec<KeptDraft>) {
    if state.read_only && !drafts.is_empty() {
        notify(state, tx, NoticeKind::Info, WAITS);
    }
    state.kept = drafts.into();
}

pub(crate) fn offer(state: &mut AppState, tx: &mut Tx) -> bool {
    let mut offered = false;
    while state.phase == Phase::Ready && state.editing.is_none() && !state.read_only {
        let Some(KeptDraft { id, unsaved }) = state.kept.pop_front() else { break };
        offered = true;
        let place = place_of(state, &unsaved);
        let UnsavedDraft { what, source, draft } = unsaved;
        let (opened, kept) = match place {
            Place::Saved => {
                forget(state, &id);
                continue;
            }
            Place::AsItWas { opened } => (opened, Kept::InPlace(id)),
            Place::Changed => (SectionDraft::default(), Kept::Apart(id)),
        };
        if matches!(kept, Kept::InPlace(_)) {
            go_to(state, tx, &what);
            notify(state, tx, NoticeKind::Info, BACK);
        }
        show_editor(state, tx, EditSession::new(what, opened, state.attempts).written_from(source).with_kept(draft, kept));
    }
    offered
}

pub(crate) fn forget(state: &AppState, id: &str) {
    state.backend.host(HostRequest::DiscardDraft { opening: state.host.opening, draft: DraftCopy::Kept { id: id.into() } });
}

fn go_to(state: &mut AppState, tx: &mut Tx, what: &Editing) {
    let first = |key: &str| state.spec.chapter(key).and_then(|chapter| chapter.sections.first()).map(|section| section.reference.clone());
    match what {
        Editing::Section { reference } => select_now(state, Some(reference), true),
        Editing::Chapter { key, .. } => {
            let first = first(key);
            if state.layout != Layout::Page {
                show_layout(state, tx, Layout::Page);
            }
            if first.is_some() {
                select_now(state, first.as_deref(), true);
            }
        }
        Editing::FirstCard => {}
    }
}

fn same_text(one: &str, other: &str) -> bool {
    let plain = |text: &str| text.replace("\r\n", "\n");
    plain(one).trim_end() == plain(other).trim_end()
}

fn place_of(state: &AppState, unsaved: &UnsavedDraft) -> Place {
    let UnsavedDraft { what, source, draft } = unsaved;
    match what {
        Editing::FirstCard => {
            let written = first_chapter_source(draft);
            if state.spec.chapters.is_empty() {
                Place::AsItWas { opened: SectionDraft::default() }
            } else if state.spec.chapters.iter().any(|chapter| same_text(&chapter.content, &written)) {
                Place::Saved
            } else {
                Place::Changed
            }
        }
        Editing::Section { reference } => {
            let key = split_ref(reference).0;
            let opened = open_section(source);
            let written = draft_source(&opened, draft);
            let now = state.spec.section(reference).zip(state.spec.chapter(&key)).map(|(section, chapter)| section_source(chapter, section));
            let is_written = |chapter: &sakuban_core::Chapter| chapter.sections.iter().any(|section| same_text(&section_source(chapter, section), &written));
            if state.spec.chapter(&key).is_some_and(|chapter| is_written(chapter)) {
                Place::Saved
            } else if now.as_deref() == Some(source) && state.two_files_of(&key).is_none() {
                Place::AsItWas { opened: opened.draft }
            } else {
                Place::Changed
            }
        }
        Editing::Chapter { key, base_hash } => match state.spec.chapter(key) {
            Some(chapter) if same_text(&chapter.content, &draft.body) => Place::Saved,
            Some(chapter) if chapter.hash == *base_hash && state.two_files_of(key).is_none() => {
                Place::AsItWas { opened: SectionDraft { title: String::new(), body: chapter.content.to_string() } }
            }
            _ => Place::Changed,
        },
    }
}
