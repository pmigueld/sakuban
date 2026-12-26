use std::path::{Path, PathBuf};

use crate::Fallible;
use crate::git::{GitOptions, GitOutput, git, git_ok_with, git_retry};
use crate::places::{DRIVERS, guards_against};

const ALWAYS: [&str; 8] = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "submodule.recurse=false", "-c", "diff.submodule=short"];
const LOOKS_INTO_OTHERS: [&str; 4] = ["status", "diff", "diff-files", "diff-index"];
const STAY_OUT: &str = "--ignore-submodules=dirty";

#[derive(Clone, Debug)]
pub(crate) struct Git {
    folder: PathBuf,
    guards: Vec<String>,
    env: Vec<(String, String)>,
}

impl Git {
    pub fn of_the_author(folder: &Path) -> Self {
        Self { folder: folder.to_path_buf(), guards: Vec::new(), env: Vec::new() }
    }

    pub fn of_nobody_yet(folder: &Path) -> Self {
        Self::of_the_author(folder).with("GIT_NO_LAZY_FETCH", "1").with("GIT_ALLOW_PROTOCOL", "")
    }

    pub fn of_an_agent(folder: &Path) -> Fallible<Self> {
        let above = folder.parent().unwrap_or(folder).to_string_lossy();
        Self::of_nobody_yet(folder).with("GIT_WORK_TREE", folder.to_string_lossy()).with("GIT_CEILING_DIRECTORIES", above).without_drivers()
    }

    pub fn stored_by_an_agent(folder: &Path) -> Fallible<Self> {
        Self::of_nobody_yet(folder).with("GIT_WORK_TREE", folder.to_string_lossy()).with("GIT_DIR", folder.to_string_lossy()).without_drivers()
    }

    fn without_drivers(self) -> Fallible<Self> {
        Ok(Self { guards: guards_against(&self.run(&DRIVERS)?)?, ..self })
    }

    pub fn in_worktree(folder: &Path, registered: &Path) -> Self {
        Self::of_the_author(folder).with("GIT_DIR", registered.to_string_lossy()).with("GIT_WORK_TREE", folder.to_string_lossy())
    }

    pub fn with(mut self, name: &str, value: impl Into<String>) -> Self {
        self.env.push((name.to_owned(), value.into()));
        self
    }

    pub fn with_all(mut self, env: Vec<(String, String)>) -> Self {
        self.env.extend(env);
        self
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    fn started<T>(&self, args: &[&str], input: Option<&str>, start: impl FnOnce(&Path, &[&str], &GitOptions<'_>) -> Fallible<T>) -> Fallible<T> {
        let (command, rest) = args.split_at(args.len().min(1));
        let stay_out = command.iter().any(|name| LOOKS_INTO_OTHERS.contains(name)).then_some(STAY_OUT);
        let args = ALWAYS.into_iter().chain(self.guards.iter().map(String::as_str)).chain(command.iter().copied()).chain(stay_out).chain(rest.iter().copied());
        let env = self.env.iter().map(|(name, value)| (name.as_str(), Some(value.as_str()))).collect::<Vec<_>>();
        start(&self.folder, &args.collect::<Vec<_>>(), &GitOptions { input, env: &env })
    }

    pub fn run(&self, args: &[&str]) -> Fallible<GitOutput> {
        self.started(args, None, git)
    }

    pub fn ok(&self, args: &[&str]) -> Fallible<String> {
        self.started(args, None, git_ok_with)
    }

    pub fn retry(&self, args: &[&str]) -> Fallible<String> {
        self.started(args, None, git_retry)
    }

    pub fn feed(&self, args: &[&str], input: &str) -> Fallible<String> {
        self.started(args, Some(input), git_retry)
    }

    pub fn holds(&self, args: &[&str]) -> Fallible<bool> {
        Ok(self.run(args)?.success())
    }

    pub fn commit(&self, name: &str) -> Fallible<Option<String>> {
        let found = self.run(&["rev-parse", "--verify", "--quiet", name])?;
        let sha = found.text().trim().to_owned();
        Ok((!sha.is_empty()).then_some(sha))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    fn goes_around(line: &str) -> bool {
        let calls_it = line.match_indices("git(").any(|(at, _)| !line[..at].ends_with(|before: char| before.is_alphanumeric() || matches!(before, '_' | '.')));
        calls_it || ["git_ok", "git_retry", "\"git\""].iter().any(|way| line.contains(way))
    }

    #[test]
    fn nothing_in_this_folder_starts_git_another_way() {
        assert!(goes_around("    if git(top, &[])?.success() {") && !goes_around("own.git(top)"));
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/src/runs");
        for file in fs::read_dir(folder).unwrap().map(|entry| entry.unwrap().path()).filter(|file| !file.ends_with("guarded.rs")) {
            let text = fs::read_to_string(&file).unwrap();
            let found = text.lines().filter(|line| goes_around(line)).collect::<Vec<_>>();
            assert_eq!(found, Vec::<&str>::new(), "{}", file.display());
        }
    }
}
