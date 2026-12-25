use crate::api::ProposalFile;
use crate::types::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ProposalKind {
    Change,
    Add,
    Remove,
    NewChapter,
    RemoveChapter,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Proposal {
    pub key: String,
    pub kind: ProposalKind,
    pub path: String,
    pub section_id: Option<String>,
    pub title: String,
    pub base: String,
    pub current: String,
    pub proposed: String,
    pub insert: Option<String>,
    pub before_id: Option<String>,
    pub edited: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ProposalSet {
    pub proposals: Vec<Proposal>,
    pub beyond: Vec<String>,
}

pub fn subtree_source(_chapter: &Chapter, _section: &Section) -> String {
    todo!()
}

pub fn list_proposals(_files: &[ProposalFile], _current: &dyn Fn(&str) -> Option<String>) -> ProposalSet {
    todo!()
}
