use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::future::Future;
use std::rc::Rc;

use sakuban_core::hash_text;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Stamp {
    pub mtime_ms: f64,
    pub size: u64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Found {
    pub path: String,
    pub stamp: Stamp,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Text {
    pub content: String,
    pub stamp: Stamp,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StorageError {
    Changed,
    Taken,
    Denied,
    Gone,
    Full,
    Failed(String),
}

impl StorageError {
    pub fn text(&self) -> String {
        match self {
            Self::Taken => "Another chapter already has that name.".into(),
            Self::Changed => "The chapter changed while it was being saved.".into(),
            Self::Denied => "The browser no longer lets Sakuban use this folder. Open it again to give permission.".into(),
            Self::Gone => "The folder is no longer where it was. Open it again.".into(),
            Self::Full => "The browser has no room left for this document. Export it, then free some space.".into(),
            Self::Failed(text) => text.clone(),
        }
    }
}

pub trait Storage {
    fn now_ms(&self) -> f64;
    fn list(&self) -> impl Future<Output = Result<Vec<Found>, StorageError>>;
    fn read(&self, path: &str) -> impl Future<Output = Result<Option<Text>, StorageError>>;
    fn write(&self, path: &str, content: &str, base_hash: Option<&str>) -> impl Future<Output = Result<(), StorageError>>;
    fn remove(&self, path: &str, expected: &str) -> impl Future<Output = Result<(), StorageError>>;
    fn rename(&self, from: &str, to: &str, content: &str, expected: &str) -> impl Future<Output = Result<(), StorageError>> {
        copy_then_remove(self, from, to, content, expected)
    }
}

pub(crate) async fn copy_then_remove<S: Storage + ?Sized>(storage: &S, from: &str, to: &str, content: &str, expected: &str) -> Result<(), StorageError> {
    match storage.write(to, content, None).await {
        Err(StorageError::Changed) => return Err(StorageError::Taken),
        result => result?,
    }
    if storage.read(to).await?.is_none_or(|copy| copy.content != content) {
        return Err(StorageError::Taken);
    }
    storage.remove(from, expected).await
}

#[derive(Default, Clone, Copy)]
enum Readback {
    #[default]
    Available,
    DenyAfterRemoval,
    DenyNext,
}

#[derive(Default)]
struct Shelf {
    files: RefCell<BTreeMap<String, Text>>,
    clock: Cell<f64>,
    reads: Cell<usize>,
    readback: Cell<Readback>,
    vanishing: RefCell<Option<String>>,
    failing: RefCell<Option<StorageError>>,
    between: RefCell<Option<(String, String)>>,
}

#[derive(Clone, Default)]
pub struct MemoryStorage {
    shelf: Rc<Shelf>,
}

impl MemoryStorage {
    pub fn new(files: &[(&str, &str)]) -> Self {
        let storage = Self::default();
        for (path, content) in files {
            storage.put(path, content);
        }
        storage
    }

    pub fn put(&self, path: &str, content: &str) {
        let stamp = Stamp { mtime_ms: self.shelf.clock.get(), size: content.len() as u64 };
        self.shelf.files.borrow_mut().insert(path.to_owned(), Text { content: content.to_owned(), stamp });
    }

    pub fn take(&self, path: &str) {
        self.shelf.files.borrow_mut().remove(path);
    }

    pub fn get(&self, path: &str) -> Option<String> {
        self.shelf.files.borrow().get(path).map(|text| text.content.clone())
    }

    pub fn paths(&self) -> Vec<String> {
        self.shelf.files.borrow().keys().cloned().collect()
    }

    pub fn wait_ms(&self, ms: f64) {
        self.shelf.clock.set(self.shelf.clock.get() + ms);
    }

    pub fn reads(&self) -> usize {
        self.shelf.reads.get()
    }

    pub fn fail_with(&self, error: Option<StorageError>) {
        *self.shelf.failing.borrow_mut() = error;
    }

    pub fn deny_readback_after_removal(&self) {
        self.shelf.readback.set(Readback::DenyAfterRemoval);
    }

    pub fn vanish_once_read(&self, path: &str) {
        *self.shelf.vanishing.borrow_mut() = Some(path.to_owned());
    }

    pub fn write_in_between(&self, path: &str, content: &str) {
        *self.shelf.between.borrow_mut() = Some((path.to_owned(), content.to_owned()));
    }

    fn working(&self) -> Result<(), StorageError> {
        self.shelf.failing.borrow().clone().map_or(Ok(()), Err)
    }
}

impl Storage for MemoryStorage {
    fn now_ms(&self) -> f64 {
        self.shelf.clock.get()
    }

    async fn list(&self) -> Result<Vec<Found>, StorageError> {
        self.working()?;
        Ok(self.shelf.files.borrow().iter().map(|(path, text)| Found { path: path.clone(), stamp: text.stamp }).collect())
    }

    async fn read(&self, path: &str) -> Result<Option<Text>, StorageError> {
        self.working()?;
        if matches!(self.shelf.readback.get(), Readback::DenyNext) {
            self.shelf.readback.set(Readback::Available);
            return Err(StorageError::Denied);
        }
        self.shelf.reads.set(self.shelf.reads.get() + 1);
        let found = self.shelf.files.borrow().get(path).cloned();
        if found.is_some() && self.shelf.vanishing.borrow_mut().take_if(|vanishing| vanishing == path).is_some() {
            self.take(path);
        }
        Ok(found)
    }

    async fn write(&self, path: &str, content: &str, base_hash: Option<&str>) -> Result<(), StorageError> {
        self.working()?;
        if let Some((path, content)) = self.shelf.between.borrow_mut().take() {
            self.put(&path, &content);
        }
        let current = self.get(path).map(|text| hash_text(&text));
        if current.as_deref() != base_hash {
            return Err(StorageError::Changed);
        }
        self.put(path, content);
        Ok(())
    }

    async fn remove(&self, path: &str, expected: &str) -> Result<(), StorageError> {
        self.working()?;
        if let Some((path, content)) = self.shelf.between.borrow_mut().take() {
            self.put(&path, &content);
        }
        if self.get(path).is_none_or(|text| hash_text(&text) != expected) {
            return Err(StorageError::Changed);
        }
        self.take(path);
        if matches!(self.shelf.readback.get(), Readback::DenyAfterRemoval) {
            self.shelf.readback.set(Readback::DenyNext);
        }
        Ok(())
    }
}
