use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::sync::Arc;

use crate::types::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct SectionIndex {
    pub chapter: usize,
    pub section: usize,
}

#[derive(Clone, Debug, Default)]
pub struct SpecWorkspace {
    pub chapters: Vec<Arc<Chapter>>,
    pub order: Vec<SectionIndex>,
    pub by_ref: std::collections::HashMap<String, SectionIndex>,
}

#[derive(Clone, Debug)]
pub enum LineageStep<'a> {
    Preamble(&'a Chapter),
    Section(&'a Section),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NavDirection {
    Prev,
    Next,
    Parent,
    Child,
}

impl SpecWorkspace {
    pub fn build(_files: &[SpecFile], _previous: Option<&SpecWorkspace>) -> Self {
        todo!()
    }

    pub fn chapter(&self, key: &str) -> Option<&Arc<Chapter>> {
        self.chapters.iter().find(|chapter| chapter.key == key)
    }

    pub fn section(&self, reference: &str) -> Option<&Section> {
        self.by_ref.get(reference).map(|at| self.at(*at))
    }

    pub fn at(&self, index: SectionIndex) -> &Section {
        &self.chapters[index.chapter].sections[index.section]
    }

    pub fn sections(&self) -> impl Iterator<Item = &Section> {
        self.order.iter().map(|index| self.at(*index))
    }

    pub fn ancestors(&self, _section: &Section) -> Vec<&Section> {
        todo!()
    }

    pub fn descendants(&self, _section: &Section) -> Vec<&Section> {
        todo!()
    }

    pub fn children(&self, _section: &Section) -> Vec<&Section> {
        todo!()
    }

    pub fn siblings(&self, _section: &Section) -> Vec<&Section> {
        todo!()
    }

    pub fn lineage(&self, _section: &Section) -> Vec<LineageStep<'_>> {
        todo!()
    }

    pub fn resolve_chapter(&self, _name: &str) -> Option<&Arc<Chapter>> {
        todo!()
    }

    pub fn resolve_link(&self, _from_chapter_key: &str, _link: &LinkTarget) -> ResolvedLink {
        todo!()
    }

    pub fn resolve_stored_ref(&self, _reference: &str) -> Option<&Section> {
        todo!()
    }

    pub fn backlinks(&self) -> BTreeMap<String, Vec<String>> {
        todo!()
    }

    pub fn navigate(&self, _from: Option<&str>, _direction: NavDirection) -> Option<String> {
        todo!()
    }
}

pub fn compare_paths(_a: &str, _b: &str) -> Ordering {
    todo!()
}

pub fn split_ref(_reference: &str) -> (String, Option<String>) {
    todo!()
}

pub fn resolve_chapter_key(_keys: &[&str], _name: &str) -> Option<String> {
    todo!()
}

pub fn renamed_chapter_name(_keys: &[&str], _name: &str, _from_key: &str, _to_key: &str) -> Option<String> {
    todo!()
}
