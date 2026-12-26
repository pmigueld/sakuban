use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

pub const WRAPPER: &str = "--agent-wrapper";

pub const USAGE: &str = "usage: sakuban [folder]
       sakuban context [ref] [--chain] [--root <folder>]
       sakuban propose <chapter.md> [file] [--from <label>] [--root <folder>]";

const DRAWING: [&str; 4] = ["--snap", "--script", "--tree", "--list-scenes"];

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Asked {
    Wrapper(Vec<OsString>),
    Context(Vec<String>),
    Propose(Vec<String>),
    Help,
    Version,
    Picture,
    Window,
}

pub fn asked(args: &[OsString]) -> Asked {
    let texts = |args: &[OsString]| args.iter().map(|arg| arg.to_string_lossy().into_owned()).collect();
    let Some(first) = args.first() else { return Asked::Window };
    match first.to_str() {
        Some(WRAPPER) => Asked::Wrapper(args[1..].to_vec()),
        Some("context") => Asked::Context(texts(&args[1..])),
        Some("propose") => Asked::Propose(texts(&args[1..])),
        Some("--help" | "-h" | "help") => Asked::Help,
        Some("--version" | "-V") => Asked::Version,
        _ if args.iter().any(|arg| DRAWING.iter().any(|flag| arg == OsStr::new(flag))) => Asked::Picture,
        _ => Asked::Window,
    }
}

pub fn folder(args: &[OsString], cwd: &Path) -> Option<PathBuf> {
    args.iter().find(|arg| !arg.is_empty() && !arg.to_string_lossy().starts_with('-')).map(|arg| cwd.join(arg))
}
