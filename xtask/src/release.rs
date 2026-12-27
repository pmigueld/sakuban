use std::path::Path;

use crate::Done;
use crate::host::Repository;
use crate::run::{command, failed, program, quiet, write};

const ARCHES: [&str; 2] = ["aarch64", "x86_64"];
const LINUX: [&str; 4] = ["tar.gz", "deb", "rpm", "AppImage"];
const MACOS: [&str; 2] = ["zip", "dmg"];
const UNSIGNED: &str = "-unsigned";
const WRITTEN_HERE: [&str; 2] = ["SHA256SUMS", "NOTES.md"];

const UNSIGNED_MAC: &str = "\
### The Mac files are not signed

There is no Apple certificate for Sakuban yet, so Apple has not checked the Mac files. That is why their names end in `-unsigned`. When you open the app, macOS says that it could not verify it, and does not start it. If you trust where you got it from:

1. Check the file against `SHA256SUMS`, as described below.
2. Move Sakuban to Applications, open it once and close the message with Done.
3. In System Settings, under Privacy & Security, choose Open Anyway next to the line about Sakuban.
";
const NOTARISED_MAC: &str = "\
### The Mac files are signed

They are signed with a Developer ID, and Apple has checked them.
";
const CHECKING: &str = "\
### Checking a file

The Linux packages are not signed. To check any of the files, put it in one folder with `SHA256SUMS` and run `shasum -a 256 --check --ignore-missing SHA256SUMS` there.
";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MacFiles {
    Notarised,
    Unsigned,
}

pub fn name(version: &str, system: &str, arch: &str) -> String {
    format!("Sakuban-{version}-{system}-{arch}")
}

pub fn files(version: &str, mac: MacFiles) -> Vec<String> {
    let signed = match mac {
        MacFiles::Notarised => "",
        MacFiles::Unsigned => UNSIGNED,
    };
    let of = |arch: &str| {
        let (macos, linux) = (name(version, "macos", arch) + signed, name(version, "linux", arch));
        let macos = MACOS.map(|ending| format!("{macos}.{ending}"));
        macos.into_iter().chain(LINUX.map(|ending| format!("{linux}.{ending}"))).collect::<Vec<_>>()
    };
    ARCHES.into_iter().flat_map(of).chain([format!("Sakuban-{version}-web.tar.gz")]).collect()
}

pub fn complete(version: &str, found: &[(String, u64)]) -> Done<MacFiles> {
    let unsigned = found.iter().any(|(name, _)| name.contains(UNSIGNED));
    let mac = if unsigned { MacFiles::Unsigned } else { MacFiles::Notarised };
    let expected = files(version, mac);
    let missing = expected.iter().filter(|name| !found.iter().any(|(there, _)| there == *name)).map(|name| format!("{name} is missing"));
    let wrong = found.iter().filter_map(|(name, size)| match (expected.contains(name), size) {
        (false, _) => Some(format!("{name} does not belong to {version}")),
        (true, 0) => Some(format!("{name} is empty")),
        (true, _) => None,
    });
    let problems = missing.chain(wrong).collect::<Vec<_>>();
    if problems.is_empty() { Ok(mac) } else { Err(problems.join("\n")) }
}

pub fn notes(mac: MacFiles) -> String {
    let about = match mac {
        MacFiles::Notarised => NOTARISED_MAC,
        MacFiles::Unsigned => UNSIGNED_MAC,
    };
    format!("<!-- the files -->\n{about}\n{CHECKING}<!-- end of the files -->\n")
}

pub fn release(repository: &Repository, args: &[String]) -> Done {
    let [folder] = args else { return Err("usage: cargo xtask release folder".into()) };
    let folder = Path::new(folder);
    let entries = failed("read", folder, std::fs::read_dir(folder))?.flatten();
    let named = entries.map(|entry| (entry.file_name().to_string_lossy().into_owned(), entry.metadata().map_or(0, |about| about.len())));
    let found = named.filter(|(name, _)| !WRITTEN_HERE.contains(&name.as_str())).collect::<Vec<_>>();
    let version = repository.version()?;
    let mac = complete(&version, &found)?;
    let names = files(&version, mac);
    let (tool, first) = if program("sha256sum").is_some() { ("sha256sum", vec![]) } else { ("shasum", vec!["-a", "256"]) };
    let sums = quiet(&mut command(tool, &[first, names.iter().map(String::as_str).collect()].concat(), folder))?;
    write(&folder.join("SHA256SUMS"), sums + "\n")?;
    write(&folder.join("NOTES.md"), notes(mac))?;
    println!("Sakuban {version} is complete: {} files", names.len());
    Ok(())
}
