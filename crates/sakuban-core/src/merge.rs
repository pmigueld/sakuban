#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum DiffKind {
    Same,
    Added,
    Removed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DiffPart {
    pub kind: DiffKind,
    pub count: usize,
}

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
    pub mine_deleted: bool,
    pub theirs_deleted: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum MergeResult {
    Clean(String),
    Conflicts(Vec<MergeConflict>),
}

pub fn diff_slices<T: PartialEq>(_old: &[T], _new: &[T]) -> Vec<DiffPart> {
    todo!()
}

pub fn merge(_base: &str, _mine: &str, _theirs: &str) -> MergeResult {
    todo!()
}

pub fn resolve_merge(_base: &str, _mine: &str, _theirs: &str, _choices: &[MergeChoice]) -> String {
    todo!()
}
