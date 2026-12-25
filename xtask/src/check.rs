use crate::Done;
use crate::comments::comments;
use crate::host::Repository;
use crate::run::step;
use crate::web::{WEB, web};

const WASM: [&str; 2] = ["--target", "wasm32-unknown-unknown"];

pub fn check(repository: &Repository, packages: &[String]) -> Done {
    let named = packages.iter().flat_map(|package| ["--package", package.as_str()]).collect::<Vec<_>>();
    let scope = if named.is_empty() { vec!["--workspace"] } else { named.clone() };
    let formatted = if named.is_empty() { vec!["--all"] } else { named };
    let for_web = packages.is_empty() || packages.iter().any(|package| package == WEB);

    step("Checking the format", &mut repository.cargo(&[&["fmt"], &formatted[..], &["--check"]].concat()))?;
    println!("Looking for comments…");
    comments(repository, &[])?;
    let strict: &[&str] = &["--no-deps", "--", "--deny", "warnings"];
    step("Linting for this computer", &mut repository.cargo(&[&["clippy", "--locked", "--all-targets"], &scope[..], strict].concat()))?;
    if for_web {
        step("Linting for the web", &mut repository.cargo(&[&["clippy", "--locked", "--package", WEB], &WASM[..], strict].concat()))?;
    }
    step("Testing", &mut repository.cargo(&[&["test", "--locked"], &scope[..]].concat()))?;
    if for_web {
        web(repository, &[])?;
    }
    println!("Everything passed");
    Ok(())
}
