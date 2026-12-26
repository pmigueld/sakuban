use std::sync::Arc;

use rune::Tx;
use sakuban_core::{ApiResult, Chapter, Reply, Request, chapter_key_of, new_chapter_content, slugify, text::trim};

use super::edit_session::{Editing, SaveOutcome};
use super::editing::settle_editing;
use super::files::{ChapterMove, apply_files, is_one_file};
use super::format::iso_time;
use super::legacy::{LEGACY_HANDLED_KEY, legacy_to_markdown, pending_legacy};
use super::notices::notify;
use super::preferences::keep;
use super::section_draft::title_text;
use super::selection::{select, select_now};
use super::sync::{load_runs_and_agents, reason_of};
use crate::state::{AppState, NoticeKind};

pub fn suggest_chapter_path(state: &AppState, title: &str) -> String {
    new_chapter_path(&state.spec.chapters, title)
}

pub(crate) fn new_chapter_path(chapters: &[Arc<Chapter>], title: &str) -> String {
    let digits = |key: &str| key.chars().take_while(char::is_ascii_digit).collect::<String>();
    let numbers: Vec<String> = chapters.iter().filter(|chapter| !chapter.key.contains('/')).map(|chapter| digits(&chapter.key)).collect();
    let numbers: Vec<&String> = numbers.iter().filter(|number| !number.is_empty()).collect();
    let slug = slugify(title);
    if numbers.is_empty() && !chapters.is_empty() {
        return format!("{slug}.md");
    }
    let width = numbers.iter().map(|number| number.len()).max().unwrap_or(2);
    let largest = numbers.iter().map(|number| number.trim_start_matches('0')).max_by_key(|number| (number.len(), *number));
    let next = largest.map_or_else(|| "0".into(), one_more);
    format!("{next:0>width$}-{slug}.md")
}

fn one_more(number: &str) -> String {
    let kept = number.trim_end_matches('9');
    let zeros = "0".repeat(number.len() - kept.len());
    match kept.char_indices().next_back().and_then(|(at, last)| Some((&kept[..at], last.to_digit(10)? + 1))) {
        Some((before, last)) => format!("{before}{last}{zeros}"),
        None => format!("1{zeros}"),
    }
}

pub(crate) fn write_chapter(
    state: &mut AppState,
    tx: &mut Tx,
    title: &str,
    content: Option<String>,
    then: impl FnOnce(&mut AppState, &mut Tx, SaveOutcome) + 'static,
) {
    let title = title_text(title);
    if title.is_empty() {
        then(state, tx, SaveOutcome::Refused(None));
        return;
    }
    let path = suggest_chapter_path(state, &title);
    let content = content.unwrap_or_else(|| new_chapter_content(&title));
    write_new_file(state, path, content, then);
}

pub(crate) fn write_new_file(state: &mut AppState, path: String, content: String, then: impl FnOnce(&mut AppState, &mut Tx, SaveOutcome) + 'static) {
    let request = Request::WriteFile { path: path.clone(), content, base_hash: None };
    state.moving.push(ChapterMove::new_file(&path));
    state.call(request, move |state, tx, result| {
        let told = ChapterMove::answered(state, "", &path).is_some_and(|moving| moving.seen.contains(&path));
        let outcome = match result {
            Ok(Reply::File(file)) => {
                if !told {
                    apply_files(state, tx, vec![file], &[]);
                }
                show_first_section(state, tx, &chapter_key_of(&path));
                SaveOutcome::Saved
            }
            Ok(_) => SaveOutcome::Refused(Some(NOT_CREATED.into())),
            Err(error) => SaveOutcome::Refused(Some(reason_of(&error, NOT_CREATED))),
        };
        then(state, tx, outcome);
    });
}

const NOT_CREATED: &str = "The chapter could not be created";

fn show_first_section(state: &mut AppState, tx: &mut Tx, key: &str) {
    let Some(first) = state.spec.chapter(key).and_then(|chapter| chapter.sections.first()).map(|section| section.reference.clone()) else { return };
    if state.editing.as_ref().is_some_and(|session| *session.what() == Editing::FirstCard) {
        select_now(state, Some(&first), true);
    } else {
        select(state, tx, Some(&first), true);
    }
}

pub fn create_chapter(state: &mut AppState, tx: &mut Tx, title: &str, content: Option<String>, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    write_chapter(state, tx, title, content, |state, tx, outcome| {
        if let SaveOutcome::Refused(Some(reason)) = &outcome {
            notify(state, tx, NoticeKind::Error, reason.as_str());
        }
        then(state, tx, outcome == SaveOutcome::Saved);
    });
}

pub fn import_legacy(state: &mut AppState, tx: &mut Tx, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    let Some(document) = pending_legacy(state.backend.as_ref()) else {
        then(state, tx, false);
        return;
    };
    create_chapter(state, tx, &document.title, Some(legacy_to_markdown(&document)), |state, tx, created| {
        if created {
            dismiss_legacy(state, tx);
        }
        then(state, tx, created);
    });
}

pub fn dismiss_legacy(state: &mut AppState, tx: &mut Tx) {
    keep(state, tx, LEGACY_HANDLED_KEY, iso_time(tx.unix_ms()));
}

pub fn rename_chapter(state: &mut AppState, tx: &mut Tx, key: &str, new_path: &str) {
    let (key, target) = (key.to_owned(), trim(new_path).to_owned());
    settle_editing(state, tx, move |state, tx, closed| {
        if closed && !target.is_empty() && is_one_file(state, tx, &key) {
            rename_settled(state, &key, target);
        }
    });
}

fn rename_settled(state: &mut AppState, key: &str, mut target: String) {
    let Some(chapter) = state.spec.chapter(key).cloned() else { return };
    if !target.to_ascii_lowercase().ends_with(".md") {
        target.push_str(".md");
    }
    if target == chapter.path {
        return;
    }
    state.moving.push(ChapterMove::of(&chapter, &target));
    state.call(Request::RenameFile { from: chapter.path.clone(), to: target.clone() }, move |state, tx, result| {
        let moved = ChapterMove::answered(state, &chapter.path, &target);
        renamed(state, tx, &chapter.path, moved, result);
    });
}

fn renamed(state: &mut AppState, tx: &mut Tx, from: &str, moved: Option<ChapterMove>, result: ApiResult) {
    match result {
        Ok(Reply::Renamed { file, rewritten, skipped }) => {
            let current = |path: &String| moved.as_ref().is_none_or(|m| !m.seen.contains(path));
            let removed = Some(from.to_owned()).filter(current);
            let changes = std::iter::once(file.clone()).chain(rewritten).filter(|f| current(&f.path)).collect();
            let pending = state.moving.len();
            state.moving.extend(moved.map(|moved| ChapterMove { to: file.path.clone(), ..moved }));
            apply_files(state, tx, changes, removed.as_slice());
            state.moving.truncate(pending);
            if !skipped.is_empty() {
                let names = skipped.join(", ");
                let text = format!("Links to the old name were left in {names}, which changed on disk meanwhile. Update them by hand.");
                notify(state, tx, NoticeKind::Error, text);
            }
            load_runs_and_agents(state, tx);
        }
        Ok(_) => notify(state, tx, NoticeKind::Error, NOT_RENAMED),
        Err(error) => notify(state, tx, NoticeKind::Error, reason_of(&error, NOT_RENAMED)),
    }
}

const NOT_RENAMED: &str = "The chapter could not be renamed";
const NOT_DELETED: &str = "The chapter could not be deleted";

pub fn unless_changed(state: &AppState, key: &str, then: impl Fn(&mut AppState, &mut Tx) + 'static) -> impl Fn(&mut AppState, &mut Tx) + 'static {
    let shown = state.spec.chapter(key).cloned();
    move |state, tx| match &shown {
        Some(shown) if state.spec.chapter(&shown.key).is_none_or(|now| now.hash != shown.hash) => {
            let text =
                format!("{} changed while the question was open, so nothing was removed. Look at it again, and ask again if you still mean it.", shown.path);
            notify(state, tx, NoticeKind::Info, text);
        }
        _ => then(state, tx),
    }
}

pub fn delete_chapter(state: &mut AppState, tx: &mut Tx, key: &str) {
    if !is_one_file(state, tx, key) {
        return;
    }
    let Some(chapter) = state.spec.chapter(key).cloned() else { return };
    state.moving.push(ChapterMove::of(&chapter, ""));
    state.call(Request::DeleteFile { path: chapter.path.clone(), base_hash: chapter.hash.clone() }, move |state, tx, result| {
        let seen = ChapterMove::answered(state, &chapter.path, "").is_some_and(|moving| moving.seen.contains(&chapter.path));
        match result {
            Ok(_) if seen => {}
            Ok(_) => apply_files(state, tx, Vec::new(), std::slice::from_ref(&chapter.path)),
            Err(error) => notify(state, tx, NoticeKind::Error, reason_of(&error, NOT_DELETED)),
        }
    });
}
