use std::collections::BTreeSet;
use std::path::Path;

use sakuban_core::Run;
use sakuban_core::text::{compare_utf16, trim};

use crate::git::{GitOptions, RepoPaths, git, git_ok, with_repo_lock};
use crate::{Fallible, failed};

pub(super) const NO_HOOKS: [&str; 2] = ["-c", "core.hooksPath=/dev/null"];
const DRIVER_SETTINGS: &str = r"^filter\..*\.(smudge|clean|process|required)$";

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
    let listed = git(cwd, &["config", "--includes", "-z", "--get-regexp", DRIVER_SETTINGS], &GitOptions::default())?;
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

fn settle(repo: &RepoPaths, run: &Run, incoming: &str) -> Fallible<String> {
    let head = git_ok(&repo.toplevel, &["rev-parse", "--verify", &format!("{incoming}^{{commit}}")])?;
    let worktree = run.worktree_path.as_deref().filter(|path| !path.is_empty() && !run.worktree_removed).map(Path::new);
    if let Some(worktree) = worktree.filter(|path| path.exists()) {
        reset_to(worktree, &head)?;
    } else if let Some(branch) = run.branch.as_deref().filter(|branch| !branch.is_empty()) {
        git_ok(&repo.toplevel, &["update-ref", &format!("refs/heads/{branch}"), &head])?;
    }
    Ok(head)
}

pub fn land_result(repo: &RepoPaths, run: &Run, from: Landing<'_>) -> Fallible<String> {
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
        let landed = settle(repo, run, &incoming);
        let removed = git(top, &["update-ref", "-d", &incoming], &GitOptions::default());
        landed.and_then(|head| removed.map(|_| head))
    })
}
