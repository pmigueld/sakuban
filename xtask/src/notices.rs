use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::Done;
use crate::host::Repository;
use crate::run::read;

const OPENING: &str = "Sakuban contains the work of others, under these licences.\n";
const NAMES: [&str; 6] = ["licen", "copying", "copyright", "notice", "third_party", "unlicense"];

fn is_notice(name: &str) -> bool {
    let name = name.to_lowercase();
    NAMES.iter().any(|start| name.starts_with(start)) || name.ends_with("-license.txt")
}

fn notices_in(folder: &Path) -> Done<Vec<PathBuf>> {
    let entries = std::fs::read_dir(folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    let files = entries.filter_map(Result::ok).filter(|entry| is_notice(&entry.file_name().to_string_lossy()));
    let mut found = files.map(|entry| entry.path()).filter(|path| path.is_file()).collect::<Vec<_>>();
    found.sort();
    Ok(found)
}

fn is_shipped(dependency: &Value) -> bool {
    dependency["dep_kinds"].as_array().is_some_and(|kinds| kinds.iter().any(|kind| kind["kind"].is_null()))
}

pub fn shipped<'a>(metadata: &'a Value, program: &str) -> Vec<&'a Value> {
    let listed = |list: &'a Value| list.as_array().into_iter().flatten();
    let packages = listed(&metadata["packages"]).filter_map(|package| Some((package["id"].as_str()?, package))).collect::<BTreeMap<_, _>>();
    let nodes = listed(&metadata["resolve"]["nodes"]).filter_map(|node| Some((node["id"].as_str()?, node))).collect::<BTreeMap<_, _>>();
    let mut waiting = packages.iter().filter(|(_, package)| package["name"] == program).map(|(id, _)| *id).collect::<Vec<_>>();
    let mut seen = BTreeSet::new();
    while let Some(id) = waiting.pop() {
        if seen.insert(id) {
            let needs = nodes.get(id).into_iter().flat_map(|node| listed(&node["deps"]));
            waiting.extend(needs.filter(|need| is_shipped(need)).filter_map(|need| need["pkg"].as_str()));
        }
    }
    let mut found = seen.into_iter().filter_map(|id| packages.get(id).copied()).collect::<Vec<_>>();
    found.sort_by_key(|package| package["name"].as_str());
    found
}

pub fn written(works: &[(String, String)]) -> String {
    let mut texts: Vec<(&str, Vec<&str>)> = Vec::new();
    for (work, text) in works {
        match texts.iter_mut().find(|(known, _)| *known == text.trim()) {
            Some((_, of)) => of.push(work),
            None => texts.push((text.trim(), vec![work])),
        }
    }
    let rule = "=".repeat(72);
    let parts = texts.iter().map(|(text, of)| format!("\n{rule}\n{}\n{rule}\n\n{text}\n", of.join("\n")));
    std::iter::once(OPENING.to_owned()).chain(parts).collect()
}

pub fn notices(repository: &Repository, program: &str) -> Done<String> {
    let metadata = repository.metadata()?;
    let rune = repository.rune()?;
    let mut works = Vec::new();
    let mut add = |name: &str, folder: &Path| -> Done<bool> {
        let files = notices_in(folder)?;
        for file in &files {
            works.push((name.to_owned(), read(file)?));
        }
        Ok(!files.is_empty())
    };
    let ui = repository.root.join("crates/sakuban-ui");
    add("The fonts JetBrains Mono, Plus Jakarta Sans and Source Serif 4", &ui.join("fonts"))?;
    add("The Lucide icons", &ui.join("src/kit"))?;
    add("Rune", &rune)?;
    for package in shipped(&metadata, program) {
        let (Some(name), Some(folder)) = (package["name"].as_str(), package["manifest_path"].as_str().map(Path::new).and_then(Path::parent)) else {
            continue;
        };
        if folder.starts_with(&repository.root) {
            continue;
        }
        let title = format!("{name} {}", package["version"].as_str().unwrap_or_default());
        if !add(&title, folder)? && !folder.starts_with(&rune) {
            return Err(format!("{title} is shipped without the text of its licence, {}", package["license"]));
        }
    }
    Ok(written(&works))
}
