use std::collections::BTreeMap;
use std::fs;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock, PoisonError};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use rune_fs_watch::{RecursiveMode, WatchEvent, Watcher};
use sakuban_core::{ApiError, RepositoryState, RunsAvailability, ServerEvent, SpecFile};

use crate::Fallible;
use crate::context::Context;
use crate::git::{OPERATION_MARKERS, RepoInfo, RepoPaths, nearer_markers, observed, repository_mark, repository_paths, status_in, worktree_status};
use crate::incoming::{decisions_file, incoming_folder, incoming_mark};
use crate::workspace::list_spec_files;

const QUIET: Duration = Duration::from_millis(80);
const LONGEST_WAIT: Duration = Duration::from_secs(1);
const POLL: Duration = Duration::from_secs(4);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asking {
    Actively,
    Passively,
}

pub type RunsCheck = Arc<dyn Fn(Option<&RepoInfo>, Asking) -> Fallible<RunsAvailability> + Send + Sync>;

#[derive(Clone, Debug, PartialEq)]
pub struct WorkspaceContents {
    pub files: Vec<SpecFile>,
    pub state: RepositoryState,
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Mode {
    Tick,
    Flush,
    Open,
}

type Answer = Fallible<WorkspaceContents>;

#[derive(Default)]
struct Line {
    busy: bool,
    next: Option<(Mode, Arc<OnceLock<Answer>>)>,
}

struct Seen {
    state: RepositoryState,
    paths: Option<RepoPaths>,
    mark: Option<String>,
}

struct Book {
    known: BTreeMap<String, String>,
    incoming: String,
    seen: Option<Seen>,
}

#[derive(Default)]
struct Pulse {
    due: Option<Instant>,
    latest: Option<Instant>,
    broken: bool,
    closed: bool,
}

impl Pulse {
    fn stir(&mut self, now: Instant) -> bool {
        let latest = *self.latest.get_or_insert(now + LONGEST_WAIT);
        self.due.replace(latest.min(now + QUIET)).is_none()
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Place {
    deep: bool,
    identity: Option<(u64, u64)>,
}

#[derive(Clone, Default, PartialEq, Eq)]
struct Sights {
    places: BTreeMap<PathBuf, Place>,
    heeded: Vec<PathBuf>,
    lost: bool,
}

struct Shared {
    ctx: Context,
    runs: RunsCheck,
    line: Mutex<Line>,
    turn: Condvar,
    book: Mutex<Book>,
    pulse: Mutex<Pulse>,
    beat: Condvar,
    sights: Mutex<Sights>,
    scans: AtomicUsize,
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(unix)]
fn identity(path: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    fs::metadata(path).ok().map(|info| (info.dev(), info.ino()))
}

#[cfg(not(unix))]
fn identity(path: &Path) -> Option<(u64, u64)> {
    fs::metadata(path).ok().map(|_| (0, 0))
}

#[cfg(unix)]
fn file_system(path: &Path) -> Option<libc::statfs> {
    use std::os::unix::ffi::OsStrExt;
    let path = std::ffi::CString::new(path.as_os_str().as_bytes()).ok()?;
    let mut info = std::mem::MaybeUninit::<libc::statfs>::uninit();
    (unsafe { libc::statfs(path.as_ptr(), info.as_mut_ptr()) } == 0).then(|| unsafe { info.assume_init() })
}

#[cfg(target_os = "macos")]
fn changes_unseen(path: &Path) -> bool {
    file_system(path).is_some_and(|info| info.f_flags & libc::MNT_LOCAL as u32 == 0)
}

#[cfg(target_os = "linux")]
fn changes_unseen(path: &Path) -> bool {
    const SHARED: [u32; 9] = [0x6969, 0x517b, 0xff53_4d42, 0xfe53_4d42, 0x0102_1997, 0x6573_5546, 0x786f_4256, 0x5346_414f, 0x00c3_6400];
    file_system(path).is_some_and(|info| SHARED.contains(&(info.f_type as u32)))
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn changes_unseen(_path: &Path) -> bool {
    false
}

impl Sights {
    fn watch(&mut self, folder: &Path, deep: bool) {
        if folder.is_dir() {
            self.places.entry(folder.to_path_buf()).or_insert_with(|| Place { deep, identity: identity(folder) }).deep |= deep;
        }
    }

    fn await_repository(&mut self, marker: PathBuf) {
        marker.parent().inspect(|folder| self.watch(folder, false));
        self.watch(&marker, false);
        self.heeded.push(marker);
    }

    fn from(ctx: &Context, repository: Option<Option<&RepoPaths>>) -> Self {
        let mut sights = Self::default();
        let spec = &ctx.spec_path;
        sights.heeded.push(spec.clone());
        match spec.ancestors().take_while(|folder| folder.starts_with(&ctx.root)).find(|folder| folder.is_dir()) {
            Some(folder) => sights.watch(folder, folder == spec),
            None => sights.lost = true,
        }
        for link in spec.ancestors().take_while(|folder| **folder != *ctx.root).filter(|folder| folder.is_symlink()) {
            link.parent().inspect(|parent| sights.watch(parent, false));
        }
        match repository {
            None => {}
            Some(None) => sights.await_repository(ctx.root.join(".git")),
            Some(Some(paths)) => {
                let RepoPaths { git_dir, common_dir, .. } = paths;
                nearer_markers(paths).into_iter().for_each(|marker| sights.await_repository(marker));
                sights.watch(git_dir, false);
                sights.watch(common_dir, false);
                sights.watch(&common_dir.join("refs/heads"), true);
                sights.heeded.push(common_dir.join("refs/heads"));
                sights.heeded.push(common_dir.join("packed-refs"));
                for name in ["HEAD", "index"].into_iter().chain(OPERATION_MARKERS.iter().map(|(name, _)| *name)) {
                    sights.heeded.push(git_dir.join(name));
                }
            }
        }
        sights.watch(&ctx.state_dir, false);
        sights.watch(&incoming_folder(ctx), false);
        sights.heeded.push(incoming_folder(ctx));
        sights.heeded.push(decisions_file(ctx));
        sights
    }

    fn concern(&self, spec: &Path, path: &Path) -> bool {
        let passing = match path.strip_prefix(spec) {
            Ok(below) => below.iter().any(|name| name.as_encoded_bytes().starts_with(b".")),
            Err(_) => path.extension().is_some_and(|ending| ending == "lock" || ending == "tmp"),
        };
        !passing && self.heeded.iter().any(|heeded| heeded.starts_with(path) || path.starts_with(heeded))
    }
}

struct Turn<'a> {
    shared: &'a Shared,
    answer: Arc<OnceLock<Answer>>,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.answer.get_or_init(stopped);
        held(&self.shared.line).busy = false;
        self.shared.turn.notify_all();
    }
}

fn stopped() -> Answer {
    Err(ApiError::Failed("Reading the specification stopped halfway.".into()))
}

impl Shared {
    fn request(&self, mode: Mode) -> Answer {
        let mut line = held(&self.line);
        if let Some((asked, answer)) = &mut line.next {
            *asked = mode.max(*asked);
            let answer = answer.clone();
            drop(self.turn.wait_while(line, |_| answer.get().is_none()).unwrap_or_else(PoisonError::into_inner));
            return answer.get().cloned().unwrap_or_else(stopped);
        }
        let answer = Arc::<OnceLock<Answer>>::default();
        line.next = Some((mode, answer.clone()));
        let mut line = self.turn.wait_while(line, |line| line.busy).unwrap_or_else(PoisonError::into_inner);
        let mode = line.next.take().map_or(mode, |(mode, _)| mode);
        line.busy = true;
        drop(line);

        let turn = Turn { shared: self, answer };
        let found = self.scan(mode);
        turn.answer.get_or_init(|| found).clone()
    }

    fn ask(&self, mode: Mode) -> Answer {
        let answer = self.request(mode);
        if answer.is_err() || self.unsure() || self.look() != *held(&self.sights) {
            self.wake(false);
        }
        answer
    }

    fn scan(&self, mode: Mode) -> Answer {
        self.scans.fetch_add(1, Ordering::Relaxed);
        let (ctx, mut book) = (&self.ctx, held(&self.book));
        let incoming = incoming_mark(ctx);
        if incoming != book.incoming {
            book.incoming = incoming;
            ctx.publish(ServerEvent::Incoming);
        }
        let files = list_spec_files(ctx)?;
        let now = hashes(&files);
        let changed: Vec<_> = files.iter().filter(|file| book.known.get(&file.path) != Some(&file.hash)).cloned().collect();
        let removed: Vec<_> = book.known.keys().filter(|path| !now.contains_key(*path)).cloned().collect();
        let edited = !changed.is_empty() || !removed.is_empty();

        if mode == Mode::Tick {
            let Some(seen) = &book.seen else {
                if edited {
                    let git = observed(worktree_status(ctx)).map(|(_, git)| git);
                    book.known = now;
                    ctx.publish(ServerEvent::Files { changed, removed, git, runs: None });
                }
                return Ok(WorkspaceContents { files, state: RepositoryState { git: None, runs: RunsAvailability::default() } });
            };
            if !edited && Some(repository_mark(&ctx.root, seen.paths.as_ref())) == seen.mark {
                return Ok(WorkspaceContents { files, state: seen.state.clone() });
            }
        }

        let paths = repository_paths(&ctx.root);
        let mark = paths.as_ref().ok().map(|paths| repository_mark(&ctx.root, paths.as_ref()));
        let status = paths.clone().and_then(|paths| paths.map_or(Ok(None), |paths| status_in(ctx, paths)));
        let mark = mark.filter(|_| status.is_ok());
        let (repo, git) = match status {
            Err(_) if book.seen.as_ref().is_some_and(|seen| seen.mark.is_none()) => None,
            status => observed(status),
        }
        .unzip();
        let asking = if mode == Mode::Open || mode == Mode::Flush && book.seen.is_none() { Asking::Actively } else { Asking::Passively };
        let state = RepositoryState { git, runs: (self.runs)(repo.as_ref(), asking)? };
        let moved = book.seen.as_ref().is_some_and(|seen| seen.state != state);
        book.seen = Some(Seen { state: state.clone(), paths: paths.unwrap_or_default(), mark });
        book.known = now;
        let RepositoryState { git, runs } = state.clone();
        if edited {
            ctx.publish(ServerEvent::Files { changed, removed, git, runs: Some(runs) });
        } else if moved {
            ctx.publish(ServerEvent::Git { git, runs: Some(runs) });
        }
        Ok(WorkspaceContents { files, state })
    }

    fn unsure(&self) -> bool {
        held(&self.book).seen.as_ref().is_some_and(|seen| seen.mark.is_none())
    }

    fn look(&self) -> Sights {
        let paths = held(&self.book).seen.as_ref().map(|seen| seen.paths.clone());
        Sights::from(&self.ctx, paths.as_ref().map(Option::as_ref))
    }

    fn notice(&self, event: Result<WatchEvent, rune_fs_watch::Error>) {
        let concern = |path: &PathBuf| held(&self.sights).concern(&self.ctx.spec_path, path);
        match event {
            Ok(event) if event.need_rescan() || event.paths.iter().any(concern) => self.wake(false),
            Ok(_) => {}
            Err(_) => self.wake(true),
        }
    }

    fn wake(&self, broken: bool) {
        let mut pulse = held(&self.pulse);
        pulse.broken |= broken;
        if pulse.stir(Instant::now()) {
            self.beat.notify_all();
        }
    }

    fn close(&self) {
        held(&self.pulse).closed = true;
        self.beat.notify_all();
    }

    fn next_pulse(&self, patience: Option<Duration>) -> Option<Pulse> {
        let limit = patience.map(|patience| Instant::now() + patience);
        let mut pulse = held(&self.pulse);
        while !pulse.closed {
            let now = Instant::now();
            pulse = match pulse.due.into_iter().chain(limit).min() {
                Some(due) if due <= now => return Some(std::mem::take(&mut pulse)),
                Some(due) => self.beat.wait_timeout(pulse, due - now).unwrap_or_else(PoisonError::into_inner).0,
                None => self.beat.wait(pulse).unwrap_or_else(PoisonError::into_inner),
            };
        }
        None
    }
}

fn hashes(files: &[SpecFile]) -> BTreeMap<String, String> {
    files.iter().map(|file| (file.path.clone(), file.hash.clone())).collect()
}

struct Eyes {
    shared: Arc<Shared>,
    watcher: Option<Watcher>,
    places: BTreeMap<PathBuf, Place>,
}

impl Eyes {
    fn close(&mut self) {
        self.watcher = None;
        self.places.clear();
    }

    fn settle(&mut self) -> bool {
        let sights = self.shared.look();
        *held(&self.shared.sights) = sights.clone();
        if self.watcher.is_none() {
            let shared = self.shared.clone();
            self.watcher = Watcher::new(move |event| shared.notice(event)).ok().filter(Watcher::is_event_driven);
        }
        let Some(watcher) = &mut self.watcher else { return false };
        self.places.retain(|path, place| {
            let stays = sights.places.get(path) == Some(place);
            if !stays {
                let _ = watcher.unwatch(path);
            }
            stays
        });
        let (mut sees_all, mut added) = (!sights.lost, false);
        for (path, place) in &sights.places {
            sees_all &= !changes_unseen(path);
            if self.places.contains_key(path) {
                continue;
            }
            match watcher.watch(path, if place.deep { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive }) {
                Ok(()) => {
                    self.places.insert(path.clone(), *place);
                    added = true;
                }
                Err(_) => sees_all = false,
            }
        }
        if added {
            self.shared.wake(false);
        }
        sees_all
    }

    fn keep_watch(mut self, mut sees_all: bool) {
        while let Some(pulse) = self.shared.next_pulse((!sees_all).then_some(POLL)) {
            if pulse.broken {
                self.close();
            }
            let scanned = catch_unwind(AssertUnwindSafe(|| self.shared.request(Mode::Tick))).unwrap_or_else(|_| stopped());
            if let Err(error) = &scanned {
                eprintln!("[sakuban] spec scan failed: {error}");
            }
            sees_all = self.settle() && scanned.is_ok() && !self.shared.unsure();
        }
    }
}

pub struct SpecWatcher {
    shared: Arc<Shared>,
    thread: Mutex<Option<JoinHandle<()>>>,
}

pub fn watch_spec(ctx: &Context, runs: RunsCheck) -> Fallible<SpecWatcher> {
    let _ = fs::create_dir_all(incoming_folder(ctx));
    let shared = Arc::new(Shared {
        ctx: ctx.clone(),
        runs,
        line: Mutex::default(),
        turn: Condvar::new(),
        book: Mutex::new(Book { known: BTreeMap::new(), incoming: String::new(), seen: None }),
        pulse: Mutex::default(),
        beat: Condvar::new(),
        sights: Mutex::default(),
        scans: AtomicUsize::new(0),
    });
    let mut eyes = Eyes { shared: shared.clone(), watcher: None, places: BTreeMap::new() };
    let sees_all = eyes.settle();
    *held(&shared.pulse) = Pulse::default();
    *held(&shared.book) = Book { incoming: incoming_mark(ctx), known: hashes(&list_spec_files(ctx)?), seen: None };
    let thread = thread::Builder::new().name("sakuban-watch".into()).spawn(move || eyes.keep_watch(sees_all)).map_err(crate::failed)?;
    Ok(SpecWatcher { shared, thread: Mutex::new(Some(thread)) })
}

impl SpecWatcher {
    pub fn open(&self) -> Fallible<WorkspaceContents> {
        self.shared.ask(Mode::Open)
    }

    #[doc(hidden)]
    pub fn expect_news_of<'a>(&self, paths: impl IntoIterator<Item = &'a str>) {
        held(&self.shared.book).known.extend(paths.into_iter().map(|path| (path.to_owned(), String::new())));
    }

    pub fn flush(&self) -> Fallible<WorkspaceContents> {
        self.shared.ask(Mode::Flush)
    }

    pub fn tick(&self) -> Fallible<()> {
        self.shared.ask(Mode::Tick).map(drop)
    }

    #[doc(hidden)]
    pub fn waiting(&self) -> usize {
        held(&self.shared.line).next.as_ref().map_or(0, |(_, answer)| Arc::strong_count(answer) - 1)
    }

    #[doc(hidden)]
    pub fn shown(&self) -> Option<RepositoryState> {
        held(&self.shared.book).seen.as_ref().map(|seen| seen.state.clone())
    }

    #[doc(hidden)]
    pub fn scans(&self) -> usize {
        self.shared.scans.load(Ordering::Relaxed)
    }

    pub fn close(&self) {
        self.shared.close();
        let thread = held(&self.thread).take();
        if let Some(thread) = thread.filter(|thread| thread.thread().id() != thread::current().id()) {
            let _ = thread.join();
        }
    }
}

impl Drop for SpecWatcher {
    fn drop(&mut self) {
        self.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_scan_waits_for_quiet_but_not_for_ever() {
        let start = Instant::now();
        let mut pulse = Pulse::default();
        assert!(pulse.stir(start));
        assert_eq!(pulse.due, Some(start + QUIET));
        for step in 1..200 {
            let now = start + Duration::from_millis(20 * step);
            assert!(!pulse.stir(now));
            assert_eq!(pulse.due, Some((now + QUIET).min(start + LONGEST_WAIT)));
        }
    }
}
