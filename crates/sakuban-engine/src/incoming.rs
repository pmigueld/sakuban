use std::collections::BTreeMap;
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use sakuban_core::text::{trim, utf16_len};
use sakuban_core::{ApiError, INCOMING_BEYOND, IncomingEntry, IncomingListing, ProposalDecision, ProposalFile, list_proposals};
use serde::Serialize;
use serde_json::Value;

use crate::Fallible;
use crate::context::{Context, at, has_drive};
use crate::runs::clock;
use crate::serial::serial;
use crate::workspace::{OnDisk, is_markdown, on_disk};

pub const WHILE_SAVING: &str = "a program that wrote while Sakuban saved";

const MAX_ENTRIES: usize = 200;
const MAX_TEXT_BYTES: usize = 2 * 1024 * 1024;
const MAX_ENTRY_BYTES: u64 = 32 * 1024 * 1024;
const MAX_WHO: usize = 120;
const MAX_KEY: usize = 1000;
const MAX_PATH: usize = 4096;
const MAX_DECISIONS: usize = 5000;

#[derive(Clone, Copy, Debug)]
pub struct IncomingDraft<'a> {
    pub path: &'a str,
    pub base: Option<&'a str>,
    pub proposed: Option<&'a str>,
    pub who: &'a str,
    pub rescue: bool,
}

type Decisions = BTreeMap<String, BTreeMap<String, ProposalDecision>>;

pub fn incoming_folder(ctx: &Context) -> PathBuf {
    ctx.state_dir.join("incoming")
}

pub(crate) fn decisions_file(ctx: &Context) -> PathBuf {
    ctx.state_dir.join("incoming-decisions.json")
}

fn entry_file(ctx: &Context, id: &str) -> PathBuf {
    incoming_folder(ctx).join(format!("{id}.json"))
}

fn is_id(text: &str) -> bool {
    (1..=80).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn path_problem(path: &str) -> Option<&'static str> {
    if path.is_empty() || utf16_len(path) > MAX_PATH {
        return Some("path must name a chapter inside the specification folder");
    }
    if path.contains(['\0', '\\']) || path.starts_with('/') || has_drive(path) {
        return Some("path must be relative to the specification folder");
    }
    if path.split('/').any(|part| part.is_empty() || part.starts_with('.')) {
        return Some("path may not leave the specification folder or name hidden files");
    }
    (!is_markdown(path)).then_some("chapters must be .md files")
}

fn who_problem(who: &str) -> Option<String> {
    if who.is_empty() || utf16_len(who) > MAX_WHO {
        return Some(format!("who must be a label of 1 to {MAX_WHO} characters"));
    }
    (trim(who) != who || who.contains(['\0', '\r', '\n'])).then(|| "who must be one short line without leading or trailing spaces".to_owned())
}

fn too_large(text: Option<&str>) -> bool {
    text.is_some_and(|text| text.len() > MAX_TEXT_BYTES)
}

fn text_or_null(value: Option<&Value>) -> Option<Option<String>> {
    match value? {
        Value::Null => Some(None),
        Value::String(text) => Some(Some(text.clone())),
        _ => None,
    }
}

fn shaped(raw: &Value, id: &str) -> Option<IncomingEntry> {
    let text = |key: &str| raw.get(key).and_then(Value::as_str);
    let path = text("path").filter(|path| path_problem(path).is_none())?;
    let (base, proposed) = (text_or_null(raw.get("base"))?, text_or_null(raw.get("proposed"))?);
    let who = text("who").filter(|who| who_problem(who).is_none())?;
    let when = text("when").and_then(clock::parse).map(clock::iso)?;
    let usable = (base.is_some() || proposed.is_some()) && !too_large(base.as_deref()) && !too_large(proposed.as_deref());
    usable.then(|| IncomingEntry { id: id.to_owned(), path: path.to_owned(), base, proposed, who: who.to_owned(), when })
}

fn entry_ids(ctx: &Context) -> Fallible<Vec<String>> {
    let folder = incoming_folder(ctx);
    let entries = match fs::read_dir(&folder) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        opened => opened.and_then(Iterator::collect::<io::Result<Vec<_>>>).map_err(at(&folder))?,
    };
    Ok(entries.into_iter().filter_map(|entry| entry.file_name().to_str()?.strip_suffix(".json").map(str::to_owned)).collect())
}

fn json_in(bytes: &[u8]) -> Option<Value> {
    serde_json::from_str(&String::from_utf8_lossy(bytes)).ok()
}

fn read_entry(ctx: &Context, id: &str) -> Option<IncomingEntry> {
    let file = entry_file(ctx, id);
    if fs::metadata(&file).ok()?.len() > MAX_ENTRY_BYTES {
        return None;
    }
    shaped(&json_in(&fs::read(&file).ok()?)?, id)
}

pub fn read_queue(ctx: &Context) -> Vec<IncomingEntry> {
    entries_of(ctx, &entry_ids(ctx).unwrap_or_default())
}

fn entries_of(ctx: &Context, ids: &[String]) -> Vec<IncomingEntry> {
    let mut found: Vec<_> = ids.iter().filter(|id| is_id(id)).filter_map(|id| read_entry(ctx, id)).collect();
    found.sort_by(|a, b| (&a.when, &a.id).cmp(&(&b.when, &b.id)));
    found
}

pub fn enqueue_incoming(ctx: &Context, draft: IncomingDraft<'_>) -> Fallible<IncomingEntry> {
    let IncomingDraft { path, base, proposed, who, rescue } = draft;
    if let Some(problem) = path_problem(path) {
        return Err(ApiError::Invalid(problem.to_owned()));
    }
    if base.is_none() && proposed.is_none() {
        return Err(ApiError::Invalid("There is no chapter to remove and no text to add".into()));
    }
    if let Some(problem) = who_problem(who) {
        return Err(ApiError::Invalid(problem));
    }
    if base == proposed {
        return Err(ApiError::Refused(format!("That text is the same as {path}, so there is nothing to queue.")));
    }
    for (what, text) in [("chapter", base), ("proposed", proposed)] {
        if too_large(text) {
            return Err(ApiError::Failed(format!("The {what} text is larger than the {} MiB the queue holds.", MAX_TEXT_BYTES / (1024 * 1024))));
        }
    }
    if !rescue && read_queue(ctx).len() >= MAX_ENTRIES {
        return Err(ApiError::Failed(format!("The queue of outside changes is full ({MAX_ENTRIES} entries). Review it in Sakuban before queueing more.")));
    }
    let entry = IncomingEntry {
        id: unique_id(),
        path: path.to_owned(),
        base: base.map(str::to_owned),
        proposed: proposed.map(str::to_owned),
        who: who.to_owned(),
        when: clock::now(),
    };
    let folder = incoming_folder(ctx);
    fs::create_dir_all(&folder).map_err(at(&folder))?;
    write_atomically(&entry_file(ctx, &entry.id), &entry)?;
    Ok(entry)
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn unique_id() -> String {
    let mut now = clock::now_ms().unsigned_abs();
    let mut digits = Vec::new();
    while now > 0 {
        digits.extend(char::from_digit((now % 36) as u32, 36));
        now /= 36;
    }
    format!("{}-{}", digits.iter().rev().collect::<String>(), hex(&clock::random_bytes::<6>()))
}

fn write_atomically(file: &Path, value: &impl Serialize) -> Fallible<()> {
    let text = serde_json::to_string_pretty(value).map_err(crate::failed)? + "\n";
    let mut name = file.file_name().unwrap_or_default().to_owned();
    name.push(format!(".{}.{}.tmp", std::process::id(), hex(&clock::random_bytes::<4>())));
    let temp = file.with_file_name(name);
    fs::write(&temp, text).and_then(|()| fs::rename(&temp, file)).map_err(|error| {
        let _ = fs::remove_file(&temp);
        at(file)(error)
    })
}

fn read_decisions(ctx: &Context) -> Fallible<Decisions> {
    let file = decisions_file(ctx);
    let bytes = match fs::read(&file) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Decisions::new()),
        read => read.map_err(at(&file))?,
    };
    let Some(Value::Object(raw)) = json_in(&bytes) else { return Ok(Decisions::new()) };
    let decided = |value: Value| match value.as_str() {
        Some("accepted") => Some(ProposalDecision::Accepted),
        Some("declined") => Some(ProposalDecision::Declined),
        _ => None,
    };
    let of_entry = |(id, value): (String, Value)| {
        let Value::Object(entries) = value else { return None };
        let decisions: BTreeMap<_, _> = entries.into_iter().filter(|(key, _)| is_key(key)).filter_map(|(key, value)| Some((key, decided(value)?))).collect();
        (is_id(&id) && !decisions.is_empty()).then_some((id, decisions))
    };
    Ok(raw.into_iter().filter_map(of_entry).collect())
}

fn is_key(key: &str) -> bool {
    !key.is_empty() && utf16_len(key) <= MAX_KEY
}

fn write_decisions(ctx: &Context, all: &Decisions) -> Fallible<()> {
    fs::create_dir_all(&ctx.state_dir).map_err(at(&ctx.state_dir))?;
    write_atomically(&decisions_file(ctx), all)
}

fn still_open(ctx: &Context, entry: &IncomingEntry, decisions: Option<&BTreeMap<String, ProposalDecision>>) -> bool {
    let current = match on_disk(ctx, &entry.path) {
        OnDisk::Chapter(chapter) => Some(chapter.content.to_string()),
        OnDisk::Gone => None,
        OnDisk::Unclear => return true,
    };
    let change = ProposalFile { path: entry.path.clone(), base: entry.base.clone(), proposed: entry.proposed.clone() };
    let set = list_proposals(&[change], &|_| current.clone());
    let undecided = |key: &str| decisions.is_none_or(|decisions| !decisions.contains_key(key));
    set.proposals.iter().any(|proposal| undecided(&proposal.key)) || !set.beyond.is_empty() && undecided(INCOMING_BEYOND)
}

fn listing(ctx: &Context) -> Fallible<IncomingListing> {
    let mut decisions = read_decisions(ctx)?;
    let recorded = decisions.len();
    let mut ids = entry_ids(ctx)?;
    let mut entries = Vec::new();
    for entry in entries_of(ctx, &ids) {
        if still_open(ctx, &entry, decisions.get(&entry.id)) {
            entries.push(entry);
            continue;
        }
        let file = entry_file(ctx, &entry.id);
        match fs::remove_file(&file) {
            Err(error) if error.kind() != ErrorKind::NotFound => return Err(at(&file)(error)),
            _ => ids.retain(|id| *id != entry.id),
        }
    }
    decisions.retain(|id, _| ids.contains(id));
    if decisions.len() != recorded {
        write_decisions(ctx, &decisions)?;
    }
    decisions.retain(|id, _| entries.iter().any(|entry| entry.id == *id));
    Ok(IncomingListing { entries, decisions })
}

fn in_turn<T>(ctx: &Context, task: impl FnOnce() -> T) -> T {
    serial(&format!("incoming:{}", ctx.state_dir.display()), task)
}

pub fn list_incoming(ctx: &Context) -> Fallible<IncomingListing> {
    in_turn(ctx, || listing(ctx))
}

pub fn decide_incoming(ctx: &Context, id: &str, key: &str, decision: Option<ProposalDecision>) -> Fallible<IncomingListing> {
    if !is_id(id) {
        return Err(ApiError::Invalid("id must name a queued change".into()));
    }
    if !is_key(key) {
        return Err(ApiError::Invalid("key must name a proposal".into()));
    }
    in_turn(ctx, || {
        if read_entry(ctx, id).is_none() {
            return Err(ApiError::NotFound(format!("There is no queued change {id}")));
        }
        let mut all = read_decisions(ctx)?;
        let decisions = all.entry(id.to_owned()).or_default();
        match decision {
            Some(decision) => decisions.insert(key.to_owned(), decision),
            None => decisions.remove(key),
        };
        if decisions.len() > MAX_DECISIONS {
            return Err(ApiError::Invalid("Too many decisions are recorded for this change".into()));
        }
        if decisions.is_empty() {
            all.remove(id);
        }
        write_decisions(ctx, &all)?;
        listing(ctx)
    })
}

pub fn incoming_mark(ctx: &Context) -> String {
    let mut ids = entry_ids(ctx).unwrap_or_default();
    ids.sort();
    let decided = fs::metadata(decisions_file(ctx)).ok().map(|info| {
        let modified = info.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
        format!("{}:{}", info.len(), modified.as_nanos())
    });
    format!("{}|{}", ids.join("\n"), decided.unwrap_or_default())
}
