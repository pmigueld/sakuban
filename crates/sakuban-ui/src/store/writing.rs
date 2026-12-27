use std::sync::Arc;

use rune::Tx;
use sakuban_core::{ApiError, ApiResult, Chapter, Reply, Request, SpecFile, hash_text};

use super::edit_queue::{Change, Job, Outcome, Recording, Sent, Start, Turn};
use super::files::apply_files;
use super::history::HistoryEntry;
use super::notices::notify;
use super::selection::select;
use super::sync::reason_of;
use crate::state::{AppState, NoticeKind};

const TRIES: usize = 3;
const NOT_SAVED: &str = "The chapter could not be saved";
const KEPT_CHANGING: &str = "The chapter kept changing on disk while saving. Nothing was overwritten; try again in a moment.";

pub(crate) fn ask_edit(
    state: &mut AppState,
    tx: &mut Tx,
    key: String,
    edit: impl FnMut(&Chapter) -> Change + 'static,
    then: impl FnOnce(&mut AppState, &mut Tx, Outcome) + 'static,
) {
    state.next_edit += 1;
    let recording = Some(Recording { seq: state.next_edit, selected_before: state.selected.clone() });
    state.edits.ask_edit(key, Job { edit: Box::new(edit), recording, then: Box::new(then), conflicts: 0, sent: None });
    start_what_may(state, tx);
}

pub(crate) fn edit_or_say(
    state: &mut AppState,
    tx: &mut Tx,
    key: String,
    edit: impl FnMut(&Chapter) -> Change + 'static,
    stale: &'static str,
    then: impl FnOnce(&mut AppState, &mut Tx, Option<Written>) + 'static,
) {
    ask_edit(state, tx, key, edit, move |state, tx, outcome| {
        let written = say(state, tx, outcome, stale);
        then(state, tx, written);
    });
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Written {
    pub heading: Option<usize>,
}

fn say(state: &mut AppState, tx: &mut Tx, outcome: Outcome, stale: &str) -> Option<Written> {
    let (kind, text) = match outcome {
        Outcome::Written { heading } => return Some(Written { heading }),
        Outcome::Missing => return None,
        Outcome::Stale => (NoticeKind::Error, stale.into()),
        Outcome::Refused(reason) => (NoticeKind::Error, reason),
        Outcome::Stopped(reason) => (NoticeKind::Info, reason),
    };
    notify(state, tx, kind, text);
    None
}

pub(crate) fn ask_turn(state: &mut AppState, tx: &mut Tx, turn: Turn, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    state.edits.ask_turn(turn, Box::new(then));
    start_what_may(state, tx);
}

fn start_what_may(state: &mut AppState, tx: &mut Tx) {
    while let Some(start) = state.edits.next() {
        match start {
            Start::Write { key } => write(state, tx, key),
            Start::Turn { turn, then } => take_turn(state, tx, turn, then),
        }
    }
}

fn write(state: &mut AppState, tx: &mut Tx, key: String) {
    if let Some(reason) = state.two_files_of(&key) {
        finish(state, tx, &key, Outcome::Refused(reason));
        return;
    }
    let Some(chapter) = state.spec.chapter(&key).cloned() else {
        finish(state, tx, &key, Outcome::Missing);
        return;
    };
    let Some(job) = state.edits.writing(&key) else { return };
    let (content, renames, heading) = match (job.edit)(&chapter) {
        Change::Write { content, heading, .. } if *content == *chapter.content => return finish(state, tx, &key, Outcome::Written { heading }),
        Change::Write { content, renames, heading } => (content, renames, heading),
        Change::Unchanged => return finish(state, tx, &key, Outcome::Written { heading: None }),
        Change::Stale => return finish(state, tx, &key, Outcome::Stale),
        Change::Stop(reason) => return finish(state, tx, &key, Outcome::Stopped(reason)),
    };
    let shown_at_once = renames.is_empty();
    job.sent = Some(Sent { chapter: chapter.clone(), content: content.clone(), renames, heading, overtaken: false });
    if shown_at_once {
        let file = SpecFile { path: chapter.path.clone(), hash: hash_text(&content), content: content.as_str().into(), mtime_ms: tx.unix_ms() as f64 };
        apply_files(state, tx, vec![file], &[]);
    }
    let request = Request::WriteFile { path: chapter.path.clone(), content, base_hash: Some(chapter.hash.clone()) };
    state.call(request, move |state, tx, result| {
        answered(state, tx, &key, result);
        start_what_may(state, tx);
    });
}

fn answered(state: &mut AppState, tx: &mut Tx, key: &str, result: ApiResult) {
    let Some(job) = state.edits.writing(key) else { return };
    let Some(sent) = &job.sent else { return };
    let (chapter, after, heading, overtaken) = (sent.chapter.clone(), sent.content.clone(), sent.heading, sent.overtaken);
    match result {
        Ok(Reply::File(file)) => {
            let recording = job.recording.take();
            if !overtaken {
                apply_files(state, tx, vec![file], &[]);
            }
            if let Some(Recording { seq, selected_before }) = recording {
                state.history.record(HistoryEntry {
                    seq,
                    key: key.into(),
                    path: chapter.path.clone(),
                    before: chapter.content.to_string(),
                    after,
                    selected_before,
                    selected_after: None,
                });
            }
            finish(state, tx, key, Outcome::Written { heading });
        }
        Err(ApiError::Conflict { file }) => {
            job.conflicts += 1;
            let given_up = job.conflicts >= TRIES;
            match file {
                Some(file) => apply_files(state, tx, vec![file], &[]),
                None => apply_files(state, tx, Vec::new(), std::slice::from_ref(&chapter.path)),
            }
            if let Some(job) = state.edits.writing(key) {
                job.sent = None;
            }
            if given_up {
                finish(state, tx, key, Outcome::Refused(KEPT_CHANGING.into()));
            } else {
                write(state, tx, key.into());
            }
        }
        failed => {
            let reason = failed.err().map_or_else(|| NOT_SAVED.into(), |error| reason_of(&error, NOT_SAVED));
            put_back(state, tx, &chapter, overtaken);
            finish(state, tx, key, Outcome::Refused(reason));
        }
    }
}

fn put_back(state: &mut AppState, tx: &mut Tx, chapter: &Arc<Chapter>, overtaken: bool) {
    if !overtaken {
        let file = SpecFile { path: chapter.path.clone(), content: chapter.content.clone(), hash: chapter.hash.clone(), mtime_ms: tx.unix_ms() as f64 };
        apply_files(state, tx, vec![file], &[]);
    }
}

fn finish(state: &mut AppState, tx: &mut Tx, key: &str, outcome: Outcome) {
    if let Some(job) = state.edits.finish(key) {
        (job.then)(state, tx, outcome);
    }
}

const STALE_UNDO: &str = "That chapter has changed since, so the edit was not undone. Nothing was overwritten.";
const STALE_REDO: &str = "That chapter has changed since, so the edit was not redone. Nothing was overwritten.";

fn take_turn(state: &mut AppState, tx: &mut Tx, turn: Turn, then: crate::state::Then<bool>) {
    let taken = match turn {
        Turn::Undo => state.history.take_undo(),
        Turn::Redo => state.history.take_redo(),
    };
    let Some(mut entry) = taken else {
        end_turn(state, tx, then, false);
        return;
    };
    let kept_after = entry.selected_after.clone();
    let (from, to, stale) = match turn {
        Turn::Undo => {
            entry.selected_after.clone_from(&state.selected);
            (entry.after.clone(), entry.before.clone(), STALE_UNDO)
        }
        Turn::Redo => (entry.before.clone(), entry.after.clone(), STALE_REDO),
    };
    let edit = move |chapter: &Chapter| if *chapter.content == *from { Change::write(to.clone()) } else { Change::Stale };
    let moved = entry.clone();
    let done = move |state: &mut AppState, tx: &mut Tx, outcome: Outcome| {
        let mut entry = moved;
        let undone = match (outcome, turn) {
            (Outcome::Written { .. }, Turn::Undo) => {
                let shown = entry.selected_before.clone();
                state.history.push_redo(entry);
                reveal(state, tx, shown);
                true
            }
            (Outcome::Written { .. }, Turn::Redo) => {
                let shown = entry.selected_after.clone();
                state.history.push_undo(entry);
                reveal(state, tx, shown);
                true
            }
            (Outcome::Refused(reason), _) => {
                notify(state, tx, NoticeKind::Error, reason);
                entry.selected_after = kept_after;
                match turn {
                    Turn::Undo => state.history.push_undo(entry),
                    Turn::Redo => state.history.push_redo(entry),
                }
                false
            }
            (Outcome::Stale | Outcome::Stopped(_) | Outcome::Missing, _) => {
                notify(state, tx, NoticeKind::Error, stale);
                false
            }
        };
        end_turn(state, tx, then, undone);
    };
    state.edits.move_in_turn(&entry, Job { edit: Box::new(edit), recording: None, then: Box::new(done), conflicts: 0, sent: None });
}

fn end_turn(state: &mut AppState, tx: &mut Tx, then: crate::state::Then<bool>, done: bool) {
    state.edits.finish_turn();
    then(state, tx, done);
}

fn reveal(state: &mut AppState, tx: &mut Tx, reference: Option<String>) {
    if let Some(reference) = reference.filter(|reference| state.spec.section(reference).is_some()) {
        select(state, tx, Some(&reference), false);
    }
    state.scroll_nonce += 1;
}
