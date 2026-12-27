use std::cell::Cell;
use std::rc::Rc;

use sakuban_core::*;
use sakuban_ui::store;

use crate::support::*;

const ONE: &str = "# One\n\nFirst.\n\n## Two\n\nSecond.\n\n# Three\n\nThird.\n";

fn desk() -> Desk {
    Desk::with(&[("01-one.md", ONE), ("02-other.md", "# Other\n\nElsewhere.\n")])
}

fn shape(desk: &Desk) -> Vec<String> {
    let chapter = desk.state.spec.chapter("01-one").unwrap();
    chapter.sections.iter().map(|section| format!("{}:{}<{}", section.id, section.level, section.parent_id.as_deref().unwrap_or(""))).collect()
}

fn drop_on(desk: &mut Desk, reference: &str, target: &str, placement: Placement) -> bool {
    let answer = Rc::new(Cell::new(None));
    let told = answer.clone();
    desk.act(|state, tx| store::drop_section(state, tx, reference, target, placement, move |_, _, moved| told.set(Some(moved))));
    answer.get().unwrap()
}

#[test]
fn a_section_dropped_into_another_becomes_its_last_subsection_and_is_selected() {
    let mut desk = desk();
    assert!(drop_on(&mut desk, "01-one#three", "01-one#one", Placement::Child));
    assert_eq!(shape(&desk), ["one:1<", "two:2<one", "three:2<one"]);
    assert_eq!((desk.state.selected.as_deref(), desk.state.scroll_nonce), (Some("01-one#three"), 1));
    let writes = desk.fake.writes();
    assert_eq!((writes.len(), writes[0].2.as_ref()), (1, Some(&hash_text(ONE))));
}

#[test]
fn a_drop_that_cannot_be_made_writes_nothing_and_says_why_unless_nothing_would_change() {
    let mut desk = desk();
    assert!(!drop_on(&mut desk, "01-one#one", "01-one#two", Placement::Child));
    assert_eq!(desk.said(), ["A section cannot go inside itself."]);
    assert!(!drop_on(&mut desk, "01-one#two", "01-one#one", Placement::Child));
    assert!(!drop_on(&mut desk, "01-one#three", "02-other#other", Placement::Child));
    assert_eq!((desk.said().len(), desk.fake.writes().len()), (1, 0));
}

#[test]
fn a_new_section_is_selected_and_opened_for_its_title() {
    let mut desk = desk();
    desk.act(|state, tx| store::add_section(state, tx, "01-one#two", false));
    assert_eq!(shape(&desk), ["one:1<", "two:2<one", "new-section:2<one", "three:1<"]);
    assert_eq!((desk.state.selected.as_deref(), desk.state.editing_ref()), (Some("01-one#new-section"), Some("01-one#new-section")));
    assert_eq!(desk.state.draft.title.text, NEW_SECTION_TITLE);
    desk.act(|state, tx| store::add_section(state, tx, "01-one#three", true));
    assert_eq!((shape(&desk).last().unwrap().as_str(), desk.state.editing_ref()), ("new-section-2:2<three", Some("01-one#new-section-2")));

    let mut desk = self::desk();
    desk.act(|state, tx| store::add_section_above(state, tx, "01-one#three"));
    assert_eq!(shape(&desk), ["one:1<", "two:2<one", "new-section:1<", "three:1<"]);

    let mut desk = Desk::with(&[("01-empty.md", "Only words.\n")]);
    desk.act(|state, tx| store::add_first_section(state, tx, "01-empty"));
    assert_eq!((desk.content("01-empty").as_str(), desk.state.editing_ref()), ("Only words.\n\n# New section\n", Some("01-empty#new-section")));
}

#[test]
fn a_heading_that_is_as_deep_as_it_goes_takes_no_subsection() {
    let mut desk = Desk::with(&[("01-one.md", "###### Deep")]);
    desk.act(|state, tx| store::add_section(state, tx, "01-one#deep", true));
    desk.act(|state, tx| store::shift_level(state, tx, "01-one#deep", 1));
    assert_eq!(desk.said(), ["Markdown supports six heading levels. Add a sibling instead.", "A subsection is already at the deepest heading level."]);
    assert!(desk.fake.writes().is_empty());
}

#[test]
fn a_removed_section_leaves_the_one_before_it_or_its_parent_selected() {
    let mut desk = desk();
    desk.act(|state, tx| store::remove_section(state, tx, "01-one#three"));
    assert_eq!((shape(&desk).len(), desk.state.selected.as_deref()), (2, Some("01-one#two")));
    desk.act(|state, tx| store::remove_section(state, tx, "01-one#one"));
    assert_eq!((desk.state.spec.chapter("01-one").unwrap().sections.len(), desk.state.selected.as_deref()), (0, None));
}

#[test]
fn a_section_that_is_no_longer_there_is_not_changed_and_that_is_said() {
    let mut desk = desk();
    desk.fake.change_unseen("01-one.md", "# One\n\nAlone.\n");
    desk.act(|state, tx| store::set_status(state, tx, "01-one#three", Some(SectionStatus::Done)));
    assert_eq!(desk.said(), ["That section no longer exists in the file on disk, so the change was not applied."]);
    assert_eq!((desk.fake.on_disk("01-one.md").as_deref(), desk.content("01-one").as_str()), (Some("# One\n\nAlone.\n"), "# One\n\nAlone.\n"));
}

#[test]
fn moving_a_trailing_open_fence_keeps_the_section_before_it() {
    let notes = "# Notes\n## Terms\nDo not lose these terms.\n## Example\n```sql\nSELECT 1";
    let mut desk = Desk::with(&[("notes.md", notes)]);
    desk.act(|state, tx| store::reorder_section(state, tx, "notes#example", MoveDirection::Up));
    assert_eq!(desk.section("notes#terms").body, "Do not lose these terms.");
    assert_eq!((desk.said(), desk.fake.writes().len()), (vec![Refusal::Unsafe.text()], 0));
}

fn awkward_chapter(chance: &mut Chance) -> String {
    const BODIES: [&str; 8] = ["Plain words.", "```\ncode\n```", "```sql\nSELECT 1", "<!-- a note", "~~~\nopen", "", "- a list\n- of two", "<!-- closed -->"];
    let sections = chance.many(1, 6, |chance| format!("{} {}\n\n{}\n", "#".repeat(chance.between(1, 4)), chance.words(1, 2), chance.pick(&BODIES)));
    sections.join("\n")
}

#[test]
fn no_move_or_change_of_level_loses_a_section_whatever_the_chapter_holds() {
    let mut refused = 0;
    Chance::each(400, |chance| {
        let content = awkward_chapter(chance);
        let mut desk = Desk::with(&[("01-doc.md", &content)]);
        let before = desk.state.spec.chapter("01-doc").unwrap().clone();
        let titles = |desk: &Desk| {
            let mut titles: Vec<String> = desk.state.spec.sections().map(|section| section.title.clone()).collect();
            titles.sort();
            titles
        };
        let was = titles(&desk);
        let section = chance.pick(&before.sections);
        let naive = if chance.yes() {
            let direction = if chance.yes() { MoveDirection::Up } else { MoveDirection::Down };
            desk.act(|state, tx| store::reorder_section(state, tx, &section.reference, direction));
            move_section(&before, section, direction)
        } else {
            let delta = if chance.yes() { 1 } else { -1 };
            desk.act(|state, tx| store::shift_level(state, tx, &section.reference, delta));
            shift_section_level(&before, section, delta)
        };
        assert_eq!(titles(&desk), was);
        let written = desk.fake.writes();
        match naive {
            Some(naive) if !keeps_its_sections(&before, &naive) => {
                refused += 1;
                assert_eq!((written.len(), desk.said()), (0, vec![Refusal::Unsafe.text()]));
            }
            Some(naive) if naive != content => assert_eq!(written[0].1, naive),
            _ => assert!(written.is_empty()),
        }
    });
    assert!(refused > 5, "only {refused} moves were refused, so the check was hardly made");
}

#[test]
fn a_section_that_grew_after_the_author_agreed_to_remove_it_stays() {
    let doc = "# A\n\nText.\n\n## B\n\nBelow.\n\n# Z\n\nLast.";
    let said = "The section changed just as it was being removed, so nothing was removed. Look at it again, and remove it again if you still mean it.";
    for theirs in
        [doc.replace("# Z", "## Author’s note\n\nNot seen yet.\n\n# Z"), doc.replace("Below.", "Below, and more."), doc.replace("Text.", "Other text.")]
    {
        let mut desk = Desk::with(&[("01-a.md", doc)]);
        desk.fake.change_unseen("01-a.md", &theirs);
        desk.act(|state, tx| store::remove_section(state, tx, "01-a#a"));
        assert_eq!((desk.fake.on_disk("01-a.md"), desk.content("01-a"), desk.said()), (Some(theirs.clone()), theirs, vec![said]));
    }
    let mut desk = Desk::with(&[("01-a.md", doc)]);
    desk.fake.change_unseen("01-a.md", &doc.replace("Last.", "The last one."));
    desk.act(|state, tx| store::remove_section(state, tx, "01-a#a"));
    assert_eq!((desk.fake.on_disk("01-a.md").as_deref(), desk.said().len()), (Some("# Z\n\nThe last one."), 0));
}

#[test]
fn nothing_is_written_when_two_files_could_be_the_chapter() {
    let files = [("a.MD", "\n\n# X\n\nOne."), ("a.md", "# Y\n\n## Below\n\nTwo.")];
    let said = "a.MD and a.md are both the chapter “a”, so Sakuban cannot tell which one to change. Rename one of them in the folder.";
    let actions: [fn(&mut sakuban_ui::AppState, &mut rune::Tx); 16] = [
        |state, tx| store::start_editing(state, tx, "a#x"),
        |state, tx| store::start_editing(state, tx, "a#y"),
        |state, tx| store::open_raw_chapter(state, tx, Some("a")),
        |state, tx| store::set_status(state, tx, "a#x", Some(SectionStatus::Ready)),
        |state, tx| store::set_status(state, tx, "a#y", Some(SectionStatus::Ready)),
        |state, tx| store::ensure_marker(state, tx, "a#x", |_, _, marked| assert!(!marked)),
        |state, tx| store::add_section(state, tx, "a#y", true),
        |state, tx| store::add_section_above(state, tx, "a#y"),
        |state, tx| store::add_first_section(state, tx, "a"),
        |state, tx| store::remove_section(state, tx, "a#x"),
        |state, tx| store::remove_section(state, tx, "a#y"),
        |state, tx| store::reorder_section(state, tx, "a#x", MoveDirection::Down),
        |state, tx| store::shift_level(state, tx, "a#x", 1),
        |state, tx| store::drop_section(state, tx, "a#below", "a#y", Placement::Before, |_, _, moved| assert!(!moved)),
        |state, tx| store::rename_chapter(state, tx, "a", "b.md"),
        |state, tx| store::delete_chapter(state, tx, "a"),
    ];
    for (at, action) in actions.into_iter().enumerate() {
        let mut desk = Desk::with(&files);
        desk.act(action);
        assert_eq!((desk.said(), desk.state.editing.is_none()), (vec![said], true), "action {at}");
        for (path, text) in files {
            assert_eq!(desk.fake.on_disk(path).as_deref(), Some(text), "action {at}");
        }
        assert!(desk.fake.writes().is_empty() && desk.fake.count(|request| matches!(request, Request::RenameFile { .. } | Request::DeleteFile { .. })) == 0);
    }
}
