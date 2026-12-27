use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use sakuban_core::Leftovers;

use super::checkout::folder_in;
use super::guarded::Git;
use super::store::plain;
use super::work::{TempDir, real};
use crate::git::{SAKUBAN_COMMIT_CONFIG, commit_identity_env};
use crate::{Fallible, failed};

const CHANGED: [&str; 5] = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames"];
pub(crate) const OTHERS: [&str; 4] = ["ls-files", "--others", "--exclude-standard", "-z"];
const ARRIVALS: [&str; 6] = ["checkout: ", "clone: ", "reset: ", "branch: ", "fetch", "initial pull"];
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

fn is_folder(place: &Path) -> bool {
    place.symlink_metadata().is_ok_and(|info| info.is_dir())
}

fn is_repository(folder: &Path, path: &str) -> bool {
    let place = folder.join(path);
    is_folder(&place) && place.join(".git").symlink_metadata().is_ok()
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) struct Listed {
    pub repositories: Vec<String>,
    pub former: Vec<String>,
    pub hidden: Vec<String>,
    pub around_files: Vec<String>,
}

pub(crate) fn listed_in(git: &Git) -> Fallible<Listed> {
    let mut found = Listed::default();
    let listed = git.ok(&["ls-files", "--stage", "-v", "-z"])?;
    let mut folders = BTreeSet::new();
    for (about, path) in listed.split('\0').filter_map(|entry| entry.split_once('\t')) {
        let place = git.folder().join(path);
        folders.extend(Path::new(path).ancestors().skip(1).filter_map(Path::to_str).filter(|folder| !folder.is_empty()));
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
    found.around_files = folders.into_iter().filter(|folder| is_repository(git.folder(), folder)).map(str::to_owned).collect();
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

pub(crate) fn index_of(git: &Git) -> Fallible<PathBuf> {
    Ok(git.folder().join(git.ok(&["rev-parse", "--git-path", "index"])?))
}

pub(crate) fn status_of(git: &Git, listed: &Listed) -> Fallible<Vec<(String, String)>> {
    let changed = if listed.former.is_empty() && listed.hidden.is_empty() {
        git.ok(&CHANGED)?
    } else {
        let (folder, own) = (TempDir::new("look")?, index_of(git)?);
        let index = folder.file("index");
        fs::copy(&own, &index).map_err(|error| failed(format!("{}: {}", own.display(), plain(&error))))?;
        let open = git.clone().with("GIT_INDEX_FILE", index);
        lay_open(&open, &listed.former, &listed.hidden)?;
        open.ok(&CHANGED)?
    };
    let entries = changed.split('\0').filter_map(|entry| entry.split_at_checked(3)).map(|(how, path)| (how.trim_end().to_owned(), path.to_owned()));
    Ok(entries.filter(|(_, path)| !listed.former.contains(path)).collect())
}

pub(crate) fn repository_at(git: &Git, path: &str) -> Fallible<Git> {
    Git::of_an_agent(&folder_in(git.folder(), path)?)
}

fn is_arrival(how: &str) -> bool {
    let is_fast_forward = how.starts_with("merge ") || how.starts_with("pull");
    ARRIVALS.iter().any(|arrival| how.starts_with(arrival)) || (is_fast_forward && how.ends_with(": Fast-forward"))
}

fn has_commits_made_here(git: &Git) -> Fallible<bool> {
    let unpushed = git.ok(&["rev-list", "--all", "--not", "--remotes"])?;
    if unpushed.is_empty() {
        return Ok(false);
    }
    let moves = git.ok(&["log", "--walk-reflogs", "--all", "--format=%H %gD %gs"])?;
    let moves = moves.lines().filter_map(|line| line.split_once(' ').and_then(|(commit, rest)| rest.split_once(' ').map(|(name, how)| (commit, name, how))));
    let moves = moves.collect::<Vec<_>>();
    let is_stashed = moves.iter().any(|(_, name, _)| name.starts_with("refs/stash@"));
    let made = moves.iter().filter(|(_, _, how)| !is_arrival(how)).map(|(commit, ..)| *commit).collect::<HashSet<_>>();
    Ok(moves.is_empty() || is_stashed || unpushed.lines().any(|commit| made.contains(commit)))
}

fn has_commits_only_here(outer: &Git, own: &Git) -> Fallible<bool> {
    let common = real(&own.folder().join(own.ok(&["rev-parse", "--git-common-dir"])?));
    let goes_too = [own.folder().to_path_buf(), modules_of(outer)?].iter().any(|folder| common.starts_with(real(folder)));
    if goes_too { has_commits_made_here(own) } else { Ok(!own.ok(&["rev-list", "-1", "HEAD", "--not", "--glob=refs/*"])?.is_empty()) }
}

fn modules_of(git: &Git) -> Fallible<PathBuf> {
    Ok(PathBuf::from(git.ok(&["rev-parse", "--absolute-git-dir"])?).join("modules"))
}

fn stored_below(folder: &Path, name: &str, found: &mut Vec<(String, PathBuf)>) {
    for entry in fs::read_dir(folder).into_iter().flatten().flatten().filter(|entry| is_folder(&entry.path())) {
        let (path, name) = (entry.path(), format!("{name}{}", entry.file_name().to_string_lossy()));
        if path.join("HEAD").exists() && path.join("objects").exists() {
            stored_below(&path.join("modules"), &format!("{name}/"), found);
            found.push((name, path));
        } else {
            stored_below(&path, &format!("{name}/"), found);
        }
    }
}

pub(crate) fn submodules_with_work(git: &Git) -> Fallible<Vec<String>> {
    let mut stored = Vec::new();
    stored_below(&modules_of(git)?, "", &mut stored);
    let has_work = |folder: &Path| Git::stored_by_an_agent(folder).and_then(|own| has_commits_made_here(&own)).unwrap_or(true);
    Ok(stored.into_iter().filter(|(_, folder)| has_work(folder)).map(|(name, _)| name).collect())
}

pub(crate) fn changed_in(git: &Git) -> Fallible<Vec<String>> {
    let listed = listed_in(git)?;
    let mut files = status_of(git, &listed)?.into_iter().map(|(_, path)| path).collect::<Vec<_>>();
    let is_changed = |path: &String| !repository_at(git, path).and_then(|own| changed_in(&own)).is_ok_and(|files| files.is_empty());
    files.extend(listed.repositories.into_iter().filter(|path| !files.contains(path)).filter(is_changed).collect::<Vec<_>>());
    Ok(files)
}

pub(crate) fn unsaved_in(git: &Git) -> Fallible<Vec<String>> {
    let listed = listed_in(git)?;
    let has_work = |path: &String| repository_at(git, path).and_then(|own| has_commits_only_here(git, &own)).unwrap_or(true);
    let inside = listed.repositories.into_iter().filter(|path| is_only_here(git, path)).chain(listed.around_files.into_iter().filter(has_work));
    let mut files = changed_in(git)?;
    for path in inside.chain(submodules_with_work(git)?) {
        if !files.contains(&path) {
            files.push(path);
        }
    }
    Ok(files)
}

pub(crate) fn is_only_here(git: &Git, path: &str) -> bool {
    let is_saved = |own: Git| Ok(!has_commits_only_here(git, &own)? && unsaved_in(&own)?.is_empty());
    !repository_at(git, path).and_then(is_saved).unwrap_or(false)
}

pub(crate) fn add_all(git: &Git) -> Fallible<()> {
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

pub(crate) fn only_staged_in(git: &Git) -> Fallible<Vec<String>> {
    let is_nowhere_else = |how: &str| matches!(how.as_bytes(), [b'A' | b'M' | b'T', b'D' | b'M' | b'T']);
    Ok(status_of(git, &listed_in(git)?)?.into_iter().filter(|(how, _)| is_nowhere_else(how)).map(|(_, path)| path).collect())
}

fn commit_staged(git: &Git, message: &str) -> Fallible<()> {
    let git = git.clone().with_all(commit_identity_env(git.folder())?);
    git.feed(&[SAKUBAN_COMMIT_CONFIG.as_slice(), &["commit", "--no-verify", "--quiet", "-F", "-"]].concat(), message).map(drop)
}

fn commit_all(git: &Git, message: &str) -> Fallible<()> {
    if !only_staged_in(git)?.is_empty() {
        commit_staged(git, &message.replacen('\n', ", as it was staged\n", 1))?;
    }
    let added = add_all(git);
    if !git.holds(&["diff", "--cached", "--quiet"])? {
        commit_staged(git, message)?;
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
    let mut stored = submodules_with_work(git).unwrap_or_default();
    stored.retain(|name| files.contains(name) && !is_repository(git.folder(), name));
    let is_told = |path: &String| is_repository(git.folder(), path) || stored.contains(path) || submodules.iter().any(|folder| is_below(path, folder));
    let has_others = !files.iter().all(is_told);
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
        the_ones(
            &stored,
            "is a submodule with commits that are on no remote, and `git submodule update --init` checks it out again",
            "are submodules with commits that are on no remote, and `git submodule update --init` checks them out again",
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
