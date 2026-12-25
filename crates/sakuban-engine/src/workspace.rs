use std::path::PathBuf;
use std::sync::Arc;

use sakuban_core::{SpecFile, SpecWorkspace};

use crate::Fallible;
use crate::context::Context;

#[derive(Default)]
pub struct SpecMemory;

#[derive(Clone, Debug, PartialEq)]
pub struct RenameResult {
    pub file: SpecFile,
    pub rewritten: Vec<SpecFile>,
    pub skipped: Vec<String>,
}

pub(crate) fn is_markdown(path: &str) -> bool {
    path.len() >= 3 && path.as_bytes()[path.len() - 3..].eq_ignore_ascii_case(b".md")
}

pub fn safe_spec_path(_input: &str) -> Fallible<String> {
    todo!()
}

pub fn resolve_inside_spec(_ctx: &Context, _path: &str) -> Fallible<PathBuf> {
    todo!()
}

pub fn workspace_of(_ctx: &Context, _files: &[SpecFile]) -> Arc<SpecWorkspace> {
    todo!()
}

pub fn list_spec_files(_ctx: &Context) -> Fallible<Vec<SpecFile>> {
    todo!()
}

pub fn read_spec_file(_ctx: &Context, _path: &str) -> Fallible<Option<SpecFile>> {
    todo!()
}

pub fn write_spec_file(_ctx: &Context, _path: &str, _content: &str, _base_hash: Option<&str>) -> Fallible<SpecFile> {
    todo!()
}

pub fn rename_chapter(_ctx: &Context, _from: &str, _to: &str) -> Fallible<RenameResult> {
    todo!()
}

pub fn delete_spec_file(_ctx: &Context, _path: &str, _base_hash: &str) -> Fallible<()> {
    todo!()
}

pub fn spec_change<T>(_ctx: &Context, _task: impl FnOnce() -> T) -> T {
    todo!()
}
