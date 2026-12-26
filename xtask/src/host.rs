use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::Value;

use crate::Done;
use crate::run::{command, quiet, read};

pub struct Repository {
    pub root: PathBuf,
}

fn package<'a>(metadata: &'a Value, name: &str) -> Option<&'a Value> {
    metadata["packages"].as_array()?.iter().find(|package| package["name"] == name)
}

pub fn locked_version(lock: &str, name: &str) -> Option<String> {
    let mut lines = lock.lines().skip_while(|line| *line != format!("name = \"{name}\""));
    lines.nth(1)?.strip_prefix("version = \"")?.strip_suffix('"').map(Into::into)
}

impl Repository {
    pub fn find() -> Done<Self> {
        let here = Path::new(env!("CARGO_MANIFEST_DIR"));
        let root = here.parent().filter(|root| root.join("Cargo.lock").is_file());
        root.map(|root| Self { root: root.into() }).ok_or_else(|| format!("{} is not in Sakuban's repository", here.display()))
    }

    pub fn dist(&self) -> PathBuf {
        self.root.join("dist")
    }

    pub fn packaging(&self, name: &str) -> PathBuf {
        self.root.join("packaging").join(name)
    }

    pub fn cargo(&self, args: &[&str]) -> Command {
        command(std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into()), args, &self.root)
    }

    pub fn metadata(&self) -> Done<Value> {
        let text = quiet(&mut self.cargo(&["metadata", "--format-version", "1", "--locked"]))?;
        serde_json::from_str(&text).map_err(|error| format!("cargo metadata was not understood: {error}"))
    }

    pub fn version(&self) -> Done<String> {
        let version = package(&self.metadata()?, "sakuban").and_then(|package| package["version"].as_str().map(Into::into));
        version.ok_or_else(|| "cargo metadata names no version of sakuban".into())
    }

    pub fn target_folder(&self) -> Done<PathBuf> {
        self.metadata()?["target_directory"].as_str().map(Into::into).ok_or_else(|| "cargo metadata names no target folder".into())
    }

    pub fn rune(&self) -> Done<PathBuf> {
        let metadata = self.metadata()?;
        let manifest = package(&metadata, "rune").and_then(|package| package["manifest_path"].as_str());
        let above = manifest.map(Path::new).into_iter().flat_map(Path::ancestors);
        above.into_iter().find(|folder| folder.join("scripts/web-build.sh").is_file()).map(Into::into).ok_or_else(|| "Rune's sources were not found".into())
    }

    pub fn locked(&self, name: &str) -> Done<String> {
        locked_version(&read(&self.root.join("Cargo.lock"))?, name).ok_or_else(|| format!("Cargo.lock names no {name}"))
    }
}
