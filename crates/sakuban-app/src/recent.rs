use std::path::{Path, PathBuf};

use sakuban_ui::RecentFolder;
use serde::{Deserialize, Serialize};

use crate::files::write_whole;

pub const MOST: usize = 10;

#[derive(Default, Serialize, Deserialize)]
struct DesktopFile {
    #[serde(default)]
    recent: Vec<String>,
}

pub struct Recents {
    file: PathBuf,
}

pub fn name_of(path: &Path) -> String {
    path.file_name().map_or_else(|| path.to_string_lossy().into_owned(), |name| name.to_string_lossy().into_owned())
}

impl Recents {
    pub fn new(home: &Path) -> Self {
        Self { file: home.join("desktop.json") }
    }

    pub fn paths(&self) -> Vec<String> {
        let text = std::fs::read_to_string(&self.file).unwrap_or_default();
        serde_json::from_str::<DesktopFile>(&text).unwrap_or_default().recent
    }

    pub fn offered(&self) -> Vec<RecentFolder> {
        let folder = |path: String| RecentFolder { id: path.clone(), name: name_of(Path::new(&path)), path };
        self.paths().into_iter().filter(|path| Path::new(path).is_dir()).map(folder).collect()
    }

    pub fn remember(&self, root: &Path, chosen: &Path) {
        let (root, chosen) = (root.to_string_lossy().into_owned(), chosen.to_string_lossy().into_owned());
        let mut recent = self.paths();
        recent.retain(|path| *path != root && *path != chosen);
        recent.insert(0, root);
        recent.truncate(MOST);
        self.write(recent);
    }

    pub fn clear(&self) {
        self.write(Vec::new());
    }

    fn write(&self, recent: Vec<String>) {
        let written = serde_json::to_string_pretty(&DesktopFile { recent }).map_err(std::io::Error::from).and_then(|text| write_whole(&self.file, &text));
        if let Err(error) = written {
            eprintln!("[sakuban] the recent folders could not be kept: {error}");
        }
    }
}
