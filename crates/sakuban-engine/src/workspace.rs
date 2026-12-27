use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{self, ErrorKind, Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use sakuban_core::text::is_blank;
use sakuban_core::{ApiError, ServerEvent, SpecFile, SpecWorkspace, chapter_key_of, hash_text, renamed_chapter_name, rewrite_link_chapters};

use crate::Fallible;
use crate::context::{Context, at, has_drive};
use crate::incoming::{IncomingDraft, WHILE_SAVING, enqueue_incoming, unique_id};
use crate::moves::{Folder, Kind, decoded, is_unsupported, passing_name, plain_permissions, read_regular, text_in};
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

const COARSEST_CLOCK: i64 = 2;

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
        i64::try_from(now).is_ok_and(|now| self.modified.0.max(self.changed.0) + COARSEST_CLOCK < now)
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
        let (Some(parent), Some(name)) = (target.parent(), target.file_name()) else { return Err(refused("path is required")) };
        let root = fs::canonicalize(&ctx.root).map_err(at(&ctx.root))?;
        let base = if parent.starts_with(&root) { root } else { real_target(&ctx.spec_path)? };
        fs::create_dir_all(&base).map_err(at(&base))?;
        let mut folder = Folder::open(base.clone()).map_err(at(&base))?;
        for part in parent.strip_prefix(&base).map_err(|_| refused("path resolves outside the specification folder"))? {
            folder = folder.child(part, 0o777).map_err(at(&folder.join(part)))?;
        }
        Ok(Self { folder, name: name.to_owned(), target })
    }

    fn current(&self, path: &str) -> Fallible<Option<SpecFile>> {
        let reader = match self.folder.reader(&self.name) {
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            opened => opened.map_err(at(&self.target))?,
        };
        let mark = FileMark::of(&reader.metadata().map_err(at(&self.target))?);
        let content = text_in(reader).map_err(at(&self.target))?;
        Ok(Some(SpecFile { path: path.to_owned(), hash: hash_text(&content), content: content.into(), mtime_ms: mark.modified_ms() }))
    }

    fn info(&self) -> io::Result<fs::Metadata> {
        self.folder.reader(&self.name)?.metadata()
    }

    fn prepare(&self, content: &str) -> io::Result<OsString> {
        let temp = OsString::from(passing_name("", "sakuban-tmp"));
        let mut output = self.folder.create(&temp)?;
        let written = output.write_all(content.as_bytes()).and_then(|()| self.info().map_or(Ok(()), |info| output.set_permissions(plain_permissions(&info))));
        written.inspect_err(|_| self.let_go(&temp)).map(|()| temp)
    }

    fn let_go(&self, passing: &OsStr) {
        if let Err(error) = self.folder.remove(passing) {
            eprintln!("[sakuban] {} could not be removed: {error}", self.folder.join(passing).display());
        }
    }

    fn is_still(&self, file: &fs::File) -> bool {
        let inode = |info: io::Result<fs::Metadata>| info.map(|info| FileMark::of(&info).inode).ok();
        inode(self.info()).is_some_and(|now| Some(now) == inode(file.metadata()))
    }

    fn copy(&self, step: StepObserver<'_>) -> io::Result<(Held, Vec<u8>, fs::File)> {
        let mut turns = 0;
        loop {
            let mut file = self.folder.reader(&self.name)?;
            let (held, mut bytes) = (Held::unread(), Vec::new());
            file.read_to_end(&mut bytes)?;
            self.folder.create(&held.name)?.write_all(&bytes).inspect_err(|_| self.let_go(&held.name))?;
            step(SaveStep::Copied);
            turns += 1;
            if turns == COPIES || self.is_still(&file) {
                return Ok((held, bytes, file));
            }
            self.let_go(&held.name);
        }
    }

    fn hold_and_replace(&self, temp: &OsStr, disk: Disk, step: StepObserver<'_>) -> io::Result<Held> {
        let replace = |held: &Held| {
            step(SaveStep::Swap);
            self.folder.rename(temp, &self.name).inspect_err(|_| self.let_go(&held.name))
        };
        match disk {
            Disk::Exchanges => self.folder.exchange(temp, &self.name).map(|()| Held { name: temp.to_owned(), newer: None }),
            Disk::Links => {
                let held = Held::unread();
                self.folder.link(&self.name, &self.folder, &held.name)?;
                replace(&held).map(|()| held)
            }
            Disk::Renames => {
                let (held, bytes, mut file) = self.copy(step)?;
                replace(&held)?;
                let mut now = Vec::new();
                match file.rewind().and_then(|()| file.read_to_end(&mut now)) {
                    Ok(_) if now == bytes => Ok(held),
                    Ok(_) => Ok(self.hold_newer(held, now)),
                    Err(error) => Ok(Held { newer: Some(Err(error)), ..held }),
                }
            }
        }
    }

    fn hold_newer(&self, held: Held, now: Vec<u8>) -> Held {
        let newer = Held::unread();
        match self.folder.create(&newer.name).and_then(|mut file| file.write_all(&now).inspect_err(|_| self.let_go(&newer.name))) {
            Ok(()) => {
                self.let_go(&held.name);
                newer
            }
            Err(_) => Held { newer: Some(Ok(decoded(now))), ..held },
        }
    }

    fn publish(&self, temp: &OsStr, disk: Disk, step: StepObserver<'_>) -> io::Result<Option<Held>> {
        match self.hold_and_replace(temp, disk, step) {
            Err(error) if error.kind() == ErrorKind::NotFound => match self.folder.move_to(temp, &self.folder, &self.name) {
                Err(error) if error.kind() == ErrorKind::AlreadyExists => self.publish(temp, disk, step),
                moved => moved.map(|()| None),
            },
            Err(error) if is_unsupported(&error) && disk != Disk::Renames => {
                self.publish(temp, if disk == Disk::Exchanges { Disk::Links } else { Disk::Renames }, step)
            }
            answer => answer.map(Some),
        }
    }
}

const COPIES: usize = 5;

struct Held {
    name: OsString,
    newer: Option<io::Result<String>>,
}

impl Held {
    fn unread() -> Self {
        Self { name: OsString::from(passing_name("", "sakuban-held")), newer: None }
    }
}

#[doc(hidden)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Disk {
    Exchanges,
    Links,
    Renames,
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
    Copied,
    Swap,
    ReadHeld,
}

#[doc(hidden)]
pub type StepObserver<'a> = &'a dyn Fn(SaveStep);

struct Outside {
    text: Option<String>,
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

fn rescue_outside(ctx: &Context, text: &str) -> Option<PathBuf> {
    fs::create_dir_all(&ctx.state_dir).ok()?;
    let file = ctx.state_dir.join(format!("incoming-lost-{}.md", unique_id()));
    fs::write(&file, text).is_ok().then_some(file)
}

fn queue_outside(ctx: &Context, path: &str, current: Option<&SpecFile>, outside: &Outside, held: Option<PathBuf>) -> bool {
    let base = current.map(|file| &*file.content);
    let proposed = outside.text.as_deref();
    if proposed == base {
        return true;
    }
    if let Err(error) = enqueue_incoming(ctx, IncomingDraft { path, base, proposed, who: WHILE_SAVING, rescue: true }) {
        let rescued = proposed.and_then(|text| rescue_outside(ctx, text));
        let safe = rescued.is_some();
        let rescued_path = rescued.or(held).map(|file| file.to_string_lossy().into_owned());
        eprintln!("[sakuban] an outside write to {path} could not be queued: {error}");
        ctx.publish(ServerEvent::IncomingLost { path: path.to_owned(), reason: error.to_string(), rescued_path });
        return safe;
    }
    true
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
    write_spec_file_on(ctx, Disk::Exchanges, path, content, base_hash, step)
}

#[doc(hidden)]
pub fn write_spec_file_on(ctx: &Context, disk: Disk, path: &str, content: &str, base_hash: Option<&str>, step: StepObserver<'_>) -> Fallible<SpecFile> {
    let path = safe_spec_path(path)?;
    let chapter = Pinned::for_write(ctx, &path)?;
    step(SaveStep::Check);
    let current = chapter.current(&path)?;
    if current.as_ref().map(|file| file.hash.as_str()) != base_hash {
        return Err(ApiError::Conflict { file: current });
    }
    step(SaveStep::Prepare);
    let temp = chapter.prepare(content).map_err(at(&chapter.target))?;
    step(SaveStep::Hold);
    let inode = || chapter.info().ok().map(|info| FileMark::of(&info).inode);
    let before = inode();
    step(SaveStep::Look);
    let seen = inode().filter(|now| Some(*now) != before).and_then(|_| {
        step(SaveStep::ReadReplacement);
        chapter.folder.read(&chapter.name).ok()
    });
    step(SaveStep::Replace);
    let kept = chapter.publish(&temp, disk, step).inspect_err(|_| chapter.let_go(&temp)).map_err(at(&chapter.target))?;
    step(SaveStep::ReadHeld);
    settle_displaced(ctx, &path, current.as_ref(), &chapter, kept, seen);
    Ok(chapter.current(&path).ok().flatten().unwrap_or_else(|| SpecFile { path, hash: hash_text(content), content: content.into(), mtime_ms: now_ms() as f64 }))
}

fn settle_displaced(ctx: &Context, path: &str, current: Option<&SpecFile>, chapter: &Pinned, kept: Option<Held>, seen: Option<String>) {
    let (kept, newer) = kept.map(|held| (held.name, held.newer)).unzip();
    let is_older = matches!(newer, Some(Some(Ok(_))));
    let last = kept.as_deref().map(|name| newer.flatten().unwrap_or_else(|| chapter.folder.read(name))).transpose();
    let place = kept.as_deref().filter(|_| !is_older).map(|name| chapter.folder.join(name));
    if let Some(text) = seen.filter(|text| last.as_ref().ok().and_then(Option::as_ref) != Some(text)) {
        queue_outside(ctx, path, current, &Outside { text: Some(text) }, None);
    }
    let safe = match last {
        Ok(None) if current.is_none() => true,
        Ok(text) => queue_outside(ctx, path, current, &Outside { text }, place),
        Err(error) => {
            let rescued_path = place.map(|place| place.to_string_lossy().into_owned());
            ctx.publish(ServerEvent::IncomingLost { path: path.to_owned(), reason: error.to_string(), rescued_path });
            false
        }
    };
    if let Some(name) = kept.filter(|_| safe) {
        chapter.let_go(&name);
    }
}

fn rename_spec_file(ctx: &Context, from: &str, to: &str, step: StepObserver<'_>) -> Fallible<SpecFile> {
    if from == to {
        return Err(refused("The new name is the same as the old one"));
    }
    let missing = || ApiError::NotFound(format!("No chapter at {from}"));
    let source = pin(ctx, from)?.ok_or_else(missing)?;
    let before = source.current(from)?.ok_or_else(missing)?;
    let occupied = || ApiError::Refused(format!("A chapter already exists at {to}"));
    resolve_inside_spec(ctx, to)?;
    if read_chapter(ctx, to)?.is_some() {
        return Err(occupied());
    }
    let target = Pinned::for_write(ctx, to)?;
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
    if let Some(text) = text.filter(|text| differs(text, Some(&current)))
        && !queue_outside(ctx, &path, Some(&current), &Outside { text: Some(text) }, Some(folder.join(&aside)))
    {
        return Ok(());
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
    match folder.move_to(aside, folder, name) {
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

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn a_text_is_read_again_until_even_a_clock_of_two_seconds_must_have_moved_on() {
        let mark = FileMark { inode: 1, size: 1, modified: (100, 0), changed: (100, 0) };
        let settled = |second| mark.settled_before(UNIX_EPOCH + Duration::from_secs(second));
        assert_eq!([99, 100, 101, 102, 103].map(settled), [false, false, false, false, true]);
    }
}
