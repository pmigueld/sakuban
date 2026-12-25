use std::collections::BTreeMap;
use std::sync::Arc;

use rune::Tx;
use sakuban_core::{SpecFile, SpecWorkspace};

use super::edit_session::{EditEvent, Editing};
use super::editing::edit;
use super::notices::notify;
use crate::state::{AppState, NoticeKind};

const ORPHANED_FIRST_CARD: &str = "A chapter appeared in the folder while you were writing the first one, so what you typed was not saved.";
const ORPHANED_CHAPTER: &str = "The chapter you were editing is no longer in the folder, so what you typed was not saved.";
const ORPHANED_SECTION: &str = "The section you were editing is no longer in the file, so what you typed was not saved.";

pub(crate) type Renames = BTreeMap<String, String>;

pub(crate) fn apply_files(state: &mut AppState, tx: &mut Tx, changed: Vec<SpecFile>, removed: &[String]) {
    apply_files_renamed(state, tx, changed, removed, Renames::new());
}

pub(crate) fn apply_files_renamed(state: &mut AppState, tx: &mut Tx, changed: Vec<SpecFile>, removed: &[String], mut renames: Renames) {
    let before = state.files.len();
    state.files.retain(|file| !removed.contains(&file.path));
    let mut dirty = state.files.len() != before;
    for file in changed {
        let known = state.files.iter().position(|known| known.path == file.path);
        if known.is_some_and(|at| state.files[at].hash == file.hash) {
            continue;
        }
        renames.extend(state.edits.renames(&file));
        match known {
            Some(at) => state.files[at] = file,
            None => state.files.push(file),
        }
        dirty = true;
    }
    if dirty {
        rebuild(state, &renames);
        close_orphaned_editing(state, tx);
    }
}

fn rebuild(state: &mut AppState, renames: &Renames) {
    let spec = Arc::new(SpecWorkspace::build(&state.files, Some(&state.spec)));
    let retained = |reference: Option<String>| {
        let reference = reference?;
        let now = renames.get(&reference).cloned().unwrap_or(reference);
        spec.section(&now).is_some().then_some(now)
    };
    state.selected = retained(state.selected.take());
    state.viewed = retained(state.viewed.take());
    if let Some(session) = &mut state.editing {
        session.follow(renames);
    }
    state.backlinks = Arc::new(spec.backlinks());
    state.spec = spec;
}

pub(crate) fn close_orphaned_editing(state: &mut AppState, tx: &mut Tx) {
    let Some(session) = &state.editing else { return };
    if session.is_saving() {
        return;
    }
    let (orphaned, explanation) = match session.what() {
        Editing::FirstCard => (!state.spec.chapters.is_empty(), ORPHANED_FIRST_CARD),
        Editing::Chapter { key, .. } => (state.spec.chapter(key).is_none(), ORPHANED_CHAPTER),
        Editing::Section { reference } => (state.spec.section(reference).is_none(), ORPHANED_SECTION),
    };
    if !orphaned {
        return;
    }
    if session.has_unsaved_text() {
        notify(state, tx, NoticeKind::Error, explanation);
    }
    edit(state, tx, EditEvent::Close);
}
