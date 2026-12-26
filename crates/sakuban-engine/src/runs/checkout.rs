use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use sakuban_core::ApiError;

use super::guarded::Git;
use super::origin::Origin;
use super::store::plain;
use super::unsaved::{Kept, Left, as_a_commit, named, repositories_in, save, unsaved_in};
use super::work::{Checked, checked_out_at, real};
use crate::git::{RepoPaths, answer, git_is_missing, with_repo_lock};
use crate::{Fallible, failed};

const LOOK: [&str; 7] = ["rev-parse", "--show-toplevel", "--git-common-dir", "--absolute-git-dir", "HEAD^{commit}", "--symbolic-full-name", "HEAD"];
const LOCAL: &str = "refs/heads/";
const UNDONE_SHOWN: usize = 5;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Head {
    pub branch: Option<String>,
    pub commit: Option<String>,
}

enum There {
    Nothing,
    Own(Seen),
}

struct Seen {
    top: PathBuf,
    common: PathBuf,
    registered: PathBuf,
    head: Head,
}

pub(crate) struct Aside {
    pub name: String,
    pub has_commits: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Loss {
    Refused,
    Accepted,
}

pub(crate) struct Checkout<'a> {
    origin: &'a Origin,
    repo: Option<&'a RepoPaths>,
}

fn mismatch(text: impl Into<String>) -> ApiError {
    ApiError::Refused(text.into())
}

fn author(repo: &RepoPaths) -> Git {
    Git::of_the_author(&repo.toplevel)
}

fn local(name: &str) -> Option<String> {
    name.strip_prefix(LOCAL).map(str::to_owned)
}

fn seen_by_git(worktree: &Path) -> Fallible<Option<Seen>> {
    let git = Git::of_nobody_yet(worktree);
    let said = git.run(&LOOK)?;
    if !said.success() {
        return Ok(None);
    }
    let text = said.text();
    let (top, common, registered, commit, name) = match text.lines().collect::<Vec<_>>()[..] {
        [top, common, registered, commit, name] => (top, common, registered, commit, name.to_owned()),
        [top, common, registered, commit] => (top, common, registered, commit, git.run(&["symbolic-ref", "--quiet", "HEAD"])?.text()),
        _ => return Ok(None),
    };
    let head = Head { branch: local(name.trim_end()), commit: Some(commit.to_owned()) };
    Ok(Some(Seen { top: top.into(), common: worktree.join(common), registered: registered.into(), head }))
}

fn seen_in_files(worktree: &Path) -> Option<Seen> {
    let line = |file: PathBuf| fs::read_to_string(file).ok().map(|text| text.trim_end_matches(['\r', '\n']).to_owned());
    let registered = worktree.join(line(worktree.join(".git"))?.strip_prefix("gitdir: ")?);
    let top = Path::new(&line(registered.join("gitdir"))?).parent()?.to_path_buf();
    let common = registered.join(line(registered.join("commondir"))?);
    let branch = line(registered.join("HEAD"))?.strip_prefix("ref: ").and_then(local);
    Some(Seen { top, common, registered, head: Head { branch, commit: None } })
}

pub(crate) fn repository_of(repo: &RepoPaths) -> String {
    real(&repo.common_dir).to_string_lossy().into_owned()
}

pub(crate) fn folder_in(worktree: &Path, prefix: &str) -> Fallible<PathBuf> {
    let mut folder = worktree.to_path_buf();
    let below = Path::new(prefix).components().filter(|part| matches!(part, Component::Normal(_))).map(Component::as_os_str);
    for part in std::iter::once(None).chain(below.map(Some)) {
        folder.extend(part);
        let info = fs::symlink_metadata(&folder).map_err(|error| failed(format!("{}: {}", folder.display(), plain(&error))))?;
        if info.is_symlink() {
            let to = fs::read_link(&folder).unwrap_or_default();
            return Err(mismatch(format!("{} is a link to {} now, and Sakuban starts nothing through it", folder.display(), to.display())));
        }
        if !info.is_dir() {
            return Err(mismatch(format!("{} is not a folder", folder.display())));
        }
    }
    Ok(folder)
}

impl<'a> Checkout<'a> {
    pub fn of(origin: &'a Origin, repo: Option<&'a RepoPaths>) -> Self {
        Self { origin, repo: repo.filter(|repo| repository_of(repo) == origin.repository) }
    }

    fn path(&self) -> &'a Path {
        Path::new(&self.origin.worktree)
    }

    fn under_lock<T>(&self, task: impl FnOnce() -> Fallible<T>) -> Fallible<T> {
        with_repo_lock(self.repo.map_or(Path::new(&self.origin.repository), |repo| &repo.common_dir), task)
    }

    fn look(&self) -> Fallible<There> {
        let (path, shown) = (self.path(), &self.origin.worktree);
        match fs::symlink_metadata(path) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(There::Nothing),
            Err(error) => return Err(failed(format!("{shown}: {}", plain(&error)))),
            Ok(info) if !info.is_dir() => {
                return Err(mismatch(format!("{shown} is not the folder Sakuban made for this run, so it is left alone. Move it away, then try again")));
            }
            Ok(_) => {}
        }
        let seen = match seen_by_git(path) {
            Err(error) if git_is_missing(&error) => seen_in_files(path),
            seen => seen?,
        };
        let own = |seen: &Seen| {
            let common = real(&seen.common);
            real(&seen.top) == real(path)
                && common.to_string_lossy() == self.origin.repository.as_str()
                && real(&seen.registered).starts_with(common.join("worktrees"))
        };
        seen.filter(own).map(There::Own).ok_or_else(|| {
            mismatch(format!("{shown} is not the worktree Sakuban made for this run any more, so it is left alone. Move or delete it yourself, then try again"))
        })
    }

    fn astray(&self, head: &Head) -> String {
        let on = head.branch.as_ref().map_or_else(|| "no branch".to_owned(), |branch| format!("the branch {branch}"));
        format!("the run’s worktree {} is on {on} and not on {}", self.origin.worktree, self.origin.branch)
    }

    fn require_there(&self) -> Fallible<Seen> {
        match self.look()? {
            There::Nothing => Err(mismatch(format!("the run’s worktree {} is missing", self.origin.worktree))),
            There::Own(seen) => Ok(seen),
        }
    }

    fn git_of(&self, seen: &Seen) -> Git {
        Git::in_worktree(self.path(), &seen.registered)
    }

    pub fn inside(&self) -> Fallible<Git> {
        self.require_there().map(|seen| self.git_of(&seen))
    }

    pub fn require_on_branch(&self) -> Fallible<Head> {
        let seen = self.require_there()?;
        if seen.head.branch.as_ref() == Some(&self.origin.branch) { Ok(seen.head) } else { Err(mismatch(self.astray(&seen.head))) }
    }

    pub fn on_branch<T>(&self, task: impl FnOnce(&Git) -> Fallible<T>) -> Fallible<T> {
        self.under_lock(|| self.require_on_branch().and_then(|_| self.inside()).and_then(|git| task(&git)))
    }

    pub fn save(&self, message: &str) -> Fallible<Kept> {
        self.under_lock(|| {
            let There::Own(seen) = self.look()? else { return Ok(Kept::default()) };
            let (git, head) = (self.git_of(&seen), seen.head);
            if head.branch.as_ref() == Some(&self.origin.branch) {
                return save(&git, message);
            }
            let (files, why) = (unsaved_in(&git)?, self.astray(&head));
            Ok(Kept { commit: None, elsewhere: Some(why.clone()), left: (!files.is_empty()).then_some(Left { files, why }) })
        })
    }

    fn tip(&self, repo: &RepoPaths) -> Fallible<Option<String>> {
        author(repo).commit(&format!("{LOCAL}{}", self.origin.branch))
    }

    fn is_known(&self, commit: &str) -> Fallible<bool> {
        let Some(repo) = self.repo else { return Ok(false) };
        if self.origin.known().any(|known| known == commit) {
            return Ok(true);
        }
        for known in self.origin.known() {
            if author(repo).holds(&["merge-base", "--is-ancestor", commit, known])? {
                return Ok(true);
            }
        }
        let own = format!("--exclude={}", self.origin.branch);
        let elsewhere = author(repo).run(&["rev-list", "-1", commit, "--not", &own, "--branches", "--tags", "--remotes"])?;
        Ok(elsewhere.success() && elsewhere.stdout.is_empty())
    }

    fn require_known(&self, commit: &str) -> Fallible<()> {
        if self.is_known(commit)? {
            return Ok(());
        }
        let (branch, short) = (&self.origin.branch, commit.get(..8).unwrap_or(commit));
        Err(mismatch(format!(
            "the branch {branch} has commits up to {short} that are not known to come from this run, and no other branch has them. Keep them with `git branch <name> {short}`, or delete the branch yourself"
        )))
    }

    fn require_removable(&self, head: &Head) -> Fallible<()> {
        match (&head.branch, &head.commit) {
            (Some(branch), _) if *branch == self.origin.branch => Ok(()),
            (None, Some(commit)) if self.is_known(commit)? => Ok(()),
            _ => Err(mismatch(format!("{}. Switch it back first", self.astray(head)))),
        }
    }

    fn require_not_elsewhere(&self, repo: &RepoPaths) -> Fallible<()> {
        let (own, branch) = (real(self.path()), &self.origin.branch);
        match checked_out_at(repo, branch)?.into_iter().find(|path| real(path) != own) {
            Some(path) => Err(mismatch(format!("the branch {branch} is checked out in {}. Switch that checkout to another branch first", path.display()))),
            None => Ok(()),
        }
    }

    pub fn require_worktree_removable(&self) -> Fallible<()> {
        match self.look()? {
            There::Nothing => Ok(()),
            There::Own(seen) => self.require_removable(&seen.head),
        }
    }

    pub fn require_deletable(&self) -> Fallible<()> {
        if let Some(repo) = self.repo {
            self.require_not_elsewhere(repo)?;
            self.tip(repo)?.map_or(Ok(()), |tip| self.require_known(&tip))?;
        }
        self.require_worktree_removable()
    }

    fn require_saved(&self, git: &Git, loss: Loss) -> Fallible<()> {
        let files = if loss == Loss::Refused { unsaved_in(git)? } else { Vec::new() };
        if files.is_empty() {
            return Ok(());
        }
        Err(mismatch(format!("{} changed in {} while it was being removed. Try again", named(&files), self.origin.worktree)))
    }

    pub fn remove_worktree(&self, loss: Loss) -> Fallible<()> {
        let path = self.origin.worktree.as_str();
        let remove = ["worktree", "remove", "--force", "--", path];
        self.under_lock(|| match (self.look()?, self.repo) {
            (There::Nothing, None) => Ok(()),
            (There::Nothing, Some(repo)) => {
                let is_registered = checked_out_at(repo, &self.origin.branch)?.iter().any(|at| real(at) == real(self.path()));
                if is_registered { author(repo).ok(&remove).map(drop) } else { Ok(()) }
            }
            (There::Own(seen), None) => {
                self.require_removable(&seen.head).and_then(|()| self.require_saved(&self.git_of(&seen), loss)).and_then(|()| self.remove_folder())
            }
            (There::Own(seen), Some(repo)) => {
                self.require_removable(&seen.head)?;
                let own = self.git_of(&seen);
                self.require_saved(&own, loss)?;
                let is_gits_to_refuse = loss == Loss::Refused && repositories_in(&own)?.is_empty();
                let remove = remove.into_iter().filter(|arg| !(is_gits_to_refuse && *arg == "--force")).collect::<Vec<_>>();
                match author(repo).run(&remove)? {
                    done if done.success() || seen.registered.exists() => answer(&remove, &done).map(drop),
                    _ => self.remove_folder(),
                }
            }
        })
    }

    fn remove_folder(&self) -> Fallible<()> {
        match fs::remove_dir_all(self.path()) {
            Err(error) if error.kind() != ErrorKind::NotFound => Err(failed(format!(
                "What is left of the worktree {} could not be deleted: {}. Delete that folder yourself",
                self.origin.worktree,
                plain(&error)
            ))),
            _ => Ok(()),
        }
    }

    pub fn delete_branch(&self) -> Fallible<()> {
        let Some(repo) = self.repo else { return Ok(()) };
        self.under_lock(|| {
            let Some(tip) = self.tip(repo)? else { return Ok(()) };
            self.require_not_elsewhere(repo)?;
            self.require_known(&tip)?;
            author(repo).retry(&["update-ref", "-d", &format!("{LOCAL}{}", self.origin.branch), &tip])?;
            author(repo).run(&["config", "--remove-section", &format!("branch.{}", self.origin.branch)]).map(drop)
        })
    }

    pub fn require_on_the_way(&self, commit: &str) -> Fallible<()> {
        let Some(repo) = self.repo else { return Err(mismatch("the repository is missing")) };
        let name = format!("{LOCAL}{}", self.origin.branch);
        if author(repo).holds(&["merge-base", "--is-ancestor", commit, &name])? {
            return Ok(());
        }
        Err(mismatch(format!("the branch {} does not hold the commit the run ended with", self.origin.branch)))
    }

    fn require_moved_only_here(&self, git: &Git, repo: &RepoPaths, from: &str) -> Fallible<()> {
        self.require_not_elsewhere(repo)?;
        let Some(tip) = self.tip(repo)?.filter(|tip| tip != from) else { return Ok(()) };
        let been = git.run(&["log", "--walk-reflogs", "--format=%H", "HEAD"])?.text();
        if been.lines().any(|commit| commit == tip) {
            return Ok(());
        }
        let short = tip.get(..8).unwrap_or(&tip);
        Err(mismatch(format!("the branch {} was moved to {short} from somewhere else, so nothing was undone", self.origin.branch)))
    }

    fn put_head_back(&self, git: &Git, head: &Head, from: &str) -> Fallible<()> {
        let name = format!("{LOCAL}{}", self.origin.branch);
        let is_behind = |at: &str| git.holds(&["merge-base", "--is-ancestor", at, &name]);
        match (self.repo, &head.branch, &head.commit) {
            (Some(repo), None, Some(commit)) if is_behind(commit)? => self.require_moved_only_here(git, repo, from)?,
            _ => return Err(mismatch(format!("{}, so nothing was undone there", self.astray(head)))),
        }
        git.ok(&["symbolic-ref", "HEAD", &name]).map(drop)
    }

    fn set_aside(git: &Git, run: &str, registered: &Path, from: &str, checked: Checked) -> Fallible<Option<Aside>> {
        let tip = git.ok(&["rev-parse", "--verify", "HEAD^{commit}"])?;
        let is_clean = git.ok(&["status", "--porcelain=v1", "--untracked-files=all"])?.is_empty();
        let has_commits = !git.ok(&["rev-list", "-1", &tip, "--not", from])?.is_empty();
        if is_clean && !has_commits {
            return Ok(None);
        }
        let message = format!("Sakuban: what was in the worktree of run {run} before its check was undone");
        let commit = as_a_commit(git, &registered.join("index"), (from, &tip), &message, checked)?;
        let name = format!("refs/sakuban/undone/{run}/{}", commit.get(..12).unwrap_or(&commit));
        git.retry(&["update-ref", &name, &commit])?;
        Ok(Some(Aside { name, has_commits }))
    }

    pub fn undo(&self, run: &str, from: &str, checked: Checked, tell: impl FnOnce(Aside)) -> Fallible<()> {
        self.under_lock(|| {
            let There::Own(seen) = self.look()? else { return Ok(()) };
            let git = self.git_of(&seen);
            if seen.head.branch.as_ref() != Some(&self.origin.branch) {
                self.put_head_back(&git, &seen.head, from)?;
            }
            if let Some(aside) = Self::set_aside(&git, run, &seen.registered, from, checked)? {
                tell(aside);
            }
            git.retry(&["reset", "--hard", "--quiet", from])?;
            git.retry(&["clean", "-d", "--force", "--force", "--quiet"])?;
            match git.ok(&["status", "--porcelain=v1", "--untracked-files=all"])?.trim() {
                "" => Ok(()),
                left => Err(failed(left.lines().take(UNDONE_SHOWN).collect::<Vec<_>>().join("; "))),
            }
        })
    }
}
