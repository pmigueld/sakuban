use js_sys::Date;
use wasm_bindgen::prelude::*;
use web_sys::FileSystemDirectoryHandle;

use super::database::Database;
use super::directory::DirectoryStorage;
use super::js::{field, has, settle, window};
use crate::storage::{Found, MemoryStorage, Storage, StorageError, Text};

const CHOICE: &str = "sakuban_browser_store";
const UNAVAILABLE: &str = "Cannot open the document in this browser right now. Check site storage access and reload to try again.";
const PRIVATE_FOLDER: &str = "document";

pub enum Kept {
    Directory(DirectoryStorage),
    Database(Database),
    Memory(MemoryStorage),
}

impl Kept {
    pub async fn in_this_browser(database: Option<&Database>) -> Result<Self, String> {
        let directory = |root| Self::Directory(DirectoryStorage::new(root, vec![PRIVATE_FOLDER.into()]));
        let storage = match super::page::stored(CHOICE).as_deref() {
            Some("database") => Self::Database(database.ok_or(UNAVAILABLE)?.clone()),
            Some("directory") => directory(private_files().await?.ok_or(UNAVAILABLE)?),
            Some(_) => return Err(UNAVAILABLE.into()),
            None => {
                if let Some(db) = database
                    && !db.list().await.map_err(|_| UNAVAILABLE)?.is_empty()
                {
                    Self::Database(db.clone())
                } else if let Some(root) = private_files().await? {
                    directory(root)
                } else if let Some(db) = database {
                    Self::Database(db.clone())
                } else {
                    Self::Memory(MemoryStorage::default())
                }
            }
        };
        Ok(storage)
    }

    pub fn remember_choice(&self) -> Result<(), String> {
        let choice = match self {
            Self::Directory(_) => "directory",
            Self::Database(_) => "database",
            Self::Memory(_) => return Ok(()),
        };
        match super::page::stored(CHOICE).as_deref() {
            Some(current) if current == choice => return Ok(()),
            Some(_) => return Err(UNAVAILABLE.into()),
            None => super::page::store(CHOICE, choice),
        }
        if super::page::stored(CHOICE).as_deref() != Some(choice) {
            return Err(UNAVAILABLE.into());
        }
        Ok(())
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

async fn private_files() -> Result<Option<FileSystemDirectoryHandle>, &'static str> {
    let window = window();
    let can_write = has(&field(&field(&window, "FileSystemFileHandle"), "prototype"), "createWritable");
    let storage = js_sys::Reflect::get(&window.navigator(), &"storage".into()).map_err(|_| UNAVAILABLE)?;
    if !can_write || !storage.is_object() || !has(&storage, "getDirectory") {
        return Ok(None);
    }
    let get = field(&storage, "getDirectory").dyn_into::<js_sys::Function>().map_err(|_| UNAVAILABLE)?;
    let request = get.call0(&storage).map_err(|_| UNAVAILABLE)?;
    let root = settle(js_sys::Promise::resolve(&request)).await.map_err(|_| UNAVAILABLE)?;
    root.dyn_into::<FileSystemDirectoryHandle>().map(Some).map_err(|_| UNAVAILABLE)
}
