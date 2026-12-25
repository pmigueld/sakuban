use rune::Tx;
use sakuban_core::{Reply, Request, chapter_key_of, new_chapter_content, slugify, text::trim};

use super::edit_session::{Editing, SaveOutcome};
use super::editing::settle_editing;
use super::files::{Renames, apply_files, apply_files_renamed};
use super::format::iso_time;
use super::legacy::{LEGACY_HANDLED_KEY, legacy_to_markdown, pending_legacy};
use super::notices::notify;
use super::preferences::keep;
use super::section_draft::title_text;
use super::selection::{select, select_now};
use super::sync::{load_runs_and_agents, reason_of};
use crate::state::{AppState, NoticeKind, Then};

pub fn suggest_chapter_path(state: &AppState, title: &str) -> String {
    let chapters = &state.spec.chapters;
    let digits = |key: &str| key.chars().take_while(char::is_ascii_digit).collect::<String>();
    let numbers: Vec<String> = chapters.iter().filter(|chapter| !chapter.key.contains('/')).map(|chapter| digits(&chapter.key)).collect();
    let numbers: Vec<&String> = numbers.iter().filter(|number| !number.is_empty()).collect();
    let slug = slugify(title);
    if numbers.is_empty() && !chapters.is_empty() {
        return format!("{slug}.md");
    }
    let width = numbers.iter().map(|number| number.len()).max().unwrap_or(2);
    let next = numbers.iter().map(|number| number.parse::<u64>().unwrap_or(u64::MAX - 1)).max().map_or(0, |last| last + 1);
    format!("{next:0width$}-{slug}.md")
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
    let request = Request::WriteFile { path: path.clone(), content, base_hash: None };
    state.ask(request, move |state, tx, result| {
        let outcome = match result {
            Ok(Reply::File(file)) => {
                apply_files(state, tx, vec![file], &[]);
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
    settle_editing(state, tx, move |state, _, closed| {
        if closed && !target.is_empty() {
            rename_settled(state, key, target);
        }
    });
}

fn rename_settled(state: &mut AppState, key: String, mut target: String) {
    let Some(chapter) = state.spec.chapter(&key).cloned() else { return };
    if !target.to_ascii_lowercase().ends_with(".md") {
        target.push_str(".md");
    }
    if target == chapter.path {
        return;
    }
    state.ask(Request::RenameFile { from: chapter.path.clone(), to: target }, move |state, tx, result| match result {
        Ok(Reply::Renamed { file, rewritten, skipped }) => {
            let now = chapter_key_of(&file.path);
            let sections = state.spec.chapter(&key).map(|chapter| chapter.sections.as_slice()).unwrap_or_default();
            let renames: Renames = sections.iter().map(|section| (section.reference.clone(), format!("{now}#{}", section.id))).collect();
            let changed = std::iter::once(file).chain(rewritten).collect();
            apply_files_renamed(state, tx, changed, std::slice::from_ref(&chapter.path), renames);
            if !skipped.is_empty() {
                let names = skipped.join(", ");
                let text = format!("Links to the old name were left in {names}, which changed on disk meanwhile. Update them by hand.");
                notify(state, tx, NoticeKind::Error, text);
            }
            load_runs_and_agents(state, tx);
        }
        Ok(_) => notify(state, tx, NoticeKind::Error, NOT_RENAMED),
        Err(error) => notify(state, tx, NoticeKind::Error, reason_of(&error, NOT_RENAMED)),
    });
}

const NOT_RENAMED: &str = "The chapter could not be renamed";
const NOT_DELETED: &str = "The chapter could not be deleted";

pub fn ask_about_chapter(
    state: &mut AppState,
    tx: &mut Tx,
    key: &str,
    ask: impl FnOnce(&mut AppState, &mut Tx, Then<bool>),
    then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    let key = key.to_owned();
    let shown = state.spec.chapter(&key).cloned();
    let answer = move |state: &mut AppState, tx: &mut Tx, agreed: bool| {
        let same = shown.as_ref().is_none_or(|shown| state.spec.chapter(&key).is_some_and(|now| now.hash == shown.hash));
        if let (true, false, Some(shown)) = (agreed, same, &shown) {
            let text =
                format!("{} changed while the question was open, so nothing was removed. Look at it again, and ask again if you still mean it.", shown.path);
            notify(state, tx, NoticeKind::Info, text);
        }
        then(state, tx, agreed && same);
    };
    ask(state, tx, Box::new(answer));
}

pub fn delete_chapter(state: &mut AppState, _tx: &mut Tx, key: &str) {
    let Some(chapter) = state.spec.chapter(key).cloned() else { return };
    state.ask(Request::DeleteFile { path: chapter.path.clone(), base_hash: chapter.hash.clone() }, move |state, tx, result| match result {
        Ok(_) => apply_files(state, tx, Vec::new(), std::slice::from_ref(&chapter.path)),
        Err(error) => notify(state, tx, NoticeKind::Error, reason_of(&error, NOT_DELETED)),
    });
}
