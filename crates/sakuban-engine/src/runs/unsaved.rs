use std::fs;
use std::path::Path;

use sakuban_core::{ApiError, Leftovers};

use super::checkout::folder_in;
use super::guarded::Git;
use super::store::plain;
use super::work::{Checked, TempDir};
use crate::git::{SAKUBAN_COMMIT_CONFIG, commit_identity_env};
use crate::{Fallible, failed};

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
    listed_in(git).map(|listed| listed.repositories)
}

fn links_in(listed: &str) -> impl Iterator<Item = &str> {
    listed.split('\0').filter(|entry| entry.starts_with(LINK)).filter_map(|entry| entry.split_once('\t')).map(|(_, path)| path)
}

fn is_folder(place: &Path) -> bool {
    place.symlink_metadata().is_ok_and(|info| info.is_dir())
}

fn is_repository(folder: &Path, path: &str) -> bool {
    let place = folder.join(path);
    is_folder(&place) && place.join(".git").symlink_metadata().is_ok()
}

#[derive(Default)]
struct Listed {
    repositories: Vec<String>,
    former: Vec<String>,
    hidden: Vec<String>,
}

fn listed_in(git: &Git) -> Fallible<Listed> {
    let mut found = Listed::default();
    let listed = git.ok(&["ls-files", "--stage", "-v", "-z"])?;
    for (about, path) in listed.split('\0').filter_map(|entry| entry.split_once('\t')) {
        let place = git.folder().join(path);
        let is_link = about.get(2..).is_some_and(|about| about.starts_with(LINK));
        let is_hidden = about.starts_with(|tag: char| tag == 'S' || tag.is_ascii_lowercase());
        if is_link && is_repository(git.folder(), path) {
            found.repositories.push(path.to_owned());
        } else if is_link && is_folder(&place) && fs::read_dir(&place).is_ok_and(|mut inside| inside.next().is_some()) {
            found.former.push(path.to_owned());
        } else if !is_link && is_hidden && place.symlink_metadata().is_ok() {
            found.hidden.push(path.to_owned());
        }
    }
    Ok(found)
}

fn lay_open(git: &Git, former: &[String], hidden: &[String]) -> Fallible<()> {
    for (how, paths) in [("--force-remove", former), ("--no-assume-unchanged", hidden), ("--no-skip-worktree", hidden)] {
        if !paths.is_empty() {
            git.feed(&["update-index", how, "-z", "--stdin"], &paths.iter().map(|path| format!("{path}\0")).collect::<String>())?;
        }
    }
    Ok(())
}

fn submodules_of(git: &Git) -> Fallible<Vec<String>> {
    let named = git.run(&["config", "--file", ".gitmodules", "-z", "--get-regexp", r"^submodule\..*\.path$"])?.text();
    Ok(named.split('\0').filter_map(|entry| entry.split_once('\n')).map(|(_, path)| path.trim_end_matches('/').to_owned()).collect())
}

fn status_of(git: &Git, listed: &Listed) -> Fallible<Vec<String>> {
    let changed = if listed.former.is_empty() && listed.hidden.is_empty() {
        git.ok(&CHANGED)?
    } else {
        let (folder, own) = (TempDir::new("look")?, git.folder().join(git.ok(&["rev-parse", "--git-path", "index"])?));
        let index = folder.file("index");
        fs::copy(&own, &index).map_err(|error| failed(format!("{}: {}", own.display(), plain(&error))))?;
        let open = git.clone().with("GIT_INDEX_FILE", index);
        lay_open(&open, &listed.former, &listed.hidden)?;
        open.ok(&CHANGED)?
    };
    let paths = changed.split('\0').filter_map(|entry| entry.get(3..)).map(str::to_owned);
    Ok(paths.filter(|path| !listed.former.contains(path)).collect())
}

fn repository_at(git: &Git, path: &str) -> Fallible<Git> {
    Git::of_an_agent(&folder_in(git.folder(), path)?)
}

fn is_saved(repository: &Git) -> Fallible<bool> {
    let only_here = repository.ok(&["rev-list", "-1", "--all", "--not", "--remotes"])?;
    Ok(only_here.is_empty() && unsaved_in(repository)?.is_empty())
}

pub(crate) fn changed_in(git: &Git) -> Fallible<Vec<String>> {
    let listed = listed_in(git)?;
    let mut files = status_of(git, &listed)?;
    let is_changed = |path: &String| !repository_at(git, path).and_then(|own| changed_in(&own)).is_ok_and(|files| files.is_empty());
    files.extend(listed.repositories.into_iter().filter(|path| !files.contains(path)).filter(is_changed).collect::<Vec<_>>());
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
    let (listed, submodules) = (listed_in(git)?, submodules_of(git)?);
    let former = listed.former.into_iter().filter(|path| !submodules.contains(path)).collect::<Vec<_>>();
    lay_open(git, &former, &listed.hidden)?;
    let others = git.ok(&OTHERS)?;
    let new = others.split('\0').filter_map(|path| path.strip_suffix('/')).map(str::to_owned);
    let repositories = listed.repositories.into_iter().chain(new).collect::<Vec<_>>();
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

fn the_ones(paths: &[String], one: &str, many: &str) -> Option<String> {
    match paths {
        [] => None,
        [path] => Some(format!("{path} {one}")),
        paths => Some(format!("{} {many}", named(paths))),
    }
}

pub(crate) fn why_not_taken(git: &Git, files: &[String], said: Option<String>) -> String {
    let own = files.iter().filter(|path| is_repository(git.folder(), path)).map(|path| path.trim_end_matches('/').to_owned()).collect::<Vec<_>>();
    let is_below = |path: &String, folder: &String| path.strip_prefix(folder.as_str()).is_some_and(|rest| rest.starts_with('/'));
    let mut submodules = submodules_of(git).unwrap_or_default();
    submodules.retain(|folder| !is_repository(git.folder(), folder) && files.iter().any(|path| is_below(path, folder)));
    let has_others = files.iter().any(|path| !is_repository(git.folder(), path) && !submodules.iter().any(|folder| is_below(path, folder)));
    let first_line = said.as_deref().and_then(|said| said.lines().next()).map(|line| line.trim_end_matches('.').to_owned());
    let others = has_others.then(|| first_line.unwrap_or_else(|| "they were changed again meanwhile".into()));
    let reasons = [
        others,
        the_ones(&own, "is a repository of its own, and what is in it is on no remote", "are repositories of their own, and what is in them is on no remote"),
        the_ones(
            &submodules,
            "is a submodule that is not checked out, so its folder cannot hold files of this repository",
            "are submodules that are not checked out, so their folders cannot hold files of this repository",
        ),
    ];
    reasons.into_iter().flatten().collect::<Vec<_>>().join("; ")
}

pub(crate) fn save(git: &Git, message: &str) -> Fallible<Kept> {
    if unsaved_in(git)?.is_empty() {
        return Ok(Kept::default());
    }
    let head = || git.commit("HEAD^{commit}");
    let before = head()?;
    let trouble = commit_all(git, message).err().map(|error| error.to_string());
    let files = unsaved_in(git)?;
    let left = (!files.is_empty()).then(|| Left { why: why_not_taken(git, &files, trouble), files });
    Ok(Kept { commit: head()?.filter(|after| before.as_ref() != Some(after)), left, elsewhere: None })
}

pub(crate) fn as_a_commit(git: &Git, own_index: &Path, (from, tip): (&str, &str), message: &str, checked: Checked) -> Fallible<String> {
    let folder = TempDir::new("aside")?;
    let index = folder.file("index");
    let aside = git.clone().with("GIT_INDEX_FILE", index.as_str());
    if fs::copy(own_index, &index).is_err() {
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
        let why = why_not_taken(git, &missed, trouble);
        return Err(ApiError::Refused(format!("{} could not be kept, so nothing was undone: {why}", named(&missed))));
    }
    let tree = aside.ok(&["write-tree"])?;
    git.clone().with_all(commit_identity_env(git.folder())?).ok(&["commit-tree", "--no-gpg-sign", "-p", tip, "-m", message, &tree])
}
