use std::sync::Arc;

use crate::types::*;

pub const NEW_SECTION_TITLE: &str = "New section";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HeadingDepthError;

#[derive(Clone, Copy, Debug, Default)]
pub enum InsertAt<'a> {
    #[default]
    End,
    Before(&'a Section),
    After(&'a Section),
    ChildOf(&'a Section),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Inserted {
    pub content: String,
    pub heading_line: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MoveDirection {
    Up,
    Down,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Placement {
    Before,
    After,
    Child,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    SamePlace,
    IntoItself,
    TooDeep,
    Unsafe,
}

impl Refusal {
    pub const fn text(self) -> &'static str {
        match self {
            Self::SamePlace => "The section is already there.",
            Self::IntoItself => "A section cannot go inside itself.",
            Self::TooDeep => "That would put a heading below level 6, the deepest Markdown has.",
            Self::Unsafe => "That move would have changed other sections, so it was not made.",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RelocationPlan {
    pub level: u8,
    pub delta: i8,
    pub parent_id: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Relocation {
    pub plan: RelocationPlan,
    pub content: String,
    pub heading_line: usize,
}

pub fn section_source(_chapter: &Chapter, _section: &Section) -> String {
    todo!()
}

pub fn replace_section_source(_chapter: &Chapter, _section: &Section, _new_source: &str) -> String {
    todo!()
}

pub fn set_section_status(_chapter: &Chapter, _section: &Section, _status: Option<SectionStatus>) -> String {
    todo!()
}

pub fn ensure_section_marker(_chapter: &Chapter, _section: &Section) -> String {
    todo!()
}

pub fn insert_section(_chapter: &Chapter, _at: InsertAt<'_>, _title: &str, _level: u8) -> Result<Inserted, HeadingDepthError> {
    todo!()
}

pub fn delete_section(_chapter: &Chapter, _section: &Section) -> String {
    todo!()
}

pub fn move_section(_chapter: &Chapter, _section: &Section, _direction: MoveDirection) -> Option<String> {
    todo!()
}

pub fn shift_section_level(_chapter: &Chapter, _section: &Section, _delta: i8) -> Option<String> {
    todo!()
}

pub fn relocation_plan(_chapter: &Chapter, _section: &Section, _target: &Section, _placement: Placement) -> Result<RelocationPlan, Refusal> {
    todo!()
}

pub fn relocate_section(_chapter: &Chapter, _section: &Section, _target: &Section, _placement: Placement) -> Result<Relocation, Refusal> {
    todo!()
}

pub fn keeps_its_sections(_before: &Chapter, _content: &str) -> bool {
    todo!()
}

pub fn new_chapter_content(_title: &str) -> String {
    todo!()
}

pub fn structural_damage(_before: &Chapter, _after: &Chapter, _edited_id: &str) -> Vec<String> {
    todo!()
}

pub fn insert_source(_chapter: &Chapter, _before: Option<&Section>, _source: &str) -> String {
    todo!()
}

pub fn rewrite_link_chapters(_content: &str, _rename: &dyn Fn(&str) -> Option<String>) -> String {
    todo!()
}

pub fn shared(content: String) -> Arc<str> {
    Arc::from(content)
}
