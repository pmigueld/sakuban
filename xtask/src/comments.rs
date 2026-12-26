use std::path::Path;

use crate::Done;
use crate::host::Repository;
use crate::run::{command, quiet};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Comment {
    pub line: usize,
    pub text: String,
}

type Spans = Vec<(usize, usize)>;

fn end_of(text: &str, from: usize, close: &str) -> usize {
    text.get(from..).and_then(|rest| rest.find(close)).map_or(text.len(), |at| from + at + close.len())
}

fn line_end(text: &str, from: usize) -> usize {
    text[from..].find('\n').map_or(text.len(), |at| from + at)
}

fn string_end(text: &str, from: usize, quote: u8) -> usize {
    let bytes = text.as_bytes();
    let mut at = from + 1;
    while at < bytes.len() && bytes[at] != quote {
        at += if bytes[at] == b'\\' { 2 } else { 1 };
    }
    (at + 1).min(bytes.len())
}

fn nested_end(bytes: &[u8], from: usize) -> usize {
    let (mut at, mut depth) = (from + 2, 1);
    while at < bytes.len() && depth > 0 {
        match &bytes[at..(at + 2).min(bytes.len())] {
            b"/*" => (at, depth) = (at + 2, depth + 1),
            b"*/" => (at, depth) = (at + 2, depth - 1),
            _ => at += 1,
        }
    }
    at
}

fn word_end(text: &str, from: usize) -> usize {
    let bytes = text.as_bytes();
    let mut at = from;
    while at < bytes.len() && (bytes[at].is_ascii_alphanumeric() || bytes[at] == b'_') {
        at += 1;
    }
    let marks = bytes[at..].iter().take_while(|byte| **byte == b'#').count();
    if matches!(&text[from..at], "r" | "br" | "cr") && bytes.get(at + marks) == Some(&b'"') {
        return end_of(text, at + marks + 1, &format!("\"{}", "#".repeat(marks)));
    }
    at
}

fn quote_end(text: &str, from: usize) -> usize {
    let mut rest = text[from + 1..].chars();
    match rest.next() {
        Some('\\') => end_of(text, from + 3, "'"),
        Some(letter) if rest.next() == Some('\'') => from + 2 + letter.len_utf8(),
        _ => from + 1,
    }
}

fn rust(text: &str) -> Spans {
    let bytes = text.as_bytes();
    let (mut found, mut at) = (Vec::new(), 0);
    while at < bytes.len() {
        let end = match bytes[at] {
            b'/' if bytes.get(at + 1) == Some(&b'/') => line_end(text, at),
            b'/' if bytes.get(at + 1) == Some(&b'*') => nested_end(bytes, at),
            b'"' => string_end(text, at, b'"'),
            b'\'' => quote_end(text, at),
            byte if byte.is_ascii_alphanumeric() || byte == b'_' => word_end(text, at),
            _ => at + 1,
        };
        if bytes[at] == b'/' && end > at + 1 {
            found.push((at, end));
        }
        at = end;
    }
    found
}

fn css(text: &str) -> Spans {
    let bytes = text.as_bytes();
    let (mut found, mut at) = (Vec::new(), 0);
    while at < bytes.len() {
        at = match bytes[at] {
            quote @ (b'"' | b'\'') => string_end(text, at, quote),
            b'/' if bytes.get(at + 1) == Some(&b'*') => {
                found.push((at, end_of(text, at + 2, "*/")));
                end_of(text, at + 2, "*/")
            }
            _ => at + 1,
        };
    }
    found
}

fn toml(text: &str) -> Spans {
    let bytes = text.as_bytes();
    let (mut found, mut at) = (Vec::new(), 0);
    while at < bytes.len() {
        at = match bytes[at] {
            _ if text[at..].starts_with("\"\"\"") => end_of(text, at + 3, "\"\"\""),
            _ if text[at..].starts_with("'''") => end_of(text, at + 3, "'''"),
            b'"' => string_end(text, at, b'"'),
            b'\'' => end_of(text, at + 1, "'"),
            b'#' => {
                found.push((at, line_end(text, at)));
                line_end(text, at)
            }
            _ => at + text[at..].chars().next().map_or(1, char::len_utf8),
        };
    }
    found
}

fn markup(text: &str) -> Spans {
    let (mut found, mut at) = (Vec::new(), 0);
    while let Some(start) = text[at..].find("<!--").map(|found| at + found) {
        at = end_of(text, start + 4, "-->");
        found.push((start, at));
    }
    found
}

fn shell(text: &str) -> Spans {
    let mut at = 0;
    let mut found = Vec::new();
    for line in text.split_inclusive('\n') {
        let start = at + line.len() - line.trim_start().len();
        if line.trim_start().starts_with('#') && !(at == 0 && line.starts_with("#!")) {
            found.push((start, at + line.trim_end().len()));
        }
        at += line.len();
    }
    found
}

pub fn comments_in(path: &str, text: &str) -> Vec<Comment> {
    let scan = match Path::new(path).extension().and_then(|extension| extension.to_str()) {
        Some("rs") => rust,
        Some("css") => css,
        Some("toml") => toml,
        Some("html" | "plist" | "xml") => markup,
        Some("sh") => shell,
        _ => return Vec::new(),
    };
    scan(text).into_iter().map(|(start, end)| Comment { line: text[..start].matches('\n').count() + 1, text: text[start..end].into() }).collect()
}

fn is_within(file: &str, path: &str) -> bool {
    let path = path.trim_start_matches("./").trim_end_matches('/');
    path.is_empty() || path == "." || file.strip_prefix(path).is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

pub fn comments(repository: &Repository, paths: &[String]) -> Done {
    let files = quiet(&mut command("git", &["ls-files", "-z", "--cached", "--others", "--exclude-standard"], &repository.root))?;
    let mut found = Vec::new();
    for file in files.split('\0').filter(|file| paths.is_empty() || paths.iter().any(|path| is_within(file, path))) {
        let Ok(text) = std::fs::read_to_string(repository.root.join(file)) else { continue };
        found.extend(
            comments_in(file, &text).into_iter().map(|comment| format!("{file}:{}: {}", comment.line, comment.text.lines().next().unwrap_or_default())),
        );
    }
    if found.is_empty() {
        return Ok(());
    }
    Err(format!("Comments are not allowed. Put the reason in a test name, a type or a better name.\n{}", found.join("\n")))
}
