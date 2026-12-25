use std::collections::HashSet;
use std::sync::Arc;

use crate::types::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedHeading {
    pub level: u8,
    pub title: String,
    pub marker: Option<SectionMarker>,
}

pub fn slugify(_text: &str) -> String {
    todo!()
}

pub fn unique_id(_base: &str, _taken: &HashSet<String>) -> String {
    todo!()
}

pub fn format_marker(_marker: &SectionMarker) -> String {
    todo!()
}

pub fn parse_heading_line(_line: &str) -> Option<ParsedHeading> {
    todo!()
}

pub fn format_heading_line(_level: u8, _title: &str, _marker: Option<&SectionMarker>) -> String {
    todo!()
}

pub fn fenced_lines<S: AsRef<str>>(_lines: &[S], _from: usize) -> Vec<bool> {
    todo!()
}

pub fn extract_links(_text: &str) -> Vec<LinkTarget> {
    todo!()
}

pub fn chapter_key_of(_path: &str) -> String {
    todo!()
}

pub fn title_from_path(_path: &str) -> String {
    todo!()
}

pub fn parse_chapter(_path: &str, _content: Arc<str>, _hash: Option<String>) -> Chapter {
    todo!()
}
