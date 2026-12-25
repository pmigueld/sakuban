use std::process::Stdio;

use crate::Done;
use crate::host::Repository;
use crate::run::command;

pub fn doctor(repository: &Repository) -> Done {
    let script = repository.root.join("xtask/doctor.sh");
    let status = command("sh", &[&script.to_string_lossy()], &repository.root).stdin(Stdio::null()).status();
    let status = status.map_err(|error| format!("sh could not start: {error}"))?;
    if status.success() { Ok(()) } else { Err("Something that is needed is missing.".into()) }
}
