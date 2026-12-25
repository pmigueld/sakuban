use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use sakuban_core::SpecWorkspace;

use crate::state::AppState;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DocumentRow {
    Rule { chapter: String, first: bool },
    Preamble { chapter: String },
    Section { reference: String },
    Empty { chapter: String },
    Raw { chapter: String },
}

fn keyed(kind: &str, name: &str) -> String {
    format!("{kind}:{}", name.replace('%', "%25").replace('/', "%2F"))
}

pub fn section_key(reference: &str) -> String {
    keyed("section", reference)
}

pub(super) fn rule_key(chapter: &str) -> String {
    keyed("rule", chapter)
}

impl DocumentRow {
    pub fn key(&self) -> String {
        match self {
            Self::Rule { chapter, .. } => rule_key(chapter),
            Self::Preamble { chapter } => keyed("preamble", chapter),
            Self::Section { reference } => section_key(reference),
            Self::Empty { chapter } => keyed("empty", chapter),
            Self::Raw { chapter } => keyed("raw", chapter),
        }
    }
}

pub fn document_rows(spec: &SpecWorkspace, read_only: bool, raw_chapter: Option<&str>) -> Vec<DocumentRow> {
    let raw_chapter = raw_chapter.filter(|_| !read_only);
    let mut rows = Vec::new();
    for (at, found) in spec.chapters.iter().enumerate() {
        let chapter = || found.key.clone();
        rows.push(DocumentRow::Rule { chapter: chapter(), first: at == 0 });
        if raw_chapter == Some(found.key.as_str()) {
            rows.push(DocumentRow::Raw { chapter: chapter() });
            continue;
        }
        if !found.preamble.is_empty() {
            rows.push(DocumentRow::Preamble { chapter: chapter() });
        }
        rows.extend(found.sections.iter().map(|section| DocumentRow::Section { reference: section.reference.clone() }));
        if found.sections.is_empty() && !read_only {
            rows.push(DocumentRow::Empty { chapter: chapter() });
        }
    }
    rows
}

pub fn viewed_section(rows: &[DocumentRow], at: usize) -> Option<&str> {
    match rows.get(at)? {
        DocumentRow::Section { reference } => Some(reference),
        _ => None,
    }
}

pub(super) struct Rows {
    pub revision: u64,
    pub rows: Vec<DocumentRow>,
    pub keys: Vec<String>,
    at: HashMap<String, usize>,
}

impl Rows {
    pub fn index(&self, key: &str) -> Option<usize> {
        self.at.get(key).copied()
    }
}

struct Built {
    spec: Arc<SpecWorkspace>,
    read_only: bool,
    raw: Option<String>,
    rows: Rc<Rows>,
}

#[derive(Default)]
pub(super) struct Kept(RefCell<Option<Built>>);

impl Kept {
    pub fn of(&self, state: &AppState) -> Rc<Rows> {
        let mut kept = self.0.borrow_mut();
        let raw = state.raw_chapter_key();
        if let Some(built) = &*kept
            && Arc::ptr_eq(&built.spec, &state.spec)
            && built.read_only == state.read_only
            && built.raw.as_deref() == raw
        {
            return built.rows.clone();
        }
        let rows = document_rows(&state.spec, state.read_only, raw);
        let keys: Vec<String> = rows.iter().map(DocumentRow::key).collect();
        let at = keys.iter().cloned().enumerate().map(|(at, key)| (key, at)).collect();
        let revision = kept.as_ref().map_or(0, |built| built.rows.revision + 1);
        let rows = Rc::new(Rows { revision, rows, keys, at });
        *kept = Some(Built { spec: state.spec.clone(), read_only: state.read_only, raw: raw.map(Into::into), rows: rows.clone() });
        rows
    }
}
