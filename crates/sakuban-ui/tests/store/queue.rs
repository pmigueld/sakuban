use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use sakuban_core::*;
use sakuban_ui::store::{self, SaveOutcome};

use crate::support::*;

const ONE: &str = "# One <!-- section:id=\"one\" -->\n\nFirst.\n\n## Two <!-- section:id=\"two\" -->\n\nSecond.";
const OTHER: &str = "# Other <!-- section:id=\"other\" -->\n\nElsewhere.";
const REFS: [&str; 3] = ["01-one#one", "01-one#two", "02-other#other"];
const STATUSES: [Option<SectionStatus>; 3] = [Some(SectionStatus::Ready), Some(SectionStatus::Done), None];

fn desk() -> Desk {
    Desk::with(&[("01-one.md", ONE), ("02-other.md", OTHER)])
}

fn set(desk: &mut Desk, reference: &str, status: Option<SectionStatus>) {
    desk.act(|state, tx| store::set_status(state, tx, reference, status));
}

fn save(desk: &mut Desk, reference: &str, base: &str, source: &str) -> Rc<RefCell<Option<SaveOutcome>>> {
    let answer = Rc::new(RefCell::new(None));
    let told = answer.clone();
    desk.act(|state, tx| store::save_section_source(state, tx, reference, base, source, move |_, _, outcome| *told.borrow_mut() = Some(outcome)));
    answer
}

fn release(desk: &mut Desk, at: usize) {
    desk.fake.release(at);
    desk.settle();
}

#[test]
fn edits_to_a_chapter_take_turns_so_the_second_starts_from_the_text_the_first_left() {
    let mut desk = desk();
    desk.fake.hold_writes();
    set(&mut desk, "01-one#one", STATUSES[0]);
    set(&mut desk, "01-one#two", STATUSES[1]);
    let first = desk.fake.writes();
    assert_eq!((first.len(), first[0].2.as_ref()), (1, Some(&hash_text(ONE))));
    release(&mut desk, 0);
    let both = desk.fake.writes();
    assert_eq!((both.len(), both[1].2.as_ref()), (2, Some(&hash_text(&first[0].1))));
    release(&mut desk, 0);
    assert_eq!((desk.section("01-one#one").status, desk.section("01-one#two").status), (STATUSES[0], STATUSES[1]));
    assert_eq!(desk.fake.on_disk("01-one.md"), Some(desk.content("01-one")));
    assert!(desk.said().is_empty());
}

#[test]
fn an_edit_does_not_hold_up_one_to_another_chapter() {
    let mut desk = desk();
    desk.fake.hold_writes();
    set(&mut desk, "01-one#one", STATUSES[0]);
    set(&mut desk, "02-other#other", STATUSES[1]);
    assert_eq!(desk.fake.writes().iter().map(|write| write.0.as_str()).collect::<Vec<_>>(), ["01-one.md", "02-other.md"]);
}

#[test]
fn an_edit_that_changes_nothing_is_not_written() {
    let mut desk = desk();
    set(&mut desk, "01-one#one", None);
    assert_eq!((desk.fake.writes().len(), desk.history()), (0, (0, 0)));
}

#[test]
fn a_save_is_checked_against_the_text_it_is_written_into_not_the_one_it_was_asked_on() {
    let mut desk = Desk::with(&[("01-one.md", &format!("{ONE}\n"))]);
    let chapter = desk.state.spec.chapter("01-one").unwrap().clone();
    let base = section_source(&chapter, &chapter.sections[1]);
    desk.fake.hold_writes();
    set(&mut desk, "01-one#one", STATUSES[0]);
    desk.act(|state, tx| store::add_section(state, tx, "01-one#two", false));
    let answer = save(&mut desk, "01-one#two", &base, &format!("{base}\n```\nunclosed\n"));
    desk.fake.stop_holding();
    desk.settle();
    let Some(SaveOutcome::Refused(Some(reason))) = answer.take() else { panic!("the save went through") };
    assert!(reason.contains("would swallow the sections after it (New section)"), "{reason}");
    assert_eq!(desk.fake.writes().len(), 2);
    let titles: Vec<&str> = desk.state.spec.sections().map(|section| section.title.as_str()).collect();
    assert_eq!((titles, desk.said().len()), (vec!["One", "Two", "New section"], 0));
}

#[test]
fn a_placeholder_that_gets_its_name_keeps_what_was_selected_on_it() {
    let mut desk = Desk::with(&[("01-one.md", "# New section\n\n# New section")]);
    desk.act(|state, tx| store::select(state, tx, Some("01-one#new-section"), false));
    desk.act(|state, _| state.viewed = Some("01-one#new-section".into()));
    let answer = save(&mut desk, "01-one#new-section", "# New section", "# Saving a link");
    assert_eq!(answer.take(), Some(SaveOutcome::Saved));
    let renamed = Some("01-one#saving-a-link");
    assert_eq!((desk.state.selected.as_deref(), desk.state.viewed.as_deref()), (renamed, renamed));
    assert_eq!(desk.fake.shown_addresses().last().unwrap().as_deref(), renamed);
    assert!(!desk.fake.shown_addresses()[1..].contains(&None), "the selection was lost on the way");
    assert_eq!(desk.state.spec.sections().map(|section| section.title.as_str()).collect::<Vec<_>>(), ["Saving a link", "New section"]);
}

#[test]
fn a_placeholder_whose_name_could_not_be_written_stays_selected_as_it_was() {
    let mut desk = Desk::with(&[("01-one.md", "# New section")]);
    desk.act(|state, tx| store::select(state, tx, Some("01-one#new-section"), false));
    desk.fake.fail_next_write("Permission denied");
    let answer = save(&mut desk, "01-one#new-section", "# New section", "# Saving a link");
    assert_eq!(answer.take(), Some(SaveOutcome::Refused(Some("Permission denied".into()))));
    assert_eq!((desk.state.selected.as_deref(), desk.said().len()), (Some("01-one#new-section"), 0));
}

#[test]
fn a_section_source_must_start_with_a_heading() {
    let mut desk = desk();
    let base = "## Two <!-- section:id=\"two\" -->\n\nSecond.";
    for (source, reason) in
        [("  \n\n", "A section needs its heading. To remove the section, use Delete."), ("Second.", "A section needs a heading on its first line.")]
    {
        assert_eq!(save(&mut desk, "01-one#two", base, source).take(), Some(SaveOutcome::Refused(Some(reason.into()))));
    }
    assert!(desk.fake.writes().is_empty());
}

#[test]
fn a_change_is_shown_at_once_and_taken_back_when_it_cannot_be_written() {
    let mut desk = desk();
    desk.fake.hold_writes();
    set(&mut desk, "01-one#one", STATUSES[0]);
    assert_eq!(desk.section("01-one#one").status, STATUSES[0]);
    desk.fake.release_with(0, Err(ApiError::Failed("The disk is full".into())));
    desk.settle();
    assert_eq!((desk.content("01-one").as_str(), desk.said(), desk.history()), (ONE, vec!["The disk is full"], (0, 0)));
}

#[test]
fn a_change_made_on_disk_meanwhile_is_kept_and_the_edit_is_made_on_top_of_it() {
    let mut desk = desk();
    desk.fake.change_unseen("01-one.md", &ONE.replace("Second.", "Second, from elsewhere."));
    set(&mut desk, "01-one#one", STATUSES[0]);
    let text = desk.content("01-one");
    assert!(text.contains("Second, from elsewhere.") && text.contains("status=\"ready\""), "{text}");
    assert_eq!((desk.fake.on_disk("01-one.md"), desk.said().len()), (Some(text), 0));
    desk.act(|state, tx| store::undo(state, tx, |_, _, undone| assert!(undone)));
    assert_eq!(desk.content("01-one"), ONE.replace("Second.", "Second, from elsewhere."));
}

#[test]
fn an_edit_gives_up_when_the_chapter_keeps_changing_and_overwrites_nothing() {
    let mut desk = desk();
    let theirs = |round: usize| ONE.replace("Second.", &format!("Version {round}."));
    for round in 1..=3 {
        desk.fake.plan(|request| matches!(request, Request::WriteFile { .. }), Err(ApiError::Conflict { file: Some(file("01-one.md", &theirs(round))) }));
    }
    set(&mut desk, "01-one#one", STATUSES[0]);
    assert_eq!(desk.fake.writes().len(), 3);
    assert_eq!(desk.content("01-one"), theirs(3));
    assert_eq!(desk.said(), ["The chapter kept changing on disk while saving. Nothing was overwritten; try again in a moment."]);
    set(&mut desk, "02-other#other", STATUSES[0]);
    assert_eq!(desk.section("02-other#other").status, STATUSES[0]);
}

#[test]
fn an_edit_to_a_chapter_that_went_goes_with_it() {
    let mut desk = desk();
    desk.fake.remove_unseen("01-one.md");
    set(&mut desk, "01-one#one", STATUSES[0]);
    assert!(desk.state.spec.chapter("01-one").is_none());
    assert_eq!((desk.fake.on_disk("01-one.md"), desk.history()), (None, (0, 0)));
}

#[test]
fn an_answer_does_not_put_an_older_text_over_what_an_event_brought() {
    for fails in [false, true] {
        let mut desk = desk();
        desk.fake.hold_writes();
        set(&mut desk, "01-one#one", STATUSES[0]);
        let newest = ONE.replace("Second.", "Written by another program.");
        if fails {
            desk.fake.release_with(0, Err(ApiError::Failed("The disk is full".into())));
            let reply = desk.fake.inbox.drain();
            desk.fake.change("01-one.md", &newest);
            desk.settle();
            reply.into_iter().for_each(|reply| desk.fake.inbox.push(reply));
        } else {
            desk.fake.release(0);
            let reply = desk.fake.inbox.drain();
            desk.fake.change("01-one.md", &newest);
            desk.settle();
            reply.into_iter().for_each(|reply| desk.fake.inbox.push(reply));
        }
        desk.settle();
        assert_eq!(desk.content("01-one"), newest);
    }
}

#[derive(Clone, Copy, Debug)]
enum Ask {
    Edit(&'static str, Option<SectionStatus>),
    Undo,
    Redo,
}

type Step = (&'static str, Option<SectionStatus>, Option<SectionStatus>);

#[derive(Default)]
struct Ghost {
    now: BTreeMap<&'static str, Option<SectionStatus>>,
    undo: Vec<Step>,
    redo: Vec<Step>,
    turns: Vec<bool>,
}

impl Ghost {
    fn ask(&mut self, ask: Ask) {
        match ask {
            Ask::Edit(reference, status) => {
                let before = self.now.get(reference).copied().flatten();
                if before != status {
                    self.now.insert(reference, status);
                    self.undo.push((reference, before, status));
                    self.redo.clear();
                }
            }
            Ask::Undo => {
                let step = self.undo.pop();
                self.turns.push(step.is_some());
                if let Some(step) = step {
                    self.now.insert(step.0, step.1);
                    self.redo.push(step);
                }
            }
            Ask::Redo => {
                let step = self.redo.pop();
                self.turns.push(step.is_some());
                if let Some(step) = step {
                    self.now.insert(step.0, step.2);
                    self.undo.push(step);
                }
            }
        }
    }
}

fn one_write_each(desk: &Desk) {
    let held: Vec<String> =
        desk.fake.held().iter().map(|request| if let Request::WriteFile { path, .. } = request { path.clone() } else { String::new() }).collect();
    assert!(held.len() <= 2 && (held.len() < 2 || held[0] != held[1]), "two writes to one chapter at once");
}

#[test]
fn edits_undo_and_redo_compose_in_the_order_they_were_asked_whatever_order_the_writes_finish_in() {
    Chance::each(400, |chance| {
        let mut desk = desk();
        desk.fake.hold_writes();
        let answers = Rc::new(RefCell::new(BTreeMap::new()));
        let (mut ghost, mut asks) = (Ghost::default(), Vec::new());
        for turn in 0..chance.between(1, 9) {
            let ask = match chance.below(5) {
                0 => Ask::Redo,
                1 | 2 => Ask::Undo,
                _ => Ask::Edit(chance.pick(&REFS), *chance.pick(&STATUSES)),
            };
            asks.push(ask);
            ghost.ask(ask);
            let told = answers.clone();
            let tell = move |_: &mut _, _: &mut _, done: bool| {
                told.borrow_mut().insert(turn, done);
            };
            match ask {
                Ask::Edit(reference, status) => set(&mut desk, reference, status),
                Ask::Undo => desk.act(|state, tx| store::undo(state, tx, tell)),
                Ask::Redo => desk.act(|state, tx| store::redo(state, tx, tell)),
            }
            one_write_each(&desk);
            while chance.yes() && !desk.fake.held().is_empty() {
                let at = chance.below(desk.fake.held().len());
                release(&mut desk, at);
                one_write_each(&desk);
            }
        }
        while !desk.fake.held().is_empty() {
            let at = chance.below(desk.fake.held().len());
            release(&mut desk, at);
            one_write_each(&desk);
        }
        assert_eq!(answers.borrow().values().copied().collect::<Vec<_>>(), ghost.turns, "{asks:?}");
        for reference in REFS {
            assert_eq!(desk.section(reference).status, ghost.now.get(reference).copied().flatten(), "{reference} after {asks:?}");
        }
        assert_eq!(desk.history(), (ghost.undo.len(), ghost.redo.len()), "{asks:?}");
        assert!(desk.said().is_empty() && !desk.state.waits_for_a_reply());
        let mut expected = BTreeMap::from([("01-one.md".to_owned(), hash_text(ONE)), ("02-other.md".to_owned(), hash_text(OTHER))]);
        for (path, content, base) in desk.fake.writes() {
            assert_eq!(expected.insert(path, hash_text(&content)), base, "a write did not start from the text before it");
        }
    });
}

#[test]
fn no_change_is_lost_when_another_program_writes_the_same_chapter_at_the_same_time() {
    Chance::each(400, |chance| {
        let mut desk = desk();
        desk.fake.hold_writes();
        let (mut statuses, mut lines) = (BTreeMap::new(), 0);
        for _ in 0..chance.between(2, 8) {
            match chance.below(4) {
                0 | 1 => {
                    let (reference, status) = (*chance.pick(&REFS[..2]), *chance.pick(&STATUSES));
                    statuses.insert(reference, status);
                    set(&mut desk, reference, status);
                }
                2 if lines < 2 => {
                    lines += 1;
                    let now = desk.fake.on_disk("01-one.md").unwrap();
                    let theirs = format!("{now}\n\nLine {lines} from another program.");
                    if chance.yes() {
                        desk.fake.change("01-one.md", &theirs)
                    } else {
                        desk.fake.change_unseen("01-one.md", &theirs)
                    }
                    if chance.yes() {
                        desk.settle();
                    }
                }
                _ if !desk.fake.held().is_empty() => release(&mut desk, 0),
                _ => {}
            }
        }
        desk.fake.stop_holding();
        desk.settle();
        desk.act(store::load_workspace);
        let text = desk.content("01-one");
        assert_eq!(desk.fake.on_disk("01-one.md").as_ref(), Some(&text));
        assert!((1..=lines).all(|line| text.contains(&format!("Line {line} from another program."))), "{text}");
        for (reference, status) in statuses {
            assert_eq!(desk.section(reference).status, status);
        }
        assert!(desk.said().is_empty(), "{:?}", desk.said());
    });
}
