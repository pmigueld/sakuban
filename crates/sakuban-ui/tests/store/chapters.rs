use sakuban_core::*;
use sakuban_ui::HostRequest;
use sakuban_ui::store::legacy::{LEGACY_HANDLED_KEY, LEGACY_KEY};
use sakuban_ui::store::{self, EditEvent};

use crate::support::*;

fn rename(desk: &mut Desk, key: &str, path: &str) {
    desk.act(|state, tx| store::rename_chapter(state, tx, key, path));
}

fn renamed(desk: &Desk) -> usize {
    desk.fake.count(|request| matches!(request, Request::RenameFile { .. }))
}

#[test]
fn a_new_chapter_takes_the_next_number_in_the_width_the_others_have() {
    let suggested = |files: &[(&str, &str)], title: &str| store::suggest_chapter_path(&Desk::with(files).state, title);
    assert_eq!(suggested(&[], "Bookmark shelf"), "00-bookmark-shelf.md");
    assert_eq!(suggested(&[("00-a.md", "# A"), ("09-b.md", "# B")], "Ünder way!"), format!("10-{}.md", slugify("Ünder way!")));
    assert_eq!(suggested(&[("007-a.md", "# A"), ("more/99-b.md", "# B")], "Next"), "008-next.md");
    assert_eq!(suggested(&[("notes.md", "# Notes")], "Next"), "next.md");
    assert_eq!(suggested(&[("18446744073709551615-a.md", "# A")], "Next"), "18446744073709551616-next.md");
    assert_eq!(suggested(&[("99999999999999999999999-a.md", "# A"), ("7-b.md", "# B")], "Next"), "100000000000000000000000-next.md");
    assert_eq!(suggested(&[("099-a.md", "# A"), ("9-b.md", "# B")], "Next"), "100-next.md");
}

#[test]
fn a_new_chapter_is_written_and_its_first_section_selected() {
    let mut desk = Desk::with(&[("00-a.md", "# A")]);
    desk.act(|state, tx| store::create_chapter(state, tx, "  Loans  ", None, |_, _, made| assert!(made)));
    assert_eq!(desk.fake.writes(), [("01-loans.md".to_owned(), "# Loans\n".to_owned(), None)]);
    assert_eq!(desk.state.selected.as_deref(), Some("01-loans#loans"));
    desk.act(|state, tx| store::create_chapter(state, tx, " <!-- x --> ", None, |_, _, made| assert!(!made)));
    assert_eq!((desk.fake.writes().len(), desk.said().len()), (1, 0));
    desk.fake.fail_next_write("The folder is read-only");
    desk.act(|state, tx| store::create_chapter(state, tx, "More", None, |_, _, made| assert!(!made)));
    assert_eq!(desk.said(), ["The folder is read-only"]);
}

#[test]
fn a_renamed_chapter_keeps_the_links_to_it_and_what_was_selected() {
    let mut desk = Desk::over(Fake::desktop(&[("01-a.md", "# A\n\n## Part\n\nText."), ("02-b.md", "# B\n\nSee [[01-a#part]].")]).with_runs(vec![run("r")]));
    desk.act(|state, tx| store::select(state, tx, Some("01-a#part"), false));
    desk.act(|state, _| state.viewed = Some("01-a#a".into()));
    let read = desk.fake.count(|request| *request == Request::Runs);
    rename(&mut desk, "01-a", " 03-new ");
    assert_eq!((desk.state.selected.as_deref(), desk.state.viewed.as_deref()), (Some("03-new#part"), Some("03-new#a")));
    assert!(desk.content("02-b").contains("[[03-new#part]]") && desk.state.spec.chapter("01-a").is_none());
    assert_eq!(desk.fake.count(|request| *request == Request::Runs), read + 1);
    assert!(!desk.fake.shown_addresses()[1..].contains(&None));
    for same in ["03-new.md", "03-new", "  "] {
        rename(&mut desk, "03-new", same);
    }
    assert_eq!((renamed(&desk), desk.said().len()), (1, 0));
    rename(&mut desk, "03-new", "02-b");
    rename(&mut desk, "03-new", "02-b.md");
    assert_eq!(desk.said(), ["A chapter already exists at 02-b.md"; 2]);
}

#[test]
fn links_that_could_not_be_rewritten_are_named() {
    let mut desk = Desk::with(&[("01-a.md", "# A")]);
    let reply = Reply::Renamed { file: file("02-a.md", "# A"), rewritten: vec![], skipped: vec!["03-c.md".into(), "04-d.md".into()] };
    desk.fake.plan(|request| matches!(request, Request::RenameFile { .. }), Ok(reply));
    rename(&mut desk, "01-a", "02-a.md");
    assert_eq!(desk.said(), ["Links to the old name were left in 03-c.md, 04-d.md, which changed on disk meanwhile. Update them by hand."]);
}

#[test]
fn the_open_section_is_saved_before_its_chapter_is_renamed_and_nothing_is_renamed_when_it_cannot() {
    for refused in [false, true] {
        let mut desk = Desk::with(&[("01-a.md", "# A\n\nText.")]);
        desk.act(|state, tx| store::start_editing(state, tx, "01-a#a"));
        desk.act(|state, tx| store::edit(state, tx, EditEvent::Body("A longer text.".into())));
        if refused {
            desk.fake.fail_next_write("The disk is full");
        }
        rename(&mut desk, "01-a", "02-moved.md");
        assert_eq!(renamed(&desk), usize::from(!refused));
        if refused {
            assert_eq!((desk.state.editing_ref(), desk.state.editing.as_ref().unwrap().draft().body.as_str()), (Some("01-a#a"), "A longer text."));
        } else {
            assert_eq!((desk.state.editing.is_none(), desk.fake.on_disk("02-moved.md").as_deref()), (true, Some("# A\n\nA longer text.")));
        }
    }
}

#[test]
fn a_chapter_that_changed_is_not_deleted() {
    let mut desk = Desk::with(&[("01-a.md", "# A"), ("02-b.md", "# B")]);
    desk.fake.change_unseen("01-a.md", "# A\n\nNew text nobody saw.");
    desk.act(|state, tx| store::delete_chapter(state, tx, "01-a"));
    assert!(desk.fake.on_disk("01-a.md").is_some() && desk.said().len() == 1);
    desk.act(|state, tx| store::delete_chapter(state, tx, "02-b"));
    assert!(desk.fake.on_disk("02-b.md").is_none() && desk.state.spec.chapter("02-b").is_none());
}

#[test]
fn the_document_of_the_first_sakuban_is_imported_once() {
    let old = r#"{"title":"Old notes","cards":{"a":{"id":"a","title":"First","body":"Text.","order":0}}}"#;
    let mut desk = Desk::over(Fake::desktop(&[]).with_preference(LEGACY_KEY, old));
    desk.fake.fail_next_write("The disk is full");
    desk.act(|state, tx| store::import_legacy(state, tx, |_, _, imported| assert!(!imported)));
    assert_eq!(desk.fake.hosted(), []);
    desk.act(|state, tx| store::import_legacy(state, tx, |_, _, imported| assert!(imported)));
    assert_eq!(desk.fake.on_disk("00-old-notes.md").as_deref(), Some("# Old notes\n\n## First <!-- card:id=\"a\" -->\n\nText.\n"));
    assert!(matches!(&desk.fake.hosted()[..], [HostRequest::StorePreference { key, .. }] if key == LEGACY_HANDLED_KEY));
    desk.act(|state, tx| store::import_legacy(state, tx, |_, _, imported| assert!(!imported)));
    assert_eq!(desk.state.spec.chapters.len(), 1);
}

#[test]
fn the_document_of_the_first_sakuban_can_be_declined_for_good() {
    let mut desk = Desk::over(Fake::desktop(&[]).with_preference(LEGACY_KEY, "{}"));
    desk.act(store::dismiss_legacy);
    assert!(matches!(&desk.fake.hosted()[..], [HostRequest::StorePreference { key, value }] if key == LEGACY_HANDLED_KEY && !value.is_empty()));
    assert!(desk.fake.writes().is_empty());
}

#[test]
fn a_rename_told_by_an_event_first_keeps_the_selection_and_then_leaves_the_author_alone() {
    let part = "# A\n\n## Part\n\nText.";
    for moves_on in [false, true] {
        let mut desk = Desk::with(&[("01-a.md", part)]);
        desk.act(|state, tx| store::select(state, tx, Some("01-a#part"), false));
        desk.act(|state, _| state.viewed = Some("01-a#a".into()));
        desk.fake.hold(|request| matches!(request, Request::RenameFile { .. }));
        rename(&mut desk, "01-a", "03-new.md");
        let changed = vec![file("03-new.md", part)];
        desk.fake.push(ServerEvent::Files { changed, removed: vec!["01-a.md".into()], git: None, runs: None });
        desk.settle();
        assert_eq!((desk.state.selected.as_deref(), desk.state.viewed.as_deref()), (Some("03-new#part"), Some("03-new#a")));
        if moves_on {
            desk.act(|state, tx| store::select(state, tx, Some("03-new#a"), false));
        }
        desk.fake.release_with(0, Ok(Reply::Renamed { file: file("03-new.md", part), rewritten: vec![], skipped: vec![] }));
        desk.settle();
        assert_eq!(desk.state.selected.as_deref(), Some(if moves_on { "03-new#a" } else { "03-new#part" }));
        assert!(desk.said().is_empty());
    }
}

#[test]
fn review_late_replies_keep_intervening_file_events() {
    for moving in [true, false] {
        let mut desk = Desk::with(&[("a.md", "# A")]);
        let filter = |r: &Request| matches!(r, Request::RenameFile { .. } | Request::DeleteFile { .. });
        desk.fake.hold(filter);
        desk.fake.plan(filter, Ok(if moving { Reply::Renamed { file: file("b.md", "# A"), rewritten: vec![], skipped: vec![] } } else { Reply::Done }));
        if moving {
            rename(&mut desk, "a", "b.md");
            desk.fake.change("b.md", "# New")
        } else {
            desk.act(|s, t| store::delete_chapter(s, t, "a"))
        }
        desk.fake.change("a.md", "# Recreated");
        desk.settle();
        desk.fake.stop_holding();
        desk.settle();
        assert_eq!(desk.content("a"), "# Recreated");
        if moving {
            assert_eq!(desk.content("b"), "# New")
        }
    }
}

#[test]
fn a_new_chapter_that_another_program_changed_or_removed_before_the_answer_is_shown_as_it_is() {
    for removed in [true, false] {
        let mut desk = Desk::with(&[("01-a.md", "# A")]);
        desk.fake.hold_writes();
        desk.fake.plan(|request| matches!(request, Request::WriteFile { .. }), Ok(Reply::File(file("02-fresh.md", "# Fresh"))));
        desk.act(|s, t| store::create_chapter(s, t, "Fresh", None, |_, _, _| {}));
        desk.fake.change("02-fresh.md", "# Theirs");
        if removed {
            desk.fake.remove("02-fresh.md");
        }
        desk.settle();
        desk.fake.stop_holding();
        desk.settle();
        assert_eq!((desk.content("02-fresh").as_str(), desk.state.files.len()), if removed { ("", 1) } else { ("# Theirs", 2) });
        assert!(desk.said().is_empty());
    }
}
