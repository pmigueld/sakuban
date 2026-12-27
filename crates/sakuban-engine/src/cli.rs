use std::fs;
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sakuban_core::text::is_blank;
use sakuban_core::{ApiError, CompileOptions, RunScope, SpecWorkspace, compile_context};

use crate::context::{Context, workspace_for};
use crate::incoming::{IncomingDraft, enqueue_incoming};
use crate::workspace::{list_spec_files, read_spec_file, resolve_inside_spec, safe_spec_path};
use crate::{Fallible, failed};

const PROPOSE_USAGE: &str = "usage: sakuban propose <chapter.md> [file] [--from <label>] [--root <folder>]";

pub fn context(args: &[String], out: &mut dyn Write, err: &mut dyn Write) -> i32 {
    exit_code(print_context(args, out), err)
}

pub fn propose(args: &[String], input: &mut dyn Read, out: &mut dyn Write, err: &mut dyn Write) -> i32 {
    exit_code(queue_proposal(args, input, out), err)
}

fn exit_code(result: Fallible<()>, err: &mut dyn Write) -> i32 {
    let Err(error) = result else { return 0 };
    let _ = writeln!(err, "sakuban: {error}");
    1
}

fn open(root: Option<&str>) -> Fallible<Context> {
    let root = match root.map(PathBuf::from).or_else(|| std::env::var_os("SAKUBAN_ROOT").map(PathBuf::from)) {
        Some(root) => root,
        None => std::env::current_dir().map_err(failed)?,
    };
    Context::open(&workspace_for(&root), None, Arc::new(|_| {}))
}

fn print_context(args: &[String], out: &mut dyn Write) -> Fallible<()> {
    let root = args.iter().position(|arg| arg == "--root").and_then(|at| args.get(at + 1));
    let scope = if args.iter().any(|arg| arg == "--chain") { RunScope::Chain } else { RunScope::Slice };
    let named = args.iter().enumerate().find(|(at, arg)| !arg.starts_with("--") && (*at == 0 || args[at - 1] != "--root"));

    let ctx = open(root.map(String::as_str))?;
    let spec = SpecWorkspace::build(&list_spec_files(&ctx)?, None);
    if spec.sections().next().is_none() {
        return Err(ApiError::Failed(format!("No specification found in {}", ctx.spec_path.display())));
    }
    let Some(reference) = named.map(|(_, arg)| arg.as_str()).filter(|reference| !reference.is_empty()) else {
        return spec.sections().try_for_each(|section| writeln!(out, "{}\t{}{}", section.reference, "  ".repeat(section.depth), section.title)).map_err(failed);
    };
    let Some(context) = compile_context(&spec, reference, scope, &CompileOptions { spec_dir: Some(ctx.spec_dir.clone()) }) else {
        return Err(ApiError::NotFound(format!("There is no section \"{reference}\".{}", hint(&spec, reference))));
    };
    out.write_all(context.text.as_bytes()).map_err(failed)
}

fn hint(spec: &SpecWorkspace, reference: &str) -> String {
    let id = reference.split_once('#').map_or(reference, |(_, id)| id);
    let near = spec.sections().filter(|section| section.id == id || section.reference.contains(reference)).take(5);
    let near: Vec<_> = near.map(|section| section.reference.as_str()).collect();
    if near.is_empty() { " Run `sakuban context` with no ref to list them.".to_owned() } else { format!(" Did you mean: {}?", near.join(", ")) }
}

struct Proposal<'a> {
    chapter: &'a str,
    file: Option<&'a str>,
    root: Option<&'a str>,
    from: Option<&'a str>,
}

impl<'a> Proposal<'a> {
    fn parse(args: &'a [String]) -> Fallible<Self> {
        let (mut root, mut from, mut named) = (None, None, Vec::new());
        let mut args = args.iter().map(String::as_str);
        while let Some(arg) = args.next() {
            match arg {
                "--root" => root = args.next(),
                "--from" => from = args.next(),
                _ if arg.starts_with("--") => return Err(ApiError::Invalid(format!("sakuban propose: unknown option {arg}"))),
                _ => named.push(arg),
            }
        }
        match named[..] {
            [chapter] => Ok(Self { chapter, file: None, root, from }),
            [chapter, file] => Ok(Self { chapter, file: Some(file), root, from }),
            _ => Err(ApiError::Invalid(PROPOSE_USAGE.into())),
        }
    }
}

fn queue_proposal(args: &[String], input: &mut dyn Read, out: &mut dyn Write) -> Fallible<()> {
    let proposal = Proposal::parse(args)?;
    if proposal.from.is_some_and(is_blank) {
        return Err(ApiError::Invalid("--from needs a label".into()));
    }
    let ctx = open(proposal.root)?;
    let path = safe_spec_path(proposal.chapter)?;
    resolve_inside_spec(&ctx, &path)?;
    let mut bytes = Vec::new();
    match proposal.file {
        Some(file) => bytes = fs::read(file).map_err(|error| unreadable(Path::new(file), &error))?,
        None => drop(input.read_to_end(&mut bytes).map_err(failed)?),
    }
    let proposed = String::from_utf8_lossy(&bytes);
    let current = read_spec_file(&ctx, &path)?;
    let who = proposal.from.unwrap_or("a program");
    let draft = IncomingDraft { path: &path, base: current.as_ref().map(|file| &*file.content), proposed: Some(&proposed), who, rescue: false };
    let entry = enqueue_incoming(&ctx, draft)?;
    writeln!(out, "Queued {} for review in Sakuban, from {}.", entry.path, entry.who).map_err(failed)
}

fn unreadable(file: &Path, error: &io::Error) -> ApiError {
    let file = file.display();
    ApiError::Failed(match error.kind() {
        ErrorKind::NotFound => format!("ENOENT: no such file or directory, open '{file}'"),
        ErrorKind::PermissionDenied => format!("EACCES: permission denied, open '{file}'"),
        ErrorKind::IsADirectory => "EISDIR: illegal operation on a directory, read".to_owned(),
        _ => format!("{file}: {error}"),
    })
}
