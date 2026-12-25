use std::path::{Path, PathBuf};

use sakuban_core::{GitState, RepositoryState};

use crate::Fallible;
use crate::context::Context;

pub const SAKUBAN_COMMIT_CONFIG: [&str; 4] = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RepoOperation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RepoPaths {
    pub toplevel: PathBuf,
    pub common_dir: PathBuf,
    pub git_dir: PathBuf,
    pub prefix: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RepoInfo {
    pub paths: RepoPaths,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub operation: Option<RepoOperation>,
}

#[derive(Clone, Debug, Default)]
pub struct GitOptions<'a> {
    pub input: Option<&'a str>,
    pub env: &'a [(&'a str, Option<&'a str>)],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitOutput {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub code: i32,
}

pub fn git(_cwd: &Path, _args: &[&str], _options: &GitOptions<'_>) -> Fallible<GitOutput> {
    todo!()
}

pub fn git_ok(_cwd: &Path, _args: &[&str]) -> Fallible<String> {
    todo!()
}

pub fn git_retry(_cwd: &Path, _args: &[&str], _options: &GitOptions<'_>) -> Fallible<String> {
    todo!()
}

pub fn with_repo_lock<T>(_key: &Path, _task: impl FnOnce() -> T) -> T {
    todo!()
}

pub fn repo_info(_root: &Path) -> Fallible<Option<RepoInfo>> {
    todo!()
}

pub fn repository_paths(_root: &Path) -> Fallible<Option<RepoPaths>> {
    todo!()
}

pub fn spec_repo_path(_ctx: &Context, _repo: &RepoPaths) -> String {
    todo!()
}

pub fn repository_state(_ctx: &Context, _repo: Option<&RepoInfo>) -> Fallible<RepositoryState> {
    todo!()
}

pub fn read_git_state(_ctx: &Context, _repo: Option<&RepoInfo>) -> Fallible<Option<GitState>> {
    todo!()
}

pub fn commit_identity_env(_cwd: &Path) -> Fallible<Vec<(String, String)>> {
    todo!()
}

pub fn read_blobs(_cwd: &Path, _specs: &[String]) -> Fallible<Vec<Option<String>>> {
    todo!()
}
