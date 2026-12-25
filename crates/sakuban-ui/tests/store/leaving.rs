use std::path::PathBuf;

use rune::Tx;
use sakuban_core::{ApiError, SectionStatus};
use sakuban_ui::store::{self, EditEvent};
use sakuban_ui::{AppState, HostRequest, Inbound};

use crate::support::*;

const DOC: &str = "# One <!-- section:id=\"one\" -->\n\nFirst.";

fn typing() -> Desk {
    let mut desk = Desk::with(&[("01-doc.md", DOC)]);
    desk.act(|state, tx| store::start_editing(state, tx, "01-doc#one"));
    desk.act(|state, tx| store::edit(state, tx, EditEvent::Body("Typed just now.".into())));
    desk
}

fn ask(desk: &mut Desk, request: HostRequest) {
    desk.act(|state, tx| store::open_another(state, tx, request));
}

#[test]
fn what_was_typed_is_saved_in_its_own_folder_before_another_one_is_opened() {
    for request in [HostRequest::ChooseFolder, HostRequest::OpenRecent("/other".into()), HostRequest::OpenFolder(PathBuf::from("/other"))] {
        let mut desk = typing();
        let here = desk.fake.opening();
        desk.fake.hold_writes();
        ask(&mut desk, request.clone());
        assert!(desk.fake.hosted().is_empty(), "another folder was asked for before the text was saved");
        desk.fake.stop_holding();
        desk.settle();
        assert_eq!(desk.fake.hosted(), [request]);
        assert!(desk.fake.on_disk("01-doc.md").unwrap().contains("Typed just now."));
        assert!(desk.fake.openings().iter().all(|opening| *opening == here));
        desk.open_folder("/other");
        assert!(desk.said().is_empty() && desk.fake.opening() != here);
    }
}

#[test]
fn a_folder_the_author_chose_waits_for_what_was_typed_while_choosing() {
    let mut desk = typing();
    desk.fake.hold_writes();
    desk.fake.inbox.push(Inbound::Chosen("/other".into()));
    desk.settle();
    assert!(desk.fake.hosted().is_empty() && desk.fake.held().len() == 1);
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.fake.hosted(), [HostRequest::OpenFolder("/other".into())]);
}

#[test]
fn every_change_that_is_still_being_written_goes_first() {
    let mut desk = Desk::with(&[("01-doc.md", DOC), ("02-more.md", DOC)]);
    desk.fake.hold(|_| true);
    desk.act(|state, tx| store::set_status(state, tx, "01-doc#one", Some(SectionStatus::Ready)));
    desk.act(|state, tx| store::set_status(state, tx, "01-doc#one", Some(SectionStatus::Done)));
    desk.act(|state, tx| store::create_chapter(state, tx, "New", None, |_, _, _| {}));
    desk.act(|state, tx| store::delete_chapter(state, tx, "02-more"));
    ask(&mut desk, HostRequest::ChooseFolder);
    while !desk.fake.held().is_empty() {
        assert!(desk.fake.hosted().is_empty());
        desk.fake.release(0);
        desk.settle();
    }
    assert_eq!(desk.fake.hosted(), [HostRequest::ChooseFolder]);
    assert!(desk.fake.on_disk("01-doc.md").unwrap().contains("status=\"done\""));
    assert!(desk.fake.on_disk("02-more.md").is_none() && desk.fake.on_disk("03-new.md").is_some());
}

#[test]
fn a_chapter_being_created_renamed_or_deleted_is_waited_for_too() {
    let changes: [fn(&mut AppState, &mut Tx); 3] = [
        |state, tx| store::create_chapter(state, tx, "New", None, |_, _, _| {}),
        |state, tx| store::rename_chapter(state, tx, "01-doc", "05-doc.md"),
        |state, tx| store::delete_chapter(state, tx, "01-doc"),
    ];
    for change in changes {
        let mut desk = Desk::with(&[("01-doc.md", DOC)]);
        desk.fake.hold(|_| true);
        desk.act(change);
        ask(&mut desk, HostRequest::ChooseFolder);
        assert!(desk.fake.hosted().is_empty() && desk.fake.held().len() == 1);
        desk.fake.stop_holding();
        desk.settle();
        assert_eq!(desk.fake.hosted(), [HostRequest::ChooseFolder]);
    }
}

#[test]
fn text_typed_while_the_last_change_is_written_is_saved_too() {
    let mut desk = Desk::with(&[("01-doc.md", DOC)]);
    desk.fake.hold_writes();
    desk.act(|state, tx| store::set_status(state, tx, "01-doc#one", Some(SectionStatus::Ready)));
    ask(&mut desk, HostRequest::ChooseFolder);
    desk.act(|state, tx| store::start_editing(state, tx, "01-doc#one"));
    desk.act(|state, tx| store::edit(state, tx, EditEvent::Body("Typed at the last moment.".into())));
    desk.fake.release(0);
    desk.settle();
    assert!(desk.fake.hosted().is_empty());
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.fake.hosted(), [HostRequest::ChooseFolder]);
    assert!(desk.fake.on_disk("01-doc.md").unwrap().contains("Typed at the last moment."));
}

#[test]
fn no_other_folder_is_opened_while_the_text_cannot_be_saved() {
    let mut desk = typing();
    desk.fake.fail_next_write("The disk is full");
    ask(&mut desk, HostRequest::ChooseFolder);
    assert!(desk.fake.hosted().is_empty());
    assert_eq!(desk.said(), ["The text being edited could not be saved, so no other folder was opened. The editor says why."]);
    let session = desk.state.editing.as_ref().unwrap();
    assert_eq!((session.refusal(), session.draft().body.as_str()), (Some("The disk is full"), "Typed just now."));
}

#[test]
fn a_folder_that_opens_all_the_same_never_gets_the_text_and_the_author_is_told() {
    let mut desk = typing();
    desk.fake.hold_writes();
    desk.act(|state, tx| store::edit(state, tx, EditEvent::Save));
    let before = desk.fake.sent().len();
    desk.fake.remove_unseen("01-doc.md");
    desk.fake.change_unseen("01-doc.md", "# Other");
    desk.open_folder("/other");
    desk.fake.release_with(0, Err(ApiError::Refused("Another folder is open.".into())));
    desk.settle();
    assert_eq!(desk.said(), ["Another folder opened before the last change to ws was saved. Look at it there again."]);
    assert_eq!((desk.content("01-doc").as_str(), desk.state.editing.is_none()), ("# Other", true));
    assert!(desk.fake.openings()[before..].iter().all(|opening| *opening == desk.fake.opening()));
    assert_eq!(desk.fake.writes().len(), 1);
}
