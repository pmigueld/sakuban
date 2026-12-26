use std::path::Path;

use sakuban_core::{ApiError, Leftovers};

use super::checkout::folder_in;
use super::guarded::Git;
use super::work::{Checked, TempDir};
use crate::Fallible;
use crate::git::{SAKUBAN_COMMIT_CONFIG, commit_identity_env};

const CHANGED: [&str; 5] = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"];
const OTHERS: [&str; 4] = ["ls-files", "--others", "--exclude-standard", "-z"];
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

pub(crate) fn repositories_in(git: &Git) -> Fallible<Vec<String>> {
    let listed = git.ok(&["ls-files", "--stage", "-z"])?;
    Ok(links_in(&listed).filter(|path| is_repository(git.folder(), path)).map(str::to_owned).collect())
}

fn links_in(listed: &str) -> impl Iterator<Item = &str> {
    listed.split('\0').filter(|entry| entry.starts_with(LINK)).filter_map(|entry| entry.split_once('\t')).map(|(_, path)| path)
}

fn is_repository(folder: &Path, path: &str) -> bool {
    folder.join(path).join(".git").symlink_metadata().is_ok()
}

fn repository_at(git: &Git, path: &str) -> Fallible<Git> {
    Git::of_an_agent(&folder_in(git.folder(), path)?)
}

fn is_saved(repository: &Git) -> Fallible<bool> {
    let only_here = repository.ok(&["rev-list", "-1", "--all", "--not", "--remotes"])?;
    Ok(only_here.is_empty() && unsaved_in(repository)?.is_empty())
}

pub(crate) fn changed_in(git: &Git) -> Fallible<Vec<String>> {
    let changed = git.ok(&CHANGED)?;
    let mut files = changed.split('\0').filter_map(|entry| entry.get(3..)).map(str::to_owned).collect::<Vec<_>>();
    let is_changed = |path: &String| !repository_at(git, path).and_then(|own| changed_in(&own)).is_ok_and(|files| files.is_empty());
    files.extend(repositories_in(git)?.into_iter().filter(|path| !files.contains(path)).filter(is_changed).collect::<Vec<_>>());
    Ok(files)
}

pub(crate) fn unsaved_in(git: &Git) -> Fallible<Vec<String>> {
    let mut files = changed_in(git)?;
    files.extend(repositories_in(git)?.into_iter().filter(|path| !files.contains(path)).filter(|path| is_only_here(git, path)).collect::<Vec<_>>());
    Ok(files)
}

fn is_only_here(git: &Git, repository: &str) -> bool {
    !repository_at(git, repository).and_then(|repository| is_saved(&repository)).unwrap_or(false)
}

fn add_all(git: &Git) -> Fallible<()> {
    let others = git.ok(&OTHERS)?;
    let new = others.split('\0').filter_map(|path| path.strip_suffix('/')).map(str::to_owned);
    let repositories = repositories_in(git)?.into_iter().chain(new).collect::<Vec<_>>();
    let left_out = repositories.iter().map(|path| format!(":(exclude,top,literal){path}")).collect::<Vec<_>>();
    let files = [&["add", "-A", "--ignore-errors", "--", "."], left_out.iter().map(String::as_str).collect::<Vec<_>>().as_slice()].concat();
    let added = git.retry(&files);
    let has_commit = |path: &&String| repository_at(git, path).and_then(|own| own.commit("HEAD^{commit}")).is_ok_and(|head| head.is_some());
    let linked = repositories.iter().filter(has_commit).map(|path| format!("{path}\0")).collect::<String>();
    if !linked.is_empty() {
        git.feed(&["update-index", "--add", "-z", "--stdin"], &linked)?;
    }
    added.map(drop)
}

fn commit_all(git: &Git, message: &str) -> Fallible<()> {
    let added = add_all(git);
    if !git.holds(&["diff", "--cached", "--quiet"])? {
        let git = git.clone().with_all(commit_identity_env(git.folder())?);
        git.feed(&[SAKUBAN_COMMIT_CONFIG.as_slice(), &["commit", "--no-verify", "--quiet", "-F", "-"]].concat(), message)?;
    }
    added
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

pub(crate) fn save(git: &Git, message: &str) -> Fallible<Kept> {
    if unsaved_in(git)?.is_empty() {
        return Ok(Kept::default());
    }
    let head = || git.commit("HEAD^{commit}");
    let before = head()?;
    let trouble = commit_all(git, message).err().map(|error| error.to_string());
    let files = unsaved_in(git)?;
    let left = (!files.is_empty()).then(|| Left { why: why_not_taken(git.folder(), &files, trouble), files });
    Ok(Kept { commit: head()?.filter(|after| before.as_ref() != Some(after)), left, elsewhere: None })
}

pub(crate) fn as_a_commit(git: &Git, own_index: &Path, (from, tip): (&str, &str), message: &str, checked: Checked) -> Fallible<String> {
    let folder = TempDir::new("aside")?;
    let index = folder.file("index");
    let aside = git.clone().with("GIT_INDEX_FILE", index.as_str());
    if std::fs::copy(own_index, &index).is_err() {
        aside.ok(&["read-tree", tip])?;
    }
    let trouble = add_all(&aside).err().map(|error| error.to_string());
    let others = aside.ok(&OTHERS)?;
    let mut missed = others.split('\0').filter(|path| !path.is_empty()).map(str::to_owned).collect::<Vec<_>>();
    if checked == Checked::ToItsEnd {
        missed.retain(|path| !is_repository(git.folder(), path));
    } else {
        let before = git.ok(&["ls-tree", "-r", "-z", from])?;
        let stays = |path: &String| links_in(&before).any(|before| before == path);
        missed.extend(repositories_in(&aside)?.into_iter().filter(|path| !stays(path) && is_only_here(git, path)));
    }
    if !missed.is_empty() {
        let why = why_not_taken(git.folder(), &missed, trouble);
        return Err(ApiError::Refused(format!("{} could not be kept, so nothing was undone: {why}", named(&missed))));
    }
    let tree = aside.ok(&["write-tree"])?;
    git.clone().with_all(commit_identity_env(git.folder())?).ok(&["commit-tree", "--no-gpg-sign", "-p", tip, "-m", message, &tree])
}
