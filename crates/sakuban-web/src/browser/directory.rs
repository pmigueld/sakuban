use js_sys::Uint8Array;
use sakuban_core::hash_text;
use wasm_bindgen::prelude::*;
use web_sys::{
    File, FileSystemDirectoryHandle, FileSystemFileHandle, FileSystemGetDirectoryOptions, FileSystemGetFileOptions, FileSystemHandle, FileSystemHandleKind,
    FileSystemWritableFileStream,
};

use super::js::{field, settle, storage_error};
use crate::names::{is_markdown, split_folder};
use crate::place::{CONFIG_FILE, DEFAULT_SPEC_DIR, FolderFacts};
use crate::storage::{Found, Stamp, StorageError, Text};

pub struct DirectoryStorage {
    root: FileSystemDirectoryHandle,
    inside: Vec<String>,
}

impl DirectoryStorage {
    pub fn new(root: FileSystemDirectoryHandle, inside: Vec<String>) -> Self {
        Self { root, inside }
    }

    pub async fn list(&self) -> Result<Vec<Found>, StorageError> {
        let Some(top) = self.folder(&[], false).await? else {
            entries(&self.root).await?;
            return Ok(Vec::new());
        };
        let mut found = Vec::new();
        let mut waiting = vec![(String::new(), top)];
        while let Some((prefix, folder)) = waiting.pop() {
            for entry in entries(&folder).await? {
                let name = entry.name();
                let path = format!("{prefix}{name}");
                if name.starts_with('.') {
                    continue;
                }
                if entry.kind() == FileSystemHandleKind::Directory {
                    waiting.push((format!("{path}/"), entry.unchecked_into()));
                } else if is_markdown(&name)
                    && let Some(file) = present(contents(&entry.unchecked_into()).await)?
                {
                    found.push(Found { path, stamp: stamp(&file) });
                }
            }
        }
        Ok(found)
    }

    pub async fn read(&self, path: &str) -> Result<Option<Text>, StorageError> {
        let Some(handle) = self.file(path).await? else { return Ok(None) };
        let Some(file) = present(contents(&handle).await)? else { return Ok(None) };
        let Some(bytes) = present(bytes_of(&file).await)? else { return Ok(None) };
        Ok(Some(Text { content: String::from_utf8_lossy(&bytes).into_owned(), stamp: stamp(&file) }))
    }

    pub async fn write(&self, path: &str, content: &str, base_hash: Option<&str>) -> Result<(), StorageError> {
        let (folders, name) = split_folder(path);
        let folder = self.folder(&folders, true).await?.ok_or(StorageError::Gone)?;
        let present_before = self.file(path).await?;
        if present_before.is_some() != base_hash.is_some() {
            return Err(StorageError::Changed);
        }
        let is_new = present_before.is_none();
        let handle = match present_before {
            Some(handle) => handle,
            None => {
                let options = FileSystemGetFileOptions::new();
                options.set_create(true);
                settle(folder.get_file_handle_with_options(name, &options)).await?.unchecked_into()
            }
        };
        let expected = base_hash.map_or_else(|| hash_text(""), str::to_owned);
        let written = self.replace(path, &handle, content, &expected).await;
        if is_new && written.is_err() && self.read(path).await.is_ok_and(|text| text.is_some_and(|text| text.content.is_empty())) {
            settle(folder.remove_entry(name)).await.ok();
        }
        written
    }

    pub async fn remove(&self, path: &str, expected: &str) -> Result<(), StorageError> {
        let (folders, name) = split_folder(path);
        let Some(folder) = self.folder(&folders, false).await? else { return Ok(()) };
        if self.read(path).await?.is_none_or(|text| hash_text(&text.content) != expected) {
            return Err(StorageError::Changed);
        }
        settle(folder.remove_entry(name)).await.map(|_| ())
    }

    async fn replace(&self, path: &str, handle: &FileSystemFileHandle, content: &str, expected: &str) -> Result<(), StorageError> {
        let stream: FileSystemWritableFileStream = settle(handle.create_writable()).await?.unchecked_into();
        let bytes = Uint8Array::from(content.as_bytes());
        let ready = async {
            settle(stream.write_with_js_u8_array(&bytes).map_err(|error| storage_error(&error))?).await?;
            let now = self.read(path).await?.map(|text| hash_text(&text.content));
            if now.as_deref() == Some(expected) { Ok(()) } else { Err(StorageError::Changed) }
        };
        if let Err(error) = ready.await {
            settle(stream.abort()).await.ok();
            return Err(error);
        }
        settle(stream.close()).await.map(|_| ())
    }

    async fn folder(&self, folders: &[&str], create: bool) -> Result<Option<FileSystemDirectoryHandle>, StorageError> {
        let options = FileSystemGetDirectoryOptions::new();
        options.set_create(create);
        let mut at = self.root.clone();
        for name in self.inside.iter().map(String::as_str).chain(folders.iter().copied()) {
            match present(settle(at.get_directory_handle_with_options(name, &options)).await)? {
                Some(next) => at = next.unchecked_into(),
                None => return Ok(None),
            }
        }
        Ok(Some(at))
    }

    async fn file(&self, path: &str) -> Result<Option<FileSystemFileHandle>, StorageError> {
        let (folders, name) = split_folder(path);
        let Some(folder) = self.folder(&folders, false).await? else { return Ok(None) };
        Ok(present(settle(folder.get_file_handle(name)).await)?.map(JsCast::unchecked_into))
    }
}

pub async fn facts_of(root: &FileSystemDirectoryHandle) -> Result<FolderFacts, StorageError> {
    let mut facts = FolderFacts { name: root.name(), ..FolderFacts::default() };
    for entry in entries(root).await? {
        let name = entry.name();
        if entry.kind() == FileSystemHandleKind::Directory {
            facts.has_spec_dir |= name == DEFAULT_SPEC_DIR;
        } else {
            facts.has_markdown |= is_markdown(&name) && !name.starts_with('.');
            if name == CONFIG_FILE {
                let file = contents(&entry.unchecked_into()).await?;
                facts.config = Some(String::from_utf8_lossy(&bytes_of(&file).await?).into_owned());
            }
        }
        facts.is_repository |= name == ".git";
    }
    Ok(facts)
}

pub async fn bytes_of(file: &File) -> Result<Vec<u8>, StorageError> {
    Ok(Uint8Array::new(&settle(file.array_buffer()).await?).to_vec())
}

async fn contents(handle: &FileSystemFileHandle) -> Result<File, StorageError> {
    Ok(settle(handle.get_file()).await?.unchecked_into())
}

fn stamp(file: &File) -> Stamp {
    Stamp { mtime_ms: file.last_modified(), size: file.size() as u64 }
}

fn present<T>(outcome: Result<T, StorageError>) -> Result<Option<T>, StorageError> {
    match outcome {
        Ok(value) => Ok(Some(value)),
        Err(StorageError::Gone) => Ok(None),
        Err(error) => Err(error),
    }
}

async fn entries(folder: &FileSystemDirectoryHandle) -> Result<Vec<FileSystemHandle>, StorageError> {
    let values = folder.values();
    let mut entries = Vec::new();
    loop {
        let step = settle(values.next().map_err(|error| storage_error(&error))?).await?;
        if field(&step, "done").is_truthy() {
            return Ok(entries);
        }
        entries.push(field(&step, "value").unchecked_into());
    }
}
