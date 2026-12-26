use std::fs;
use std::path::Path;
use std::process::Stdio;
use std::time::Instant;

use crate::Done;
use crate::host::Repository;
use crate::run::{clear, command, failed};

const CHECKER: &str = "tla-mc";
const INSTALL: &str = "Install it with: cargo install tla-mc --locked --version 0.3.0";
const TELLING: [&str; 5] = ["Error", "The following", "Invariant", "Temporal", "Deadlock"];

pub fn models(names: &[String]) -> Vec<(String, Vec<String>)> {
    let configs = |model: &str| names.iter().filter(|name| name.starts_with(model) && name.ends_with(".cfg")).cloned().collect();
    names.iter().filter_map(|name| name.strip_suffix(".tla")).map(|model| (model.to_owned(), configs(model))).collect()
}

pub fn states(output: &str) -> &str {
    let before = output.rfind(" distinct states found").map_or("", |at| &output[..at]);
    before.rsplit(char::is_whitespace).next().filter(|count| !count.is_empty()).unwrap_or("?")
}

pub fn went_well(success: bool, output: &str) -> bool {
    success && !output.lines().any(|line| line.starts_with("Error:"))
}

fn telling(output: &str) -> Vec<&str> {
    let lines = output.lines().filter(|line| TELLING.iter().any(|start| line.starts_with(start))).take(6).collect::<Vec<_>>();
    if lines.is_empty() { output.lines().rev().take(12).collect::<Vec<_>>().into_iter().rev().collect() } else { lines }
}

fn model_check(checker: &str, folder: &Path, model: &str, config: &str) -> Done {
    let notes = std::env::temp_dir().join(format!("sakuban-tla-{}-{config}", std::process::id()));
    let clock = Instant::now();
    let (at, with, file) = (notes.to_string_lossy(), folder.join(config), format!("{model}.tla"));
    let args = ["-workers", "2", "-metadir", &at, "-config", &with.to_string_lossy(), &file];
    let run = command(checker, &args, folder).stdin(Stdio::null()).output();
    clear(&notes)?;
    let run = run.map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => format!("{checker} was not found on PATH.\n{INSTALL}"),
        _ => format!("{checker} could not start: {error}"),
    })?;
    let output = [run.stdout, run.stderr].map(|text| String::from_utf8_lossy(&text).into_owned()).concat();
    let (states, seconds) = (states(&output), clock.elapsed().as_secs_f64());
    if went_well(run.status.success(), &output) {
        println!("{model} with {config}: {states} distinct states, {seconds:.1} s");
        return Ok(());
    }
    Err(format!("{model} with {config}: FAILED in {seconds:.1} s ({states} distinct states)\n  {}", telling(&output).join("\n  ")))
}

pub fn verify(repository: &Repository, args: &[String]) -> Done {
    let folder = args.first().map_or_else(|| repository.root.join("verify/tla"), Into::into);
    let folder = failed("read", &folder, fs::canonicalize(&folder))?;
    let mut names = failed("read", &folder, fs::read_dir(&folder))?.flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect::<Vec<_>>();
    names.sort();
    let models = models(&names);
    if models.is_empty() {
        return Err(format!("There are no TLA+ models in {}", folder.display()));
    }
    let checker = std::env::var("SAKUBAN_TLA_CHECKER").unwrap_or_else(|_| CHECKER.into());
    let (mut checked, mut problems) = (0, Vec::new());
    for (model, configs) in &models {
        if configs.is_empty() {
            problems.push(format!("{model}: there is no {model}.cfg beside it"));
        }
        for config in configs {
            checked += 1;
            problems.extend(model_check(&checker, &folder, model, config).err());
        }
    }
    if problems.is_empty() {
        println!("{checked} model checks passed");
        return Ok(());
    }
    Err(format!("{}\n{} of {checked} model checks failed", problems.join("\n"), problems.len()))
}
