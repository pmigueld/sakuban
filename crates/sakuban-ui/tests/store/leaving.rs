use std::path::PathBuf;

use rune::Tx;
use sakuban_core::{ApiError, SectionStatus};
use sakuban_ui::store::{self, Destination, EditEvent};
use sakuban_ui::{AppState, DraftCopy, HostReply, HostRequest, Inbound};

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

const WAITS: &str = "other is ready, but the text being edited could not be saved. Save it or discard it, and other opens. The editor says why.";

fn write(desk: &mut Desk, text: &str) {
    desk.act(|state, tx| store::start_editing(state, tx, "01-doc#one"));
    desk.act(|state, tx| store::edit(state, tx, EditEvent::Body(text.into())));
}

fn shown(desk: &Desk) -> Option<&str> {
    desk.state.host.open.as_deref()
}

#[test]
fn what_is_typed_while_another_folder_opens_is_saved_in_its_own_folder_first() {
    let mut desk = Desk::with(&[("01-doc.md", DOC)]);
    let here = desk.fake.opening();
    ask(&mut desk, HostRequest::OpenRecent("/other".into()));
    assert_eq!(desk.fake.hosted(), [HostRequest::OpenRecent("/other".into())]);
    write(&mut desk, "Typed while it opened.");
    desk.fake.hold_writes();
    desk.open_folder("/other");
    assert_eq!((shown(&desk), desk.fake.held().len()), (Some("/ws"), 1));
    assert!(desk.fake.openings().iter().all(|opening| *opening == here));
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!((shown(&desk), desk.state.editing.is_none()), (Some("/other"), true));
    assert!(desk.fake.on_disk("01-doc.md").unwrap().contains("Typed while it opened."));
    assert_eq!((desk.fake.openings().last(), desk.said().len()), (Some(&desk.fake.opening()), 0));
}

#[test]
fn a_folder_that_is_ready_waits_until_the_text_that_cannot_be_saved_is_saved_or_discarded() {
    let ends: [(EditEvent, bool); 2] = [(EditEvent::Save, true), (EditEvent::Discard, false)];
    for (end, saved) in ends {
        let mut desk = typing();
        desk.fake.fail_next_write("The disk is full");
        desk.open_folder("/other");
        assert_eq!((shown(&desk), desk.said()), (Some("/ws"), vec![WAITS]));
        let session = desk.state.editing.as_ref().unwrap();
        assert_eq!((session.refusal(), session.draft().body.as_str()), (Some("The disk is full"), "Typed just now."));
        desk.act(|state, tx| store::edit(state, tx, EditEvent::Body("Typed just now, and more.".into())));
        assert_eq!((shown(&desk), desk.fake.writes().len()), (Some("/ws"), 1));
        desk.act(|state, tx| store::edit(state, tx, end.clone()));
        if desk.state.editing.is_some() {
            desk.act(|state, tx| store::edit(state, tx, end));
        }
        assert_eq!(shown(&desk), Some("/other"));
        assert_eq!(desk.fake.on_disk("01-doc.md").unwrap().contains("Typed just now, and more."), saved);
    }
}

#[test]
fn text_typed_while_the_last_change_is_written_goes_before_the_folder_that_is_ready() {
    let mut desk = Desk::with(&[("01-doc.md", DOC)]);
    desk.fake.hold_writes();
    desk.act(|state, tx| store::set_status(state, tx, "01-doc#one", Some(SectionStatus::Ready)));
    desk.open_folder("/other");
    assert_eq!(shown(&desk), Some("/ws"));
    write(&mut desk, "Typed at the last moment.");
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(shown(&desk), Some("/other"));
    let on_disk = desk.fake.on_disk("01-doc.md").unwrap();
    assert!(on_disk.contains("Typed at the last moment.") && on_disk.contains("status=\"ready\""));
}

#[test]
fn another_folder_asked_for_meanwhile_is_not_forgotten() {
    let mut desk = typing();
    desk.fake.hold_writes();
    desk.open_folder("/other");
    ask(&mut desk, HostRequest::OpenRecent("/third".into()));
    assert_eq!((shown(&desk), desk.fake.hosted().len()), (Some("/ws"), 0));
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!((shown(&desk), desk.fake.hosted()), (Some("/other"), vec![HostRequest::OpenRecent("/third".into())]));
}

#[test]
fn a_folder_that_is_ready_is_let_go_when_the_host_stays_where_the_author_is() {
    let mut desk = typing();
    let here = desk.fake.opening();
    desk.fake.fail_next_write("The disk is full");
    desk.open_folder("/other");
    desk.fake.host_says(HostReply { open: Some("/ws".into()), opening: here, ..HostReply::default() });
    desk.settle();
    desk.act(|state, tx| store::edit(state, tx, EditEvent::Save));
    assert_eq!((shown(&desk), desk.state.host.opening), (Some("/ws"), here));
}

#[test]
fn text_its_own_folder_no_longer_takes_stays_in_the_editor_and_reaches_no_other_folder() {
    let mut desk = typing();
    desk.fake.hold_writes();
    desk.act(|state, tx| store::edit(state, tx, EditEvent::Save));
    let here = desk.fake.opening();
    desk.open_folder("/other");
    desk.fake.release_with(0, Err(ApiError::Refused("Another folder is open.".into())));
    desk.settle();
    assert_eq!((shown(&desk), desk.said()), (Some("/ws"), vec![WAITS]));
    assert_eq!(desk.state.editing.as_ref().unwrap().draft().body, "Typed just now.");
    assert!(desk.fake.openings().iter().all(|opening| *opening == here) && desk.fake.writes().len() == 1);
}

#[test]
fn every_close_of_an_editor_retires_the_saves_that_failed_in_it() {
    let retired = |desk: &Desk| {
        let of_save = |request| match request {
            HostRequest::DiscardDraft { opening, draft: DraftCopy::OfSave { path } } if opening == desk.fake.opening() => Some(path),
            _ => None,
        };
        desk.fake.hosted().into_iter().filter_map(of_save).collect::<Vec<_>>()
    };
    let open: [fn(&mut AppState, &mut Tx); 2] =
        [|state, tx| store::start_editing(state, tx, "01-doc#one"), |state, tx| store::open_raw_chapter(state, tx, Some("01-doc"))];
    let closes = [
        (false, vec![EditEvent::Escape]),
        (false, vec![EditEvent::Discard]),
        (false, vec![EditEvent::Save]),
        (false, vec![EditEvent::Leave(Destination::Rest)]),
        (false, vec![EditEvent::Close]),
        (true, vec![EditEvent::Escape, EditEvent::Escape]),
        (true, vec![EditEvent::Escape, EditEvent::Discard]),
        (true, vec![EditEvent::Close]),
    ];
    for open in open {
        for (changed, close) in &closes {
            let mut desk = Desk::over(Fake::browser(&[("01-doc.md", DOC)]));
            desk.act(open);
            let before = desk.state.editing.as_ref().unwrap().draft().body.clone();
            desk.fake.fail_next_write("The disk is full");
            desk.act(|state, tx| store::edit(state, tx, EditEvent::Body(format!("{before} More."))));
            desk.act(|state, tx| store::edit(state, tx, EditEvent::Save));
            assert!(desk.state.editing.as_ref().unwrap().refusal().is_some());
            if !changed {
                desk.act(|state, tx| store::edit(state, tx, EditEvent::Body(before)));
            }
            assert_eq!(retired(&desk), Vec::<String>::new());
            for event in close.clone() {
                desk.act(|state, tx| store::edit(state, tx, event));
            }
            assert_eq!((desk.state.editing.is_none(), retired(&desk)), (true, vec!["01-doc.md".to_owned()]), "{close:?}");
            assert_eq!(desk.fake.on_disk("01-doc.md").as_deref(), Some(DOC));
        }
    }
}

#[test]
fn text_saved_as_another_chapter_retires_the_save_that_failed_where_it_was() {
    let mut desk = Desk::over(Fake::browser(&[("01-doc.md", DOC)]));
    desk.act(|state, tx| store::start_editing(state, tx, "01-doc#one"));
    desk.act(|state, tx| store::edit(state, tx, EditEvent::Body("Typed just now.".into())));
    desk.fake.fail_next_write("The disk is full");
    desk.act(|state, tx| store::edit(state, tx, EditEvent::Save));
    desk.fake.change("01-doc.md", "# Two\n");
    desk.settle();
    desk.act(store::save_as_chapter);
    assert!(desk.state.editing.is_none());
    let of_save = |path: &str| HostRequest::DiscardDraft { opening: desk.fake.opening(), draft: DraftCopy::OfSave { path: path.into() } };
    assert!(desk.fake.hosted().contains(&of_save("01-doc.md")), "{:?}", desk.fake.hosted());
}
