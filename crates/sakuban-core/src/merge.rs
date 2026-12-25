#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum MergeChoice {
    Mine,
    Theirs,
    Both,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MergeConflict {
    pub base: String,
    pub mine: String,
    pub theirs: String,
    pub before: String,
    pub after: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MergeResult {
    Clean(String),
    Conflicts(Vec<MergeConflict>),
}

pub fn merge(_base: &str, _mine: &str, _theirs: &str) -> MergeResult {
    todo!()
}

pub fn resolve_merge(_base: &str, _mine: &str, _theirs: &str, _choices: &[MergeChoice]) -> String {
    todo!()
}
