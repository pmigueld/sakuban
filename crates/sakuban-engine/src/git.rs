use std::collections::{BTreeSet, HashMap};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

use sakuban_core::text::{compare_utf16, trim};
use sakuban_core::{ApiError, Commit, GitState};

use crate::Fallible;
use crate::context::{Context, absolute};
use crate::process::Run;
use crate::serial::serial;
use crate::workspace::is_markdown;

pub const COMMIT_FORMAT: &str = "%H%x1f%h%x1f%an%x1f%aI%x1f%s";

pub const SAKUBAN_COMMIT_CONFIG: [&str; 4] = ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];

const NOT_STARTED: &str = "Git could not be started";
const LOCK_RETRIES: u32 = 6;
const KNOWN_REPOSITORIES: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RepoOperation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

impl RepoOperation {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Merge => "merge",
            Self::Rebase => "rebase",
            Self::CherryPick => "cherry-pick",
            Self::Revert => "revert",
        }
    }
}

pub(crate) const OPERATION_MARKERS: [(&str, RepoOperation); 5] = [
    ("rebase-merge", RepoOperation::Rebase),
    ("rebase-apply", RepoOperation::Rebase),
    ("MERGE_HEAD", RepoOperation::Merge),
    ("CHERRY_PICK_HEAD", RepoOperation::CherryPick),
    ("REVERT_HEAD", RepoOperation::Revert),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RepoPaths {
    pub toplevel: PathBuf,
    pub common_dir: PathBuf,
    pub git_dir: PathBuf,
    pub prefix: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RepoInfo {
    pub paths: RepoPaths,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub operation: Option<RepoOperation>,
}

#[derive(Clone, Debug, Default)]
pub struct GitOptions<'a> {
    pub input: Option<&'a str>,
    pub env: &'a [(&'a str, Option<&'a str>)],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GitOutput {
    pub stdout: Vec<u8>,
    pub stderr: String,
    pub code: i32,
}

impl GitOutput {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn success(&self) -> bool {
        self.code == 0
    }
}

pub fn git(cwd: &Path, args: &[&str], options: &GitOptions<'_>) -> Fallible<GitOutput> {
    let mut run = Run::new("git", cwd).args(args).env("GIT_TERMINAL_PROMPT", Some("0")).env("LC_ALL", Some("C")).env("GIT_OPTIONAL_LOCKS", Some("0"));
    for (key, value) in options.env {
        run = run.env(key, *value);
    }
    if let Some(input) = options.input {
        run = run.input(input.as_bytes());
    }
    let done = run.finish().map_err(|error| match error.kind() {
        ErrorKind::NotFound => ApiError::Failed(format!("{NOT_STARTED} in {}: {error}", cwd.display())),
        _ => ApiError::Failed(format!("Git failed in {}: {error}", cwd.display())),
    })?;
    if done.overflowed {
        return Err(ApiError::Failed(format!("git {} answered with more than Sakuban can hold", command_of(args))));
    }
    Ok(GitOutput { stderr: done.error_text(), code: done.code.unwrap_or(1), stdout: done.stdout })
}

pub fn git_is_missing(error: &ApiError) -> bool {
    matches!(error, ApiError::Failed(text) if text.starts_with(NOT_STARTED))
}

fn command_of<'a>(args: &[&'a str]) -> &'a str {
    let mut rest = args.iter();
    while let Some(arg) = rest.next() {
        if *arg == "-c" {
            rest.next();
        } else if !arg.starts_with('-') {
            return arg;
        }
    }
    args.first().copied().unwrap_or_default()
}

fn refusal(args: &[&str], detail: &str, code: i32) -> ApiError {
    let detail = trim(detail);
    let detail = if detail.is_empty() { format!("exit {code}") } else { detail.to_owned() };
    ApiError::Failed(format!("git {} failed: {detail}", command_of(args)))
}

pub(crate) fn answer(args: &[&str], done: &GitOutput) -> Fallible<String> {
    if !done.success() {
        let detail = if done.stderr.is_empty() { done.text() } else { done.stderr.clone() };
        return Err(refusal(args, &detail, done.code));
    }
    let mut text = done.text();
    if text.ends_with('\n') {
        text.pop();
    }
    Ok(text)
}

pub fn git_ok(cwd: &Path, args: &[&str]) -> Fallible<String> {
    git_ok_with(cwd, args, &GitOptions::default())
}

pub fn git_ok_with(cwd: &Path, args: &[&str], options: &GitOptions<'_>) -> Fallible<String> {
    answer(args, &git(cwd, args, options)?)
}

pub fn git_retry(cwd: &Path, args: &[&str], options: &GitOptions<'_>) -> Fallible<String> {
    for attempt in 0..LOCK_RETRIES {
        let done = git(cwd, args, options)?;
        if done.success() || !names_a_lock(&done.stderr) {
            return answer(args, &done);
        }
        thread::sleep(Duration::from_millis((100 << attempt).min(2000)));
    }
    git_ok_with(cwd, args, options)
}

fn names_a_lock(stderr: &str) -> bool {
    let text = stderr.to_lowercase();
    let unmade_lock = |text: &str| {
        text.match_indices("unable to create '").any(|(at, start)| text[at + start.len()..].split_once('\'').is_some_and(|(path, _)| path.ends_with(".lock")))
    };
    [".lock: file exists", ".lock': file exists", "cannot lock ref", "could not lock config file", "another git process seems to be running"]
        .iter()
        .any(|sign| text.contains(sign))
        || unmade_lock(&text)
}

pub fn with_repo_lock<T>(key: &Path, task: impl FnOnce() -> T) -> T {
    serial(&format!("repo:{}", key.display()), task)
}

struct KnownPaths {
    paths: RepoPaths,
    from: PathBuf,
    absent: Vec<PathBuf>,
    marker: PathBuf,
    kind: Marker,
    configs: Vec<(PathBuf, Option<Vec<u8>>)>,
}

#[derive(PartialEq, Eq)]
enum Marker {
    Folder,
    Pointer(Vec<u8>),
}

static KNOWN: LazyLock<Mutex<HashMap<PathBuf, Arc<KnownPaths>>>> = LazyLock::new(Mutex::default);

fn marker_at(path: &Path) -> Option<Marker> {
    let info = fs::symlink_metadata(path).ok()?;
    if info.is_dir() { Some(Marker::Folder) } else { fs::read(path).ok().map(Marker::Pointer) }
}

fn known_paths(root: &Path) -> Option<RepoPaths> {
    let known = KNOWN.lock().unwrap_or_else(PoisonError::into_inner).get(root).cloned()?;
    let stands = fs::canonicalize(root).is_ok_and(|now| now == known.from)
        && known.paths.git_dir.exists()
        && known.paths.toplevel.exists()
        && marker_at(&known.marker).is_some_and(|now| now == known.kind)
        && known.absent.iter().all(|path| !path.exists())
        && known.configs.iter().all(|(path, text)| fs::read(path).ok() == *text);
    if stands {
        return Some(known.paths.clone());
    }
    KNOWN.lock().unwrap_or_else(PoisonError::into_inner).remove(root);
    None
}

fn remember(root: &Path, paths: &RepoPaths) {
    let Ok(from) = fs::canonicalize(root) else { return };
    let top = &paths.toplevel;
    if !from.starts_with(top) {
        return;
    }
    let absent = from.ancestors().take_while(|dir| *dir != top).map(|dir| dir.join(".git")).collect();
    let marker = top.join(".git");
    let Some(kind) = marker_at(&marker) else { return };
    let configs = BTreeSet::from([paths.git_dir.join("config"), paths.common_dir.join("config"), paths.git_dir.join("config.worktree")]);
    let configs = configs.into_iter().map(|path| (fs::read(&path).ok(), path)).map(|(text, path)| (path, text)).collect();
    let known = KnownPaths { paths: paths.clone(), from, absent, marker, kind, configs };
    let mut all = KNOWN.lock().unwrap_or_else(PoisonError::into_inner);
    if all.len() >= KNOWN_REPOSITORIES {
        all.clear();
    }
    all.insert(root.to_path_buf(), Arc::new(known));
}

fn unless_missing<T>(result: Fallible<T>) -> Fallible<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if git_is_missing(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

fn read_branch(root: &Path) -> Fallible<Option<String>> {
    let symbolic = git(root, &["symbolic-ref", "--quiet", "--short", "HEAD"], &GitOptions::default())?;
    Ok(symbolic.success().then(|| trim(&symbolic.text()).to_owned()))
}

fn branch_from(root: &Path, line: &str) -> Fallible<Option<String>> {
    match trim(line) {
        "" => read_branch(root),
        "HEAD" => Ok(None),
        name => Ok(Some(name.to_owned())),
    }
}

fn operation_in(git_dir: &Path) -> Option<RepoOperation> {
    OPERATION_MARKERS.iter().find(|(name, _)| git_dir.join(name).exists()).map(|(_, operation)| *operation)
}

const PATHS: [&str; 6] = ["rev-parse", "--is-inside-work-tree", "--show-toplevel", "--git-common-dir", "--absolute-git-dir", "--show-prefix"];
const HEAD: [&str; 3] = ["HEAD^{commit}", "--abbrev-ref=loose", "HEAD"];

fn paths_from<'a>(root: &Path, lines: &mut impl Iterator<Item = &'a str>) -> Option<RepoPaths> {
    let inside = lines.next()?;
    let toplevel = lines.next().filter(|top| !top.is_empty())?;
    let common = Path::new(lines.next()?);
    let git_dir = PathBuf::from(lines.next()?);
    let common_dir = if common.is_absolute() { common.to_path_buf() } else { absolute(&root.join(common)) };
    (inside == "true").then(|| RepoPaths { toplevel: PathBuf::from(toplevel), common_dir, git_dir, prefix: lines.next().unwrap_or_default().to_owned() })
}

fn head_and_branch<'a>(root: &Path, found: bool, mut lines: impl Iterator<Item = &'a str>) -> Fallible<(Option<String>, Option<String>)> {
    if !found {
        return Ok((None, read_branch(root)?));
    }
    let head = Some(trim(lines.next().unwrap_or_default()).to_owned()).filter(|head| !head.is_empty());
    Ok((head, branch_from(root, lines.next().unwrap_or_default())?))
}

fn probe(root: &Path) -> Fallible<Option<RepoInfo>> {
    let done = git(root, &[PATHS.as_slice(), &HEAD].concat(), &GitOptions::default())?;
    let text = done.text();
    let mut lines = text.split('\n');
    let Some(paths) = paths_from(root, &mut lines) else { return Ok(None) };
    let (head, branch) = head_and_branch(root, done.success(), lines)?;
    Ok(Some(RepoInfo { operation: operation_in(&paths.git_dir), paths, head, branch }))
}

pub fn repo_info(root: &Path) -> Fallible<Option<RepoInfo>> {
    let Some(paths) = known_paths(root) else {
        let probed = repo_info_uncached(root)?;
        if let Some(repo) = &probed {
            remember(root, &repo.paths);
        }
        return Ok(probed);
    };
    unless_missing(git(root, &["rev-parse", HEAD[0], HEAD[1], HEAD[2]], &GitOptions::default()).and_then(|done| {
        let (head, branch) = head_and_branch(root, done.success(), done.text().split('\n'))?;
        Ok(RepoInfo { operation: operation_in(&paths.git_dir), paths, head, branch })
    }))
}

pub fn repo_info_uncached(root: &Path) -> Fallible<Option<RepoInfo>> {
    unless_missing(probe(root)).map(Option::flatten)
}

pub fn repository_paths(root: &Path) -> Fallible<Option<RepoPaths>> {
    if let Some(paths) = known_paths(root) {
        return Ok(Some(paths));
    }
    let Some(done) = unless_missing(git(root, &PATHS, &GitOptions::default()))?.filter(GitOutput::success) else { return Ok(None) };
    let paths = paths_from(root, &mut done.text().split('\n'));
    if let Some(paths) = &paths {
        remember(root, paths);
    }
    Ok(paths)
}

pub fn existing_refs(cwd: &Path, refs: &[&str]) -> Fallible<BTreeSet<String>> {
    if refs.is_empty() {
        return Ok(BTreeSet::new());
    }
    let listed = git(cwd, &[["for-each-ref", "--format=%(refname)", "--"].as_slice(), refs].concat(), &GitOptions::default())?;
    if !listed.success() {
        return Ok(BTreeSet::new());
    }
    Ok(listed.text().split('\n').filter(|name| refs.contains(name)).map(str::to_owned).collect())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeadTree {
    pub head: String,
    pub tree: String,
    pub branch: Option<String>,
}

pub fn head_tree_and_branch(cwd: &Path) -> Fallible<HeadTree> {
    let out = git_ok(cwd, &["rev-parse", "HEAD^{commit}", "HEAD^{tree}", "--abbrev-ref=loose", "HEAD"])?;
    let mut lines = out.split('\n');
    let mut line = || lines.next().unwrap_or_default();
    Ok(HeadTree { head: line().to_owned(), tree: line().to_owned(), branch: branch_from(cwd, line())? })
}

pub fn spec_repo_path(ctx: &Context, repo: &RepoPaths) -> String {
    format!("{}{}", repo.prefix, ctx.spec_dir).trim_end_matches('/').to_owned()
}

fn stamp(path: &Path) -> String {
    let Ok(found) = fs::metadata(path) else { return "-".into() };
    let changed = found.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
    format!("{}:{}", changed.as_nanos(), found.len())
}

pub(crate) fn nearer_markers(paths: &RepoPaths) -> Vec<PathBuf> {
    let root = paths.toplevel.join(&paths.prefix);
    root.ancestors().take_while(|folder| *folder != paths.toplevel).map(|folder| folder.join(".git")).collect()
}

pub fn repository_mark(root: &Path, paths: Option<&RepoPaths>) -> String {
    let Some(paths) = paths else { return format!("none|{}", stamp(&root.join(".git"))) };
    let RepoPaths { git_dir, common_dir, .. } = paths;
    let head = fs::read(git_dir.join("HEAD")).map(|text| String::from_utf8_lossy(&text).trim().to_owned()).unwrap_or_default();
    let branch = head.strip_prefix("ref: ").map_or_else(|| "-".into(), |name| stamp(&common_dir.join(name)));
    let mut marks = vec![branch, stamp(&common_dir.join("packed-refs")), stamp(&git_dir.join("index"))];
    marks.extend(OPERATION_MARKERS.iter().map(|(name, _)| stamp(&git_dir.join(name))));
    marks.extend(nearer_markers(paths).iter().map(|marker| stamp(marker)));
    format!("{head}|{}", marks.join("|"))
}

struct DirtyChapters<'a> {
    prefix: &'a str,
    found: Vec<String>,
}

impl<'a> DirtyChapters<'a> {
    fn below(prefix: &'a str) -> Self {
        Self { prefix, found: Vec::new() }
    }

    fn add(&mut self, path: Option<&str>) {
        if let Some(chapter) = path.and_then(|path| path.strip_prefix(self.prefix)).filter(|chapter| is_markdown(chapter)) {
            self.found.push(chapter.to_owned());
        }
    }

    fn sorted(mut self) -> Vec<String> {
        self.found.sort_by(|a, b| compare_utf16(a, b));
        self.found.dedup();
        self.found
    }
}

fn dirty_chapters(status: &str, prefix: &str) -> Vec<String> {
    let mut dirty = DirtyChapters::below(prefix);
    let mut records = status.split('\0');
    while let Some(record) = records.next() {
        let path_after = |fields: usize| record.splitn(fields + 1, ' ').nth(fields);
        match record.as_bytes() {
            [b'1', b' ', ..] => dirty.add(path_after(8)),
            [b'2', b' ', ..] => {
                dirty.add(path_after(9));
                dirty.add(records.next());
            }
            [b'u', b' ', ..] => dirty.add(path_after(10)),
            [b'?', b' ', ..] => dirty.add(Some(&record[2..])),
            _ => {}
        }
    }
    dirty.sorted()
}

fn repo_from_status(paths: RepoPaths, status: &str) -> RepoInfo {
    let (mut head, mut branch) = (None, None);
    for header in status.split('\0').map_while(|record| record.strip_prefix("# ")) {
        match header.split_once(' ') {
            Some(("branch.oid", id)) => head = Some(id.to_owned()).filter(|id| is_object_id(id, 40)),
            Some(("branch.head", name)) => branch = Some(name.to_owned()).filter(|name| name != "(detached)"),
            _ => {}
        }
    }
    RepoInfo { operation: operation_in(&paths.git_dir), paths, head, branch }
}

fn is_object_id(text: &str, shortest: usize) -> bool {
    (shortest..=64).contains(&text.len()) && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn worktree_status(ctx: &Context) -> Fallible<Option<(RepoInfo, GitState)>> {
    repository_paths(&ctx.root)?.map_or(Ok(None), |paths| status_in(ctx, paths))
}

pub(crate) fn status_in(ctx: &Context, paths: RepoPaths) -> Fallible<Option<(RepoInfo, GitState)>> {
    let args = ["status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all", "--", &ctx.spec_dir];
    let Some(status) = unless_missing(git(&ctx.root, &args, &GitOptions::default()))?.filter(GitOutput::success) else { return Ok(None) };
    let status = status.text();
    let dirty_spec_files = dirty_chapters(&status, &format!("{}/", spec_repo_path(ctx, &paths)));
    let repo = repo_from_status(paths, &status);
    let state = GitState { branch: repo.branch.clone(), head: repo.head.clone(), dirty_spec_files };
    Ok(Some((repo, state)))
}

pub fn read_git_state(ctx: &Context, repo: Option<&RepoInfo>) -> Fallible<Option<GitState>> {
    let Some(repo) = repo else { return Ok(None) };
    let status = git(&ctx.root, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", &ctx.spec_dir], &GitOptions::default())?.text();
    let prefix = format!("{}/", spec_repo_path(ctx, &repo.paths));
    let mut dirty = DirtyChapters::below(&prefix);
    let mut entries = status.split('\0').filter(|entry| !entry.is_empty());
    while let Some(entry) = entries.next() {
        dirty.add(entry.get(3..));
        if entry.get(..2).is_some_and(|code| code.contains(['R', 'C'])) {
            dirty.add(entries.next());
        }
    }
    Ok(Some(GitState { branch: repo.branch.clone(), head: repo.head.clone(), dirty_spec_files: dirty.sorted() }))
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct UserIdentity {
    pub name: Option<String>,
    pub email: Option<String>,
}

pub fn user_identity(cwd: &Path) -> Fallible<UserIdentity> {
    let mut identity = UserIdentity::default();
    let listed = git(cwd, &["config", "-z", "--get-regexp", r"^user\.(name|email)$"], &GitOptions::default())?;
    if !matches!(listed.code, 0 | 1) {
        return Ok(identity);
    }
    for entry in listed.text().split('\0') {
        let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
        match key {
            "user.name" => identity.name = Some(value.to_owned()),
            "user.email" => identity.email = Some(value.to_owned()),
            _ => {}
        }
    }
    Ok(identity)
}

pub fn commit_identity_env(cwd: &Path) -> Fallible<Vec<(String, String)>> {
    let identity = user_identity(cwd)?;
    let missing = |value: &Option<String>| value.as_deref().is_none_or(|value| trim(value).is_empty());
    let mut env = Vec::new();
    for (value, part, fallback) in [(&identity.name, "NAME", "Sakuban"), (&identity.email, "EMAIL", "sakuban@localhost")] {
        if missing(value) {
            env.extend(["AUTHOR", "COMMITTER"].map(|who| (format!("GIT_{who}_{part}"), fallback.to_owned())));
        }
    }
    Ok(env)
}

pub fn parse_commit_line(line: &str) -> Option<Commit> {
    let mut fields = line.splitn(5, '\u{1f}');
    let mut field = || fields.next().map(str::to_owned);
    let sha = field().filter(|sha| is_object_id(sha, 7))?;
    Some(Commit {
        sha,
        short_sha: field().unwrap_or_default(),
        author: field().unwrap_or_default(),
        date: field().unwrap_or_default(),
        subject: field().unwrap_or_default(),
    })
}

pub fn read_blobs(cwd: &Path, specs: &[String]) -> Fallible<Vec<Option<String>>> {
    if specs.is_empty() {
        return Ok(Vec::new());
    }
    let args = ["cat-file", "--batch"];
    let wanted = specs.join("\n") + "\n";
    let done = git(cwd, &args, &GitOptions { input: Some(&wanted), env: &[] })?;
    if !done.success() {
        return Err(refusal(&args, &done.stderr, done.code));
    }
    blobs_in(&done.stdout, specs.len())
}

fn blobs_in(mut rest: &[u8], count: usize) -> Fallible<Vec<Option<String>>> {
    (0..count).map(|_| next_blob(&mut rest).ok_or_else(|| ApiError::Failed("Git's answer to cat-file was cut short".into()))).collect()
}

fn next_blob(rest: &mut &[u8]) -> Option<Option<String>> {
    let end = rest.iter().position(|byte| *byte == b'\n')?;
    let header = String::from_utf8_lossy(&rest[..end]).into_owned();
    *rest = &rest[end + 1..];
    let fields: Vec<_> = header.split(' ').collect();
    let [id, kind, size] = fields[..] else { return Some(None) };
    let Some(size) = size.parse::<usize>().ok().filter(|_| is_object_id(id, 1)) else { return Some(None) };
    let content = rest.get(..size)?;
    *rest = rest.get(size..)?.strip_prefix(b"\n")?;
    Some((kind == "blob").then(|| String::from_utf8_lossy(content).into_owned()))
}

pub(crate) fn observed<T>(probed: Fallible<Option<T>>) -> Option<T> {
    probed.unwrap_or_else(|error| {
        eprintln!("[sakuban] {error}");
        None
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_batch_of_blobs_that_was_cut_short_is_an_error_and_never_a_shorter_blob() {
        let id = "0123456789012345678901234567890123456789";
        let whole = format!("{id} blob 5\none\n\n\nHEAD:gone here missing\n{id} tree 3\nabc\n{id} blob 0\n\n");
        let read = |bytes: &[u8]| blobs_in(bytes, 4);
        assert_eq!(read(whole.as_bytes()).unwrap(), [Some("one\n\n".to_owned()), None, None, Some(String::new())]);
        for length in 0..whole.len() {
            assert!(read(&whole.as_bytes()[..length]).is_err(), "{length} bytes");
        }
    }
}
