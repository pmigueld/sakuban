use std::collections::BTreeMap;
use std::sync::Arc;

use rune::Tx;
use sakuban_core::{SpecFile, SpecWorkspace};

use super::edit_session::{EditEvent, Editing};
use super::editing::edit;
use super::notices::notify;
use crate::state::{AppState, NoticeKind};

const LATE_FIRST_CARD: &str = "A chapter appeared in the folder while you were writing the first one. What you wrote is still in the editor: copy it, save it as another chapter, or discard it.";
const CHAPTER_GONE: &str =
    "The chapter you were editing is no longer in the folder. What you wrote is still in the editor: copy it, save it as a chapter again, or discard it.";
const SECTION_GONE: &str =
    "The section you were editing is no longer in the file. What you wrote is still in the editor: copy it, save it as a new chapter, or discard it.";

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
        let known = state.orphaned_draft().is_some();
        rebuild(state, &renames);
        if !known {
            tell_of_orphan(state, tx);
        }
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

impl AppState {
    pub fn orphaned_draft(&self) -> Option<&'static str> {
        let (orphaned, explanation) = match self.editing.as_ref()?.what() {
            Editing::FirstCard => (!self.spec.chapters.is_empty(), LATE_FIRST_CARD),
            Editing::Chapter { key, .. } => (self.spec.chapter(key).is_none(), CHAPTER_GONE),
            Editing::Section { reference } => (self.spec.section(reference).is_none(), SECTION_GONE),
        };
        orphaned.then_some(explanation)
    }
}

pub(crate) fn tell_of_orphan(state: &mut AppState, tx: &mut Tx) {
    let (Some(explanation), Some(session)) = (state.orphaned_draft(), &state.editing) else { return };
    if session.is_saving() {
        return;
    }
    if session.has_unsaved_text() {
        notify(state, tx, NoticeKind::Error, explanation);
    } else {
        edit(state, tx, EditEvent::Close);
    }
}
