use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;

use rune::Tx;
use sakuban_core::{Chapter, SpecFile, SpecWorkspace, chapter_key_of};

use super::edit_session::{EditEvent, Editing};
use super::editing::edit;
use super::notices::notify;
use crate::state::{AppState, NoticeKind};

const LATE_FIRST_CARD: &str = "A chapter appeared in the folder while you were writing the first one. What you wrote is still in the editor: copy it, save it as another chapter, or discard it.";
const CHAPTER_GONE: &str =
    "The chapter you were editing is no longer in the folder. What you wrote is still in the editor: copy it, save it as a chapter again, or discard it.";
const SECTION_GONE: &str =
    "The section you were editing is no longer in the file. What you wrote is still in the editor: copy it, save it as a new chapter, or discard it.";

const PLACE_CHANGED: &str =
    "Sakuban stopped before this text was saved, and its place in the document has changed since. Copy it, save it as a new chapter, or discard it.";

pub(crate) type Renames = BTreeMap<String, String>;

pub(crate) struct ChapterMove {
    pub seen: HashSet<String>,
    pub from: String,
    pub to: String,
    pub sections: Vec<(String, String)>,
}

impl ChapterMove {
    pub fn of(chapter: &Chapter, to: &str) -> Self {
        let sections = chapter.sections.iter().map(|section| (section.reference.clone(), section.id.clone())).collect();
        Self { seen: HashSet::new(), from: chapter.path.clone(), to: to.into(), sections }
    }

    pub fn new_file(path: &str) -> Self {
        Self { seen: HashSet::new(), from: String::new(), to: path.into(), sections: Vec::new() }
    }

    pub fn answered(state: &mut AppState, from: &str, to: &str) -> Option<Self> {
        let at = state.moving.iter().position(|moving| moving.from == from && moving.to == to)?;
        Some(state.moving.remove(at))
    }

    fn renames(&self, files: &[SpecFile]) -> Renames {
        let there = |path: &String| files.iter().any(|file| file.path == *path);
        if there(&self.from) || !there(&self.to) {
            return Renames::new();
        }
        let key = chapter_key_of(&self.to);
        self.sections.iter().map(|(reference, id)| (reference.clone(), format!("{key}#{id}"))).collect()
    }
}

impl AppState {
    pub(crate) fn renamed_since(&self, seen: usize, reference: String) -> String {
        self.renamed.iter().skip(seen).fold(reference, |reference, renames| renames.get(&reference).cloned().unwrap_or(reference))
    }

    pub(crate) fn two_files_of(&self, key: &str) -> Option<String> {
        let mut paths = self.spec.chapters.iter().filter(|chapter| chapter.key == key).map(|chapter| chapter.path.as_str());
        let (one, other) = (paths.next()?, paths.next()?);
        Some(format!("{one} and {other} are both the chapter “{key}”, so Sakuban cannot tell which one to change. Rename one of them in the folder."))
    }
}

pub(crate) fn is_one_file(state: &mut AppState, tx: &mut Tx, key: &str) -> bool {
    let reason = state.two_files_of(key);
    reason.map(|reason| notify(state, tx, NoticeKind::Error, reason)).is_none()
}

pub(crate) fn apply_files(state: &mut AppState, tx: &mut Tx, changed: Vec<SpecFile>, removed: &[String]) {
    for pending in &mut state.moving {
        pending.seen.extend(changed.iter().map(|f| f.path.clone()).chain(removed.iter().cloned()));
    }
    let mut renames = Renames::new();
    let before = state.files.len();
    let gone: HashSet<&str> = removed.iter().map(String::as_str).collect();
    state.files.retain(|file| !gone.contains(file.path.as_str()));
    let mut dirty = state.files.len() != before;
    for (file, known) in with_places(&state.files, changed) {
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
        renames.extend(state.moving.iter().flat_map(|moving| moving.renames(&state.files)));
        rebuild(state, &renames);
        if !renames.is_empty() {
            state.renamed.push(renames);
        }
        if !known {
            tell_of_orphan(state, tx);
        }
    }
}

fn with_places(files: &[SpecFile], changed: Vec<SpecFile>) -> Vec<(SpecFile, Option<usize>)> {
    let mut places: HashMap<String, Option<usize>> = changed.iter().map(|file| (file.path.clone(), None)).collect();
    for (at, file) in files.iter().enumerate() {
        if let Some(place) = places.get_mut(&file.path) {
            *place = Some(at);
        }
    }
    let mut latest: Vec<_> = changed.into_iter().rev().filter_map(|file| places.remove(&file.path).map(|place| (file, place))).collect();
    latest.reverse();
    latest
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
        let session = self.editing.as_ref()?;
        let (orphaned, explanation) = match session.what() {
            _ if session.kept().is_apart() => (true, PLACE_CHANGED),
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
