use std::path::Path;

use sakuban_core::Leftovers;

use super::checkout::folder_in;
use super::diffs::resolve_commit;
use crate::Fallible;
use crate::git::{GitOptions, SAKUBAN_COMMIT_CONFIG, commit_identity_env, git, git_ok, git_ok_with, git_retry};

const NOTHING: GitOptions<'static> = GitOptions { input: None, env: &[] };
const CHANGED: [&str; 6] = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=none"];
const LINK: &str = "160000 ";
const NAMED: usize = 5;
const KEPT_NAMES: usize = 50;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Left {
    pub files: Vec<String>,
    pub why: String,
}

#[derive(Debug, Default)]
pub(crate) struct Kept {
    pub commit: Option<String>,
    pub left: Option<Left>,
    pub elsewhere: Option<String>,
}

impl Left {
    pub fn named(&self) -> String {
        named(&self.files)
    }

    pub fn note(&self) -> Leftovers {
        let files = self.files.iter().take(KEPT_NAMES).cloned().collect::<Vec<_>>();
        Leftovers::Uncommitted { why: self.why.clone(), more: self.files.len() - files.len(), files }
    }
}

pub(crate) fn named(files: &[String]) -> String {
    let shown = files.iter().take(NAMED).map(String::as_str).collect::<Vec<_>>().join(", ");
    match files.len().saturating_sub(NAMED) {
        0 => shown,
        more => format!("{shown} and {more} more"),
    }
}

pub(crate) fn borrowed(env: &[(String, String)]) -> Vec<(&str, Option<&str>)> {
    env.iter().map(|(key, value)| (key.as_str(), Some(value.as_str()))).collect()
}

pub(crate) fn repositories_in(folder: &Path) -> Fallible<Vec<String>> {
    let listed = git_ok(folder, &["ls-files", "--stage", "-z"])?;
    let links = listed.split('\0').filter(|entry| entry.starts_with(LINK)).filter_map(|entry| entry.split_once('\t'));
    Ok(links.map(|(_, path)| path.to_owned()).filter(|path| is_repository(folder, path)).collect())
}

fn is_repository(folder: &Path, path: &str) -> bool {
    folder.join(path).join(".git").symlink_metadata().is_ok()
}

fn is_saved(repository: &Path) -> Fallible<bool> {
    let only_here = git_ok(repository, &["rev-list", "-1", "--all", "--not", "--remotes"])?;
    Ok(only_here.is_empty() && unsaved_in(repository)?.is_empty())
}

pub(crate) fn unsaved_in(worktree: &Path) -> Fallible<Vec<String>> {
    let changed = git_ok(worktree, &CHANGED)?;
    let mut files = changed.split('\0').filter_map(|entry| entry.get(3..)).map(str::to_owned).collect::<Vec<_>>();
    for path in repositories_in(worktree)? {
        let saved = folder_in(worktree, &path).and_then(|repository| is_saved(&repository));
        if !files.contains(&path) && !saved.unwrap_or(false) {
            files.push(path);
        }
    }
    Ok(files)
}

fn commit_all(worktree: &Path, message: &str) -> Fallible<()> {
    let added = git_retry(worktree, &["add", "-A", "--ignore-errors"], &NOTHING);
    if !git(worktree, &["diff", "--cached", "--quiet"], &NOTHING)?.success() {
        let identity = commit_identity_env(worktree)?;
        let args = [SAKUBAN_COMMIT_CONFIG.as_slice(), &["commit", "--no-verify", "--quiet", "-F", "-"]].concat();
        let options = GitOptions { input: Some(message), env: &borrowed(&identity) };
        if added.is_ok() {
            git_retry(worktree, &args, &options)?
        } else {
            git_ok_with(worktree, &args, &options)?
        };
    }
    added.map(drop)
}

pub(crate) fn why_not_taken(worktree: &Path, files: &[String], said: Option<String>) -> String {
    let own = files.iter().filter(|path| is_repository(worktree, path)).map(|path| path.trim_end_matches('/').to_owned()).collect::<Vec<_>>();
    let of_its_own = match own.as_slice() {
        [] => None,
        [one] => Some(format!("{one} is a repository of its own, and what is in it is on no remote")),
        many => Some(format!("{} are repositories of their own, and what is in them is on no remote", named(many))),
    };
    let first_line = |said: String| said.lines().next().map(|line| line.trim_end_matches('.').to_owned());
    match of_its_own {
        Some(why) if own.len() == files.len() => why,
        of_its_own => said.and_then(first_line).or(of_its_own).unwrap_or_else(|| "they were changed again meanwhile".into()),
    }
}

pub(crate) fn save(worktree: &Path, message: &str) -> Fallible<Kept> {
    if unsaved_in(worktree)?.is_empty() {
        return Ok(Kept::default());
    }
    let head = || resolve_commit(worktree, "HEAD^{commit}");
    let before = head()?;
    let trouble = commit_all(worktree, message).err().map(|error| error.to_string());
    let files = unsaved_in(worktree)?;
    let left = (!files.is_empty()).then(|| Left { why: why_not_taken(worktree, &files, trouble), files });
    Ok(Kept { commit: head()?.filter(|after| before.as_ref() != Some(after)), left, elsewhere: None })
}
