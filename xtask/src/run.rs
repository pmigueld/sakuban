use std::ffi::OsStr;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::time::Instant;

use crate::Done;

pub fn command(program: impl AsRef<OsStr>, args: &[&str], folder: &Path) -> Command {
    let mut command = Command::new(program);
    command.args(args).current_dir(folder);
    command
}

fn name(command: &Command) -> String {
    let args = command.get_args().map(|arg| arg.to_string_lossy());
    let words = std::iter::once(command.get_program().to_string_lossy()).chain(args).collect::<Vec<_>>();
    words.join(" ")
}

pub fn step(says: &str, command: &mut Command) -> Done {
    println!("{says}…");
    let clock = Instant::now();
    let status = command.stdin(Stdio::null()).status().map_err(|error| format!("{} could not start: {error}", name(command)))?;
    if !status.success() {
        return Err(format!("{says} failed after {:.0} s: {}", clock.elapsed().as_secs_f64(), name(command)));
    }
    println!("{says}: done in {:.0} s", clock.elapsed().as_secs_f64());
    Ok(())
}

pub fn output(command: &mut Command) -> Done<Output> {
    command.stdin(Stdio::null()).output().map_err(|error| format!("{} could not start: {error}", name(command)))
}

pub fn quiet(command: &mut Command) -> Done<String> {
    let Output { status, stdout, stderr } = output(command)?;
    if status.success() {
        return Ok(String::from_utf8_lossy(&stdout).trim().to_owned());
    }
    Err(format!("{} failed:\n{}{}", name(command), String::from_utf8_lossy(&stdout), String::from_utf8_lossy(&stderr)))
}

pub fn program(name: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?).map(|folder| folder.join(name)).find(|path| path.is_file())
}

pub fn failed<T>(what: &str, path: &Path, result: std::io::Result<T>) -> Done<T> {
    result.map_err(|error| format!("{} could not be {what}: {error}", path.display()))
}

pub fn read(path: &Path) -> Done<String> {
    failed("read", path, fs::read_to_string(path))
}

pub fn write(path: &Path, text: impl AsRef<[u8]>) -> Done {
    make_folder(path.parent().unwrap_or(path))?;
    failed("written", path, fs::write(path, text))
}

pub fn copy(from: &Path, to: &Path) -> Done {
    make_folder(to.parent().unwrap_or(to))?;
    failed("copied", from, fs::copy(from, to)).map(drop)
}

pub fn make_folder(path: &Path) -> Done {
    failed("made", path, fs::create_dir_all(path))
}

pub fn clear(path: &Path) -> Done {
    let gone = if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) };
    match gone {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => failed("removed", path, Err(error)),
        _ => Ok(()),
    }
}

#[cfg(unix)]
pub fn make_program(path: &Path) -> Done {
    use std::os::unix::fs::PermissionsExt;
    failed("made a program", path, fs::set_permissions(path, fs::Permissions::from_mode(0o755)))
}

#[cfg(not(unix))]
pub fn make_program(_: &Path) -> Done {
    Ok(())
}

pub fn filled(text: &str, values: &[(&str, &str)]) -> String {
    values.iter().fold(text.to_owned(), |text, (name, value)| text.replace(&format!("@{name}@"), value))
}

pub fn megabytes(path: &Path) -> String {
    format!("{:.1} MB", size(path) as f64 / 1e6)
}

pub fn size(path: &Path) -> u64 {
    let Ok(about) = fs::symlink_metadata(path) else { return 0 };
    if !about.is_dir() {
        return about.len();
    }
    fs::read_dir(path).into_iter().flatten().flatten().map(|entry| size(&entry.path())).sum()
}
