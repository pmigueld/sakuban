use std::path::PathBuf;

use crate::Done;
use crate::host::Repository;
use crate::notices::notices;
use crate::run::{command, megabytes, quiet, step, write};

pub const WEB: &str = "sakuban-web";
const BINDGEN: &str = "wasm-bindgen";

fn check_bindgen(repository: &Repository) -> Done {
    let wanted = repository.locked(BINDGEN)?;
    let found = quiet(&mut command(BINDGEN, &["--version"], &repository.root)).unwrap_or_default();
    if found.split_whitespace().nth(1) == Some(wanted.as_str()) {
        return Ok(());
    }
    let found = if found.is_empty() { "is not installed".into() } else { format!("is {found}") };
    Err(format!("The web build needs wasm-bindgen {wanted}, and it {found}.\nInstall it with: cargo install wasm-bindgen-cli --locked --version {wanted}"))
}

pub fn web(repository: &Repository, args: &[String]) -> Done {
    let out = match args {
        [] => repository.dist().join("web"),
        [flag, folder] if flag == "--out" => std::path::absolute(folder).map_err(|error| format!("{folder}: {error}"))?,
        _ => return Err("usage: cargo xtask web [--out folder]".into()),
    };
    check_bindgen(repository)?;
    let script: PathBuf = ["crates", WEB, "build.sh"].iter().collect();
    let (script, folder) = (repository.root.join(script), out.to_string_lossy());
    let mut build = command("bash", &[&script.to_string_lossy(), "--out", &folder], &repository.root);
    step("Building the web editor", build.env("RUNE_CHECKOUT", repository.rune()?))?;
    write(&out.join("third-party.txt"), notices(repository, WEB)?)?;
    println!("{folder}  {}", megabytes(&out));
    Ok(())
}
