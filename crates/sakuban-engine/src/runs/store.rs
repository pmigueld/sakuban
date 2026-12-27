use std::collections::HashMap;
use std::fs;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

use sakuban_core::{ApiError, Run, RunEvent, RunIsolation, ScriptResult};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::clock;
use super::files;
use super::origin::{Marked, Origin};
use crate::agents::without_credentials;
use crate::moves::passing_name;
use crate::places::place_name;
use crate::{Fallible, failed};

const ALPHABET: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
const TAIL_CHUNK: u64 = 8192;

struct LastId {
    stamp: String,
    sequence: usize,
}

static LAST_ID: Mutex<LastId> = Mutex::new(LastId { stamp: String::new(), sequence: 0 });

pub fn new_run_id() -> String {
    new_run_id_at(clock::now_ms())
}

pub fn new_run_id_at(ms: i64) -> String {
    let mut last = LAST_ID.lock().unwrap_or_else(PoisonError::into_inner);
    let digits: String = clock::iso(ms).chars().filter(char::is_ascii_digit).collect();
    let stamp = format!("{}-{}", &digits[..8], &digits[8..]);
    if stamp <= last.stamp {
        last.sequence += 1;
    } else {
        *last = LastId { stamp, sequence: 0 };
    }
    let mut id = format!("{}-{}", last.stamp, char::from(ALPHABET[last.sequence.min(35)]));
    id.extend(clock::random_bytes::<5>().map(|byte| char::from(ALPHABET[usize::from(byte) % 36])));
    id
}

pub fn is_run_id(id: &str) -> bool {
    let mut parts = id.split('-');
    let (Some(day), Some(time), Some(tail), None) = (parts.next(), parts.next(), parts.next(), parts.next()) else { return false };
    let digits = |part: &str, length: usize| part.len() == length && part.bytes().all(|byte| byte.is_ascii_digit());
    digits(day, 8) && digits(time, 9) && tail.len() == 6 && tail.bytes().all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
}

fn checked_id(id: &str) -> Fallible<&str> {
    if is_run_id(id) { Ok(id) } else { Err(ApiError::Invalid("Not a valid run id".into())) }
}

fn is_commit(commit: Option<&str>) -> bool {
    commit.is_none_or(|sha| (40..=64).contains(&sha.len()) && sha.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')))
}

pub fn run_of_branch(branch: &str) -> Option<&str> {
    let rest = branch.strip_prefix("sakuban/").or_else(|| branch.strip_prefix("sakuban-runs/")).or_else(|| branch.strip_prefix("sakuban-run-"))?;
    let at = rest.len().checked_sub(25)?;
    let (name, id) = (rest.get(..at)?, rest.get(at..)?);
    let slug = name.strip_suffix('-')?;
    let plain = !slug.is_empty() && slug.bytes().all(|byte| matches!(byte, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'_' | b'-'));
    (plain && is_run_id(id)).then_some(id)
}

pub fn record_problem(run: &Run, worktree_dir: &Path) -> Option<&'static str> {
    if run.parent_run_id.as_deref().is_some_and(|parent| !is_run_id(parent)) {
        return Some("parentRunId");
    }
    let result = run.outcome.as_ref().and_then(|outcome| outcome.head_commit.as_deref());
    if ![run.base_commit.as_deref(), run.start_commit.as_deref(), result].into_iter().all(is_commit) {
        return Some("commit");
    }
    let mut made_for = run.parent_run_id.is_none().then_some(run.id.as_str());
    if let Some(branch) = &run.branch {
        match run_of_branch(branch) {
            Some(id) if made_for.is_none_or(|own| own == id) => made_for = Some(id),
            _ => return Some("branch"),
        }
    }
    if let Some(path) = &run.worktree_path {
        let name = path.rsplit('/').next().unwrap_or_default();
        if !is_run_id(name) || worktree_dir.join(name).to_str() != Some(path) || made_for.is_some_and(|own| own != name) {
            return Some("worktreePath");
        }
        made_for = Some(name);
    }
    let place = run.isolation.as_ref().map(|isolation| match isolation {
        RunIsolation::Container { volume, .. } => volume,
        RunIsolation::Sandbox { sandbox } => sandbox,
    });
    if place.is_some_and(|place| made_for.is_none_or(|own| place_name(own).ok().as_ref() != Some(place))) {
        return Some("isolation");
    }
    None
}

#[derive(Debug, PartialEq)]
pub enum Reading {
    Good(Box<Run>),
    Foreign(&'static str),
    NotThisRecord,
}

fn decode<T: DeserializeOwned>(text: &str) -> serde_json::Result<T> {
    serde_json::from_str(text).or_else(|error| whole_letters(text).map_or(Err(error), |text| serde_json::from_str(&text)))
}

fn whole_letters(text: &str) -> Option<String> {
    let unit = |at: usize| {
        let digits = text.get(at..at + 6)?.strip_prefix("\\u")?;
        u16::from_str_radix(digits, 16).ok().filter(|_| digits.bytes().all(|byte| byte.is_ascii_hexdigit()))
    };
    let (mut whole, mut from, mut at) = (String::new(), 0, 0);
    while let Some(found) = text[at..].find('\\') {
        at += found;
        let (first, second) = (unit(at), unit(at + 6));
        at += match (first, second) {
            (Some(0xd800..=0xdbff), Some(0xdc00..=0xdfff)) => 12,
            (Some(0xd800..=0xdfff), _) => {
                whole.push_str(&text[from..at]);
                whole.push_str("\\ufffd");
                from = at + 6;
                6
            }
            (Some(_), _) => 6,
            (None, _) => 1 + text[at + 1..].chars().next().map_or(0, char::len_utf8),
        };
    }
    (from > 0).then(|| whole + &text[from..])
}

pub fn read_record(text: &str, id: &str, worktree_dir: &Path) -> Reading {
    match decode::<Run>(text) {
        Ok(run) if run.id != id => Reading::NotThisRecord,
        Ok(run) => match record_problem(&run, worktree_dir) {
            Some(problem) => Reading::Foreign(problem),
            None => {
                let shown = |script: Option<ScriptResult>| script.map(|script| ScriptResult { command: without_credentials(&script.command), ..script });
                Reading::Good(Box::new(Run { command: without_credentials(&run.command), setup: shown(run.setup), check: shown(run.check), ..run }))
            }
        },
        Err(_) => match decode::<Value>(text) {
            Ok(value) if value.get("id").and_then(Value::as_str) == Some(id) => Reading::Foreign("shape"),
            _ => Reading::NotThisRecord,
        },
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcInfo {
    pub pid: u32,
    pub start_time: Option<String>,
    pub spawned_at: String,
    pub stdout_offset: u64,
    pub stderr_offset: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ScriptKind {
    Setup,
    Check,
}

impl ScriptKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Setup => "setup",
            Self::Check => "check",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Setup => "Setup",
            Self::Check => "Check",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptProcInfo {
    pub kind: ScriptKind,
    pub pid: u32,
    pub start_time: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ExitInfo {
    pub code: Option<i32>,
    pub signal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunPaths {
    pub record: PathBuf,
    pub context: PathBuf,
    pub compiled: PathBuf,
    pub stdout: PathBuf,
    pub stderr: PathBuf,
    pub events: PathBuf,
    pub proc: PathBuf,
    pub script_proc: PathBuf,
    pub exit: PathBuf,
    pub earlier_exit: PathBuf,
    pub setup_log: PathBuf,
    pub check_log: PathBuf,
}

impl RunPaths {
    pub fn log(&self, kind: ScriptKind) -> &Path {
        match kind {
            ScriptKind::Setup => &self.setup_log,
            ScriptKind::Check => &self.check_log,
        }
    }

    fn shown(&self) -> [&Path; 9] {
        [&self.record, &self.context, &self.compiled, &self.stdout, &self.stderr, &self.events, &self.earlier_exit, &self.setup_log, &self.check_log]
    }

    fn private(&self) -> [&Path; 3] {
        [&self.proc, &self.script_proc, &self.exit]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunText {
    Context,
    Compiled,
}

pub(crate) fn write_atomic(file: &Path, content: &[u8]) -> Fallible<()> {
    let temp = file.with_file_name(passing_name(&file.file_name().unwrap_or_default().to_string_lossy(), "tmp"));
    let written = fs::write(&temp, content).and_then(|()| fs::rename(&temp, file));
    written.inspect_err(|_| drop(fs::remove_file(&temp))).map_err(|error| about(file, &error))
}

fn about(file: &Path, error: &io::Error) -> ApiError {
    failed(format!("{}: {}", file.display(), plain(error)))
}

pub(crate) fn plain(error: &io::Error) -> String {
    let text = error.to_string();
    match (error.raw_os_error(), text.rfind(" (os error ")) {
        (Some(_), Some(at)) => text[..at].to_owned(),
        _ => text,
    }
}

fn unless_gone(file: &Path, removed: io::Result<()>) -> Fallible<()> {
    match removed {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(about(file, &error)),
        _ => Ok(()),
    }
}

pub(crate) fn remove_quietly(file: &Path) -> Fallible<()> {
    unless_gone(file, fs::remove_file(file))
}

pub(crate) fn read_json<T: DeserializeOwned>(file: &Path) -> Option<T> {
    serde_json::from_slice(&fs::read(file).ok()?).ok()
}

fn read_text(file: &Path) -> Option<String> {
    String::from_utf8(files::read(file).ok()?).ok()
}

fn last_sequence(file: &Path) -> Option<u64> {
    let mut file = files::open(file).ok()?;
    let mut end = file.metadata().ok()?.len();
    let mut line = Vec::new();
    while end > 0 {
        let start = end.saturating_sub(TAIL_CHUNK);
        let mut chunk = vec![0; usize::try_from(end - start).ok()?];
        file.seek(SeekFrom::Start(start)).ok()?;
        file.read_exact(&mut chunk).ok()?;
        if line.is_empty() && chunk.last() == Some(&b'\n') {
            chunk.pop();
        }
        let newline = chunk.iter().rposition(|byte| *byte == b'\n');
        let mut part = chunk.split_off(newline.map_or(0, |at| at + 1));
        part.append(&mut line);
        line = part;
        if newline.is_some() {
            break;
        }
        end = start;
    }
    decode::<Value>(&String::from_utf8_lossy(&line)).ok()?.get("seq")?.as_u64()
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Stamp {
    changed: (SystemTime, SystemTime),
    file: u64,
    size: u64,
}

#[cfg(unix)]
fn stamp_of(file: &Path) -> Option<Stamp> {
    use std::os::unix::fs::MetadataExt;
    let info = fs::symlink_metadata(file).ok()?;
    let inode_changed = UNIX_EPOCH + std::time::Duration::new(u64::try_from(info.ctime()).ok()?, u32::try_from(info.ctime_nsec()).ok()?);
    let stamp = Stamp { changed: (info.modified().ok()?, inode_changed), file: info.ino(), size: info.len() };
    let latest = clock::millis(stamp.changed.0.max(stamp.changed.1)).div_euclid(1000);
    (latest < clock::now_ms().div_euclid(1000)).then_some(stamp)
}

#[cfg(not(unix))]
fn stamp_of(_file: &Path) -> Option<Stamp> {
    None
}

struct Kept {
    run: Run,
    marked: Marked,
    stamp: Option<Stamp>,
}

pub struct RunStore {
    dir: PathBuf,
    state_dir: PathBuf,
    worktree_dir: PathBuf,
    repository: Option<String>,
    runs: HashMap<String, Kept>,
    sequences: HashMap<String, u64>,
    ignored: usize,
}

impl RunStore {
    pub fn new(dir: PathBuf, state_dir: PathBuf, worktree_dir: PathBuf) -> Self {
        Self { dir, state_dir, worktree_dir, repository: None, runs: HashMap::new(), sequences: HashMap::new(), ignored: 0 }
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub const fn ignored(&self) -> usize {
        self.ignored
    }

    pub fn ensure_dir(&self) -> Fallible<()> {
        files::make_folder(&self.dir).map_err(|error| about(&self.dir, &error))?;
        fs::create_dir_all(&self.state_dir).map_err(|error| about(&self.state_dir, &error))
    }

    fn marker(&self, id: &str) -> PathBuf {
        self.state_dir.join(format!("{id}.run"))
    }

    pub fn paths(&self, id: &str) -> Fallible<RunPaths> {
        let id = checked_id(id)?;
        let shown = |end: &str| self.dir.join(format!("{id}.{end}"));
        let hidden = |end: &str| self.state_dir.join(format!("{id}.{end}"));
        Ok(RunPaths {
            record: shown("json"),
            context: shown("context.txt"),
            compiled: shown("compiled.txt"),
            stdout: shown("stdout.jsonl"),
            stderr: shown("stderr.log"),
            events: shown("events.jsonl"),
            proc: hidden("proc.json"),
            script_proc: hidden("script.json"),
            exit: hidden("exit.json"),
            earlier_exit: shown("exit.json"),
            setup_log: shown("setup.log"),
            check_log: shown("check.log"),
        })
    }

    pub fn load(&mut self, reuse: bool) {
        let mut previous = std::mem::take(&mut self.runs);
        self.sequences.clear();
        self.ignored = 0;
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name();
            let Some(id) = name.to_str().and_then(|name| name.strip_suffix(".json")).filter(|id| is_run_id(id)) else { continue };
            let file = entry.path();
            let stamp = if reuse { stamp_of(&file) } else { None };
            let Some(marked) = self.marked(id) else {
                self.ignored += 1;
                continue;
            };
            let unchanged = |kept: &Kept| stamp.is_some() && kept.stamp == stamp && kept.marked == marked;
            if let Some(kept) = previous.remove(id).filter(unchanged) {
                self.runs.insert(id.to_owned(), kept);
                continue;
            }
            let run = match read_text(&file).map_or(Reading::NotThisRecord, |text| read_record(&text, id, &self.worktree_dir)) {
                Reading::Good(run) => marked.settle(*run).ok(),
                Reading::Foreign(_) => None,
                Reading::NotThisRecord => continue,
            };
            match run {
                Some(run) => drop(self.runs.insert(id.to_owned(), Kept { run, marked, stamp })),
                None => self.ignored += 1,
            }
        }
    }

    fn marked(&self, id: &str) -> Option<Marked> {
        Marked::read(&fs::read_to_string(self.marker(id)).ok()?)
    }

    pub fn is_earlier(&self, id: &str) -> bool {
        self.runs.get(id).is_some_and(|kept| kept.marked == Marked::Earlier)
    }

    pub fn origin(&self, id: &str) -> Option<Origin> {
        self.runs.get(id).and_then(|kept| kept.marked.origin(&kept.run, self.repository.as_deref()))
    }

    pub fn work_in(&mut self, repository: String) {
        self.repository = Some(repository);
    }

    pub fn sharing(&self, id: &str) -> Vec<String> {
        let Some(own) = self.get(id) else { return Vec::new() };
        let shares = |run: &&Run| {
            run.id == id || (own.worktree_path.is_some() && run.worktree_path == own.worktree_path) || (own.branch.is_some() && run.branch == own.branch)
        };
        self.all().filter(shares).map(|run| run.id.clone()).collect()
    }

    pub fn others_beside(&self, id: &str) -> impl Iterator<Item = &Run> {
        self.sharing(id).into_iter().filter(move |other| other != id).filter_map(|other| self.get(&other))
    }

    pub fn went_on_from(&self, id: &str) -> impl Iterator<Item = &Run> {
        let made = self.get(id).map(|run| run.created_at.clone());
        self.others_beside(id).filter(move |other| other.parent_run_id.as_deref() == Some(id) || made.as_ref().is_some_and(|made| other.created_at > *made))
    }

    pub fn continued_by(&self, id: &str) -> Option<&Run> {
        let latest = || self.went_on_from(id).max_by(|a, b| a.created_at.cmp(&b.created_at));
        self.all().find(|other| other.parent_run_id.as_deref() == Some(id)).or_else(latest)
    }

    pub fn note(&mut self, id: &str, change: impl FnOnce(&mut Origin)) -> Fallible<()> {
        let mut origin = self.origin(id).ok_or_else(|| failed("it is not known where this run works"))?;
        change(&mut origin);
        self.write_marker(id, &origin)?;
        if let Some(kept) = self.runs.get_mut(id) {
            kept.marked = Marked::Kept(Box::new(origin));
        }
        Ok(())
    }

    fn write_marker(&self, id: &str, origin: &Origin) -> Fallible<()> {
        write_atomic(&self.marker(id), &serde_json::to_vec(origin).map_err(failed)?)
    }

    pub fn list(&self) -> Vec<Run> {
        let mut runs = self.all().cloned().collect::<Vec<_>>();
        runs.sort_unstable_by(|a, b| b.created_at.cmp(&a.created_at).then_with(|| b.id.cmp(&a.id)));
        runs
    }

    pub fn all(&self) -> impl Iterator<Item = &Run> {
        self.runs.values().map(|kept| &kept.run)
    }

    pub fn get(&self, id: &str) -> Option<&Run> {
        self.runs.get(id).map(|kept| &kept.run)
    }

    pub fn get_mut(&mut self, id: &str) -> Option<&mut Run> {
        self.runs.get_mut(id).map(|kept| {
            kept.stamp = None;
            &mut kept.run
        })
    }

    pub fn require(&self, id: &str) -> Fallible<&Run> {
        self.get(checked_id(id)?).ok_or_else(|| ApiError::NotFound("No such run".into()))
    }

    pub fn add(&mut self, run: Run, origin: Origin) -> Fallible<()> {
        let id = checked_id(&run.id)?.to_owned();
        self.ensure_dir()?;
        self.write_marker(&id, &origin)?;
        self.write_record(&run)?;
        self.runs.insert(id, Kept { run, marked: Marked::Kept(Box::new(origin)), stamp: None });
        Ok(())
    }

    pub fn save(&self, id: &str) -> Fallible<()> {
        let run = self.require(id)?;
        self.ensure_dir()?;
        self.write_record(run)
    }

    fn write_record(&self, run: &Run) -> Fallible<()> {
        let mut text = serde_json::to_vec_pretty(run).map_err(failed)?;
        text.push(b'\n');
        let file = self.paths(&run.id)?.record;
        files::write(&file, &text).map_err(|error| about(&file, &error))
    }

    pub fn write_text(&self, id: &str, kind: RunText, text: &str) -> Fallible<()> {
        self.ensure_dir()?;
        let file = self.text_file(id, kind)?;
        files::write(&file, text.as_bytes()).map_err(|error| about(&file, &error))
    }

    pub fn read_text(&self, id: &str, kind: RunText) -> Option<String> {
        files::read(&self.text_file(id, kind).ok()?).ok().map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
    }

    fn text_file(&self, id: &str, kind: RunText) -> Fallible<PathBuf> {
        let paths = self.paths(id)?;
        Ok(match kind {
            RunText::Context => paths.context,
            RunText::Compiled => paths.compiled,
        })
    }

    pub fn compiled_context(&self, id: &str) -> Option<String> {
        self.read_text(id, RunText::Compiled).or_else(|| self.read_text(id, RunText::Context))
    }

    pub fn next_seq(&mut self, id: &str) -> Fallible<u64> {
        let last = match self.sequences.get(id) {
            Some(last) => *last,
            None => last_sequence(&self.paths(id)?.events).unwrap_or_else(|| self.read_events(id).iter().map(|event| event.seq).max().unwrap_or(0)),
        };
        self.sequences.insert(id.to_owned(), last + 1);
        Ok(last + 1)
    }

    pub fn append_events(&self, id: &str, events: &[RunEvent]) -> Fallible<()> {
        if events.is_empty() {
            return Ok(());
        }
        self.ensure_dir()?;
        let mut lines = Vec::new();
        for event in events {
            serde_json::to_writer(&mut lines, event).map_err(failed)?;
            lines.push(b'\n');
        }
        let file = self.paths(id)?.events;
        files::append(&file).and_then(|mut file| file.write_all(&lines)).map_err(|error| about(&file, &error))
    }

    pub fn read_events(&self, id: &str) -> Vec<RunEvent> {
        let Some(bytes) = self.paths(id).ok().and_then(|paths| files::read(&paths.events).ok()) else { return Vec::new() };
        bytes.split(|byte| *byte == b'\n').filter_map(|line| decode(&String::from_utf8_lossy(line)).ok()).collect()
    }

    pub fn read_proc(&self, id: &str) -> Option<ProcInfo> {
        read_json(&self.paths(id).ok()?.proc)
    }

    pub fn write_proc(&self, id: &str, proc: &ProcInfo) -> Fallible<()> {
        self.ensure_dir()?;
        write_atomic(&self.paths(id)?.proc, &serde_json::to_vec(proc).map_err(failed)?)
    }

    pub fn remove_proc(&self, id: &str) -> Fallible<()> {
        remove_quietly(&self.paths(id)?.proc)
    }

    pub fn read_script_proc(&self, id: &str) -> Option<ScriptProcInfo> {
        read_json(&self.paths(id).ok()?.script_proc)
    }

    pub fn write_script_proc(&self, id: &str, proc: &ScriptProcInfo) -> Fallible<()> {
        self.ensure_dir()?;
        write_atomic(&self.paths(id)?.script_proc, &serde_json::to_vec(proc).map_err(failed)?)
    }

    pub fn remove_script_proc(&self, id: &str) -> Fallible<()> {
        remove_quietly(&self.paths(id)?.script_proc)
    }

    pub fn remove(&mut self, id: &str) -> Fallible<()> {
        let paths = self.paths(id)?;
        for file in paths.shown() {
            unless_gone(file, files::remove(file))?;
        }
        for file in paths.private() {
            remove_quietly(file)?;
        }
        remove_quietly(&self.marker(id))?;
        self.runs.remove(id);
        self.sequences.remove(id);
        Ok(())
    }
}
