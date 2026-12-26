use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sakuban_core::{Run, RunCommit, RunOutcome, ScriptResult, SpecFile, hash_text};

use super::checkout::Checkout;
use super::clock;
use super::desk::Link;
use super::diffs::diff_files;
use super::guarded::Git;
use super::origin::{Origin, Stage};
use super::store::plain;
use super::undone::Undone;
use super::unsaved::{Kept, Left, named};
use crate::git::{RepoInfo, RepoPaths, answer, commit_identity_env, head_tree_and_branch, read_blobs, repository_paths, spec_repo_path, with_repo_lock};
use crate::places::leftovers_message;
use crate::{Fallible, failed};

const NOT_AN_OPTION: i32 = 129;
const STATUS: [&str; 4] = ["status", "--porcelain=v1", "-z", "--untracked-files=all"];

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
    let (top, git) = (&repo.toplevel, Git::of_the_author(&repo.toplevel));
    let spec = spec_repo_path(link.ctx(), repo);
    let in_spec = format!(":(top,literal){spec}");
    with_repo_lock(&repo.common_dir, || {
        let at = head_tree_and_branch(top)?;
        let status = git.ok(&[STATUS.as_slice(), &["--", &in_spec]].concat())?;
        let (mut base, mut tree) = (at.head.clone(), at.tree.clone());
        if !status.is_empty() {
            let dir = TempDir::new("index")?;
            let aside = git.clone().with("GIT_INDEX_FILE", dir.file("index"));
            aside.ok(&["read-tree", &at.head])?;
            aside.ok(&["add", "-A", "--", &in_spec])?;
            let written = aside.ok(&["write-tree"])?;
            if written != tree {
                if uncommitted == Uncommitted::Commit {
                    let message = format!("Sakuban: snapshot of uncommitted changes in {spec}/");
                    let args = ["commit-tree", "--no-gpg-sign", "-p", &at.head, "-m", &message, &written];
                    base = git.clone().with_all(commit_identity_env(top)?).ok(&args)?;
                }
                tree = written;
            }
        }
        Ok(Snapshot { start_commit: at.head, start_branch: at.branch, base_commit: base, files: read_spec_tree(top, &tree, &spec)? })
    })
}

fn read_spec_tree(top: &Path, tree: &str, spec: &str) -> Fallible<Vec<SpecFile>> {
    let listing = Git::of_the_author(top).run(&["ls-tree", "-r", "-z", &format!("{tree}:{spec}")])?;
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
    let git = Git::of_the_author(&repo.paths.toplevel);
    with_repo_lock(&repo.paths.common_dir, || git.retry(&["worktree", "add", "-b", branch, "--", path, base]))?;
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

pub(crate) fn commit_leftovers(link: &Link, run: &Run) -> Fallible<Kept> {
    let origin = own(link, run)?;
    let kept = Checkout::of(&origin, repository_paths(&link.ctx().root)?.as_ref()).save(&leftovers_message(run))?;
    let id = run.id.clone();
    let note = kept.left.as_ref().map(Left::note);
    link.look(move |desk| desk.store.get_mut(&id).map(|run| run.leftovers = note))?;
    Ok(kept)
}

pub(crate) fn own(link: &Link, run: &Run) -> Fallible<Origin> {
    let id = run.id.clone();
    link.look(move |desk| desk.store.origin(&id))?.ok_or_else(|| failed("it is not known where this run works"))
}

pub(crate) fn measure(link: &Link, run: &Run, summary: Option<String>) -> Fallible<Option<RunOutcome>> {
    let Some(base) = &run.base_commit else { return Ok(None) };
    let Some(repo) = repository_paths(&link.ctx().root)? else { return Ok(None) };
    let spec = spec_repo_path(link.ctx(), &repo);
    let head = tip_of(&repo, run)?;
    let git = Git::of_the_author(&repo.toplevel);
    let mut outcome = RunOutcome { summary, commits: Vec::new(), files: Vec::new(), spec_files: Vec::new(), added: 0, removed: 0, head_commit: head.clone() };
    let Some(head) = head else { return Ok(Some(outcome)) };
    let (id, tip) = (run.id.clone(), [head.clone()]);
    link.look(move |desk| desk.saw(&id, &tip))?;
    if !git.holds(&["merge-base", "--is-ancestor", base, &head])? {
        link.say_error(&run.id, "The run’s branch no longer starts from its base commit; its diff may include unrelated changes");
    }
    let within = format!("{spec}/");
    (outcome.spec_files, outcome.files) = diff_files(&git, base, Some(&head), &[])?.into_iter().partition(|file| file.path.starts_with(&within));
    outcome.added = outcome.files.iter().map(|file| file.added).sum();
    outcome.removed = outcome.files.iter().map(|file| file.removed).sum();
    let log = git.ok(&["log", "--format=%H%x1f%s%x1e", &format!("{base}..{head}")])?;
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Checked {
    AsNoted,
    ByAnEarlierVersion,
}

fn undo(link: &Link, run: &Run, checked: Checked) -> Fallible<()> {
    let origin = match own(link, run) {
        Err(_) if checked == Checked::AsNoted => return Ok(()),
        origin => origin?,
    };
    let from = match (&origin.stage, checked) {
        (Stage::Checking { from }, _) => Some(from),
        (_, Checked::ByAnEarlierVersion) => origin.result.as_ref(),
        (_, Checked::AsNoted) => None,
    };
    let Some(from) = from else { return Ok(()) };
    let repo = repository_paths(&link.ctx().root)?;
    let checkout = Checkout::of(&origin, repo.as_ref());
    if checked == Checked::ByAnEarlierVersion {
        checkout.require_on_the_way(from)?;
    }
    let undone = checkout.undo(&run.id, from, |name| {
        let name = name.to_owned();
        if let Err(error) = link.change(&run.id, move |run| run.undone = Some(name)) {
            link.say_error(&run.id, format!("What was kept before the check was undone could not be noted: {error}"));
        }
    });
    let id = run.id.clone();
    link.ask(move |desk| desk.store.note(&id, |origin| origin.stage = Stage::Begun))?;
    let Undone { kept, has_commits, left } = undone?;
    match kept {
        Some(name) if has_commits => {
            let told = format!("Commits were made on the run’s branch since its check began. They are not part of its result, and are kept as {name}");
            link.say_error(&run.id, told);
        }
        Some(name) => link.say(&run.id, format!("What changed in the worktree since the check began was undone, and is kept as {name}")),
        None => {}
    }
    if !left.is_empty() {
        let (left, were) = (named(&left), if left.len() == 1 { "was" } else { "were" });
        let told = format!(
            "{left} {were} left in the worktree: new since then, ignored by rules that are undone now, or a repository of its own. A continuation commits what is there, so move it away first if it is not part of the work"
        );
        link.say_error(&run.id, told);
    }
    Ok(())
}

pub(crate) fn undo_check(link: &Link, run: &Run, checked: Checked) -> Option<String> {
    let left = undo(link, run, checked).err()?;
    let what = format!("What the check changed in the worktree could not be undone: {left}");
    link.say_error(&run.id, what.clone());
    Some(what)
}

pub(crate) fn with_what_is_left(result: ScriptResult, left: Option<String>) -> ScriptResult {
    let Some(left) = left else { return result };
    let error = match &result.error {
        Some(error) => format!("{error}. {left}"),
        None => left,
    };
    ScriptResult { passed: false, error: Some(error), ..result }
}

pub(crate) fn tip_of(repo: &RepoPaths, run: &Run) -> Fallible<Option<String>> {
    match &run.branch {
        Some(branch) => Git::of_the_author(&repo.toplevel).commit(&format!("refs/heads/{branch}")),
        None => Ok(None),
    }
}

pub(crate) fn checked_out_at(repo: &RepoPaths, branch: &str) -> Fallible<Vec<PathBuf>> {
    let git = Git::of_the_author(&repo.toplevel);
    let ended = git.run(&["worktree", "list", "--porcelain", "-z"])?;
    let (listing, end) = match ended.code {
        NOT_AN_OPTION => (git.ok(&["worktree", "list", "--porcelain"])?, '\n'),
        _ => (answer(&["worktree"], &ended)?, '\0'),
    };
    let wanted = format!("branch refs/heads/{branch}");
    let mut path = "";
    let mut found = Vec::new();
    for token in listing.split(end) {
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
