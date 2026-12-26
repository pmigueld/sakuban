use rune::{TextEdit, Tx};
use sakuban_core::{Chapter, Eol, NEW_SECTION_TITLE, parse_heading_line, section_source, split_ref, text::is_blank};

use super::chapters::{write_chapter, write_new_file};
use super::edit_queue::{Change, Outcome};
use super::edit_session::{Destination, EditEffect, EditEvent, EditPhase, EditSession, Editing, SaveOutcome, SavePlace, Writing};
use super::files::{is_one_file, tell_of_orphan};
use super::kept_draft::forget;
use super::preferences::{READ_ONLY, keep};
use super::run_actions::show_run;
use super::section_draft::{SectionDraft, draft_source, first_chapter_source, open_section};
use super::sections::replace_source;
use super::selection::{select_now, show_layout};
use super::writing::ask_edit;
use crate::state::{AppState, DraftField, DraftFields, Layout};

pub(crate) const GONE: &str = "That section no longer exists in the file on disk, so the change was not applied.";
const CHANGED_MEANWHILE: &str = "This section changed on disk while you were editing. Copy what you wrote, discard, and edit again.";
const CHAPTER_CHANGED_MEANWHILE: &str = "This chapter changed on disk while you were editing. Copy what you wrote, discard, and edit again.";

pub fn start_editing(state: &mut AppState, tx: &mut Tx, reference: &str) {
    if state.editing.is_some() {
        if state.editing_ref() != Some(reference) {
            edit(state, tx, EditEvent::Leave(Destination::Edit { reference: reference.into() }));
        }
        return;
    }
    if !is_one_file(state, tx, &split_ref(reference).0) {
        return;
    }
    let Some(source) = source_of(state, reference) else { return };
    if state.selected.as_deref() != Some(reference) {
        select_now(state, Some(reference), false);
    }
    open(state, tx, Editing::Section { reference: reference.into() }, open_section(&source).draft, source);
}

pub(crate) fn source_of(state: &AppState, reference: &str) -> Option<String> {
    let section = state.spec.section(reference)?;
    Some(section_source(state.spec.chapter_of(section)?, section))
}

pub fn open_first_card(state: &mut AppState, tx: &mut Tx) {
    if state.editing.is_none() && state.spec.chapters.is_empty() {
        open(state, tx, Editing::FirstCard, SectionDraft::default(), String::new());
    }
}

pub fn open_raw_chapter(state: &mut AppState, tx: &mut Tx, key: Option<&str>) {
    if state.editing.is_some() {
        let open = state.raw_chapter_key();
        let destination = match key {
            None if open.is_some() => Destination::Rest,
            Some(key) if open != Some(key) => Destination::Chapter { key: key.into() },
            _ => return,
        };
        edit(state, tx, EditEvent::Leave(destination));
        return;
    }
    if key.is_some_and(|key| !is_one_file(state, tx, key)) {
        return;
    }
    let Some(chapter) = key.and_then(|key| state.spec.chapter(key)).cloned() else { return };
    if state.layout != Layout::Page {
        show_layout(state, tx, Layout::Page);
    }
    let inside = state.selected.as_ref().and_then(|reference| state.spec.section(reference)).is_some_and(|section| section.chapter_key == chapter.key);
    if let (Some(first), false) = (chapter.sections.first(), inside) {
        select_now(state, Some(&first.reference), true);
    }
    let what = Editing::Chapter { key: chapter.key.clone(), base_hash: chapter.hash.clone() };
    open(state, tx, what, SectionDraft { title: String::new(), body: chapter.content.to_string() }, String::new());
}

fn open(state: &mut AppState, tx: &mut Tx, what: Editing, draft: SectionDraft, source: String) {
    show_editor(state, tx, EditSession::new(what, draft, state.attempts).written_from(source));
}

pub(crate) fn show_editor(state: &mut AppState, tx: &mut Tx, session: EditSession) {
    let raw = matches!(session.what(), Editing::Chapter { .. });
    let draft = session.draft();
    let field = if !raw && (draft.title.is_empty() || draft.title == NEW_SECTION_TITLE) { DraftField::Title } else { DraftField::Body };
    let mut title = TextEdit::new(draft.title.as_str());
    title.set_selection(0, draft.title.len());
    let mut body = TextEdit::new(draft.body.as_str());
    body.set_caret(if raw { session.last_change() } else { draft.body.len() });
    state.draft = DraftFields { title, body, last: field };
    state.editing = Some(session);
    tx.focus_when_shown(field.key(), true);
}

pub fn edit(state: &mut AppState, tx: &mut Tx, event: EditEvent) {
    let Some(session) = &mut state.editing else { return };
    let before = session.phase().clone();
    if session.asks_to_discard() && matches!(event, EditEvent::Escape | EditEvent::Discard) {
        session.discard_recovery(state.backend.as_ref(), state.host.opening);
    }
    let effects = session.on(event);
    state.attempts = session.seq();
    let now = session.phase().clone();
    if now != before {
        show_phase(state, tx, &before, &now);
    }
    for effect in effects {
        match effect {
            EditEffect::Save { attempt, draft, place } => {
                EditSession::remember_save(state, &draft, place);
                let known = state.orphaned_draft().is_some();
                save(state, tx, draft, place, move |state, tx, outcome| {
                    edit(state, tx, EditEvent::Answered { attempt, outcome });
                    if !known {
                        tell_of_orphan(state, tx);
                    }
                });
            }
            EditEffect::Ended => {
                if let Some(id) = state.editing.take().as_ref().and_then(|ended| ended.kept().id()) {
                    forget(state, id);
                }
                state.draft = DraftFields::default();
            }
            EditEffect::Depart(destination) => depart(state, tx, destination),
        }
    }
    if matches!(before, EditPhase::Saving { .. }) && !matches!(now, EditPhase::Saving { .. }) {
        for then in std::mem::take(&mut state.settling) {
            then(state, tx, now == EditPhase::Closed);
        }
    }
}

fn show_phase(state: &mut AppState, tx: &mut Tx, before: &EditPhase, now: &EditPhase) {
    let field = match (before, now) {
        (_, EditPhase::Writing(Writing::Untitled)) => DraftField::Title,
        (EditPhase::Writing(Writing::ConfirmingDiscard), EditPhase::Writing(Writing::Open)) => state.draft.last,
        (EditPhase::Saving { .. }, EditPhase::Writing(_)) => state.draft.last,
        _ => return,
    };
    restore_fields(state);
    state.draft.last = field;
    tx.focus_when_shown(field.key(), true);
}

fn restore_fields(state: &mut AppState) {
    let Some(session) = &state.editing else { return };
    let SectionDraft { title, body } = session.draft();
    if state.draft.title.text != *title {
        state.draft.title.replace_text(title.as_str());
    }
    if state.draft.body.text != *body {
        state.draft.body.replace_text(body.as_str());
    }
}

pub fn draft_changed(state: &mut AppState, tx: &mut Tx) {
    let Some(session) = &state.editing else { return };
    if session.is_saving() {
        restore_fields(state);
        return;
    }
    let title = (state.draft.title.text != session.draft().title).then(|| state.draft.title.text.clone());
    let body = (state.draft.body.text != session.draft().body).then(|| state.draft.body.text.clone());
    if let Some(title) = title {
        state.draft.last = DraftField::Title;
        edit(state, tx, EditEvent::Title(title));
    }
    if let Some(body) = body {
        state.draft.last = DraftField::Body;
        edit(state, tx, EditEvent::Body(body));
    }
}

fn depart(state: &mut AppState, tx: &mut Tx, destination: Destination) {
    match destination {
        Destination::Section { reference, scroll } => select_now(state, reference.as_deref(), scroll),
        Destination::Edit { reference } => start_editing(state, tx, &reference),
        Destination::Chapter { key } => open_raw_chapter(state, tx, Some(&key)),
        Destination::View(view) => state.view = view,
        Destination::Layout(layout) => show_layout(state, tx, layout),
        Destination::Run { id } => show_run(state, &id),
        Destination::Rest => {}
    }
}

pub fn settle_editing(state: &mut AppState, tx: &mut Tx, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    edit(state, tx, EditEvent::Leave(Destination::Rest));
    match &state.editing {
        Some(session) if session.is_saving() => state.settling.push(Box::new(then)),
        left => {
            let closed = left.is_none();
            then(state, tx, closed);
        }
    }
}

pub fn set_read_only(state: &mut AppState, tx: &mut Tx, read_only: bool) {
    if !read_only {
        keep_read_only(state, tx, false);
        return;
    }
    settle_editing(state, tx, |state, tx, closed| {
        if closed {
            keep_read_only(state, tx, true);
        }
    });
}

fn keep_read_only(state: &mut AppState, tx: &mut Tx, read_only: bool) {
    state.read_only = read_only;
    keep(state, tx, READ_ONLY, read_only.to_string());
}

pub fn save_as_chapter(state: &mut AppState, tx: &mut Tx) {
    if state.orphaned_draft().is_some() {
        edit(state, tx, EditEvent::SaveAsChapter);
    }
}

fn save(state: &mut AppState, tx: &mut Tx, draft: SectionDraft, place: SavePlace, then: impl FnOnce(&mut AppState, &mut Tx, SaveOutcome) + 'static) {
    let Some(session) = &state.editing else { return };
    match (session.what().clone(), place) {
        (Editing::FirstCard, _) | (Editing::Section { .. }, SavePlace::NewChapter) => {
            let source = first_chapter_source(&draft);
            write_chapter(state, tx, &draft.title, Some(source), then);
        }
        (Editing::Chapter { key, .. }, SavePlace::NewChapter) => write_new_file(state, path_beside(state, &key), draft.body, then),
        (Editing::Section { reference }, SavePlace::Own) => {
            let base = session.source().to_owned();
            let source = draft_source(&open_section(&base), &draft);
            save_section_source(state, tx, &reference, &base, &source, unless_orphaned(then));
        }
        (Editing::Chapter { key, base_hash }, SavePlace::Own) => save_raw_chapter(state, tx, key, base_hash, draft.body, unless_orphaned(then)),
    }
}

fn path_beside(state: &AppState, key: &str) -> String {
    let further = (2..).map(|number| format!("{key}-unsaved-{number}"));
    let mut keys = [key.to_owned(), format!("{key}-unsaved")].into_iter().chain(further);
    let free = keys.find(|key| state.spec.chapter(key).is_none());
    format!("{}.md", free.as_deref().unwrap_or(key))
}

fn unless_orphaned(then: impl FnOnce(&mut AppState, &mut Tx, SaveOutcome) + 'static) -> impl FnOnce(&mut AppState, &mut Tx, SaveOutcome) + 'static {
    |state, tx, outcome| {
        let outcome = match (outcome, state.orphaned_draft()) {
            (SaveOutcome::Refused(_), Some(explanation)) => SaveOutcome::Refused(Some(explanation.into())),
            (outcome, _) => outcome,
        };
        then(state, tx, outcome);
    }
}

pub fn save_section_source(
    state: &mut AppState,
    tx: &mut Tx,
    reference: &str,
    base_source: &str,
    source: &str,
    then: impl FnOnce(&mut AppState, &mut Tx, SaveOutcome) + 'static,
) {
    let refusal = match source.lines().find(|line| !is_blank(line)) {
        None => Some("A section needs its heading. To remove the section, use Delete."),
        Some(line) if parse_heading_line(line).is_none() => Some("A section needs a heading on its first line."),
        Some(_) => None,
    };
    if let Some(reason) = refusal {
        then(state, tx, SaveOutcome::Refused(Some(reason.into())));
        return;
    }
    let Some((key, edit)) = replace_source(reference, base_source, source) else {
        then(state, tx, SaveOutcome::Refused(Some(GONE.into())));
        return;
    };
    ask_edit(state, tx, key, edit, |state, tx, outcome| then(state, tx, saved(outcome, CHANGED_MEANWHILE)));
}

pub(crate) fn raw_content(chapter: &Chapter, typed: &str) -> String {
    let whole = chapter.eol == Eol::CrLf && chapter.content.matches('\n').count() == chapter.content.matches("\r\n").count();
    if whole { typed.replace("\r\n", "\n").replace('\n', "\r\n") } else { typed.into() }
}

fn save_raw_chapter(
    state: &mut AppState,
    tx: &mut Tx,
    key: String,
    base_hash: String,
    content: String,
    then: impl FnOnce(&mut AppState, &mut Tx, SaveOutcome) + 'static,
) {
    let edit = move |chapter: &Chapter| {
        let content = raw_content(chapter, &content);
        if chapter.hash == base_hash || *chapter.content == *content { Change::write(content) } else { Change::Stale }
    };
    ask_edit(state, tx, key, edit, |state, tx, outcome| then(state, tx, saved(outcome, CHAPTER_CHANGED_MEANWHILE)));
}

fn saved(outcome: Outcome, stale: &str) -> SaveOutcome {
    match outcome {
        Outcome::Written { .. } => SaveOutcome::Saved,
        Outcome::Stale => SaveOutcome::Refused(Some(stale.into())),
        Outcome::Stopped(reason) | Outcome::Refused(reason) => SaveOutcome::Refused(Some(reason)),
        Outcome::Missing => SaveOutcome::Refused(None),
    }
}
