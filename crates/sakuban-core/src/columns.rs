use std::collections::BTreeMap;

use crate::edit::{Placement, Refusal};
use crate::types::*;
use crate::workspace::SpecWorkspace;

#[derive(Clone, Debug, PartialEq)]
pub struct ColumnGroup {
    pub key: String,
    pub chapter_key: String,
    pub parent_ref: Option<String>,
    pub label: Option<String>,
    pub preamble: Option<String>,
    pub sections: Vec<String>,
    pub slot: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Column {
    pub depth: usize,
    pub groups: Vec<ColumnGroup>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CardLight {
    Selected,
    Within,
    Lineage,
    Near,
    Far,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DropPreview {
    Allowed { from_level: u8, to_level: u8, parent_ref: Option<String> },
    Refused(Refusal),
    OtherChapter,
    Gone,
}

impl DropPreview {
    pub fn text(&self, _placement: Placement, _target_title: &str) -> String {
        todo!()
    }
}

pub fn build_columns(_spec: &SpecWorkspace) -> Vec<Column> {
    todo!()
}

pub fn with_child_slot(_columns: Vec<Column>, _spec: &SpecWorkspace, _reference: Option<&str>) -> Vec<Column> {
    todo!()
}

pub fn column_neighbor(_spec: &SpecWorkspace, _reference: Option<&str>, _direction: crate::edit::MoveDirection) -> Option<String> {
    todo!()
}

pub fn card_lights(_spec: &SpecWorkspace, _selected: Option<&str>) -> BTreeMap<String, CardLight> {
    todo!()
}

pub fn alignment_targets(_spec: &SpecWorkspace, _selected: Option<&str>) -> BTreeMap<usize, Vec<String>> {
    todo!()
}

pub fn preview_drop(_spec: &SpecWorkspace, _reference: &str, _target_ref: &str, _placement: Placement) -> DropPreview {
    todo!()
}

pub fn heading_of(section: &Section) -> String {
    "#".repeat(usize::from(section.level))
}
