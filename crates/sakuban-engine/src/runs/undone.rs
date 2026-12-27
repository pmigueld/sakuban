use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use sakuban_core::ApiError;

use super::checkout::folder_in;
use super::guarded::Git;
use super::store::plain;
use super::unsaved::{
    Listed, OTHERS, add_all, index_of, is_only_here, listed_in, named, only_staged_in, repository_at, status_of, submodules_with_work, why_not_taken,
};
use super::work::TempDir;
use crate::git::commit_identity_env;
use crate::{Fallible, failed};

const WHOLE: [&str; 5] = ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored"];
const SHORT: usize = 12;

pub(crate) struct Back<'a> {
    pub git: &'a Git,
    pub run: &'a str,
    pub branch: &'a str,
    pub from: &'a str,
    pub tip: &'a str,
}

#[derive(Debug, Default)]
pub(crate) struct Undone {
    pub kept: Option<String>,
    pub has_commits: bool,
    pub left: Vec<String>,
}

fn names_for(run: &str) -> String {
    format!("refs/sakuban/undone/{run}")
}

fn short(commit: &str) -> &str {
    commit.get(..SHORT).unwrap_or(commit)
}

fn listed(paths: &str) -> impl Iterator<Item = &str> {
    paths.split('\0').filter(|path| !path.is_empty())
}

pub(crate) fn nothing_undone(why: &str) -> ApiError {
    ApiError::Refused(format!("{}, so nothing was undone", why.lines().next().unwrap_or_default().trim_end_matches('.')))
}

pub(crate) fn forget(repository: &Git, run: &str) -> Fallible<()> {
    let names = repository.ok(&["for-each-ref", "--format=delete %(refname)", &names_for(run)])?;
    if names.is_empty() { Ok(()) } else { repository.feed(&["update-ref", "--stdin"], &format!("{names}\n")).map(drop) }
}

impl Back<'_> {
    fn new_repositories(&self, aside: &Git) -> Fallible<Vec<String>> {
        let before = self.git.ok(&["ls-tree", "-r", "-z", self.from])?;
        let stays =
            |path: &String| listed(&before).filter_map(|entry| entry.split_once('\t')).any(|(about, before)| about.contains(" commit ") && before == path);
        Ok(listed_in(aside)?.repositories.into_iter().filter(|path| !stays(path)).collect())
    }

    fn is_all_in_commits(&self, path: &str) -> Fallible<bool> {
        let own = repository_at(self.git, path)?;
        let is_plain = own.ok(&WHOLE)?.is_empty() && own.commit("refs/stash")?.is_none();
        Ok(is_plain && listed_in(&own)? == Listed::default() && submodules_with_work(&own)?.is_empty())
    }

    fn missed(&self, aside: &Git, new: &[String]) -> Fallible<Vec<String>> {
        let mut missed =
            [aside.ok(&["diff-files", "--name-only", "-z"])?, aside.ok(&OTHERS)?].iter().flat_map(|paths| listed(paths)).map(str::to_owned).collect::<Vec<_>>();
        missed.extend(new.iter().filter(|path| !self.is_all_in_commits(path).unwrap_or(false)).cloned());
        missed.sort();
        missed.dedup();
        Ok(missed)
    }

    fn commit(&self, tree: &str, parent: &str, what: &str) -> Fallible<String> {
        if self.git.commit(&format!("{parent}^{{tree}}"))?.as_deref() == Some(tree) {
            return Ok(parent.to_owned());
        }
        let message = format!("Sakuban: {what} the worktree of run {} before its check was undone", self.run);
        let author = self.git.clone().with_all(commit_identity_env(self.git.folder())?);
        author.ok(&["commit-tree", "--no-gpg-sign", "-p", parent, "-m", &message, tree])
    }

    fn staged(&self, aside: &Git) -> Fallible<Option<String>> {
        let only_staged = only_staged_in(self.git)?;
        if only_staged.is_empty() {
            return Ok(None);
        }
        let tree = aside.ok(&["write-tree"]);
        tree.map(Some).map_err(|error| failed(format!("what was staged of {} could not be kept: {error}", named(&only_staged))))
    }

    fn keep(&self, staged: Option<&str>, tree: &str, new: &[String]) -> Fallible<String> {
        let (git, names) = (self.git, names_for(self.run));
        for path in new.iter().filter(|path| is_only_here(git, path)) {
            let (folder, own) = (folder_in(git.folder(), path)?, repository_at(git, path)?);
            let into = format!("{names}/{}", short(&own.commit("HEAD^{commit}")?.unwrap_or_default()));
            let refs = [format!("+HEAD:{into}/HEAD"), format!("+refs/heads/*:{into}/heads/*"), format!("+refs/tags/*:{into}/tags/*")];
            let fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--", &folder.to_string_lossy()];
            git.retry(&[&fetch, refs.each_ref().map(String::as_str).as_slice()].concat())?;
        }
        let before = staged.map_or_else(|| Ok(self.tip.to_owned()), |staged| self.commit(staged, self.tip, "what was staged in"))?;
        let commit = self.commit(tree, &before, "what was in")?;
        let name = format!("{names}/{}", short(&commit));
        git.retry(&["update-ref", &name, &commit])?;
        Ok(name)
    }

    fn set_branch_back(&self, detached_at: Option<&str>) -> Fallible<()> {
        let (git, name) = (self.git, format!("refs/heads/{}", self.branch));
        git.retry(&["update-ref", "-m", "reset: before the check", &name, self.from, self.tip])?;
        let done = git.ok(&["symbolic-ref", "HEAD", &name]).and_then(|_| git.retry(&["reset", "--quiet"]));
        done.map(drop).inspect_err(|_| {
            let _ = git.retry(&["update-ref", &name, self.tip, self.from]);
            let _ = detached_at.map(|commit| git.retry(&["update-ref", "--no-deref", "HEAD", commit]));
        })
    }

    fn put_files_back(&self, aside: &Git, tree: &str, new: &[String]) -> Fallible<()> {
        let differing = self.git.ok(&["diff-tree", "-r", "-z", "--no-renames", "--name-only", tree, self.from])?;
        let own = Path::new(&index_of(aside)?).to_path_buf();
        let shared = own.with_extension("shared");
        fs::copy(&own, &shared).map_err(|error| failed(format!("{}: {}", own.display(), plain(&error))))?;
        let without = aside.clone().with("GIT_INDEX_FILE", shared.to_string_lossy());
        without.feed(&["update-index", "--force-remove", "-z", "--stdin"], &differing)?;
        let shared = without.ok(&["write-tree"])?;
        aside.ok(&["read-tree", "-m", "-u", tree, &shared])?;
        for path in new {
            let folder = folder_in(self.git.folder(), path)?;
            fs::remove_dir_all(&folder).map_err(|error| failed(format!("{}: {}", folder.display(), plain(&error))))?;
        }
        aside.ok(&["read-tree", "--reset", self.from])?;
        aside.run(&["checkout-index", "--all", "--quiet"]).map(drop)
    }

    pub fn put_back(&self, detached_at: Option<&str>, tell: impl FnOnce(&str)) -> Fallible<Undone> {
        let folder = TempDir::new("aside")?;
        let aside = self.git.clone().with("GIT_INDEX_FILE", folder.file("index"));
        let survey = || {
            match fs::copy(index_of(self.git)?, folder.file("index")) {
                Err(error) if error.kind() != ErrorKind::NotFound => return Err(failed(plain(&error))),
                _ => {}
            }
            let staged = self.staged(&aside)?;
            aside.ok(&["read-tree", "--reset", self.from])?;
            let trouble = add_all(&aside).err().map(|error| error.to_string());
            let new = self.new_repositories(&aside)?;
            let missed = self.missed(&aside, &new).map_err(|error| failed(trouble.clone().unwrap_or_else(|| error.to_string())))?;
            if !missed.is_empty() {
                return Err(failed(format!("{} could not be kept: {}", named(&missed), why_not_taken(self.git, &missed, trouble))));
            }
            Ok((staged, aside.ok(&["write-tree"])?, new))
        };
        let (staged, tree, new) = survey().map_err(|error| nothing_undone(&error.to_string()))?;
        let has_commits = !self.git.ok(&["rev-list", "-1", self.tip, "--not", self.from])?.is_empty();
        let is_as_before = self.git.commit(&format!("{}^{{tree}}", self.from))?.as_ref() == Some(&tree);
        let is_all_known = is_as_before && staged.is_none() && !has_commits;
        let keep = || self.keep(staged.as_deref(), &tree, &new).map_err(|error| nothing_undone(&error.to_string()));
        let kept = if is_all_known { None } else { Some(keep()?) };
        if let Some(name) = &kept {
            tell(name);
        }
        let named_too =
            |error: ApiError| failed(format!("{error}{}", kept.as_ref().map(|name| format!(" (what was there is kept as {name})")).unwrap_or_default()));
        let settled = self.set_branch_back(detached_at).map_err(|error| nothing_undone(&error.to_string()));
        settled.and_then(|()| self.put_files_back(&aside, &tree, &new)).map_err(named_too)?;
        let changed = status_of(self.git, &Listed::default())?;
        let (missing, left) = changed.into_iter().partition::<Vec<_>, _>(|(how, path)| how != "??" && !self.git.folder().join(path).is_dir());
        let paths = |of: Vec<(String, String)>| of.into_iter().map(|(_, path)| path).collect::<Vec<_>>();
        if missing.is_empty() {
            Ok(Undone { kept, has_commits, left: paths(left) })
        } else {
            Err(named_too(failed(format!("{} could not be put back", named(&paths(missing))))))
        }
    }
}
