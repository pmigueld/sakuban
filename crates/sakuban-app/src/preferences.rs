use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread;
use std::time::Duration;

use crate::files::write_whole;
use crate::held;

const QUIET: Duration = Duration::from_millis(250);

type Kept = BTreeMap<String, String>;

#[derive(Default)]
struct Book {
    kept: Kept,
    unwritten: Kept,
    writer: bool,
}

struct Shared {
    file: PathBuf,
    book: Mutex<Book>,
    written: Condvar,
}

pub struct Preferences {
    shared: Arc<Shared>,
}

fn read(file: &Path) -> Kept {
    fs::read_to_string(file).ok().and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

impl Shared {
    fn write(&self) {
        let mut book = held(&self.book);
        let changed = std::mem::take(&mut book.unwritten);
        if !changed.is_empty() {
            let mut whole = read(&self.file);
            whole.extend(changed);
            let written = serde_json::to_string_pretty(&whole).map_err(std::io::Error::from).and_then(|text| write_whole(&self.file, &text));
            if let Err(error) = written {
                eprintln!("[sakuban] the preferences could not be kept: {error}");
            }
        }
        book.writer = false;
        self.written.notify_all();
    }
}

impl Preferences {
    pub fn open(home: &Path) -> Self {
        let file = home.join("preferences.json");
        let book = Mutex::new(Book { kept: read(&file), ..Book::default() });
        Self { shared: Arc::new(Shared { file, book, written: Condvar::new() }) }
    }

    pub fn get(&self, key: &str) -> Option<String> {
        held(&self.shared.book).kept.get(key).cloned()
    }

    pub fn keep(&self, key: &str, value: &str) {
        let mut book = held(&self.shared.book);
        if book.kept.get(key).is_some_and(|kept| kept == value) {
            return;
        }
        book.kept.insert(key.into(), value.into());
        book.unwritten.insert(key.into(), value.into());
        if !std::mem::replace(&mut book.writer, true) {
            let shared = Arc::clone(&self.shared);
            thread::spawn(move || {
                thread::sleep(QUIET);
                shared.write();
            });
        }
    }

    pub fn flush(&self) {
        self.shared.write();
        let book = held(&self.shared.book);
        drop(self.shared.written.wait_while(book, |book| !book.unwritten.is_empty()).unwrap_or_else(PoisonError::into_inner));
    }
}
