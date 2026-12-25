use serde_json::Value;

use crate::names::names_a_drive;

pub const CONFIG_FILE: &str = "sakuban.config.json";
pub const DEFAULT_SPEC_DIR: &str = "spec";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FolderFacts {
    pub name: String,
    pub config: Option<String>,
    pub has_spec_dir: bool,
    pub is_repository: bool,
    pub has_markdown: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Place {
    pub name: String,
    pub spec_dir: String,
    pub inside: Vec<String>,
}

pub fn place_of(facts: &FolderFacts) -> Result<Place, String> {
    if let Some(config) = &facts.config {
        return spec_dir_of(config).map(|spec_dir| project(&facts.name, spec_dir));
    }
    let is_the_specification = !facts.has_spec_dir && !facts.is_repository && (facts.has_markdown || facts.name == DEFAULT_SPEC_DIR);
    if is_the_specification {
        return Ok(Place { name: facts.name.clone(), spec_dir: facts.name.clone(), inside: Vec::new() });
    }
    Ok(project(&facts.name, DEFAULT_SPEC_DIR.to_owned()))
}

fn project(name: &str, spec_dir: String) -> Place {
    let inside = spec_dir.split('/').filter(|part| *part != ".").map(str::to_owned).collect();
    Place { name: name.to_owned(), spec_dir, inside }
}

pub fn spec_dir_of(config: &str) -> Result<String, String> {
    let value: Value =
        serde_json::from_str(config.trim_start_matches('\u{feff}')).map_err(|error| format!("{CONFIG_FILE} is not valid JSON: {error}"))?;
    let named = value.get("specDir").and_then(Value::as_str).map(str::trim).filter(|dir| !dir.is_empty());
    let Some(named) = named else { return Ok(DEFAULT_SPEC_DIR.to_owned()) };
    let slashed = named.replace('\\', "/");
    let dir = slashed.strip_prefix("./").unwrap_or(&slashed).trim_end_matches('/');
    if slashed.starts_with('/') || names_a_drive(dir) || dir.split('/').any(|part| matches!(part, ".." | "")) {
        return Err(format!("{CONFIG_FILE}: specDir must be a folder inside the workspace"));
    }
    Ok(dir.to_owned())
}

pub fn chapters_of_dropped_folder(paths: &[String]) -> Vec<(String, String)> {
    let prefix = format!("{DEFAULT_SPEC_DIR}/");
    let holds_a_specification = paths.iter().any(|path| path.starts_with(&prefix));
    paths
        .iter()
        .filter_map(|path| {
            let inside = if holds_a_specification { path.strip_prefix(&prefix)? } else { path.as_str() };
            Some((path.clone(), inside.to_owned()))
        })
        .collect()
}
