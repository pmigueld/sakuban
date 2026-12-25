use crate::desk::{Imported, PutBack, PutBacks};

pub const IN_THIS_BROWSER: &str = "In this browser";
pub const ONLY_HERE: &str =
    "This document is kept in this browser only. No other browser or computer has it, and clearing this site's data deletes it. Export it to keep a copy.";
pub const NOTHING_IS_KEPT: &str =
    "This browser does not let the page keep files, so this document is gone when you close the page. Export it before you leave.";
pub const NOTHING_TO_EXPORT: &str = "There is no chapter to export yet.";
pub const NOT_A_LINK: &str = "Only http and https links open from here.";
pub const NO_FOLDERS_HERE: &str = "This browser cannot open a folder on your computer. Import the .md files, or use Chrome or Edge.";
pub const NOTHING_IS_OPEN: &str = "No document is open.";
pub const ANOTHER_IS_OPEN: &str = "Another document was opened in the meantime, so this was not done.";
pub const NO_LONGER_LISTED: &str = "That folder is no longer in the list. Open it again from your computer.";
pub const PERMISSION_REFUSED: &str = "Sakuban may not change that folder, so it was not opened. Open it again and allow the browser to edit files.";

pub fn ask_again(folder: &str) -> String {
    format!("The browser asks before it lets Sakuban use {folder} again. Open it from the list.")
}

pub fn together(first: Option<String>, second: Option<String>) -> Option<String> {
    match (first, second) {
        (Some(first), Some(second)) => Some(format!("{first} {second}")),
        (first, second) => first.or(second),
    }
}

pub fn imported(outcome: &Imported) -> (Option<String>, Option<String>) {
    let mut notice = Vec::new();
    match outcome.added.as_slice() {
        [] => {}
        [one] => notice.push(format!("Imported {one}.")),
        many => notice.push(format!("Imported {} chapters.", many.len())),
    }
    for (name, path) in &outcome.renamed {
        notice.push(format!("{name} was already here with other text, so the imported one is {path}."));
    }
    match outcome.already_here.as_slice() {
        [] => {}
        [one] => notice.push(format!("{one} was already here with the same text.")),
        many => notice.push(format!("{} files were already here with the same text.", many.len())),
    }
    let problem: Vec<String> = outcome.refused.iter().map(|(name, reason)| format!("{name} was not imported: {}.", reason.trim_end_matches('.'))).collect();
    (sentence(&notice), sentence(&problem))
}

pub fn put_back(done: &PutBacks) -> (Option<String>, Option<String>) {
    let mut notice = Vec::new();
    let mut problem = Vec::new();
    for outcome in &done.outcomes {
        match outcome {
            PutBack::Saved(path) => notice.push(format!("What you had typed in {path} when the page closed is saved now.")),
            PutBack::KeptAs { path, copy } => {
                notice.push(format!("{path} changed after you left. What you had typed when the page closed is in {copy}."));
            }
            PutBack::NotYet { path, reason } => problem.push(format!("What you had typed in {path} when the page closed could not be saved yet: {reason}")),
        }
    }
    (sentence(&notice), sentence(&problem))
}

fn sentence(parts: &[String]) -> Option<String> {
    (!parts.is_empty()).then(|| parts.join(" "))
}
