use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use sakuban_core::{ApiError, Commit, GitState};

use crate::Fallible;
use crate::context::Context;

pub const COMMIT_FORMAT: &str = "%H%x1f%h%x1f%an%x1f%aI%x1f%s";

pub const SAKUBAN_COMMIT_CONFIG: [&str; 4] = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RepoOperation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

impl RepoOperation {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Merge => "merge",
            Self::Rebase => "rebase",
            Self::CherryPick => "cherry-pick",
            Self::Revert => "revert",
        }
    }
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

pub fn read_git_state(_ctx: &Context, _repo: Option<&RepoInfo>) -> Fallible<Option<GitState>> {
    todo!()
}

pub fn commit_identity_env(_cwd: &Path) -> Fallible<Vec<(String, String)>> {
    todo!()
}

pub fn read_blobs(_cwd: &Path, _specs: &[String]) -> Fallible<Vec<Option<String>>> {
    todo!()
}

pub fn git_is_missing(_error: &ApiError) -> bool {
    todo!()
}

pub fn repo_info_uncached(_root: &Path) -> Fallible<Option<RepoInfo>> {
    todo!()
}

pub fn existing_refs(_cwd: &Path, _refs: &[&str]) -> Fallible<BTreeSet<String>> {
    todo!()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeadTree {
    pub head: String,
    pub tree: String,
    pub branch: Option<String>,
}

pub fn head_tree_and_branch(_cwd: &Path) -> Fallible<HeadTree> {
    todo!()
}

pub fn repository_mark(_root: &Path, _repo: Option<&RepoInfo>) -> String {
    todo!()
}

pub fn worktree_status(_ctx: &Context) -> Fallible<Option<(RepoInfo, GitState)>> {
    todo!()
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UserIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
}

pub fn user_identity(_cwd: &Path) -> Fallible<UserIdentity> {
    todo!()
}

pub fn parse_commit_line(_line: &str) -> Option<Commit> {
    todo!()
}
