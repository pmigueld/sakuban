use std::path::Path;

use sakuban_core::slugify;

use crate::Fallible;
use crate::git::existing_refs;

const LONGEST: usize = 40;

fn is_plain(letter: char) -> bool {
    matches!(letter, 'a'..='z' | '0'..='9' | '.' | '_' | '-')
}

fn has_accent(letter: char) -> bool {
    matches!(letter, '\u{c0}'..='\u{24f}' | '\u{1e00}'..='\u{1eff}')
}

pub fn branch_name_for(namespace: &str, section_id: &str, run_id: &str) -> String {
    let mut slug = String::new();
    let mut replaced = false;
    let mut put = |letter: char| {
        if is_plain(letter) {
            slug.push(letter);
            replaced = false;
        } else if !replaced {
            slug.push('-');
            replaced = true;
        }
    };
    for letter in section_id.to_lowercase().chars() {
        let folded = if letter.is_ascii() { None } else { Some(slugify(letter.encode_utf8(&mut [0; 4]))) };
        match folded {
            Some(folded) if folded != "section" && folded.is_ascii() => {
                folded.chars().for_each(&mut put);
                if has_accent(letter) && folded.len() == 1 {
                    put('\u{301}');
                }
            }
            _ => put(letter),
        }
    }
    while slug.contains("..") {
        slug = slug.replace("..", ".");
    }
    let edge = ['-', '.'];
    let slug = slug.trim_matches(edge);
    let slug = slug.strip_suffix(".lock").unwrap_or(slug);
    let slug = slug[..slug.len().min(LONGEST)].trim_end_matches(edge);
    format!("{namespace}{}-{run_id}", if slug.is_empty() { "section" } else { slug })
}

pub fn branch_namespace(toplevel: &Path) -> Fallible<&'static str> {
    const TAKEN: [&str; 2] = ["refs/heads/sakuban", "refs/heads/sakuban-runs"];
    let refs = existing_refs(toplevel, &TAKEN)?;
    Ok(match TAKEN.map(|name| refs.contains(name)) {
        [false, _] => "sakuban/",
        [true, false] => "sakuban-runs/",
        [true, true] => "sakuban-run-",
    })
}
