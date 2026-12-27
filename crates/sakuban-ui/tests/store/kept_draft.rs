use sakuban_core::hash_text;
use sakuban_ui::state::Layout;
use sakuban_ui::store::{self, EditEvent, Editing, KeptDraft, SectionDraft, UnsavedDraft};
use sakuban_ui::{HostReply, Opening};

use crate::support::*;

const DOC: &str = "# One\n\nFirst.\n\n## Runs\n\nA run is one try.\n";
const RUNS: &str = "01-doc#runs";
const RUNS_SOURCE: &str = "## Runs\n\nA run is one try.";
const BACK: &str = "What you were writing when Sakuban stopped was not saved then. It is in the editor again: save it or discard it.";
const PLACE_CHANGED: &str =
    "Sakuban stopped before this text was saved, and its place in the document has changed since. Copy it, save it as a new chapter, or discard it.";

fn draft(title: &str, body: &str) -> SectionDraft {
    SectionDraft { title: title.into(), body: body.into() }
}

fn section(id: &str, body: &str) -> KeptDraft {
    let what = Editing::Section { reference: RUNS.into() };
    KeptDraft { id: id.into(), unsaved: UnsavedDraft { what, source: RUNS_SOURCE.into(), draft: draft("Runs", body) } }
}

fn raw(id: &str, base: &str, text: &str) -> KeptDraft {
    let what = Editing::Chapter { key: "01-doc".into(), base_hash: hash_text(base) };
    KeptDraft { id: id.into(), unsaved: UnsavedDraft { what, source: String::new(), draft: draft("", text) } }
}

fn first_card(id: &str) -> KeptDraft {
    KeptDraft { id: id.into(), unsaved: UnsavedDraft { what: Editing::FirstCard, source: String::new(), draft: draft("Plan", "Begin here.") } }
}

fn opened(files: &[(&str, &str)], drafts: Vec<KeptDraft>) -> Desk {
    let mut desk = Desk::closed(Fake::desktop(files));
    desk.fake.connect(true);
    desk.fake.host_says(HostReply { open: Some("/ws".into()), opening: Opening(1), drafts, ..HostReply::default() });
    desk.settle();
    desk
}

fn body(desk: &Desk) -> Option<&str> {
    desk.state.editing.as_ref().map(|session| session.draft().body.as_str())
}

fn edit(desk: &mut Desk, event: EditEvent) {
    desk.act(|state, tx| store::edit(state, tx, event));
}

#[test]
fn text_that_was_not_saved_is_back_in_its_place_and_can_be_saved_there() {
    let mut desk = opened(&[("01-doc.md", DOC)], vec![section("a", "Typed at the end.")]);
    assert_eq!((body(&desk), desk.state.editing_ref(), desk.state.orphaned_draft()), (Some("Typed at the end."), Some(RUNS), None));
    assert_eq!((desk.state.draft.body.text.as_str(), desk.state.selected.as_deref()), ("Typed at the end.", Some(RUNS)));
    assert_eq!((desk.said(), desk.fake.forgotten().len()), (vec![BACK], 0));
    edit(&mut desk, EditEvent::Save);
    assert_eq!(desk.fake.on_disk("01-doc.md").unwrap(), DOC.replace("A run is one try.", "Typed at the end."));
    assert_eq!((desk.state.editing.is_none(), desk.fake.forgotten()), (true, vec![(Opening(1), "a".to_owned())]));
}

#[test]
fn text_that_was_not_saved_can_be_discarded() {
    let mut desk = opened(&[("01-doc.md", DOC)], vec![section("a", "Typed at the end.")]);
    edit(&mut desk, EditEvent::Escape);
    assert!(desk.state.editing.is_some() && desk.fake.forgotten().is_empty());
    edit(&mut desk, EditEvent::Escape);
    assert_eq!((desk.state.editing.is_none(), desk.fake.forgotten().len()), (true, 1));
    assert_eq!(desk.fake.on_disk("01-doc.md").as_deref(), Some(DOC));
}

#[test]
fn a_copy_stays_while_its_text_cannot_be_saved() {
    let mut desk = opened(&[("01-doc.md", DOC)], vec![section("a", "Typed at the end.")]);
    desk.fake.fail_next_write("The disk is full");
    edit(&mut desk, EditEvent::Save);
    assert_eq!((body(&desk), desk.fake.forgotten().len()), (Some("Typed at the end."), 0));
    let (unsaved, copy) = store::unsaved_draft(&desk.state).unwrap();
    assert_eq!((copy, unsaved), (Some("a"), section("a", "Typed at the end.").unsaved));
}

#[test]
fn text_whose_section_changed_or_went_is_saved_as_a_new_chapter() {
    for now in [DOC.replace("one try", "several tries"), "# One\n\nFirst.\n".to_owned()] {
        let mut desk = opened(&[("01-doc.md", &now)], vec![section("a", "Typed at the end.")]);
        assert_eq!((desk.state.orphaned_draft(), desk.state.editing_ref()), (Some(PLACE_CHANGED), None));
        edit(&mut desk, EditEvent::Save);
        assert_eq!(desk.state.editing.as_ref().unwrap().refusal(), Some(PLACE_CHANGED));
        desk.act(store::save_as_chapter);
        assert_eq!(desk.fake.on_disk("02-runs.md").as_deref(), Some("# Runs\n\nTyped at the end.\n"));
        assert_eq!((desk.fake.on_disk("01-doc.md"), desk.fake.forgotten().len()), (Some(now), 1));
        assert!(desk.state.editing.is_none());
    }
}

fn of_section(reference: &str, source: &str, body: &str) -> KeptDraft {
    let what = Editing::Section { reference: reference.into() };
    KeptDraft { id: "a".into(), unsaved: UnsavedDraft { what, source: source.into(), draft: draft("X", body) } }
}

#[test]
fn text_for_a_chapter_that_two_files_could_be_is_offered_on_its_own() {
    let both = [("a.MD", "\n\n# X\n\nOne."), ("a.md", "# Y")];
    let apart = |files: &[(&str, &str)], kept: KeptDraft| {
        let typed = kept.unsaved.draft.body.clone();
        let mut desk = opened(files, vec![kept]);
        assert_eq!((body(&desk), desk.state.orphaned_draft(), desk.fake.forgotten().len()), (Some(typed.as_str()), Some(PLACE_CHANGED), 0));
        desk.act(store::save_as_chapter);
        assert_eq!((desk.state.editing.is_none(), desk.fake.forgotten().len()), (true, 1));
        for (path, text) in files {
            assert_eq!(desk.fake.on_disk(path).as_deref(), Some(*text));
        }
    };
    for files in [both, [both[1], both[0]], [("a.MD", "\n\n# X\n\nOne."), ("a.md", "# X")], [("a.MD", "# X\n\nTyped."), ("a.md", "# X\n\nTyped.")]] {
        apart(&files, of_section("a#x", "# X\n\nOne.", "Typed."));
        apart(&files, of_section("a#gone", "# X\n\nOne.", "Typed."));
        let what = Editing::Chapter { key: "a".into(), base_hash: hash_text(files[1].1) };
        for text in ["# X\n\nTyped.", files[0].1, files[1].1] {
            apart(&files, KeptDraft { id: "a".into(), unsaved: UnsavedDraft { what: what.clone(), source: String::new(), draft: draft("", text) } });
        }
    }
}

#[test]
fn a_copy_that_makes_no_sense_never_keeps_the_folder_from_opening() {
    for files in [&[][..], &[("01-doc.md", DOC)], &[("a.MD", "\n\n# X"), ("a.md", "# Y")], &[("a.md", "")]] {
        for (reference, source) in [("", ""), ("#", "\n\n"), ("a", "text"), ("a#", "\r\n\r\n"), ("a#x", "######"), ("01-doc#runs#runs", "## Runs")] {
            let desk = opened(files, vec![of_section(reference, source, "Typed.\n\n")]);
            assert_eq!((body(&desk), desk.state.orphaned_draft()), (Some("Typed.\n\n"), Some(PLACE_CHANGED)), "{reference:?}");
        }
        for key in ["", "#", "a", "01-doc"] {
            let what = Editing::Chapter { key: key.into(), base_hash: String::new() };
            let desk = opened(files, vec![KeptDraft { id: "a".into(), unsaved: UnsavedDraft { what, source: String::new(), draft: draft("", "Typed.") } }]);
            assert_eq!((body(&desk), desk.state.orphaned_draft()), (Some("Typed."), Some(PLACE_CHANGED)), "{key:?}");
        }
    }
}

#[test]
fn a_whole_chapter_goes_back_to_its_place_only_while_the_file_is_as_it_was() {
    let mut desk = opened(&[("01-doc.md", DOC)], vec![raw("a", DOC, "# One\n\nAll new.\n")]);
    assert_eq!((desk.state.raw_chapter_key(), desk.state.layout, desk.said()), (Some("01-doc"), Layout::Page, vec![BACK]));
    edit(&mut desk, EditEvent::Save);
    assert_eq!((desk.fake.on_disk("01-doc.md").as_deref(), desk.fake.forgotten().len()), (Some("# One\n\nAll new.\n"), 1));

    let mut desk = opened(&[("01-doc.md", DOC), ("01-doc-unsaved.md", "# Before")], vec![raw("a", "# Older\n", "# One\n\nAll new.\n")]);
    assert_eq!((desk.state.raw_chapter_key(), desk.state.orphaned_draft()), (None, Some(PLACE_CHANGED)));
    edit(&mut desk, EditEvent::Save);
    assert_eq!(desk.fake.on_disk("01-doc.md").as_deref(), Some(DOC));
    desk.act(store::save_as_chapter);
    assert_eq!(desk.fake.on_disk("01-doc-unsaved-2.md").as_deref(), Some("# One\n\nAll new.\n"));
    assert_eq!((desk.fake.on_disk("01-doc.md").as_deref(), desk.fake.forgotten().len()), (Some(DOC), 1));

    let mut desk = opened(&[("02-other.md", "# Other")], vec![raw("a", DOC, "# One\n\nAll new.\n")]);
    desk.act(store::save_as_chapter);
    assert_eq!(desk.fake.on_disk("01-doc.md").as_deref(), Some("# One\n\nAll new.\n"));
}

#[test]
fn a_whole_chapter_counts_as_saved_only_as_a_save_would_write_it() {
    let crlf = |text: &str| text.replace('\n', "\r\n");
    for (now, typed) in [
        (DOC.to_owned(), format!("{DOC}\n\n")),
        (format!("{DOC}\n"), DOC.to_owned()),
        (DOC.to_owned(), DOC.trim_end().to_owned()),
        (DOC.to_owned(), format!("{}  \n", DOC.trim_end())),
        (DOC.to_owned(), crlf(DOC)),
        (format!("{}\n", crlf(DOC)), DOC.to_owned()),
    ] {
        let desk = opened(&[("01-doc.md", &now)], vec![raw("a", &now, &typed)]);
        assert_eq!((body(&desk), desk.state.raw_chapter_key(), desk.fake.forgotten().len()), (Some(typed.as_str()), Some("01-doc"), 0), "{typed:?}");
        let desk = opened(&[("01-doc.md", &now)], vec![raw("a", "# Older\n", &typed)]);
        assert_eq!((body(&desk), desk.state.orphaned_draft()), (Some(typed.as_str()), Some(PLACE_CHANGED)), "{typed:?}");
    }
    for (base, typed) in [
        (DOC.to_owned(), format!("{DOC}\n\n")),
        (crlf(DOC), format!("{DOC}\r\n")),
        (crlf(DOC), "# One".into()),
        (format!("{}\n", crlf(DOC)), format!("{DOC}\r\n")),
    ] {
        let mut desk = Desk::with(&[("01-doc.md", &base)]);
        desk.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-doc")));
        edit(&mut desk, EditEvent::Body(typed.clone()));
        edit(&mut desk, EditEvent::Save);
        let now = desk.fake.on_disk("01-doc.md").unwrap();
        let desk = opened(&[("01-doc.md", &now)], vec![raw("a", &base, &typed)]);
        assert_eq!((desk.state.editing.is_none(), desk.fake.forgotten().len()), (true, 1), "{typed:?} over {base:?}");
    }
}

#[test]
fn a_first_card_goes_back_to_an_empty_folder_and_beside_other_chapters() {
    let mut desk = opened(&[], vec![first_card("a")]);
    assert_eq!((body(&desk), desk.state.orphaned_draft()), (Some("Begin here."), None));
    edit(&mut desk, EditEvent::Save);
    assert_eq!((desk.fake.on_disk("00-plan.md").as_deref(), desk.fake.forgotten().len()), (Some("# Plan\n\nBegin here.\n"), 1));

    let mut desk = opened(&[("01-doc.md", DOC)], vec![first_card("a")]);
    assert_eq!(desk.state.orphaned_draft(), Some(PLACE_CHANGED));
    desk.act(store::save_as_chapter);
    assert_eq!((desk.fake.on_disk("02-plan.md").is_some(), desk.fake.forgotten().len()), (true, 1));
}

#[test]
fn text_that_did_reach_the_file_after_all_is_forgotten_without_a_word() {
    let saved = DOC.replace("A run is one try.", "Typed at the end.");
    let renamed = DOC.replace("## Runs\n\nA run is one try.", "## Tries <!-- section:id=\"runs\" -->\n\nTyped at the end.");
    let mut under_a_new_name = section("b", "Typed at the end.");
    under_a_new_name.unsaved.draft.title = "Tries".into();
    for (now, kept) in [(&saved, section("a", "Typed at the end.")), (&saved, raw("a", DOC, &saved)), (&renamed, under_a_new_name)] {
        let desk = opened(&[("01-doc.md", now)], vec![kept]);
        assert_eq!((desk.state.editing.is_none(), desk.said().len(), desk.fake.forgotten().len()), (true, 0, 1));
    }
    let desk = opened(&[("00-plan.md", "# Plan\n\nBegin here.\n")], vec![first_card("a")]);
    assert_eq!((desk.state.editing.is_none(), desk.fake.forgotten().len()), (true, 1));
}

#[test]
fn text_that_only_another_section_has_was_not_saved() {
    let twins = DOC.replace("A run is one try.", "A run is one try.\n\n## Runs\n\nThe same words.");
    let mut desk = opened(&[("01-doc.md", &twins)], vec![section("a", "The same words.")]);
    assert_eq!((body(&desk), desk.state.editing_ref(), desk.fake.forgotten().len()), (Some("The same words."), Some(RUNS), 0));
    edit(&mut desk, EditEvent::Save);
    assert_eq!((desk.fake.on_disk("01-doc.md"), desk.fake.forgotten().len()), (Some(twins.replace("A run is one try.", "The same words.")), 1));

    let other_name = twins.replace("## Runs\n\nA run is one try.\n\n## Runs", "## Tries");
    let mut under_a_new_name = section("a", "The same words.");
    under_a_new_name.unsaved.draft.title = "Tries".into();
    let below = format!("{DOC}\n## Later\n\nThe same words.\n");
    let changed = below.replace("one try", "several tries").replace("Later", "Runs");
    for (now, kept) in [(other_name, under_a_new_name), (changed, section("a", "The same words."))] {
        let desk = opened(&[("01-doc.md", &now)], vec![kept]);
        assert_eq!((body(&desk), desk.state.orphaned_draft()), (Some("The same words."), Some(PLACE_CHANGED)), "{now}");
        assert!(desk.fake.forgotten().is_empty());
    }

    let desk = opened(&[("05-plan.md", "# Plan\n\nBegin here.\n")], vec![first_card("a")]);
    assert_eq!((body(&desk), desk.state.orphaned_draft(), desk.fake.forgotten().len()), (Some("Begin here."), Some(PLACE_CHANGED), 0));
}

#[test]
fn several_texts_are_offered_one_after_the_other() {
    let mut desk = opened(&[("01-doc.md", DOC)], vec![section("a", "The first."), raw("b", "# Older\n", "The second.")]);
    assert_eq!(body(&desk), Some("The first."));
    edit(&mut desk, EditEvent::Save);
    assert_eq!((body(&desk), desk.fake.forgotten().len()), (Some("The second."), 1));
    edit(&mut desk, EditEvent::Discard);
    edit(&mut desk, EditEvent::Discard);
    let forgotten = desk.fake.forgotten().into_iter().map(|(_, id)| id).collect::<Vec<_>>();
    assert_eq!((desk.state.editing.is_none(), forgotten), (true, vec!["a".to_owned(), "b".to_owned()]));
}

#[test]
fn reading_mode_says_that_a_text_waits_and_shows_it_when_it_ends() {
    let fake = Fake::desktop(&[("01-doc.md", DOC)]).with_preference("sakuban_read_only", "true");
    let mut desk = Desk::closed(fake);
    let drafts = vec![section("a", "Typed at the end.")];
    desk.fake.host_says(HostReply { open: Some("/ws".into()), opening: Opening(1), drafts, ..HostReply::default() });
    desk.settle();
    assert_eq!((body(&desk), desk.said()), (None, vec!["Text that was not saved when Sakuban stopped is still here. Leave reading mode to see it."]));
    desk.act(|state, tx| store::set_read_only(state, tx, false));
    assert_eq!(body(&desk), Some("Typed at the end."));
}

#[test]
fn an_editor_without_unsaved_text_leaves_nothing_to_keep() {
    let mut desk = Desk::with(&[("01-doc.md", DOC)]);
    assert!(store::unsaved_draft(&desk.state).is_none());
    desk.act(|state, tx| store::start_editing(state, tx, RUNS));
    assert!(store::unsaved_draft(&desk.state).is_none());
    edit(&mut desk, EditEvent::Body("Typed at the end.".into()));
    assert_eq!(store::unsaved_draft(&desk.state), Some((section("a", "Typed at the end.").unsaved, None)));
}
