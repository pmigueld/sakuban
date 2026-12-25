use js_sys::{Array, Uint8Array};
use wasm_bindgen::prelude::*;
use web_sys::{
    Blob, BlobPropertyBag, DataTransfer, File, FileList, FileSystemDirectoryEntry, FileSystemEntry, FileSystemFileEntry, HtmlAnchorElement, HtmlInputElement,
    Url,
};

use super::directory::bytes_of;
use super::js::{once, settle, window};
use crate::desk::Import;
use crate::names::is_markdown;
use crate::place::chapters_of_dropped_folder;
use crate::storage::StorageError;

const KEEP_THE_ADDRESS_MS: i32 = 60_000;

pub fn choose(then: impl Fn(Vec<File>) + 'static) {
    let document = window().document().expect("the page has a document");
    let Ok(input) = document.create_element("input") else { return };
    let input: HtmlInputElement = input.unchecked_into();
    input.set_type("file");
    input.set_accept(".md,text/markdown");
    input.set_multiple(true);
    input.set_hidden(true);
    let chosen = input.clone();
    let on_change = Closure::once_into_js(move || {
        chosen.remove();
        then(listed(chosen.files()));
    });
    input.set_onchange(Some(on_change.unchecked_ref()));
    let cancelled = input.clone();
    let on_cancel = Closure::once_into_js(move || cancelled.remove());
    input.add_event_listener_with_callback("cancel", on_cancel.unchecked_ref()).ok();
    if let Some(body) = document.body() {
        body.append_child(&input).ok();
    }
    input.click();
}

fn listed(files: Option<FileList>) -> Vec<File> {
    files.map(|files| (0..files.length()).filter_map(|at| files.item(at)).collect()).unwrap_or_default()
}

#[derive(Default)]
pub struct Read {
    pub imports: Vec<Import>,
    pub refused: Vec<(String, String)>,
}

pub async fn read(files: Vec<File>) -> Read {
    let mut read = Read::default();
    for file in files {
        read.file(&file).await;
    }
    read
}

impl Read {
    async fn file(&mut self, file: &File) {
        match bytes_of(file).await {
            Ok(bytes) => self.imports.push(Import { name: file.name(), bytes }),
            Err(error) => self.refused.push((file.name(), error.text())),
        }
    }
}

pub enum Dropped {
    File(File),
    Folder(FileSystemDirectoryEntry),
}

pub fn dropped(data: &DataTransfer) -> Vec<Dropped> {
    let items = data.items();
    (0..items.length())
        .filter_map(|at| items.get(at))
        .filter(|item| item.kind() == "file")
        .filter_map(|item| {
            let entry = item.webkit_get_as_entry().ok().flatten();
            match entry {
                Some(entry) if entry.is_directory() => Some(Dropped::Folder(entry.unchecked_into())),
                _ => item.get_as_file().ok().flatten().filter(|file| is_markdown(&file.name())).map(Dropped::File),
            }
        })
        .collect()
}

pub async fn read_dropped(dropped: Vec<Dropped>) -> Read {
    let mut read = Read::default();
    for item in dropped {
        match item {
            Dropped::File(file) => read.file(&file).await,
            Dropped::Folder(folder) => {
                let name = folder.name();
                match read_folder(folder).await {
                    Ok(imports) => read.imports.extend(imports),
                    Err(error) => read.refused.push((name, error.text())),
                }
            }
        }
    }
    read
}

async fn read_folder(folder: FileSystemDirectoryEntry) -> Result<Vec<Import>, StorageError> {
    let mut found: Vec<(String, FileSystemFileEntry)> = Vec::new();
    let mut waiting = vec![(String::new(), folder)];
    while let Some((prefix, folder)) = waiting.pop() {
        for entry in entries(&folder).await? {
            let name = entry.name();
            let path = format!("{prefix}{name}");
            if name.starts_with('.') || name == "node_modules" {
                continue;
            }
            if entry.is_directory() {
                waiting.push((format!("{path}/"), entry.unchecked_into()));
            } else if is_markdown(&name) {
                found.push((path, entry.unchecked_into()));
            }
        }
    }
    found.sort_by(|a, b| a.0.cmp(&b.0));
    let paths: Vec<String> = found.iter().map(|(path, _)| path.clone()).collect();
    let mut imports = Vec::new();
    for (path, name) in chapters_of_dropped_folder(&paths) {
        if let Some((_, entry)) = found.iter().find(|(found, _)| *found == path) {
            let file: File = settle(once(|resolve, reject| entry.file_with_callback_and_callback(resolve, reject))).await?.unchecked_into();
            imports.push(Import { name, bytes: bytes_of(&file).await? });
        }
    }
    Ok(imports)
}

async fn entries(folder: &FileSystemDirectoryEntry) -> Result<Vec<FileSystemEntry>, StorageError> {
    let reader = folder.create_reader();
    let mut all = Vec::new();
    loop {
        let batch: Array = settle(once(|resolve, reject| {
            reader.read_entries_with_callback_and_callback(resolve, reject).ok();
        }))
        .await?
        .unchecked_into();
        if batch.length() == 0 {
            return Ok(all);
        }
        all.extend(batch.iter().map(JsCast::unchecked_into::<FileSystemEntry>));
    }
}

pub fn download(name: &str, kind: &str, bytes: &[u8]) -> Result<(), JsValue> {
    let parts = Array::of1(&Uint8Array::from(bytes));
    let options = BlobPropertyBag::new();
    options.set_type(kind);
    let blob = Blob::new_with_u8_array_sequence_and_options(&parts, &options)?;
    let address = Url::create_object_url_with_blob(&blob)?;
    let document = window().document().ok_or(JsValue::UNDEFINED)?;
    let link: HtmlAnchorElement = document.create_element("a")?.unchecked_into();
    link.set_href(&address);
    link.set_download(name);
    link.set_hidden(true);
    if let Some(body) = document.body() {
        body.append_child(&link)?;
    }
    link.click();
    link.remove();
    let forget = Closure::once_into_js(move || {
        Url::revoke_object_url(&address).ok();
    });
    window().set_timeout_with_callback_and_timeout_and_arguments_0(forget.unchecked_ref(), KEEP_THE_ADDRESS_MS)?;
    Ok(())
}
