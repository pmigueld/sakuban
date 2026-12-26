use std::collections::BTreeSet;
use std::fs;
use std::path::Path;

use sakuban_core::Run;
use sakuban_core::text::{compare_utf16, trim};

use super::branch_of;
use crate::git::{GitOptions, GitOutput, RepoPaths, git, git_ok, repo_info_uncached, with_repo_lock};
use crate::runs::{Git, checked_out_at};
use crate::{Fallible, failed};

pub(super) const NO_HOOKS: [&str; 2] = ["-c", "core.hooksPath=/dev/null"];
const QUIET: [&str; 4] = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
const SHOWN: usize = 5;
pub(crate) const DRIVERS: [&str; 5] = ["config", "--includes", "-z", "--get-regexp", r"^filter\..*\.(smudge|clean|process|required)$"];

#[derive(Clone, Copy)]
pub enum Landing<'a> {
    Bundle(&'a Path),
    Ref { repo: &'a Path, name: &'a str },
}

fn driver_name(key: &str) -> Option<&str> {
    let (name, setting) = key.strip_prefix("filter.")?.rsplit_once('.')?;
    (!name.is_empty() && matches!(setting, "smudge" | "clean" | "process" | "required")).then_some(name)
}

pub fn checkout_guards(cwd: &Path) -> Fallible<Vec<String>> {
    guards_against(&git(cwd, &DRIVERS, &GitOptions::default())?)
}

pub(crate) fn guards_against(listed: &GitOutput) -> Fallible<Vec<String>> {
    let (said, none_set) = (listed.text(), listed.code == 1 && listed.stdout.is_empty());
    if !listed.success() && !none_set {
        let detail = trim(&listed.stderr);
        let detail = if detail.is_empty() { format!("exit {}", listed.code) } else { detail.to_owned() };
        return Err(failed(format!("The git settings could not be read, so the checkout is not made: {detail}")));
    }
    let keys = said.split('\0').filter_map(|entry| entry.split('\n').next());
    let mut names: Vec<&str> = keys.filter_map(driver_name).collect::<BTreeSet<_>>().into_iter().collect();
    names.sort_by(|a, b| compare_utf16(a, b));
    let mut guards: Vec<String> = ["-c", "submodule.recurse=false", "-c", "core.fsmonitor=false"].map(str::to_owned).into();
    for name in names {
        if name.contains('=') {
            let name = serde_json::Value::from(name);
            return Err(failed(format!("The filter driver {name} has a name that cannot be turned off, so the checkout is not made")));
        }
        guards.extend(["smudge=", "clean=", "process=", "required=false"].iter().flat_map(|setting| ["-c".to_owned(), format!("filter.{name}.{setting}")]));
    }
    Ok(guards)
}

pub(super) fn reset_to(folder: &Path, commit: &str) -> Fallible<()> {
    let guards = checkout_guards(folder)?;
    let guards: Vec<&str> = guards.iter().map(String::as_str).collect();
    git_ok(folder, &[&NO_HOOKS, guards.as_slice(), &["reset", "--hard", "--quiet", commit]].concat()).map(drop)
}

fn names(listed: &str) -> impl Iterator<Item = &str> {
    listed.split('\0').filter(|name| !name.is_empty())
}

fn some_of(names: &[&str]) -> String {
    let more = names.len().saturating_sub(SHOWN);
    let shown = names.iter().take(SHOWN).copied().collect::<Vec<_>>().join(", ");
    if more == 0 { shown } else { format!("{shown} and {more} more") }
}

fn in_the_way<'a>(others: &'a str, added: &str) -> Vec<&'a str> {
    let added: BTreeSet<&str> = names(added).collect();
    let meets = |other: &&str| {
        let path = other.trim_end_matches('/');
        let below = format!("{path}/");
        Path::new(path).ancestors().any(|part| part.to_str().is_some_and(|part| added.contains(part)))
            || added.range(below.as_str()..).next().is_some_and(|name| name.starts_with(&below))
    };
    names(others).filter(meets).collect()
}

struct Moving<'a> {
    repo: &'a RepoPaths,
    run: &'a Run,
    branch: &'a str,
    landed: Option<&'a str>,
    head: &'a str,
}

impl Moving<'_> {
    fn require_known(&self, tip: &str) -> Fallible<()> {
        let Self { repo, run, branch, landed, head } = *self;
        let known = [Some(head), landed, run.base_commit.as_deref()].contains(&Some(tip));
        if known || git(&repo.toplevel, &["merge-base", "--is-ancestor", tip, head], &GitOptions::default())?.success() {
            return Ok(());
        }
        let short = tip.get(..8).unwrap_or(tip);
        Err(failed(format!(
            "the branch {branch} has commits that did not come from the run, up to {short}. Keep them on another branch and move this one back"
        )))
    }

    fn require_untouched(&self, worktree: &Path) -> Fallible<()> {
        let Self { repo, branch, head, .. } = *self;
        let real = |path: &Path| fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let same = |one: &Path, other: &Path| real(one) == real(other);
        let found = repo_info_uncached(worktree)?;
        let own = found.filter(|found| same(&found.paths.toplevel, worktree) && same(&found.paths.common_dir, &repo.common_dir));
        let own = own.ok_or_else(|| failed(format!("{} is not a worktree of this repository", worktree.display())))?;
        if own.branch.as_deref() != Some(branch) {
            let on = own.branch.map_or_else(|| "no branch".to_owned(), |on| format!("the branch {on}"));
            return Err(failed(format!("the run’s worktree is on {on} and not on {branch}. Switch it back")));
        }
        let tip = own.head.ok_or_else(|| failed(format!("the branch {branch} has no commit")))?;
        self.require_known(&tip)?;
        self.require_clean(worktree, &tip)?;
        let added = git_ok(&repo.toplevel, &["diff-tree", "-r", "-z", "--no-renames", "--name-only", "--diff-filter=A", &tip, head])?;
        let others = if added.is_empty() { String::new() } else { git_ok(worktree, &[&QUIET, ["ls-files", "-z", "--others"].as_slice()].concat())? };
        match in_the_way(&others, &added).as_slice() {
            [] => Ok(()),
            files => Err(failed(format!("files in the run’s worktree are in the way of the work: {}. Move them away", some_of(files)))),
        }
    }

    fn require_clean(&self, worktree: &Path, tip: &str) -> Fallible<()> {
        let only_by_the_author = Some(tip) == self.run.base_commit.as_deref();
        let guards = if only_by_the_author { Vec::new() } else { checkout_guards(worktree)? };
        let guards: Vec<&str> = guards.iter().map(String::as_str).collect();
        let changed = ["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=no", "--ignore-submodules=dirty"];
        let changed = git_ok(worktree, &[&QUIET, guards.as_slice(), &changed].concat())?;
        match names(&changed).filter_map(|entry| entry.get(3..)).collect::<Vec<_>>().as_slice() {
            [] => Ok(()),
            files => Err(failed(format!("files were changed in the run’s worktree: {}. Set the changes aside", some_of(files)))),
        }
    }

    fn move_branch(&self) -> Fallible<()> {
        let Self { repo, branch, head, .. } = *self;
        if let Some(at) = checked_out_at(repo, branch)?.iter().find(|path| path.exists()) {
            return Err(failed(format!("the branch {branch} is checked out at {}. Switch to another one there", at.display())));
        }
        let name = format!("refs/heads/{branch}");
        let tip = Git::of_the_author(&repo.toplevel).commit(&name)?;
        if let Some(tip) = &tip {
            self.require_known(tip)?;
        }
        git_ok(&repo.toplevel, &["update-ref", &name, head, tip.as_deref().unwrap_or_default()]).map(drop)
    }
}

fn settle(repo: &RepoPaths, run: &Run, incoming: &str, landed: Option<&str>) -> Fallible<String> {
    let head = git_ok(&repo.toplevel, &["rev-parse", "--verify", &format!("{incoming}^{{commit}}")])?;
    let moving = Moving { repo, run, branch: branch_of(run)?, landed, head: &head };
    let worktree = run.worktree_path.as_deref().filter(|path| !path.is_empty() && !run.worktree_removed).map(Path::new);
    match worktree.filter(|path| path.exists()) {
        Some(worktree) => {
            moving.require_untouched(worktree)?;
            reset_to(worktree, &head)?;
        }
        None => moving.move_branch()?,
    }
    Ok(head)
}

pub fn land_result(repo: &RepoPaths, run: &Run, from: Landing<'_>, landed: Option<&str>) -> Fallible<String> {
    let top = repo.toplevel.as_path();
    let incoming = format!("refs/sakuban/incoming/{}", run.id);
    with_repo_lock(&repo.common_dir, || {
        let (source, name) = match from {
            Landing::Bundle(file) => {
                git_ok(top, &["bundle", "verify", "--quiet", &file.to_string_lossy()])?;
                (file, "HEAD")
            }
            Landing::Ref { repo, name } => (repo, name),
        };
        let fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", &source.to_string_lossy(), &format!("+{name}:{incoming}")];
        git_ok(top, &[NO_HOOKS.as_slice(), &fetch].concat())?;
        let landed = settle(repo, run, &incoming, landed);
        let removed = git(top, &["update-ref", "-d", &incoming], &GitOptions::default());
        landed.and_then(|head| removed.map(|_| head))
    })
}
