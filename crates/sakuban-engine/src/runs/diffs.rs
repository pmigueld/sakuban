use std::collections::HashMap;
use std::path::Path;

use sakuban_core::text::utf16_len;
use sakuban_core::{ApiError, FileChange, FileChangeStatus};

use crate::Fallible;
use crate::git::{GitOptions, git, git_ok_with};

pub const DIFF_FLAGS: [&str; 5] = ["--no-color", "--no-ext-diff", "--no-textconv", "--no-relative", "-M"];

struct Change<'a> {
    code: char,
    path: &'a str,
    old_path: Option<&'a str>,
}

#[derive(Clone, Copy, Default)]
struct Counts {
    added: u64,
    removed: u64,
    binary: bool,
}

fn change_code(token: &str) -> Option<char> {
    let fields = token.strip_prefix(':')?.split(' ').collect::<Vec<_>>();
    let [old_mode, new_mode, old_id, new_id, code] = fields.as_slice() else { return None };
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let id = |text: &str| !text.is_empty() && text.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    let letter = code.chars().next().filter(char::is_ascii_uppercase)?;
    let score = &code[1..];
    (digits(old_mode) && digits(new_mode) && id(old_id) && id(new_id) && (score.is_empty() || digits(score))).then_some(letter)
}

fn counted(token: &str) -> Option<(Counts, &str)> {
    let mut fields = token.splitn(3, '\t');
    let (added, removed, path) = (fields.next()?, fields.next()?, fields.next()?);
    let number = |text: &str| text == "-" || (!text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit()));
    if !number(added) || !number(removed) {
        return None;
    }
    let binary = added == "-" && removed == "-";
    Some((Counts { added: added.parse().unwrap_or(0), removed: removed.parse().unwrap_or(0), binary }, path))
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct DiffBundle {
    pub diff: String,
    pub files: Vec<FileChange>,
}

pub fn parse_diff_bundle(output: &str) -> DiffBundle {
    let tokens = output.split('\0').collect::<Vec<_>>();
    let mut index = 0;
    let next = |index: &mut usize| {
        *index += 1;
        tokens.get(*index - 1).copied()
    };
    let mut changes = Vec::new();
    while tokens.get(index).is_some_and(|token| token.starts_with(':')) {
        let code = next(&mut index).and_then(change_code);
        let (Some(code), Some(first)) = (code, next(&mut index)) else { break };
        if matches!(code, 'R' | 'C') {
            let Some(second) = next(&mut index) else { break };
            changes.push(Change { code, path: second, old_path: Some(first) });
        } else {
            changes.push(Change { code, path: first, old_path: None });
        }
    }
    let mut counts = HashMap::new();
    while let Some((count, path)) = tokens.get(index).and_then(|token| counted(token)) {
        index += 1;
        if path.is_empty() {
            index += 1;
            counts.insert(next(&mut index).unwrap_or_default(), count);
        } else {
            counts.insert(path, count);
        }
    }
    let diff = tokens.get(index..).unwrap_or_default().iter().filter(|token| !token.is_empty()).copied().collect::<Vec<_>>().join("\0");
    let files = changes.iter().map(|change| file_change(change, counts.get(change.path).copied().unwrap_or_default())).collect();
    DiffBundle { diff, files }
}

fn file_change(change: &Change<'_>, counts: Counts) -> FileChange {
    let (status, old_path) = match change.code {
        'A' | 'C' => (FileChangeStatus::Added, None),
        'D' => (FileChangeStatus::Deleted, None),
        'R' => (FileChangeStatus::Renamed, change.old_path.map(str::to_owned)),
        _ => (FileChangeStatus::Modified, None),
    };
    FileChange { path: change.path.to_owned(), old_path, status, added: counts.added, removed: counts.removed, binary: counts.binary }
}

pub fn diff_files(cwd: &Path, base: &str, head: Option<&str>, pathspecs: &[&str]) -> Fallible<Vec<FileChange>> {
    Ok(diff(cwd, base, head, pathspecs, &["--raw", "-z", "--numstat", "-z"])?.files)
}

pub fn diff_with_patch(cwd: &Path, base: &str, head: Option<&str>, pathspecs: &[&str]) -> Fallible<DiffBundle> {
    let mut bundle = diff(cwd, base, head, pathspecs, &["--src-prefix=a/", "--dst-prefix=b/", "--raw", "-z", "--numstat", "-z", "--patch"])?;
    if !bundle.diff.is_empty() {
        bundle.diff.push('\n');
    }
    Ok(bundle)
}

fn diff(cwd: &Path, base: &str, head: Option<&str>, pathspecs: &[&str], shown: &[&str]) -> Fallible<DiffBundle> {
    let mut args = vec!["diff"];
    args.extend(DIFF_FLAGS);
    args.extend(shown);
    args.push(base);
    args.extend(head);
    args.push("--");
    args.extend(pathspecs);
    Ok(parse_diff_bundle(&git_ok_with(cwd, &args, &GitOptions::default())?))
}

pub fn resolve_commit(cwd: &Path, name: &str) -> Fallible<Option<String>> {
    let found = git(cwd, &["rev-parse", "--verify", "--quiet", name], &GitOptions::default())?;
    let sha = found.text().trim().to_owned();
    Ok((!sha.is_empty()).then_some(sha))
}

pub fn validate_repo_path(input: Option<&str>) -> Fallible<Option<String>> {
    let Some(input) = input.filter(|input| !input.is_empty()) else { return Ok(None) };
    let path = input.replace('\\', "/");
    let refused = utf16_len(input) > 1024
        || input.contains(['\0', '\r', '\n'])
        || path.starts_with(['/', '-', ':'])
        || path.split('/').any(|part| matches!(part, "" | "." | ".."));
    if refused { Err(ApiError::Invalid("path must be a file path inside the repository".into())) } else { Ok(Some(path)) }
}
