use sakuban_core::{MoveDirection, Placement, Reply, SectionStatus};
use sakuban_ui::store;

use crate::support::*;

const THREE: &str =
    "# One <!-- section:id=\"one\" -->\n\nFirst.\n\n## Two <!-- section:id=\"two\" -->\n\nSecond.\n\n# Three <!-- section:id=\"three\" -->\n\nThird.";
const READY: Option<SectionStatus> = Some(SectionStatus::Ready);
const DONE: Option<SectionStatus> = Some(SectionStatus::Done);

fn desk() -> Desk {
    Desk::with(&[("01-one.md", THREE)])
}

fn select(desk: &mut Desk, reference: &str) {
    desk.act(|state, tx| store::select(state, tx, Some(reference), false));
}

fn set(desk: &mut Desk, reference: &str, status: Option<SectionStatus>) {
    desk.act(|state, tx| store::set_status(state, tx, reference, status));
}

fn turn(desk: &mut Desk, take: fn(&mut sakuban_ui::AppState, &mut rune::Tx, Tell)) -> bool {
    let answer = std::rc::Rc::new(std::cell::Cell::new(None));
    let told = answer.clone();
    desk.act(|state, tx| take(state, tx, Box::new(move |_, _, done| told.set(Some(done)))));
    answer.get().expect("the turn was not finished")
}

type Tell = Box<dyn FnOnce(&mut sakuban_ui::AppState, &mut rune::Tx, bool)>;

fn undo(desk: &mut Desk) -> bool {
    turn(desk, |state, tx, then| store::undo(state, tx, then))
}

fn redo(desk: &mut Desk) -> bool {
    turn(desk, |state, tx, then| store::redo(state, tx, then))
}

#[test]
fn undo_restores_the_exact_text_and_the_section_that_was_selected_before() {
    let edits: [fn(&mut Desk); 5] = [
        |desk| desk.act(|state, tx| store::shift_level(state, tx, "01-one#two", -1)),
        |desk| desk.act(|state, tx| store::remove_section(state, tx, "01-one#two")),
        |desk| desk.act(|state, tx| store::reorder_section(state, tx, "01-one#three", MoveDirection::Up)),
        |desk| desk.act(|state, tx| store::set_status(state, tx, "01-one#one", READY)),
        |desk| desk.act(|state, tx| store::drop_section(state, tx, "01-one#three", "01-one#one", Placement::Child, |_, _, moved| assert!(moved))),
    ];
    for edit in edits {
        let mut desk = desk();
        select(&mut desk, "01-one#two");
        edit(&mut desk);
        let edited = desk.content("01-one");
        assert_ne!(edited, THREE);
        select(&mut desk, "01-one#three");
        let scrolled = desk.state.scroll_nonce;
        assert!(undo(&mut desk));
        assert_eq!((desk.content("01-one").as_str(), desk.fake.on_disk("01-one.md").as_deref()), (THREE, Some(THREE)));
        assert_eq!((desk.state.selected.as_deref(), desk.state.scroll_nonce), (Some("01-one#two"), scrolled + 1));
        assert!(redo(&mut desk));
        assert_eq!((desk.content("01-one"), desk.state.selected.as_deref()), (edited, Some("01-one#three")));
    }
}

#[test]
fn undo_takes_back_the_newest_first_and_says_nothing_when_there_is_nothing() {
    let mut desk = desk();
    set(&mut desk, "01-one#one", READY);
    set(&mut desk, "01-one#two", DONE);
    assert!(undo(&mut desk));
    assert_eq!((desk.section("01-one#one").status, desk.section("01-one#two").status), (READY, None));
    assert!(undo(&mut desk));
    assert_eq!(desk.content("01-one"), THREE);
    assert!(!undo(&mut desk));
    assert!(desk.said().is_empty());
}

#[test]
fn a_new_edit_after_an_undo_leaves_nothing_to_redo() {
    let mut desk = desk();
    set(&mut desk, "01-one#one", READY);
    undo(&mut desk);
    assert_eq!(desk.history(), (0, 1));
    set(&mut desk, "01-one#three", DONE);
    assert!(!redo(&mut desk));
    assert_eq!((desk.history(), desk.section("01-one#three").status), ((1, 0), DONE));
}

#[test]
fn an_undo_waits_for_the_edit_being_written_and_goes_before_one_asked_after_it() {
    let mut desk = desk();
    desk.fake.hold_writes();
    set(&mut desk, "01-one#one", READY);
    desk.act(|state, tx| store::undo(state, tx, |_, _, undone| assert!(undone)));
    set(&mut desk, "01-one#one", DONE);
    assert_eq!(desk.fake.writes().len(), 1);
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!((desk.section("01-one#one").status, desk.history(), desk.said().len()), (DONE, (1, 0), 0));
    assert!(undo(&mut desk));
    assert_eq!(desk.content("01-one"), THREE);
}

#[test]
fn undo_takes_back_the_edit_asked_last_even_when_an_earlier_one_was_written_later() {
    let mut desk = Desk::with(&[("01-one.md", THREE), ("02-two.md", THREE)]);
    desk.fake.hold_writes();
    set(&mut desk, "01-one#one", READY);
    set(&mut desk, "02-two#one", DONE);
    desk.fake.release(1);
    desk.settle();
    desk.fake.stop_holding();
    desk.settle();
    assert!(undo(&mut desk));
    assert_eq!((desk.section("01-one#one").status, desk.section("02-two#one").status), (READY, None));
}

#[test]
fn a_turn_that_could_not_be_written_can_be_tried_again() {
    let mut desk = desk();
    select(&mut desk, "01-one#one");
    set(&mut desk, "01-one#one", READY);
    desk.fake.fail_next_write("The server could not be reached");
    assert!(!undo(&mut desk));
    assert_eq!((desk.section("01-one#one").status, desk.history(), desk.said()), (READY, (1, 0), vec!["The server could not be reached"]));
    assert!(undo(&mut desk));
    desk.fake.fail_next_write("The server could not be reached");
    assert!(!redo(&mut desk));
    assert_eq!((desk.content("01-one").as_str(), desk.history()), (THREE, (0, 1)));
    assert!(redo(&mut desk));
    assert_eq!(desk.section("01-one#one").status, READY);
}

#[test]
fn a_turn_whose_chapter_changed_or_went_is_dropped_and_writes_nothing() {
    const UNDO: &str = "That chapter has changed since, so the edit was not undone. Nothing was overwritten.";
    const REDO: &str = "That chapter has changed since, so the edit was not redone. Nothing was overwritten.";
    for seen in [true, false] {
        let mut desk = desk();
        set(&mut desk, "01-one#one", READY);
        let theirs = format!("{THREE}\n\nAdded elsewhere.");
        if seen {
            desk.fake.change("01-one.md", &theirs)
        } else {
            desk.fake.change_unseen("01-one.md", &theirs)
        }
        desk.settle();
        assert!(!undo(&mut desk));
        assert_eq!((desk.said(), desk.history()), (vec![UNDO], (0, 0)));
        assert_eq!((desk.content("01-one"), desk.fake.on_disk("01-one.md")), (theirs.clone(), Some(theirs)));
    }
    let mut desk = desk();
    set(&mut desk, "01-one#one", READY);
    undo(&mut desk);
    desk.fake.remove("01-one.md");
    desk.settle();
    assert!(!redo(&mut desk));
    assert_eq!((desk.said(), desk.history(), desk.fake.on_disk("01-one.md")), (vec![REDO], (0, 0), None));
}

#[test]
fn undo_goes_through_every_chapter_in_the_order_they_were_edited() {
    let names = ["01-a", "02-b", "03-c", "04-d"];
    let files: Vec<(String, &str)> = names.iter().map(|name| (format!("{name}.md"), THREE)).collect();
    let files: Vec<(&str, &str)> = files.iter().map(|(path, content)| (path.as_str(), *content)).collect();
    let mut desk = Desk::with(&files);
    for name in names {
        set(&mut desk, &format!("{name}#one"), READY);
    }
    for left in (0..names.len()).rev() {
        assert!(undo(&mut desk));
        let ready = names.iter().filter(|name| desk.section(&format!("{name}#one")).status == READY);
        assert_eq!(ready.copied().collect::<Vec<_>>(), names[..left]);
    }
    assert_eq!(desk.history(), (0, 4));
}

#[test]
fn undo_never_writes_over_what_another_program_wrote_right_after_the_save() {
    let theirs = "# Engine\n\nWritten by another program.";
    for told_first in [false, true] {
        let mut desk = Desk::with(&[("01-engine.md", "# Engine\n\nIntro.")]);
        desk.fake.hold_writes();
        desk.act(|state, tx| store::set_status(state, tx, "01-engine#engine", Some(SectionStatus::Ready)));
        desk.fake.change_unseen("01-engine.md", theirs);
        if told_first {
            desk.fake.change("01-engine.md", theirs);
            desk.settle();
        }
        desk.fake.release_with(0, Ok(Reply::File(file("01-engine.md", theirs))));
        desk.fake.stop_holding();
        desk.settle();
        assert_eq!(desk.content("01-engine"), theirs);
        assert!(!undo(&mut desk));
        assert_eq!(desk.fake.on_disk("01-engine.md").as_deref(), Some(theirs));
        assert_eq!(desk.said(), ["That chapter has changed since, so the edit was not undone. Nothing was overwritten."]);
    }
}
