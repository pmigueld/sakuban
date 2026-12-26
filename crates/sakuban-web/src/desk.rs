use std::collections::BTreeMap;
use std::sync::Arc;

use sakuban_core::{
    ApiError, ApiResult, Reply, Request, RunMode, RunsAvailability, RunsBlocker, ServerEvent, SpecFile, WorkspaceSnapshot, chapter_key_of, hash_text,
    renamed_chapter_name, rewrite_link_chapters,
};

use crate::leaving::Leftover;
use crate::names::safe_spec_path;
use crate::place::Place;
use crate::storage::{Stamp, Storage, StorageError};

pub const ONLY_THE_EDITOR: &str = "Agents run from the Sakuban app on your computer. In a browser Sakuban is the editor alone.";

const SAFE_TICK_MS: f64 = 1000.0;

struct Cached {
    file: SpecFile,
    stamp: Stamp,
    observed_at: f64,
}

impl Cached {
    fn still_stands(&self, stamp: Stamp, now: f64) -> bool {
        (0.0..30000.0).contains(&(now - self.observed_at))
            && self.stamp == stamp
            && (stamp.mtime_ms / SAFE_TICK_MS).floor() < (self.observed_at / SAFE_TICK_MS).floor()
    }
}

pub struct Desk<S> {
    storage: S,
    place: Place,
    cache: BTreeMap<String, Cached>,
    known: BTreeMap<String, String>,
    pub refresh_error: Option<StorageError>,
}

#[derive(Debug)]
pub struct Answer {
    pub result: ApiResult,
    pub event: Option<ServerEvent>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Import {
    pub name: String,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Imported {
    pub added: Vec<String>,
    pub renamed: Vec<(String, String)>,
    pub already_here: Vec<String>,
    pub refused: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PutBack {
    Saved(String),
    KeptAs { path: String, copy: String },
    NotYet { path: String, reason: String },
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PutBacks {
    pub outcomes: Vec<PutBack>,
    pub waiting: Vec<Leftover>,
}

impl From<StorageError> for ApiError {
    fn from(error: StorageError) -> Self {
        match error {
            StorageError::Changed => Self::Conflict { file: None },
            other => Self::Failed(other.text()),
        }
    }
}

impl<S: Storage> Desk<S> {
    pub fn new(storage: S, place: Place) -> Self {
        Self { storage, place, cache: BTreeMap::new(), known: BTreeMap::new(), refresh_error: None }
    }

    pub fn carry_on(&mut self, before: Self) {
        self.known = before.known;
    }

    pub fn place(&self) -> &Place {
        &self.place
    }

    pub fn storage(&self) -> &S {
        &self.storage
    }

    pub async fn answer(&mut self, request: Request) -> Answer {
        let result = match request {
            Request::Workspace => return self.open().await,
            Request::WriteFile { path, content, base_hash } => self.write(&path, &content, base_hash.as_deref()).await.map(Reply::File),
            Request::RenameFile { from, to } => self.rename(&from, &to).await,
            Request::DeleteFile { path, base_hash } => self.delete(&path, &base_hash).await.map(|()| Reply::Done),
            _ => return Answer { result: Err(ApiError::Unsupported(ONLY_THE_EDITOR.into())), event: None },
        };
        self.expect_news_of(&result);
        let event = self.look().await.unwrap_or_default();
        Answer { result, event }
    }

    fn expect_news_of(&mut self, result: &ApiResult) {
        let written: Vec<&SpecFile> = match result {
            Ok(Reply::File(file)) => vec![file],
            Ok(Reply::Renamed { file, rewritten, .. }) => rewritten.iter().chain([file]).collect(),
            _ => Vec::new(),
        };
        self.known.extend(written.into_iter().map(|file| (file.path.clone(), String::new())));
    }

    pub async fn look(&mut self) -> Result<Option<ServerEvent>, StorageError> {
        let files = self.scan().await?;
        Ok(self.compare(&files))
    }

    pub async fn files(&mut self) -> Result<Vec<SpecFile>, StorageError> {
        self.cache.clear();
        self.scan().await
    }

    async fn scan(&mut self) -> Result<Vec<SpecFile>, StorageError> {
        let mut found = self.storage.list().await?;
        found.retain(|entry| safe_spec_path(&entry.path).is_ok_and(|path| path == entry.path));
        found.sort_by(|a, b| a.path.cmp(&b.path));
        self.cache.retain(|path, _| found.binary_search_by(|entry| entry.path.cmp(path)).is_ok());
        let mut files = Vec::with_capacity(found.len());
        for entry in found {
            if let Some(file) = self.remembered(&entry.path, entry.stamp) {
                files.push(file);
            } else if let Some(file) = self.read(&entry.path).await? {
                files.push(file);
            }
        }
        Ok(files)
    }

    pub async fn take_in(&mut self, imports: Vec<Import>) -> (Imported, Option<ServerEvent>) {
        self.take_in_when(imports, || true).await
    }

    pub(crate) async fn take_in_when(&mut self, imports: Vec<Import>, allowed: impl Fn() -> bool) -> (Imported, Option<ServerEvent>) {
        let mut outcome = Imported::default();
        for import in imports {
            match self.take_in_one(&import, &allowed).await {
                Ok(Arrival::New(path)) => outcome.added.push(path),
                Ok(Arrival::Renamed(path)) => outcome.renamed.push((import.name, path)),
                Ok(Arrival::AlreadyHere) => outcome.already_here.push(import.name),
                Err(error) => outcome.refused.push((import.name, error.to_string())),
            }
        }
        (outcome, self.look().await.unwrap_or_default())
    }

    pub async fn put_back(&mut self, leftovers: Vec<Leftover>) -> (PutBacks, Option<ServerEvent>) {
        let mut done = PutBacks::default();
        for leftover in leftovers {
            match self.put_back_one(&leftover).await {
                Ok(None) => {}
                Ok(Some(outcome)) => done.outcomes.push(outcome),
                Err(error) => {
                    done.outcomes.push(PutBack::NotYet { path: leftover.path.clone(), reason: error.to_string() });
                    done.waiting.push(leftover);
                }
            }
        }
        (done, self.look().await.unwrap_or_default())
    }

    async fn open(&mut self) -> Answer {
        let files = match self.files().await {
            Ok(files) => files,
            Err(error) => return Answer { result: Err(error.into()), event: None },
        };
        self.compare(&files);
        let snapshot = WorkspaceSnapshot {
            name: self.place.name.clone(),
            root: self.place.name.clone(),
            spec_dir: self.place.spec_dir.clone(),
            git: None,
            files,
            runs: RunsAvailability { available: false, reason: Some(ONLY_THE_EDITOR.into()), blocker: Some(RunsBlocker::ReadOnly) },
            run_mode: RunMode::ReadOnly,
        };
        Answer { result: Ok(Reply::Workspace(Box::new(snapshot))), event: None }
    }

    async fn write(&mut self, path: &str, content: &str, base_hash: Option<&str>) -> Result<SpecFile, ApiError> {
        let path = safe_spec_path(path)?;
        let current = self.read(&path).await?;
        if current.as_ref().map(|file| file.hash.as_str()) != base_hash {
            return Err(ApiError::Conflict { file: current });
        }
        match self.storage.write(&path, content, base_hash).await {
            Ok(()) => {}
            Err(StorageError::Changed) => return Err(ApiError::Conflict { file: self.read(&path).await? }),
            Err(error) => return Err(error.into()),
        }
        match self.read(&path).await {
            Ok(Some(file)) => Ok(file),
            result => {
                self.cache.remove(&path);
                self.refresh_error = Some(result.err().unwrap_or(StorageError::Gone));
                Ok(SpecFile { path, content: Arc::from(content), hash: hash_text(content), mtime_ms: self.storage.now_ms() })
            }
        }
    }

    async fn rename(&mut self, from: &str, to: &str) -> ApiResult {
        let before = self.files().await?;
        let mut file = self.rename_file(from, to).await?;
        let from = safe_spec_path(from)?;
        let (from_key, to_key) = (chapter_key_of(&from), chapter_key_of(&file.path));
        let mut rewritten = Vec::new();
        let mut skipped = Vec::new();
        if from_key != to_key {
            let keys: Vec<String> = before.iter().map(|chapter| chapter_key_of(&chapter.path)).collect();
            let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
            for chapter in &before {
                let path = if chapter.path == from { &file.path } else { &chapter.path }.clone();
                let content = rewrite_link_chapters(&chapter.content, &|name| renamed_chapter_name(&keys, name, &from_key, &to_key));
                if content == *chapter.content {
                    continue;
                }
                match self.write(&path, &content, Some(&chapter.hash)).await {
                    Ok(written) if path == file.path => file = written,
                    Ok(written) => rewritten.push(written),
                    Err(_) => skipped.push(path),
                }
            }
        }
        Ok(Reply::Renamed { file, rewritten, skipped })
    }

    async fn rename_file(&mut self, from: &str, to: &str) -> Result<SpecFile, ApiError> {
        let (from, to) = (safe_spec_path(from)?, safe_spec_path(to)?);
        if from == to {
            return Err(ApiError::Invalid("The new name is the same as the old one".into()));
        }
        let source = self.read(&from).await?.ok_or_else(|| ApiError::NotFound(format!("No chapter at {from}")))?;
        let taken = || ApiError::Refused(format!("A chapter already exists at {to}"));
        if self.read(&to).await?.is_some() {
            return Err(taken());
        }
        match self.storage.rename(&from, &to, &source.content, &source.hash).await {
            Ok(()) => {}
            Err(StorageError::Taken) => return Err(taken()),
            Err(StorageError::Changed) => return Err(ApiError::Conflict { file: self.read(&from).await? }),
            Err(error) => return Err(error.into()),
        }
        self.cache.remove(&from);
        match self.read(&to).await {
            Ok(Some(file)) => Ok(file),
            result => {
                self.cache.remove(&to);
                self.refresh_error = Some(result.err().unwrap_or(StorageError::Gone));
                Ok(SpecFile { path: to, ..source })
            }
        }
    }

    async fn delete(&mut self, path: &str, base_hash: &str) -> Result<(), ApiError> {
        let path = safe_spec_path(path)?;
        let current = self.read(&path).await?.ok_or_else(|| ApiError::NotFound(format!("No chapter at {path}")))?;
        if current.hash != base_hash {
            return Err(ApiError::Conflict { file: Some(current) });
        }
        self.remove(&path, base_hash).await
    }

    async fn remove(&mut self, path: &str, expected: &str) -> Result<(), ApiError> {
        match self.storage.remove(path, expected).await {
            Err(StorageError::Changed) => Err(ApiError::Conflict { file: self.read(path).await? }),
            result => result.map_err(Into::into),
        }
    }

    async fn read(&mut self, path: &str) -> Result<Option<SpecFile>, StorageError> {
        let observed_at = self.storage.now_ms();
        let Some(text) = self.storage.read(path).await? else {
            self.cache.remove(path);
            return Ok(None);
        };
        let file = SpecFile { path: path.to_owned(), hash: hash_text(&text.content), content: Arc::from(text.content), mtime_ms: text.stamp.mtime_ms };
        self.cache.insert(path.to_owned(), Cached { file: file.clone(), stamp: text.stamp, observed_at });
        Ok(Some(file))
    }

    fn remembered(&self, path: &str, stamp: Stamp) -> Option<SpecFile> {
        self.cache.get(path).filter(|cached| cached.still_stands(stamp, self.storage.now_ms())).map(|cached| cached.file.clone())
    }

    fn compare(&mut self, files: &[SpecFile]) -> Option<ServerEvent> {
        let now: BTreeMap<String, String> = files.iter().map(|file| (file.path.clone(), file.hash.clone())).collect();
        let changed: Vec<SpecFile> = files.iter().filter(|file| self.known.get(&file.path) != Some(&file.hash)).cloned().collect();
        let removed: Vec<String> = self.known.keys().filter(|path| !now.contains_key(*path)).cloned().collect();
        self.known = now;
        (!changed.is_empty() || !removed.is_empty()).then_some(ServerEvent::Files { changed, removed, git: None, runs: None })
    }

    async fn take_in_one(&mut self, import: &Import, allowed: &impl Fn() -> bool) -> Result<Arrival, ApiError> {
        let path = safe_spec_path(&import.name)?;
        let content = std::str::from_utf8(&import.bytes).map_err(|_| ApiError::Invalid("it is not text in UTF-8".into()))?;
        let mut candidate = path.clone();
        let mut number = 1;
        while let Some(present) = self.read(&candidate).await? {
            if *present.content == *content {
                return Ok(Arrival::AlreadyHere);
            }
            number += 1;
            candidate = beside(&path, &number.to_string());
        }
        if !allowed() {
            return Err(ApiError::Refused("Turn off reading mode to import files.".into()));
        }
        self.storage.write(&candidate, content, None).await?;
        Ok(if candidate == path { Arrival::New(path) } else { Arrival::Renamed(candidate) })
    }

    async fn put_back_one(&mut self, leftover: &Leftover) -> Result<Option<PutBack>, ApiError> {
        let path = leftover.path.clone();
        match self.write(&path, &leftover.content, leftover.base_hash.as_deref()).await {
            Ok(_) => Ok(Some(PutBack::Saved(path))),
            Err(ApiError::Conflict { file: Some(present) }) if *present.content == *leftover.content => Ok(None),
            Err(ApiError::Conflict { .. }) => {
                let import = Import { name: beside(&path, "unsaved"), bytes: leftover.content.clone().into_bytes() };
                Ok(match self.take_in_one(&import, &|| true).await? {
                    Arrival::New(copy) | Arrival::Renamed(copy) => Some(PutBack::KeptAs { path, copy }),
                    Arrival::AlreadyHere => None,
                })
            }
            Err(error) => Err(error),
        }
    }
}

enum Arrival {
    New(String),
    Renamed(String),
    AlreadyHere,
}

fn beside(path: &str, suffix: &str) -> String {
    let (stem, extension) = path.split_at(path.len() - ".md".len());
    format!("{stem}-{suffix}{extension}")
}
