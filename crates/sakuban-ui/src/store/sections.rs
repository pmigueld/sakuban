use rune::Tx;
use sakuban_core::{
    Chapter, HeadingDepthError, InsertAt, Inserted, MoveDirection, NEW_SECTION_TITLE, NavDirection, Placement, Refusal, Section, SectionStatus, delete_section,
    ensure_section_marker, insert_section, keeps_its_sections, move_section, parse_chapter, relocate_section, replace_section_source, section_source,
    set_section_status, shift_section_level, split_ref, structural_damage, subtree_source,
};

use super::edit_queue::{Change, Turn};
use super::editing::{GONE, start_editing};
use super::files::{Renames, is_one_file};
use super::notices::notify;
use super::selection::select;
use super::writing::{ask_turn, edit_or_say};
use crate::state::{AppState, NoticeKind};

pub(crate) type ChapterEdit = Box<dyn FnMut(&Chapter) -> Change>;

pub(crate) fn on_section(reference: &str, mut apply: impl FnMut(&Chapter, &Section) -> Change + 'static) -> Option<(String, ChapterEdit)> {
    let (key, id) = split_ref(reference);
    let id = id?;
    let edit = move |chapter: &Chapter| match section_in(chapter, &id) {
        Some(section) => apply(chapter, section),
        None => Change::Stale,
    };
    Some((key, Box::new(edit)))
}

pub(crate) fn section_in<'a>(chapter: &'a Chapter, id: &str) -> Option<&'a Section> {
    chapter.sections.iter().find(|section| section.id == id)
}

fn edit_section(
    state: &mut AppState,
    tx: &mut Tx,
    reference: &str,
    apply: impl FnMut(&Chapter, &Section) -> Change + 'static,
    then: impl FnOnce(&mut AppState, &mut Tx, Option<Option<usize>>) + 'static,
) {
    match on_section(reference, apply) {
        Some((key, edit)) => edit_or_say(state, tx, key, edit, GONE, |state, tx, written| then(state, tx, written.map(|written| written.heading))),
        None => then(state, tx, None),
    }
}

pub fn set_status(state: &mut AppState, tx: &mut Tx, reference: &str, status: Option<SectionStatus>) {
    edit_section(state, tx, reference, move |chapter, section| Change::write(set_section_status(chapter, section, status)), |_, _, _| {});
}

pub fn ensure_marker(state: &mut AppState, tx: &mut Tx, reference: &str, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    let mark = |chapter: &Chapter, section: &Section| Change::write(ensure_section_marker(chapter, section));
    edit_section(state, tx, reference, mark, |state, tx, written| then(state, tx, written.is_some()));
}

fn inserted(result: Result<Inserted, HeadingDepthError>) -> Change {
    match result {
        Ok(Inserted { content, heading_line }) => Change::Write { content, renames: Renames::new(), heading: Some(heading_line) },
        Err(too_deep) => Change::Stop(too_deep.to_string()),
    }
}

fn edit_what_was_inserted(key: String) -> impl FnOnce(&mut AppState, &mut Tx, Option<Option<usize>>) + 'static {
    move |state, tx, written| {
        if let Some(reference) = written.flatten().and_then(|line| at_line(state, &key, line)) {
            select(state, tx, Some(&reference), true);
            start_editing(state, tx, &reference);
        }
    }
}

fn at_line(state: &AppState, key: &str, line: usize) -> Option<String> {
    state.spec.chapter(key)?.sections.iter().find(|section| section.heading_line == line).map(|section| section.reference.clone())
}

pub fn add_section(state: &mut AppState, tx: &mut Tx, reference: &str, as_child: bool) {
    let insert = move |chapter: &Chapter, section: &Section| {
        let at = if as_child { InsertAt::ChildOf(section) } else { InsertAt::After(section) };
        inserted(insert_section(chapter, at, NEW_SECTION_TITLE, 1))
    };
    edit_section(state, tx, reference, insert, edit_what_was_inserted(split_ref(reference).0));
}

pub fn add_section_above(state: &mut AppState, tx: &mut Tx, reference: &str) {
    let insert = |chapter: &Chapter, section: &Section| inserted(insert_section(chapter, InsertAt::Before(section), NEW_SECTION_TITLE, 1));
    edit_section(state, tx, reference, insert, edit_what_was_inserted(split_ref(reference).0));
}

pub fn add_first_section(state: &mut AppState, tx: &mut Tx, key: &str) {
    let insert = |chapter: &Chapter| inserted(insert_section(chapter, InsertAt::End, NEW_SECTION_TITLE, 1));
    let edit_it = edit_what_was_inserted(key.into());
    edit_or_say(state, tx, key.into(), insert, GONE, |state, tx, written| edit_it(state, tx, written.map(|written| written.heading)));
}

const CHANGED_BEFORE_REMOVAL: &str =
    "The section changed just as it was being removed, so nothing was removed. Look at it again, and remove it again if you still mean it.";

pub fn remove_section(state: &mut AppState, tx: &mut Tx, reference: &str) {
    if !is_one_file(state, tx, &split_ref(reference).0) {
        return;
    }
    let Some((chapter, section)) = here(state, reference) else { return };
    let seen = subtree_source(chapter, section);
    let parent = section.parent_id.as_ref().map(|id| format!("{}#{id}", section.chapter_key));
    let fallback = state.spec.navigate(Some(reference), NavDirection::Prev).or(parent);
    let delete = move |chapter: &Chapter, section: &Section| {
        if subtree_source(chapter, section) == seen { Change::write(delete_section(chapter, section)) } else { Change::Stop(CHANGED_BEFORE_REMOVAL.into()) }
    };
    edit_section(state, tx, reference, delete, |state, tx, written| {
        if written.is_some() {
            let shown = fallback.filter(|reference| state.spec.section(reference).is_some());
            select(state, tx, shown.as_deref(), false);
        }
    });
}

fn unless_it_swallows(chapter: &Chapter, changed: Option<String>) -> Change {
    match changed {
        Some(content) if keeps_its_sections(chapter, &content) => Change::write(content),
        Some(_) => Change::Stop(Refusal::Unsafe.text().into()),
        None => Change::Unchanged,
    }
}

pub fn reorder_section(state: &mut AppState, tx: &mut Tx, reference: &str, direction: MoveDirection) {
    if !is_one_file(state, tx, &split_ref(reference).0) {
        return;
    }
    if here(state, reference).and_then(|(chapter, section)| move_section(chapter, section, direction)).is_none() {
        return;
    }
    let reorder = move |chapter: &Chapter, section: &Section| unless_it_swallows(chapter, move_section(chapter, section, direction));
    edit_section(state, tx, reference, reorder, |state, _, written| {
        if written.is_some() {
            state.scroll_nonce += 1;
        }
    });
}

fn here<'a>(state: &'a AppState, reference: &str) -> Option<(&'a Chapter, &'a Section)> {
    let section = state.spec.section(reference)?;
    Some((state.spec.chapter(&section.chapter_key)?, section))
}

pub fn shift_level(state: &mut AppState, tx: &mut Tx, reference: &str, delta: i8) {
    if !is_one_file(state, tx, &split_ref(reference).0) {
        return;
    }
    let Some((chapter, section)) = here(state, reference) else { return };
    if shift_section_level(chapter, section, delta).is_none() {
        let limit = if delta > 0 { "A subsection is already at the deepest heading level." } else { "This is already a top-level heading." };
        notify(state, tx, NoticeKind::Info, limit);
        return;
    }
    let shift = move |chapter: &Chapter, section: &Section| unless_it_swallows(chapter, shift_section_level(chapter, section, delta));
    edit_section(state, tx, reference, shift, |_, _, _| {});
}

pub fn drop_section(
    state: &mut AppState,
    tx: &mut Tx,
    reference: &str,
    target: &str,
    placement: Placement,
    then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    let ((key, moved), (target_key, target)) = (split_ref(reference), split_ref(target));
    let (Some(moved), Some(target), true) = (moved, target, key == target_key) else {
        then(state, tx, false);
        return;
    };
    let relocate = move |chapter: &Chapter| {
        let (Some(section), Some(target)) = (section_in(chapter, &moved), section_in(chapter, &target)) else { return Change::Stale };
        match relocate_section(chapter, section, target, placement) {
            Ok(relocation) => Change::Write { content: relocation.content, renames: Renames::new(), heading: Some(relocation.heading_line) },
            Err(Refusal::SamePlace) => Change::Unchanged,
            Err(refusal) => Change::Stop(refusal.text().into()),
        }
    };
    let within = key.clone();
    edit_or_say(state, tx, key, relocate, GONE, move |state, tx, written| {
        let Some(line) = written.and_then(|written| written.heading) else {
            then(state, tx, false);
            return;
        };
        if let Some(landed) = at_line(state, &within, line) {
            select(state, tx, Some(&landed), false);
        }
        state.scroll_nonce += 1;
        then(state, tx, true);
    });
}

pub(crate) fn replace_source(reference: &str, base: &str, source: &str) -> Option<(String, ChapterEdit)> {
    let (edited, base, source) = (reference.to_owned(), base.to_owned(), source.to_owned());
    on_section(reference, move |chapter, section| {
        if section_source(chapter, section) != base {
            return Change::Stale;
        }
        let content = replace_section_source(chapter, section, &source);
        let next = parse_chapter(&chapter.path, content.as_str().into(), None);
        let swallowed = structural_damage(chapter, &next, &section.id);
        if !swallowed.is_empty() {
            return Change::Stop(swallows(&swallowed));
        }
        let renames = renames_after(chapter, &next, &edited);
        Change::Write { content, renames, heading: None }
    })
}

fn swallows(titles: &[String]) -> String {
    let more = if titles.len() > 3 { format!(" and {} more", titles.len() - 3) } else { String::new() };
    let named = titles[..titles.len().min(3)].join(", ");
    format!("This edit would swallow the sections after it ({named}{more}). Check for a code fence or comment that is not closed.")
}

fn renames_after(before: &Chapter, after: &Chapter, edited: &str) -> Renames {
    let Some(at) = before.sections.iter().position(|section| section.reference == edited) else { return Renames::new() };
    let Some(renamed) = after.sections.get(at).filter(|section| section.reference != edited) else { return Renames::new() };
    let following = before.sections[at + 1..].iter().rev().zip(after.sections.iter().rev());
    let moved = following.filter(|(was, now)| was.reference != now.reference).map(|(was, now)| (was.reference.clone(), now.reference.clone()));
    std::iter::once((edited.to_owned(), renamed.reference.clone())).chain(moved).collect()
}

pub fn undo(state: &mut AppState, tx: &mut Tx, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    ask_turn(state, tx, Turn::Undo, then);
}

pub fn redo(state: &mut AppState, tx: &mut Tx, then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    ask_turn(state, tx, Turn::Redo, then);
}
