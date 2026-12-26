use sakuban_core::*;
use sakuban_ui::state::{DraftField, Layout, View};
use sakuban_ui::store::{self, EditEvent, Editing};

use crate::support::*;

const ENGINE: &str =
    "# Engine <!-- section:id=\"engine\" -->\n\nIntro.\n\n## Runs <!-- section:id=\"runs\" -->\n\nA run.\n\n## Agents <!-- section:id=\"agents\" -->\n\nCLIs.";
const RUNS: &str = "01-engine#runs";
const AGENTS: &str = "01-engine#agents";
const RAW: &str = "# Engine <!-- section:id=\"engine\" -->\n\nRewritten whole.\n\n## Runs <!-- section:id=\"runs\" -->\n\nA run.\n";

fn desk() -> Desk {
    Desk::over(
        Fake::desktop(&[("01-engine.md", ENGINE), ("02-other.md", "# Else\n\nElsewhere.")])
            .with_runs(vec![Run { section_ref: AGENTS.into(), ..finished_run("run-agents") }, Run { section_ref: RUNS.into(), ..finished_run("run-runs") }]),
    )
}

fn start(desk: &mut Desk, reference: &str) {
    desk.act(|state, tx| store::start_editing(state, tx, reference));
}

fn send(desk: &mut Desk, event: EditEvent) {
    desk.act(|state, tx| store::edit(state, tx, event));
}

fn write(desk: &mut Desk, body: &str) {
    desk.act(|state, tx| {
        state.draft.body.replace_text(body);
        store::draft_changed(state, tx);
    });
}

fn name(desk: &mut Desk, title: &str) {
    desk.act(|state, tx| {
        state.draft.title.replace_text(title);
        store::draft_changed(state, tx);
    });
}

fn draft(desk: &Desk) -> (&str, &str) {
    let draft = desk.state.editing.as_ref().expect("nothing is being edited").draft();
    (&draft.title, &draft.body)
}

fn refusal(desk: &Desk) -> Option<&str> {
    desk.state.editing.as_ref().and_then(|session| session.refusal())
}

fn settles(desk: &mut Desk) -> bool {
    let answer = std::rc::Rc::new(std::cell::Cell::new(None));
    let told = answer.clone();
    desk.act(|state, tx| store::settle_editing(state, tx, move |_, _, closed| told.set(Some(closed))));
    answer.get().expect("nobody was told")
}

#[test]
fn a_section_opens_as_a_title_and_a_body_and_is_selected() {
    let mut desk = desk();
    start(&mut desk, RUNS);
    assert_eq!((desk.state.editing_ref(), desk.state.selected.as_deref(), draft(&desk)), (Some(RUNS), Some(RUNS), ("Runs", "A run.")));
    assert_eq!((desk.state.draft.title.text.as_str(), desk.state.draft.body.text.as_str(), desk.state.draft.last), ("Runs", "A run.", DraftField::Body));
    write(&mut desk, "Half a sentence");
    start(&mut desk, RUNS);
    assert_eq!(draft(&desk).1, "Half a sentence");
    let mut desk = self::desk();
    start(&mut desk, "01-engine#nowhere");
    assert!(desk.state.editing.is_none() && desk.state.selected.is_none());
}

#[test]
fn a_save_keeps_the_marker_and_the_level_and_closes_the_editor() {
    let mut desk = desk();
    start(&mut desk, RUNS);
    name(&mut desk, "Runs and branches");
    write(&mut desk, "A run has a branch.");
    send(&mut desk, EditEvent::Save);
    let written = desk.fake.writes();
    assert_eq!(written.len(), 1);
    assert!(written[0].1.contains("## Runs and branches <!-- section:id=\"runs\" -->\n\nA run has a branch.\n\n## Agents"));
    assert!(desk.state.editing.is_none() && desk.state.draft.body.text.is_empty());
    assert_eq!((desk.state.selected.as_deref(), desk.history()), (Some(RUNS), (1, 0)));
}

#[test]
fn text_typed_while_a_save_is_on_its_way_does_not_replace_what_is_saved() {
    let mut desk = desk();
    start(&mut desk, RUNS);
    write(&mut desk, "First.");
    desk.fake.hold_writes();
    send(&mut desk, EditEvent::Save);
    write(&mut desk, "Over the save.");
    assert_eq!((draft(&desk).1, desk.state.draft.body.text.as_str()), ("First.", "First."));
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.section(RUNS).body, "First.");
}

#[test]
fn another_program_changing_the_chapter_does_not_touch_the_text_being_written() {
    let mut desk = desk();
    start(&mut desk, RUNS);
    write(&mut desk, "My version.");
    desk.fake.change("01-engine.md", &ENGINE.replace("Intro.", "Another introduction."));
    desk.settle();
    assert_eq!((draft(&desk).1, desk.state.draft.body.text.as_str()), ("My version.", "My version."));
    send(&mut desk, EditEvent::Save);
    let text = desk.fake.on_disk("01-engine.md").unwrap();
    assert!(text.contains("Another introduction.") && text.contains("My version."), "{text}");
}

#[test]
fn a_section_that_changed_on_disk_meanwhile_is_not_overwritten() {
    for seen in [true, false] {
        let mut desk = desk();
        start(&mut desk, RUNS);
        write(&mut desk, "My version.");
        let theirs = ENGINE.replace("A run.", "Their version.");
        if seen {
            desk.fake.change("01-engine.md", &theirs)
        } else {
            desk.fake.change_unseen("01-engine.md", &theirs)
        }
        desk.settle();
        send(&mut desk, EditEvent::Save);
        assert_eq!(refusal(&desk), Some("This section changed on disk while you were editing. Copy what you wrote, discard, and edit again."));
        assert_eq!((draft(&desk).1, desk.fake.on_disk("01-engine.md")), ("My version.", Some(theirs)));
        assert!(desk.said().is_empty());
    }
}

type Way = (fn(&mut Desk), fn(&Desk) -> bool);

const WAYS: [Way; 6] = [
    (|desk| desk.act(|state, tx| store::select(state, tx, Some(AGENTS), true)), |desk| desk.state.selected.as_deref() == Some(AGENTS)),
    (|desk| start(desk, AGENTS), |desk| desk.state.editing_ref() == Some(AGENTS) && desk.state.selected.as_deref() == Some(AGENTS)),
    (|desk| desk.act(|state, tx| store::open_raw_chapter(state, tx, Some("02-other"))), |desk| desk.state.raw_chapter_key() == Some("02-other")),
    (|desk| desk.act(|state, tx| store::set_view(state, tx, View::Compare)), |desk| desk.state.view == View::Compare),
    (
        |desk| desk.act(|state, tx| store::open_run(state, tx, Some("run-agents"))),
        |desk| desk.state.open_run.as_deref() == Some("run-agents") && desk.state.selected.as_deref() == Some(AGENTS),
    ),
    (|desk| desk.act(|state, tx| store::set_read_only(state, tx, true)), |desk| desk.state.read_only),
];

#[test]
fn every_way_out_of_a_section_saves_it_first_and_arrives_once_it_is_saved() {
    for (go, arrived) in WAYS {
        let mut desk = desk();
        start(&mut desk, RUNS);
        write(&mut desk, "A longer run.");
        desk.fake.hold_writes();
        go(&mut desk);
        assert!(!arrived(&desk) && desk.state.editing_ref() == Some(RUNS));
        desk.fake.stop_holding();
        desk.settle();
        assert!(arrived(&desk));
        assert_eq!((desk.fake.writes().len(), desk.section(RUNS).body.as_str()), (1, "A longer run."));
    }
}

#[test]
fn every_way_out_stays_with_the_text_and_the_reason_when_it_cannot_be_saved() {
    for (go, arrived) in WAYS {
        let mut desk = desk();
        start(&mut desk, RUNS);
        write(&mut desk, "Text the disk will not take.");
        desk.fake.fail_next_write("The disk is full");
        go(&mut desk);
        assert!(!arrived(&desk));
        assert_eq!((draft(&desk).1, refusal(&desk)), ("Text the disk will not take.", Some("The disk is full")));
        assert_eq!((desk.state.selected.as_deref(), desk.state.view, desk.section(RUNS).body.as_str()), (Some(RUNS), View::Document, "A run."));
        assert!(desk.said().is_empty());
    }
}

#[test]
fn leaving_without_a_change_goes_at_once_and_writes_nothing() {
    for (go, arrived) in WAYS {
        let mut desk = desk();
        start(&mut desk, RUNS);
        go(&mut desk);
        assert!(arrived(&desk) && desk.fake.writes().is_empty());
    }
}

#[test]
fn the_layout_and_a_run_of_the_same_section_leave_the_editor_open() {
    let mut desk = desk();
    start(&mut desk, RUNS);
    write(&mut desk, "Half a sentence");
    desk.act(|state, tx| store::set_layout(state, tx, Layout::Page));
    desk.act(|state, tx| store::set_layout(state, tx, Layout::Columns));
    desk.act(|state, tx| store::open_run(state, tx, Some("run-runs")));
    assert_eq!((draft(&desk).1, desk.state.open_run.as_deref(), desk.fake.writes().len()), ("Half a sentence", Some("run-runs"), 0));
}

#[test]
fn settling_saves_and_closes_and_says_whether_the_editor_is_closed() {
    let mut desk = desk();
    assert!(settles(&mut desk));
    start(&mut desk, RUNS);
    write(&mut desk, "A longer run.");
    assert!(settles(&mut desk) && desk.state.editing.is_none());
    start(&mut desk, RUNS);
    write(&mut desk, "More.");
    desk.fake.fail_next_write("The disk is full");
    assert!(!settles(&mut desk) && desk.state.editing_ref() == Some(RUNS));
}

const WITHOUT_RUNS: &str = "# Engine <!-- section:id=\"engine\" -->\n\nIntro.\n\n## Agents <!-- section:id=\"agents\" -->\n\nCLIs.";
const SECTION_GONE: &str =
    "The section you were editing is no longer in the file. What you wrote is still in the editor: copy it, save it as a new chapter, or discard it.";
const CHAPTER_GONE: &str =
    "The chapter you were editing is no longer in the folder. What you wrote is still in the editor: copy it, save it as a chapter again, or discard it.";
const FIRST_CARD_LATE: &str = "A chapter appeared in the folder while you were writing the first one. What you wrote is still in the editor: copy it, save it as another chapter, or discard it.";

type Loss = fn(&mut Desk);

const LOSSES: [(Loss, bool); 6] = [
    (|desk| desk.fake.remove("01-engine.md"), true),
    (|desk| desk.act(|state, tx| store::delete_chapter(state, tx, "01-engine")), true),
    (
        |desk| {
            desk.fake.remove_unseen("01-engine.md");
            send(desk, EditEvent::Save);
        },
        true,
    ),
    (|desk| desk.fake.change("01-engine.md", WITHOUT_RUNS), false),
    (|desk| desk.act(|state, tx| store::remove_section(state, tx, RUNS)), false),
    (
        |desk| {
            desk.fake.change_unseen("01-engine.md", WITHOUT_RUNS);
            send(desk, EditEvent::Save);
        },
        false,
    ),
];

fn still_there(desk: &Desk, text: &str) {
    assert_eq!((draft(desk).1, desk.state.draft.body.text.as_str()), (text, text));
}

#[test]
fn what_was_typed_stays_when_its_section_or_chapter_goes_until_the_author_discards_it() {
    for (lose, whole_chapter) in LOSSES {
        for raw in [false, true] {
            if raw && !whole_chapter {
                continue;
            }
            let mut desk = desk();
            let text = if raw { RAW } else { "Text for a section about to go." };
            if raw {
                desk.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")))
            } else {
                start(&mut desk, RUNS)
            }
            write(&mut desk, text);
            lose(&mut desk);
            desk.settle();
            still_there(&desk, text);
            assert_eq!(desk.said(), [if raw { CHAPTER_GONE } else { SECTION_GONE }]);

            let before = desk.fake.writes().len();
            for (go, _) in WAYS {
                go(&mut desk);
                still_there(&desk, text);
            }
            desk.fake.change("02-other.md", "# Else\n\nChanged.");
            desk.settle();
            write(&mut desk, &format!("{text} More."));
            send(&mut desk, EditEvent::Save);
            still_there(&desk, &format!("{text} More."));
            assert_eq!(refusal(&desk), Some(if raw { CHAPTER_GONE } else { SECTION_GONE }));
            assert_eq!((desk.fake.writes().len(), desk.said().len()), (before, 1));
            send(&mut desk, EditEvent::Escape);
            send(&mut desk, EditEvent::Escape);
            assert!(desk.state.editing.is_none());
        }
    }
}

#[test]
fn a_draft_that_lost_its_place_can_be_saved_as_a_chapter() {
    for raw in [false, true] {
        let mut desk = desk();
        if raw {
            desk.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")))
        } else {
            start(&mut desk, RUNS)
        }
        let text = if raw { RAW } else { "A run has a branch." };
        write(&mut desk, text);
        desk.act(store::save_as_chapter);
        assert!(desk.state.editing.is_some() && desk.fake.writes().is_empty(), "a draft that has its place was saved elsewhere");
        desk.fake.remove("01-engine.md");
        desk.settle();
        desk.fake.fail_next_write("The disk is full");
        desk.act(store::save_as_chapter);
        still_there(&desk, text);
        assert_eq!(refusal(&desk), Some("The disk is full"));
        desk.act(store::save_as_chapter);
        assert!(desk.state.editing.is_none());
        let (path, text, first) =
            if raw { ("01-engine.md", RAW.to_owned(), "01-engine#engine") } else { ("03-runs.md", format!("# Runs\n\n{text}\n"), "03-runs#runs") };
        assert_eq!((desk.fake.on_disk(path), desk.state.selected.as_deref()), (Some(text), Some(first)));
    }
}

#[test]
fn an_editor_nothing_was_typed_in_closes_quietly_when_its_text_goes() {
    for (lose, _) in LOSSES {
        let mut desk = desk();
        start(&mut desk, RUNS);
        lose(&mut desk);
        desk.settle();
        assert!(desk.state.editing.is_none() && desk.said().is_empty());
    }
}

#[test]
fn text_whose_chapter_comes_back_is_saved_where_it_belongs() {
    let mut desk = desk();
    start(&mut desk, RUNS);
    write(&mut desk, "Kept through it all.");
    desk.fake.remove("01-engine.md");
    desk.settle();
    desk.fake.change("01-engine.md", ENGINE);
    desk.settle();
    send(&mut desk, EditEvent::Save);
    assert!(desk.state.editing.is_none() && desk.fake.on_disk("01-engine.md").unwrap().contains("Kept through it all."));
}

#[test]
fn a_new_section_takes_its_id_from_its_first_title_and_the_selection_follows() {
    let mut desk = Desk::with(&[("01-engine.md", &format!("{ENGINE}\n\n## New section"))]);
    start(&mut desk, "01-engine#new-section");
    assert_eq!(desk.state.draft.last, DraftField::Title);
    name(&mut desk, "Saving a link");
    write(&mut desk, "Paste it.");
    send(&mut desk, EditEvent::Save);
    assert!(desk.content("01-engine").ends_with("## Saving a link\n\nPaste it."));
    assert_eq!((desk.state.selected.as_deref(), desk.state.editing.is_none()), (Some("01-engine#saving-a-link"), true));
}

#[test]
fn the_first_card_becomes_the_first_chapter() {
    let mut desk = Desk::with(&[]);
    desk.act(store::open_first_card);
    assert_eq!((desk.state.editing.as_ref().unwrap().what(), draft(&desk), desk.state.editing_ref()), (&Editing::FirstCard, ("", ""), None));
    write(&mut desk, "A small web app for saving links.");
    desk.act(store::open_first_card);
    desk.act(|state, tx| store::select(state, tx, None, false));
    assert_eq!(draft(&desk).1, "A small web app for saving links.");
    name(&mut desk, "<!-- section:id=\"x\" -->");
    send(&mut desk, EditEvent::Save);
    assert!(desk.state.editing.as_ref().unwrap().wants_a_title() && desk.fake.writes().is_empty());
    name(&mut desk, "Bookmark shelf");
    desk.fake.fail_next_write("The folder is read-only");
    send(&mut desk, EditEvent::Save);
    assert_eq!((draft(&desk).0, refusal(&desk)), ("Bookmark shelf", Some("The folder is read-only")));
    desk.act(|state, tx| store::set_view(state, tx, View::Compare));
    assert_eq!(desk.fake.on_disk("00-bookmark-shelf.md").as_deref(), Some("# Bookmark shelf\n\nA small web app for saving links.\n"));
    assert_eq!((desk.state.view, desk.state.selected.as_deref()), (View::Compare, Some("00-bookmark-shelf#bookmark-shelf")));
    assert!(desk.state.editing.is_none() && desk.said().is_empty());
    desk.act(store::open_first_card);
    assert!(desk.state.editing.is_none());
}

#[test]
fn a_first_card_overtaken_by_a_chapter_is_kept_and_saved_as_another_one() {
    let mut desk = Desk::with(&[]);
    desk.act(store::open_first_card);
    name(&mut desk, "Bookmark shelf");
    desk.act(|state, tx| store::create_chapter(state, tx, "Written elsewhere", None, |_, _, made| assert!(made)));
    assert_eq!((draft(&desk).0, desk.said()), ("Bookmark shelf", vec![FIRST_CARD_LATE]));
    send(&mut desk, EditEvent::Save);
    assert_eq!(desk.fake.on_disk("01-bookmark-shelf.md").as_deref(), Some("# Bookmark shelf\n"));
    assert!(desk.state.editing.is_none());

    let mut desk = Desk::with(&[]);
    desk.act(store::open_first_card);
    desk.act(|state, tx| store::create_chapter(state, tx, "Written elsewhere", None, |_, _, made| assert!(made)));
    assert!(desk.state.editing.is_none() && desk.said().is_empty());
}

#[test]
fn a_chapter_can_be_written_whole_on_the_page_and_is_saved_before_any_way_out() {
    let ways: [Way; 5] = [
        (|desk| desk.act(|state, tx| store::set_layout(state, tx, Layout::Columns)), |desk| desk.state.layout == Layout::Columns),
        (|desk| desk.act(|state, tx| store::open_raw_chapter(state, tx, None)), |desk| desk.state.editing.is_none()),
        WAYS[2],
        WAYS[3],
        (|desk| start(desk, RUNS), |desk| desk.state.editing_ref() == Some(RUNS)),
    ];
    for (go, arrived) in ways {
        for refused in [false, true] {
            let mut desk = desk();
            desk.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")));
            assert_eq!((desk.state.raw_chapter_key(), desk.state.layout, draft(&desk).1), (Some("01-engine"), Layout::Page, ENGINE));
            assert_eq!(desk.state.selected.as_deref(), Some("01-engine#engine"));
            write(&mut desk, RAW);
            if refused {
                desk.fake.fail_next_write("The disk is full");
            }
            go(&mut desk);
            assert_eq!(arrived(&desk), !refused);
            assert_eq!(desk.fake.writes(), [("01-engine.md".to_owned(), RAW.to_owned(), Some(hash_text(ENGINE)))]);
            if refused {
                assert_eq!((desk.state.raw_chapter_key(), draft(&desk).1, refusal(&desk)), (Some("01-engine"), RAW, Some("The disk is full")));
            }
        }
    }
}

#[test]
fn a_raw_chapter_keeps_its_text_while_a_section_is_selected_and_asks_before_it_is_discarded() {
    let mut desk = desk();
    desk.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")));
    write(&mut desk, RAW);
    desk.act(|state, tx| store::select(state, tx, Some(RUNS), false));
    assert_eq!((draft(&desk).1, desk.state.selected.as_deref()), (RAW, Some(RUNS)));
    send(&mut desk, EditEvent::Escape);
    assert!(desk.state.editing.as_ref().unwrap().asks_to_discard());
    send(&mut desk, EditEvent::Keep);
    assert_eq!(draft(&desk).1, RAW);
    send(&mut desk, EditEvent::Escape);
    send(&mut desk, EditEvent::Escape);
    assert!(desk.state.editing.is_none() && desk.fake.writes().is_empty());
}

#[test]
fn a_raw_chapter_never_replaces_a_change_made_on_disk() {
    for seen in [true, false] {
        let mut desk = desk();
        desk.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")));
        write(&mut desk, RAW);
        let theirs = "# Someone else wrote this.";
        if seen {
            desk.fake.change("01-engine.md", theirs)
        } else {
            desk.fake.change_unseen("01-engine.md", theirs)
        }
        desk.settle();
        send(&mut desk, EditEvent::Save);
        assert_eq!(refusal(&desk), Some("This chapter changed on disk while you were editing. Copy what you wrote, discard, and edit again."));
        assert_eq!((draft(&desk).1, desk.content("01-engine").as_str(), desk.fake.on_disk("01-engine.md").as_deref()), (RAW, theirs, Some(theirs)));
    }
}

#[test]
fn a_raw_chapter_written_on_windows_keeps_its_line_ends() {
    let windows = "# One\r\n\r\nFirst.\r\n";
    let mut desk = Desk::with(&[("01-one.md", windows)]);
    desk.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-one")));
    assert!(!desk.state.editing.as_ref().unwrap().has_unsaved_text());
    write(&mut desk, "# One\r\n\r\nFirst.\nSecond.\r\n");
    send(&mut desk, EditEvent::Save);
    assert_eq!(desk.fake.on_disk("01-one.md").as_deref(), Some("# One\r\n\r\nFirst.\r\nSecond.\r\n"));
}
