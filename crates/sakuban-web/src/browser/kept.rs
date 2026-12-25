use js_sys::Date;
use wasm_bindgen::prelude::*;
use web_sys::FileSystemDirectoryHandle;

use super::database::Database;
use super::directory::DirectoryStorage;
use super::js::{field, has, settle, window};
use crate::storage::{Found, MemoryStorage, Storage, StorageError, Text};

const PRIVATE_FOLDER: &str = "document";

pub enum Kept {
    Directory(DirectoryStorage),
    Database(Database),
    Memory(MemoryStorage),
}

impl Kept {
    pub async fn in_this_browser(database: Option<&Database>) -> Self {
        if let Some(database) = database
            && database.list().await.is_ok_and(|found| !found.is_empty())
        {
            return Self::Database(database.clone());
        }
        match (private_files().await, database) {
            (Some(root), _) => Self::Directory(DirectoryStorage::new(root, vec![PRIVATE_FOLDER.into()])),
            (None, Some(database)) => Self::Database(database.clone()),
            (None, None) => Self::Memory(MemoryStorage::default()),
        }
    }

    pub fn lasts(&self) -> bool {
        !matches!(self, Self::Memory(_))
    }
}

impl Storage for Kept {
    fn now_ms(&self) -> f64 {
        Date::now()
    }

    async fn list(&self) -> Result<Vec<Found>, StorageError> {
        match self {
            Self::Directory(directory) => directory.list().await,
            Self::Database(database) => database.list().await,
            Self::Memory(memory) => memory.list().await,
        }
    }

    async fn read(&self, path: &str) -> Result<Option<Text>, StorageError> {
        match self {
            Self::Directory(directory) => directory.read(path).await,
            Self::Database(database) => database.read(path).await,
            Self::Memory(memory) => memory.read(path).await,
        }
    }

    async fn write(&self, path: &str, content: &str, base_hash: Option<&str>) -> Result<(), StorageError> {
        match self {
            Self::Directory(directory) => directory.write(path, content, base_hash).await,
            Self::Database(database) => database.write(path, content, base_hash).await,
            Self::Memory(memory) => memory.write(path, content, base_hash).await,
        }
    }

    async fn rename(&self, from: &str, to: &str, content: &str, expected: &str) -> Result<(), StorageError> {
        match self {
            Self::Database(database) => database.rename(from, to, expected).await,
            _ => crate::storage::copy_then_remove(self, from, to, content, expected).await,
        }
    }

    async fn remove(&self, path: &str, expected: &str) -> Result<(), StorageError> {
        match self {
            Self::Directory(directory) => directory.remove(path, expected).await,
            Self::Database(database) => database.remove(path, expected).await,
            Self::Memory(memory) => memory.remove(path, expected).await,
        }
    }
}

async fn private_files() -> Option<FileSystemDirectoryHandle> {
    let window = window();
    let can_write = has(&field(&field(&window, "FileSystemFileHandle"), "prototype"), "createWritable");
    let storage = field(&window.navigator(), "storage");
    if !can_write || !storage.is_object() || !has(&storage, "getDirectory") {
        return None;
    }
    settle(window.navigator().storage().get_directory()).await.ok().map(JsCast::unchecked_into)
}
