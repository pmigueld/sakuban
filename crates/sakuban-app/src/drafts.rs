use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use sakuban_core::hash_text;
use sakuban_engine::context::workspace_slug;
use sakuban_ui::store::{Editing, KeptDraft, SectionDraft, UnsavedDraft};
use serde::{Deserialize, Serialize};

use crate::files::write_private;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Place {
    Section { reference: String, source: String },
    Chapter { key: String, base_hash: String },
    FirstCard,
}

#[derive(Serialize, Deserialize)]
struct Written {
    place: Place,
    title: String,
    body: String,
}

impl From<&UnsavedDraft> for Written {
    fn from(unsaved: &UnsavedDraft) -> Self {
        let place = match unsaved.what.clone() {
            Editing::Section { reference } => Place::Section { reference, source: unsaved.source.clone() },
            Editing::Chapter { key, base_hash } => Place::Chapter { key, base_hash },
            Editing::FirstCard => Place::FirstCard,
        };
        Self { place, title: unsaved.draft.title.clone(), body: unsaved.draft.body.clone() }
    }
}

impl From<Written> for UnsavedDraft {
    fn from(written: Written) -> Self {
        let (what, source) = match written.place {
            Place::Section { reference, source } => (Editing::Section { reference }, source),
            Place::Chapter { key, base_hash } => (Editing::Chapter { key, base_hash }, String::new()),
            Place::FirstCard => (Editing::FirstCard, String::new()),
        };
        Self { what, source, draft: SectionDraft { title: written.title, body: written.body } }
    }
}

pub struct Drafts {
    state: PathBuf,
}

fn read(file: &Path) -> Option<UnsavedDraft> {
    serde_json::from_str::<Written>(&fs::read_to_string(file).ok()?).ok().map(Into::into)
}

fn is_id(id: &str) -> bool {
    !id.is_empty() && id.chars().all(|char| char.is_ascii_alphanumeric() || char == '-')
}

impl Drafts {
    pub fn new(home: &Path) -> Self {
        Self { state: home.join("state") }
    }

    fn file(&self, root: &Path, id: &str) -> PathBuf {
        self.state.join(workspace_slug(root)).join("drafts").join(format!("{id}.json"))
    }

    pub fn of(&self, root: &Path) -> Vec<KeptDraft> {
        let files = self.file(root, "all").parent().and_then(|folder| fs::read_dir(folder).ok());
        let files = files.into_iter().flatten().flatten().map(|entry| entry.path()).filter(|path| path.extension().is_some_and(|end| end == "json"));
        let mut kept: Vec<KeptDraft> =
            files.filter_map(|file| Some(KeptDraft { id: file.file_stem()?.to_str().filter(|id| is_id(id))?.into(), unsaved: read(&file)? })).collect();
        kept.sort_by(|one, other| one.id.cmp(&other.id));
        kept
    }

    pub fn keep(&self, root: &Path, unsaved: &UnsavedDraft, replaces: Option<&str>) -> io::Result<()> {
        let written = Written::from(unsaved);
        let key = hash_text(&serde_json::to_string(&written.place)?)[..16].to_owned();
        let further = (2..).map(|number| format!("{key}-{number}"));
        let free = |id: &String| {
            let file = self.file(root, id);
            replaces == Some(id) || !file.exists() || read(&file).as_ref() == Some(unsaved)
        };
        let id = std::iter::once(key.clone()).chain(further).find(free).unwrap_or(key);
        write_private(&self.file(root, &id), &serde_json::to_string_pretty(&written)?)?;
        if let Some(before) = replaces.filter(|before| *before != id) {
            self.forget(root, before);
        }
        Ok(())
    }

    pub fn forget(&self, root: &Path, id: &str) {
        if !is_id(id) {
            return;
        }
        if let Err(error) = fs::remove_file(self.file(root, id))
            && error.kind() != io::ErrorKind::NotFound
        {
            eprintln!("[sakuban] a draft that is no longer needed could not be removed: {error}");
        }
    }
}
