use std::collections::BTreeMap;

use crate::backend::Backend;

pub const LEGACY_KEY: &str = "sakuban_document_v1";
pub const LEGACY_HANDLED_KEY: &str = "sakuban_legacy_handled";

#[derive(Clone, Debug, PartialEq)]
pub struct LegacyCard {
    pub id: String,
    pub title: String,
    pub body: String,
    pub status: Option<String>,
    pub role: Option<String>,
    pub parent_id: Option<String>,
    pub order: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct LegacyDocument {
    pub title: String,
    pub cards: BTreeMap<String, LegacyCard>,
}

pub fn parse_legacy(_raw: Option<&str>) -> Option<LegacyDocument> {
    todo!()
}

pub fn legacy_to_markdown(_doc: &LegacyDocument) -> String {
    todo!()
}

pub fn pending_legacy(_backend: &dyn Backend) -> Option<LegacyDocument> {
    todo!()
}
