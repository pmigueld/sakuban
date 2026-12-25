use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sakuban_core::{ApiError, Run, RunCommit, RunOutcome, ScriptResult, SpecFile, hash_text};

use super::clock;
use super::desk::Link;
use super::diffs::{diff_files, resolve_commit};
use super::store::plain;
use crate::git::{
    GitOptions, RepoInfo, RepoPaths, SAKUBAN_COMMIT_CONFIG, commit_identity_env, git, git_ok, git_ok_with, git_retry, head_tree_and_branch, read_blobs,
    repository_paths, spec_repo_path, with_repo_lock,
};
use crate::{Fallible, failed};

const NOTHING: GitOptions<'static> = GitOptions { input: None, env: &[] };
const STATUS: [&str; 4] = ["status", "--porcelain=v1", "-z", "--untracked-files=all"];
const UNDONE_SHOWN: usize = 5;

pub(crate) struct TempDir(PathBuf);

impl TempDir {
    pub fn new(purpose: &str) -> Fallible<Self> {
        let path = std::env::temp_dir().join(format!("sakuban-{purpose}-{}", clock::uuid()));
        fs::create_dir_all(&path).map_err(|error| failed(format!("{}: {}", path.display(), plain(&error))))?;
        Ok(Self(path))
    }

    pub fn file(&self, name: &str) -> String {
        self.0.join(name).to_string_lossy().into_owned()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

pub(crate) struct Snapshot {
    pub start_commit: String,
    pub start_branch: Option<String>,
    pub base_commit: String,
    pub files: Vec<SpecFile>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Uncommitted {
    Commit,
    OnlyRead,
}

pub(crate) fn snapshot(link: &Link, repo: &RepoPaths, uncommitted: Uncommitted) -> Fallible<Snapshot> {
    let top = &repo.toplevel;
    let spec = spec_repo_path(link.ctx(), repo);
    let in_spec = format!(":(top,literal){spec}");
    with_repo_lock(&repo.common_dir, || {
        let at = head_tree_and_branch(top)?;
        let status = git_ok(top, &[STATUS.as_slice(), &["--", &in_spec]].concat())?;
        let (mut base, mut tree) = (at.head.clone(), at.tree.clone());
        if !status.is_empty() {
            let dir = TempDir::new("index")?;
            let index = dir.file("index");
            let env = [("GIT_INDEX_FILE", Some(index.as_str()))];
            let options = GitOptions { input: None, env: &env };
            git_ok_with(top, &["read-tree", &at.head], &options)?;
            git_ok_with(top, &["add", "-A", "--", &in_spec], &options)?;
            let written = git_ok_with(top, &["write-tree"], &options)?;
            if written != tree {
                if uncommitted == Uncommitted::Commit {
                    let message = format!("Sakuban: snapshot of uncommitted changes in {spec}/");
                    let args = ["commit-tree", "--no-gpg-sign", "-p", &at.head, "-m", &message, &written];
                    base = git_ok_with(top, &args, &GitOptions { input: None, env: &borrowed(&commit_identity_env(top)?) })?;
                }
                tree = written;
            }
        }
        Ok(Snapshot { start_commit: at.head, start_branch: at.branch, base_commit: base, files: read_spec_tree(top, &tree, &spec)? })
    })
}

fn borrowed(env: &[(String, String)]) -> Vec<(&str, Option<&str>)> {
    env.iter().map(|(key, value)| (key.as_str(), Some(value.as_str()))).collect()
}

fn read_spec_tree(top: &Path, tree: &str, spec: &str) -> Fallible<Vec<SpecFile>> {
    let listing = git(top, &["ls-tree", "-r", "-z", &format!("{tree}:{spec}")], &NOTHING)?;
    if !listing.success() {
        return Ok(Vec::new());
    }
    let text = listing.text();
    let chapters = text.split('\0').filter_map(chapter_of).collect::<Vec<_>>();
    let objects = chapters.iter().map(|(object, _)| (*object).to_owned()).collect::<Vec<_>>();
    let contents = read_blobs(top, &objects)?;
    let files = chapters.iter().zip(contents).filter_map(|((_, path), content)| {
        let content = content?;
        Some(SpecFile { path: (*path).to_owned(), hash: hash_text(&content), content: Arc::from(content), mtime_ms: 0.0 })
    });
    Ok(files.collect())
}

fn chapter_of(record: &str) -> Option<(&str, &str)> {
    let (about, path) = record.split_once('\t')?;
    let mut about = about.split(' ');
    let (mode, kind, object) = (about.next()?, about.next()?, about.next()?);
    let shown = kind == "blob" && mode != "120000" && is_chapter(path) && !path.split('/').any(|part| part.starts_with('.'));
    shown.then_some((object, path))
}

pub(crate) fn is_chapter(path: &str) -> bool {
    path.len() >= 3 && path.as_bytes()[path.len() - 3..].eq_ignore_ascii_case(b".md")
}

pub(crate) fn create_worktree(link: &Link, repo: &RepoInfo, run: &Run) -> Fallible<()> {
    let (Some(branch), Some(path), Some(base)) = (&run.branch, &run.worktree_path, &run.base_commit) else {
        return Err(failed("the run has no branch or folder of its own"));
    };
    let folder = &link.ctx().worktree_dir;
    fs::create_dir_all(folder).map_err(|error| failed(format!("{}: {}", folder.display(), plain(&error))))?;
    let args = ["-c", "core.hooksPath=/dev/null", "worktree", "add", "-b", branch, "--", path, base];
    with_repo_lock(&repo.paths.common_dir, || git_retry(&repo.paths.toplevel, &args, &NOTHING))?;
    let short = base.get(..8).unwrap_or(base);
    let from =
        if run.base_commit == run.start_commit { short.to_owned() } else { format!("{short} (your commit plus a snapshot of the uncommitted specification)") };
    link.say(&run.id, format!("Created worktree {path} on branch {branch}, from {from}"));
    if Path::new(path).join(".gitmodules").exists() {
        link.say(&run.id, "This repository has submodules; they are not checked out in run worktrees.");
    }
    Ok(())
}

pub(crate) fn worktree_at(run: &Run) -> Option<&Path> {
    run.worktree_path.as_deref().filter(|_| !run.worktree_removed).map(Path::new).filter(|path| path.exists())
}

pub(crate) fn is_clean(worktree: &Path) -> Fallible<bool> {
    let status = git(worktree, &STATUS, &NOTHING)?;
    Ok(status.success() && status.stdout.is_empty())
}

fn leftovers_message(run: &Run) -> String {
    let model = run.resolved_model.as_deref().or(run.model.as_deref()).unwrap_or("default");
    format!(
        "Sakuban: work {} left uncommitted\n\nSakuban-Run: {}\nSakuban-Section: {}\nSakuban-Revision: {}\nSakuban-Model: {model}\n",
        run.agent_label, run.id, run.section_ref, run.revision
    )
}

pub(crate) fn commit_leftovers(run: &Run, worktree: &Path) -> Fallible<bool> {
    let repo = repository_paths(worktree)?;
    if let Some(repo) = &repo {
        let _ = fs::remove_file(repo.git_dir.join("index.lock"));
    }
    if git_ok(worktree, &STATUS)?.is_empty() {
        return Ok(false);
    }
    let key = repo.map_or_else(|| worktree.to_path_buf(), |repo| repo.common_dir);
    with_repo_lock(&key, || {
        git_retry(worktree, &["add", "-A"], &NOTHING)?;
        let identity = commit_identity_env(worktree)?;
        let args = [SAKUBAN_COMMIT_CONFIG.as_slice(), &["commit", "--no-verify", "--quiet", "-F", "-"]].concat();
        git_retry(worktree, &args, &GitOptions { input: Some(&leftovers_message(run)), env: &borrowed(&identity) })
    })?;
    Ok(true)
}

pub(crate) fn measure(link: &Link, run: &Run, summary: Option<String>) -> Fallible<Option<RunOutcome>> {
    let Some(base) = &run.base_commit else { return Ok(None) };
    let Some(repo) = repository_paths(&link.ctx().root)? else { return Ok(None) };
    let spec = spec_repo_path(link.ctx(), &repo);
    let mut head = match worktree_at(run) {
        Some(worktree) => resolve_commit(worktree, "HEAD^{commit}")?,
        None => None,
    };
    if head.is_none()
        && let Some(branch) = &run.branch
    {
        head = resolve_commit(&repo.toplevel, &format!("refs/heads/{branch}"))?;
    }
    let mut outcome = RunOutcome { summary, commits: Vec::new(), files: Vec::new(), spec_files: Vec::new(), added: 0, removed: 0, head_commit: head.clone() };
    let Some(head) = head else { return Ok(Some(outcome)) };
    if !git(&repo.toplevel, &["merge-base", "--is-ancestor", base, &head], &NOTHING)?.success() {
        link.say_error(&run.id, "The run’s branch no longer starts from its base commit; its diff may include unrelated changes");
    }
    let within = format!("{spec}/");
    (outcome.spec_files, outcome.files) = diff_files(&repo.toplevel, base, Some(&head), &[])?.into_iter().partition(|file| file.path.starts_with(&within));
    outcome.added = outcome.files.iter().map(|file| file.added).sum();
    outcome.removed = outcome.files.iter().map(|file| file.removed).sum();
    let log = git_ok(&repo.toplevel, &["log", "--format=%H%x1f%s%x1e", &format!("{base}..{head}")])?;
    outcome.commits = log
        .split('\u{1e}')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(|entry| {
            let (sha, subject) = entry.split_once('\u{1f}').unwrap_or((entry, ""));
            RunCommit { sha: sha.to_owned(), subject: subject.to_owned() }
        })
        .collect();
    Ok(Some(outcome))
}

pub(crate) fn undo_check(link: &Link, run: &Run, result: ScriptResult) -> ScriptResult {
    let Some(worktree) = worktree_at(run) else { return result };
    let head = run.outcome.as_ref().and_then(|outcome| outcome.head_commit.as_deref()).unwrap_or("HEAD");
    let undo = || {
        let key = repository_paths(worktree)?.map_or_else(|| worktree.to_path_buf(), |repo| repo.common_dir);
        with_repo_lock(&key, || {
            git_retry(worktree, &["reset", "--hard", "--quiet", head], &NOTHING)?;
            git_retry(worktree, &["clean", "-d", "--force", "--force", "--quiet"], &NOTHING)?;
            git_ok(worktree, &["status", "--porcelain=v1", "--untracked-files=all"])
        })
    };
    let left = undo().unwrap_or_else(|error: ApiError| error.to_string());
    let left = left.trim();
    if left.is_empty() {
        return result;
    }
    let shown = left.split('\n').take(UNDONE_SHOWN).collect::<Vec<_>>().join("; ");
    let what = format!("What the check changed in the worktree could not all be undone: {shown}");
    link.say_error(&run.id, what.clone());
    let error = match &result.error {
        Some(error) => format!("{error}. {what}"),
        None => what,
    };
    ScriptResult { passed: false, error: Some(error), ..result }
}

pub(crate) fn head_of(repo: &RepoPaths, run: &Run) -> Fallible<Option<String>> {
    if let Some(head) = run.outcome.as_ref().and_then(|outcome| outcome.head_commit.clone()) {
        return Ok(Some(head));
    }
    match &run.branch {
        Some(branch) => resolve_commit(&repo.toplevel, &format!("refs/heads/{branch}")),
        None => Ok(None),
    }
}

pub(crate) fn drop_worktree(repo: Option<&RepoPaths>, path: &Path) -> Fallible<()> {
    let remove = || match fs::remove_dir_all(path) {
        Err(error) if path.exists() => Err(failed(format!("{}: {}", path.display(), plain(&error)))),
        _ => Ok(()),
    };
    let Some(repo) = repo else { return remove() };
    with_repo_lock(&repo.common_dir, || {
        if path.exists() {
            let removed = git(&repo.toplevel, &["worktree", "remove", "--force", "--", &path.to_string_lossy()], &NOTHING)?;
            if !removed.success() && path.exists() {
                remove()?;
            }
        }
        git(&repo.toplevel, &["worktree", "prune"], &NOTHING).map(drop)
    })
}

pub(crate) fn checked_out_at(repo: &RepoPaths, branch: &str) -> Fallible<Vec<PathBuf>> {
    let listing = git_ok(&repo.toplevel, &["worktree", "list", "--porcelain", "-z"])?;
    let wanted = format!("branch refs/heads/{branch}");
    let mut path = "";
    let mut found = Vec::new();
    for token in listing.split('\0') {
        if let Some(at) = token.strip_prefix("worktree ") {
            path = at;
        } else if token == wanted {
            found.push(PathBuf::from(path));
        }
    }
    Ok(found)
}

pub(crate) fn real(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}
