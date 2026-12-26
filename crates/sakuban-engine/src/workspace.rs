use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use sakuban_core::text::is_blank;
use sakuban_core::{ApiError, ServerEvent, SpecFile, SpecWorkspace, chapter_key_of, hash_text, renamed_chapter_name, rewrite_link_chapters};

use crate::Fallible;
use crate::context::{Context, at, has_drive};
use crate::incoming::{IncomingDraft, WHILE_SAVING, enqueue_incoming, unique_id};
use crate::moves::{Folder, Kind, passing_name, plain_permissions, read_regular, text_in};
use crate::runs::clock::now_ms;
use crate::serial::serial;

#[derive(Default)]
pub struct SpecMemory {
    chapters: Mutex<HashMap<String, Remembered>>,
    built: Mutex<Option<Arc<SpecWorkspace>>>,
}

struct Remembered {
    file: SpecFile,
    mark: FileMark,
    settled: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileMark {
    inode: u64,
    size: u64,
    modified: (i64, i64),
    changed: (i64, i64),
}

impl FileMark {
    #[cfg(unix)]
    fn of(info: &fs::Metadata) -> Self {
        use std::os::unix::fs::MetadataExt;
        Self { inode: info.ino(), size: info.size(), modified: (info.mtime(), info.mtime_nsec()), changed: (info.ctime(), info.ctime_nsec()) }
    }

    #[cfg(not(unix))]
    fn of(info: &fs::Metadata) -> Self {
        let modified = info.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
        let modified = (i64::try_from(modified.as_secs()).unwrap_or(i64::MAX), i64::from(modified.subsec_nanos()));
        Self { inode: 0, size: info.len(), modified, changed: modified }
    }

    fn modified_ms(self) -> f64 {
        self.modified.0 as f64 * 1e3 + self.modified.1 as f64 / 1e6
    }

    fn settled_before(self, now: SystemTime) -> bool {
        let now = now.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
        i64::try_from(now).is_ok_and(|now| self.modified.0.max(self.changed.0) < now)
    }
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

pub(crate) fn is_markdown(path: &str) -> bool {
    path.len() >= 3 && path.as_bytes()[path.len() - 3..].eq_ignore_ascii_case(b".md")
}

fn refused(message: &str) -> ApiError {
    ApiError::Invalid(message.to_owned())
}

pub fn safe_spec_path(input: &str) -> Fallible<String> {
    if is_blank(input) {
        return Err(refused("path is required"));
    }
    let raw = input.replace('\\', "/");
    if raw.starts_with('/') || has_drive(&raw) || raw.contains('\0') {
        return Err(refused("path must be relative to the specification folder"));
    }
    let mut parts: Vec<&str> = Vec::new();
    for part in raw.split('/').filter(|part| !matches!(*part, "" | ".")) {
        if part == ".." {
            if parts.pop().is_none() {
                parts.push("..");
                break;
            }
        } else {
            parts.push(part);
        }
    }
    if parts.is_empty() || raw.ends_with('/') || parts.iter().any(|part| part.starts_with('.')) {
        return Err(refused("path may not leave the specification folder or name hidden files"));
    }
    let path = parts.join("/");
    if is_markdown(&path) { Ok(path) } else { Err(refused("chapters must be .md files")) }
}

fn real_target(path: &Path) -> Fallible<PathBuf> {
    for existing in path.ancestors() {
        match fs::canonicalize(existing) {
            Ok(real) => {
                return Ok(path.strip_prefix(existing).map_or_else(|_| real.clone(), |missing| real.components().chain(missing.components()).collect()));
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(at(existing)(error)),
        }
    }
    Ok(path.to_path_buf())
}

fn target_inside(ctx: &Context, path: &Path) -> Fallible<PathBuf> {
    let (folder, target) = (real_target(&ctx.spec_path)?, real_target(path)?);
    if target != folder && target.starts_with(&folder) { Ok(target) } else { Err(refused("path resolves outside the specification folder")) }
}

pub fn resolve_inside_spec(ctx: &Context, path: &str) -> Fallible<PathBuf> {
    target_inside(ctx, &ctx.spec_path.join(path))
}

impl Pinned {
    fn for_write(ctx: &Context, path: &str) -> Fallible<Self> {
        let target = resolve_inside_spec(ctx, path)?;
        let parent = target.parent().ok_or_else(|| refused("Missing chapter folder"))?;
        let mut folder = Folder::open(PathBuf::from("/")).map_err(at(parent))?;
        for part in parent.components() {
            if let std::path::Component::Normal(name) = part {
                folder = folder.child(name, 0o777).map_err(at(parent))?
            }
        }
        let name = target.file_name().ok_or_else(|| refused("Missing chapter name"))?.to_owned();
        Ok(Self { folder, name, target })
    }
    fn current(&self, path: &str) -> Fallible<Option<SpecFile>> {
        let reader = match self.folder.reader(&self.name) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            result => result.map_err(at(&self.target))?,
        };
        let mark = FileMark::of(&reader.metadata().map_err(at(&self.target))?);
        let content = text_in(reader).map_err(at(&self.target))?;
        Ok(Some(SpecFile { path: path.to_owned(), hash: hash_text(&content), content: content.into(), mtime_ms: mark.modified_ms() }))
    }
}
struct Passing(PathBuf);

impl Passing {
    fn beside(target: &Path, stamp: &str, ending: &str) -> Self {
        Self(target.with_file_name(passing_name(stamp, ending)))
    }
}

impl Drop for Passing {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn write_temp(target: &Path, content: &str) -> Fallible<Passing> {
    if let Some(folder) = target.parent() {
        fs::create_dir_all(folder).map_err(at(folder))?;
    }
    let permissions = fs::metadata(target).map(|info| plain_permissions(&info)).ok();
    let temp = Passing::beside(target, &format!("{}-", now_ms()), "sakuban-tmp");
    let written = fs::File::options().write(true).create_new(true).open(&temp.0).and_then(|mut file| file.write_all(content.as_bytes()));
    written.and_then(|()| permissions.map_or(Ok(()), |permissions| fs::set_permissions(&temp.0, permissions))).map_err(at(&temp.0))?;
    Ok(temp)
}

#[doc(hidden)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SaveStep {
    Check,
    Prepare,
    Hold,
    Look,
    ReadReplacement,
    Replace,
    ReadHeld,
}

#[doc(hidden)]
pub type StepObserver<'a> = &'a dyn Fn(SaveStep);

enum Hold {
    Held { link: Passing, inode: u64 },
    Absent,
    Unheld,
}

struct Outside {
    text: Option<String>,
}

fn hold_chapter(target: &Path) -> Hold {
    let link = Passing::beside(target, "", "sakuban-held");
    match fs::hard_link(target, &link.0) {
        Err(error) if error.kind() == ErrorKind::NotFound => Hold::Absent,
        Err(_) => Hold::Unheld,
        Ok(()) => match fs::metadata(&link.0) {
            Ok(info) => Hold::Held { inode: FileMark::of(&info).inode, link },
            Err(_) => Hold::Unheld,
        },
    }
}

fn read_text(path: &Path) -> io::Result<Option<String>> {
    match read_regular(path) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn differs(text: &str, current: Option<&SpecFile>) -> bool {
    current.is_none_or(|current| *current.content != *text)
}

fn outside_since(hold: &Hold, target: &Path, current: Option<&SpecFile>, step: StepObserver<'_>) -> Fallible<Option<Outside>> {
    let removed = || current.map(|_| Outside { text: None });
    let read = || -> Fallible<Option<Outside>> {
        step(SaveStep::ReadReplacement);
        Ok(match read_text(target).map_err(at(target))? {
            Some(text) => Some(Outside { text: Some(text) }),
            None => removed(),
        })
    };
    if let Hold::Unheld = hold {
        return Ok(read()?.filter(|outside| outside.text.as_deref().is_none_or(|text| differs(text, current))));
    }
    step(SaveStep::Look);
    match (fs::metadata(target), hold) {
        (Err(_), _) => Ok(removed()),
        (Ok(now), Hold::Held { inode, .. }) if FileMark::of(&now).inode == *inode => Ok(None),
        (Ok(_), _) => read(),
    }
}

fn held_outside(hold: &Hold, current: Option<&SpecFile>) -> Option<Outside> {
    let Hold::Held { link, .. } = hold else { return None };
    let text = read_text(&link.0).ok().flatten()?;
    differs(&text, current).then_some(Outside { text: Some(text) })
}

fn rescue_outside(ctx: &Context, text: &str) -> Option<PathBuf> {
    fs::create_dir_all(&ctx.state_dir).ok()?;
    let file = ctx.state_dir.join(format!("incoming-lost-{}.md", unique_id()));
    fs::write(&file, text).is_ok().then_some(file)
}

fn queue_outside(ctx: &Context, path: &str, current: Option<&SpecFile>, outside: &Outside) {
    let base = current.map(|file| &*file.content);
    let proposed = outside.text.as_deref();
    if proposed == base {
        return;
    }
    if let Err(error) = enqueue_incoming(ctx, IncomingDraft { path, base, proposed, who: WHILE_SAVING, rescue: true }) {
        let rescued_path = proposed.and_then(|text| rescue_outside(ctx, text)).map(|file| file.to_string_lossy().into_owned());
        eprintln!("[sakuban] an outside write to {path} could not be queued: {error}");
        ctx.publish(ServerEvent::IncomingLost { path: path.to_owned(), reason: error.to_string(), rescued_path });
    }
}

fn replace_chapter(target: &Path, current: Option<&SpecFile>, step: StepObserver<'_>, with: &Passing) -> Fallible<Option<Outside>> {
    step(SaveStep::Hold);
    let hold = hold_chapter(target);
    let seen = outside_since(&hold, target, current, step)?;
    step(SaveStep::Replace);
    fs::rename(&with.0, target).map_err(at(target))?;
    step(SaveStep::ReadHeld);
    Ok(seen.or_else(|| held_outside(&hold, current)))
}

fn read_chapter(ctx: &Context, path: &str) -> Fallible<Option<SpecFile>> {
    read_chapter_at(ctx, path, &ctx.spec_path.join(path), Reading::Remembered)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Reading {
    Remembered,
    Afresh,
}

fn read_chapter_at(ctx: &Context, path: &str, file: &Path, reading: Reading) -> Fallible<Option<SpecFile>> {
    let forget = || {
        held(&ctx.memory.chapters).remove(path);
        Ok(None)
    };
    let info = match fs::metadata(file) {
        Ok(info) => info,
        Err(error) if error.kind() == ErrorKind::NotFound => return forget(),
        Err(error) => return Err(at(file)(error)),
    };
    let mark = FileMark::of(&info);
    if reading == Reading::Remembered
        && let Some(known) = held(&ctx.memory.chapters).get(path).filter(|known| known.settled && known.mark == mark)
    {
        return Ok(Some(known.file.clone()));
    }
    let settled = mark.settled_before(SystemTime::now());
    let Some(content) = read_text(file).map_err(at(file))? else { return forget() };
    let chapter = SpecFile { path: path.to_owned(), hash: hash_text(&content), content: content.into(), mtime_ms: mark.modified_ms() };
    held(&ctx.memory.chapters).insert(path.to_owned(), Remembered { file: chapter.clone(), mark, settled });
    Ok(Some(chapter))
}

pub fn workspace_of(ctx: &Context, files: &[SpecFile]) -> Arc<SpecWorkspace> {
    let previous = held(&ctx.memory.built).clone();
    let workspace = Arc::new(SpecWorkspace::build(files, previous.as_deref()));
    *held(&ctx.memory.built) = Some(workspace.clone());
    workspace
}

fn walk(folder: &Path, below: &str, found: &mut Vec<String>) -> Fallible<()> {
    let entries = match fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(at(folder)(error)),
    };
    let mut entries = entries.collect::<io::Result<Vec<_>>>().map_err(at(folder))?;
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let Some(name) = entry.file_name().to_str().filter(|name| !name.starts_with('.')).map(str::to_owned) else { continue };
        let kind = entry.file_type().map_err(at(folder))?;
        if kind.is_dir() {
            walk(&entry.path(), &format!("{below}{name}/"), found)?;
        } else if kind.is_file() && is_markdown(&name) {
            found.push(format!("{below}{name}"));
        }
    }
    Ok(())
}

pub fn list_spec_files(ctx: &Context) -> Fallible<Vec<SpecFile>> {
    let mut found = Vec::new();
    walk(&ctx.spec_path, "", &mut found)?;
    let mut files = Vec::with_capacity(found.len());
    for path in &found {
        files.extend(read_chapter(ctx, path)?);
    }
    let present: HashSet<&str> = found.iter().map(String::as_str).collect();
    held(&ctx.memory.chapters).retain(|path, _| present.contains(path.as_str()));
    Ok(files)
}

pub fn read_spec_file(ctx: &Context, path: &str) -> Fallible<Option<SpecFile>> {
    read_chapter(ctx, &safe_spec_path(path)?)
}

pub fn write_spec_file(ctx: &Context, path: &str, content: &str, base_hash: Option<&str>) -> Fallible<SpecFile> {
    write_spec_file_observed(ctx, path, content, base_hash, &|_| {})
}

#[doc(hidden)]
pub fn write_spec_file_observed(ctx: &Context, path: &str, content: &str, base_hash: Option<&str>, step: StepObserver<'_>) -> Fallible<SpecFile> {
    let path = safe_spec_path(path)?;
    let target = resolve_inside_spec(ctx, &path)?;
    step(SaveStep::Check);
    let current = read_chapter_at(ctx, &path, &target, Reading::Afresh)?;
    if current.as_ref().map(|file| file.hash.as_str()) != base_hash {
        return Err(ApiError::Conflict { file: current });
    }
    step(SaveStep::Prepare);
    let temp = write_temp(&target, content)?;
    if let Some(outside) = replace_chapter(&target, current.as_ref(), step, &temp)? {
        queue_outside(ctx, &path, current.as_ref(), &outside);
    }
    Ok(read_back(ctx, &path).unwrap_or_else(|| SpecFile { path, hash: hash_text(content), content: content.into(), mtime_ms: now_ms() as f64 }))
}

fn read_back(ctx: &Context, path: &str) -> Option<SpecFile> {
    read_chapter(ctx, path).unwrap_or_else(|error| {
        eprintln!("[sakuban] {path} could not be read back: {error}");
        None
    })
}

fn rename_spec_file(ctx: &Context, from: &str, to: &str, step: StepObserver<'_>) -> Fallible<SpecFile> {
    if from == to {
        return Err(refused("The new name is the same as the old one"));
    }
    let source = Pinned::for_write(ctx, from)?;
    let target = Pinned::for_write(ctx, to)?;
    let before = source.current(from)?.ok_or_else(|| ApiError::NotFound(format!("No chapter at {from}")))?;
    let occupied = || ApiError::Refused(format!("A chapter already exists at {to}"));
    if target.current(to)?.is_some() {
        return Err(occupied());
    }
    step(SaveStep::Replace);
    source
        .folder
        .move_to(&source.name, &target.folder, &target.name)
        .map_err(|e| if e.kind() == ErrorKind::AlreadyExists { occupied() } else { at(&source.target)(e) })?;
    Ok(target.current(to).ok().flatten().unwrap_or_else(|| SpecFile { path: to.to_owned(), ..before }))
}

#[derive(Clone, Debug, PartialEq)]
pub struct RenameResult {
    pub file: SpecFile,
    pub rewritten: Vec<SpecFile>,
    pub skipped: Vec<String>,
}

pub fn rename_chapter(ctx: &Context, from: &str, to: &str) -> Fallible<RenameResult> {
    rename_chapter_observed(ctx, from, to, &|_| {})
}

#[doc(hidden)]
pub fn rename_chapter_observed(ctx: &Context, from: &str, to: &str, step: StepObserver<'_>) -> Fallible<RenameResult> {
    let before = list_spec_files(ctx)?;
    let (from, to) = (safe_spec_path(from)?, safe_spec_path(to)?);
    let mut result = RenameResult { file: rename_spec_file(ctx, &from, &to, step)?, rewritten: Vec::new(), skipped: Vec::new() };
    let (from_key, to_key) = (chapter_key_of(&from), chapter_key_of(&to));
    if from_key == to_key {
        return Ok(result);
    }
    let keys: Vec<String> = before.iter().map(|chapter| chapter_key_of(&chapter.path)).collect();
    let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
    for chapter in &before {
        let path = if chapter.path == from { &to } else { &chapter.path };
        let content = rewrite_link_chapters(&chapter.content, &|name| renamed_chapter_name(&keys, name, &from_key, &to_key));
        if *content == *chapter.content {
            continue;
        }
        match write_spec_file_observed(ctx, path, &content, Some(&chapter.hash), step) {
            Ok(written) if *path == to => result.file = written,
            Ok(written) => result.rewritten.push(written),
            Err(error) => {
                if !matches!(error, ApiError::Conflict { .. }) {
                    eprintln!("[sakuban] the links in {path} could not be rewritten: {error}");
                }
                result.skipped.push(path.clone());
            }
        }
    }
    Ok(result)
}

pub fn delete_spec_file(ctx: &Context, path: &str, base_hash: &str) -> Fallible<()> {
    delete_spec_file_observed(ctx, path, base_hash, &|_| {})
}

#[doc(hidden)]
pub fn delete_spec_file_observed(ctx: &Context, path: &str, base_hash: &str, step: StepObserver<'_>) -> Fallible<()> {
    let path = safe_spec_path(path)?;
    let missing = || ApiError::NotFound(format!("No chapter at {path}"));
    let Pinned { folder, name, target } = pin(ctx, &path)?.ok_or_else(missing)?;
    step(SaveStep::Check);
    let current = read_chapter_at(ctx, &path, &target, Reading::Afresh)?.ok_or_else(missing)?;
    if current.hash != base_hash {
        return Err(ApiError::Conflict { file: Some(current) });
    }
    step(SaveStep::Replace);
    let aside = OsString::from(passing_name("", "sakuban-removed"));
    match folder.rename(&name, &aside) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        done => done.map_err(at(&folder.join(&name)))?,
    }
    step(SaveStep::ReadHeld);
    let text = match text_aside(&folder, &aside) {
        Ok(text) => text,
        Err(error) => return Err(put_back(&folder, &aside, &name, &error)),
    };
    if let Some(text) = text.filter(|text| differs(text, Some(&current))) {
        queue_outside(ctx, &path, Some(&current), &Outside { text: Some(text) });
    }
    if let Err(error) = folder.remove(&aside) {
        eprintln!("[sakuban] {} could not be removed: {error}", folder.join(&aside).display());
    }
    Ok(())
}

struct Pinned {
    folder: Folder,
    name: OsString,
    target: PathBuf,
}

fn pin(ctx: &Context, path: &str) -> Fallible<Option<Pinned>> {
    let named = ctx.spec_path.join(path);
    let (Some(parent), Some(name)) = (named.parent(), named.file_name()) else { return Ok(None) };
    let parent = real_target(parent)?;
    target_inside(ctx, &parent.join(name))?;
    let folder = match Folder::open(parent.clone()) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        opened => opened.map_err(at(&parent))?,
    };
    let target = target_inside(ctx, &folder.join(name))?;
    Ok(Some(Pinned { folder, name: name.to_owned(), target }))
}

fn text_aside(folder: &Folder, aside: &OsStr) -> io::Result<Option<String>> {
    match folder.kind(aside)? {
        Kind::File => folder.read(aside).map(Some),
        Kind::Link => Ok(None),
        Kind::Other => Err(io::Error::new(ErrorKind::InvalidInput, "not a regular file")),
    }
}

fn put_back(folder: &Folder, aside: &OsStr, name: &OsStr, why: &io::Error) -> ApiError {
    let chapter = folder.join(name);
    match folder.rename_to_free_name(aside, name) {
        Ok(()) => at(&chapter)(io::Error::new(why.kind(), format!("{why}, so it was not deleted"))),
        Err(_) => ApiError::Failed(format!("{} was not deleted: {why}. What stood there is kept as {}.", chapter.display(), folder.join(aside).display())),
    }
}

#[derive(Debug)]
pub(crate) enum OnDisk {
    Chapter(SpecFile),
    Gone,
    Unclear,
}

pub(crate) fn on_disk(ctx: &Context, path: &str) -> OnDisk {
    if !ctx.spec_path.is_dir() {
        return OnDisk::Unclear;
    }
    let mut file = ctx.spec_path.clone();
    let mut is_file = false;
    for part in path.split('/') {
        file.push(part);
        match fs::symlink_metadata(&file) {
            Err(error) if matches!(error.kind(), ErrorKind::NotFound | ErrorKind::NotADirectory) => return OnDisk::Gone,
            Ok(info) if !info.is_symlink() => is_file = info.is_file(),
            _ => return OnDisk::Unclear,
        }
    }
    match read_chapter(ctx, path) {
        Ok(Some(chapter)) if is_file => OnDisk::Chapter(chapter),
        Ok(None) => OnDisk::Gone,
        _ => OnDisk::Unclear,
    }
}

pub fn spec_change<T>(ctx: &Context, task: impl FnOnce() -> T) -> T {
    serial(&format!("spec:{}", ctx.spec_path.display()), task)
}
