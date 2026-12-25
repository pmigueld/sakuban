use js_sys::{Array, Date, Function};
use sakuban_core::hash_text;
use wasm_bindgen::prelude::*;
use web_sys::{FileSystemDirectoryHandle, IdbDatabase, IdbObjectStore, IdbRequest, IdbTransactionMode};

use super::js::{field, object, once, settle, storage_error, window};
use crate::storage::{Found, Stamp, StorageError, Text};

const NAME: &str = "sakuban";
const CHAPTERS: &str = "chapters";
const FOLDERS: &str = "folders";

#[derive(Clone)]
pub struct Database {
    connection: IdbDatabase,
}

#[derive(Clone)]
pub struct Folder {
    pub id: String,
    pub handle: FileSystemDirectoryHandle,
    pub opened_at: f64,
}

impl Database {
    pub async fn open() -> Result<Self, StorageError> {
        let failed = |error: JsValue| storage_error(&error);
        let factory = window().indexed_db().map_err(failed)?.ok_or_else(|| StorageError::Failed("This browser has no database.".into()))?;
        let request = factory.open_with_u32(NAME, 1).map_err(failed)?;
        let opening = request.clone();
        let upgrade = Closure::once_into_js(move || {
            if let Ok(result) = opening.result() {
                let connection: IdbDatabase = result.unchecked_into();
                connection.create_object_store(CHAPTERS).ok();
                connection.create_object_store(FOLDERS).ok();
            }
        });
        request.set_onupgradeneeded(Some(upgrade.unchecked_ref()));
        Ok(Self { connection: answer(&request).await?.unchecked_into() })
    }

    pub async fn folders(&self) -> Result<Vec<Folder>, StorageError> {
        let store = self.store(FOLDERS, IdbTransactionMode::Readonly)?;
        let (keys, values) = all(&store).await?;
        let mut folders: Vec<Folder> = keys
            .iter()
            .zip(values.iter())
            .filter_map(|(key, value)| {
                let handle = field(&value, "handle");
                Some(Folder {
                    id: key.as_string()?,
                    opened_at: field(&value, "openedAt").as_f64()?,
                    handle: handle.is_object().then(|| handle.unchecked_into())?,
                })
            })
            .collect();
        folders.sort_by(|a, b| b.opened_at.total_cmp(&a.opened_at));
        Ok(folders)
    }

    pub async fn keep_folder(&self, folder: &Folder) -> Result<(), StorageError> {
        let value = object(&[("handle", folder.handle.clone().into()), ("openedAt", folder.opened_at.into())]);
        put(&self.store(FOLDERS, IdbTransactionMode::Readwrite)?, &folder.id, &value).await
    }

    pub async fn forget_folder(&self, id: &str) -> Result<(), StorageError> {
        self.erase(FOLDERS, id).await
    }

    pub async fn list(&self) -> Result<Vec<Found>, StorageError> {
        let store = self.store(CHAPTERS, IdbTransactionMode::Readonly)?;
        let (keys, values) = all(&store).await?;
        Ok(keys.iter().zip(values.iter()).filter_map(|(key, value)| Some(Found { path: key.as_string()?, stamp: text(&value)?.stamp })).collect())
    }

    pub async fn read(&self, path: &str) -> Result<Option<Text>, StorageError> {
        let store = self.store(CHAPTERS, IdbTransactionMode::Readonly)?;
        Ok(text(&get(&store, path).await?))
    }

    pub async fn write(&self, path: &str, content: &str, base_hash: Option<&str>) -> Result<(), StorageError> {
        let store = self.store(CHAPTERS, IdbTransactionMode::Readwrite)?;
        let current = text(&get(&store, path).await?).map(|text| hash_text(&text.content));
        if current.as_deref() != base_hash {
            return Err(StorageError::Changed);
        }
        put(&store, path, &object(&[("content", content.into()), ("mtimeMs", Date::now().into())])).await
    }

    pub async fn rename(&self, from: &str, to: &str, expected: &str) -> Result<(), StorageError> {
        let store = self.store(CHAPTERS, IdbTransactionMode::Readwrite)?;
        let current = get(&store, from).await?;
        if text(&current).is_none_or(|text| hash_text(&text.content) != expected) {
            return Err(StorageError::Changed);
        }
        if !get(&store, to).await?.is_undefined() {
            return Err(StorageError::Taken);
        }
        store.add_with_key(&current, &to.into()).map_err(|error| storage_error(&error))?;
        if let Err(error) = store.delete(&from.into()) {
            store.transaction().abort().ok();
            return Err(storage_error(&error));
        }
        settle(finished(&store)).await.map(|_| ())
    }

    pub async fn remove(&self, path: &str, expected: &str) -> Result<(), StorageError> {
        let store = self.store(CHAPTERS, IdbTransactionMode::Readwrite)?;
        if text(&get(&store, path).await?).is_none_or(|text| hash_text(&text.content) != expected) {
            return Err(StorageError::Changed);
        }
        let done = finished(&store);
        store.delete(&path.into()).map_err(|error| storage_error(&error))?;
        settle(done).await.map(|_| ())
    }

    async fn erase(&self, name: &str, key: &str) -> Result<(), StorageError> {
        let store = self.store(name, IdbTransactionMode::Readwrite)?;
        let done = finished(&store);
        store.delete(&key.into()).map_err(|error| storage_error(&error))?;
        settle(done).await.map(|_| ())
    }

    fn store(&self, name: &str, mode: IdbTransactionMode) -> Result<IdbObjectStore, StorageError> {
        self.connection.transaction_with_str_and_mode(name, mode).and_then(|transaction| transaction.object_store(name)).map_err(|error| storage_error(&error))
    }
}

async fn all(store: &IdbObjectStore) -> Result<(Array, Array), StorageError> {
    let failed = |error: JsValue| storage_error(&error);
    let keys = store.get_all_keys().map_err(failed)?;
    let values = store.get_all().map_err(failed)?;
    Ok((answer(&keys).await?.unchecked_into(), answer(&values).await?.unchecked_into()))
}

async fn get(store: &IdbObjectStore, key: &str) -> Result<JsValue, StorageError> {
    answer(&store.get(&key.into()).map_err(|error| storage_error(&error))?).await
}

async fn put(store: &IdbObjectStore, key: &str, value: &JsValue) -> Result<(), StorageError> {
    let done = finished(store);
    store.put_with_key(value, &key.into()).map_err(|error| storage_error(&error))?;
    settle(done).await.map(|_| ())
}

fn text(value: &JsValue) -> Option<Text> {
    let content = field(value, "content").as_string()?;
    let stamp = Stamp { mtime_ms: field(value, "mtimeMs").as_f64()?, size: content.len() as u64 };
    Some(Text { content, stamp })
}

fn finished(store: &IdbObjectStore) -> js_sys::Promise {
    let transaction = store.transaction();
    once(|resolve, reject| {
        transaction.set_oncomplete(Some(resolve));
        let failing = transaction.clone();
        let reject = reject.clone();
        let on_abort = Closure::once_into_js(move || {
            let reason = failing.error().map_or(JsValue::UNDEFINED, JsValue::from);
            reject.call1(&JsValue::NULL, &reason).ok();
        });
        transaction.set_onabort(Some(on_abort.unchecked_ref()));
    })
}

async fn answer(request: &IdbRequest) -> Result<JsValue, StorageError> {
    let settled = once(|resolve, reject| {
        request.set_onsuccess(Some(resolve));
        request.set_onerror(Some(&rejecting(request, reject)));
    });
    settle(settled).await?;
    request.result().map_err(|error| storage_error(&error))
}

fn rejecting(request: &IdbRequest, reject: &Function) -> Function {
    let (request, reject) = (request.clone(), reject.clone());
    Closure::once_into_js(move || {
        let reason = request.error().ok().flatten().map_or(JsValue::UNDEFINED, JsValue::from);
        reject.call1(&JsValue::NULL, &reason).ok();
    })
    .unchecked_into()
}
