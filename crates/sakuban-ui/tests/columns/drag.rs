use rune::{Key, PointerButton};
use sakuban_core::Placement;
use sakuban_ui::columns::gesture::Gesture;
use sakuban_ui::store;

use super::canvas::{ONE, chapters, open};
use crate::support::Window;

fn lifted(files: &[(&str, &str)], waiting: &str, reference: &str) -> Window {
    let mut window = open(files);
    window.choose(waiting);
    let at = window.head(reference);
    window.down(at);
    window.drift((at.0, at.1 + 6.0));
    assert_eq!(window.gesture().dragged(), Some(reference));
    window
}

fn aimed(window: &Window) -> Option<(String, Placement, bool)> {
    window.aim().map(|aim| (aim.over.clone(), aim.placement, aim.allowed()))
}

#[test]
fn a_card_is_lifted_after_four_points_and_only_then_shows_its_ghost() {
    let mut window = open(&chapters());
    window.choose("01-one#one");
    let (x, y) = window.head("01-one#beta");
    window.down((x, y));
    assert!(matches!(window.gesture(), Gesture::Pressed(_)));
    window.drift((x, y + 3.0));
    assert!(matches!(window.gesture(), Gesture::Pressed(_)));
    assert!(window.ghost().is_none());
    window.drift((x, y + 4.0));
    assert_eq!(window.gesture().dragged(), Some("01-one#beta"));
    let (title, _, _) = window.ghost().expect("the ghost");
    assert_eq!(title, "Beta");
    assert_eq!(window.chosen(), Some("01-one#one"), "lifting a card does not select it");
    let [left, top, width, _] = window.element("drag-ghost").unwrap().rect;
    assert!((left - x - 14.0).abs() < 1.0 && (top - y - 18.0).abs() < 1.0, "the ghost is at {left}, {top}, the pointer at {x}, {y}");
    assert!((160.0..=288.0).contains(&width));
    assert!(window.element("slot").is_none_or(|slot| slot.opacity == 0.0));
}

#[test]
fn a_press_that_hardly_moves_is_a_click() {
    let mut window = open(&chapters());
    window.choose("01-one#one");
    let (x, y) = window.head("01-one#beta");
    window.down((x, y));
    window.drift((x, y + 2.0));
    window.up((x, y + 2.0));
    assert_eq!(window.chosen(), Some("01-one#beta"));
    assert_eq!(*window.gesture(), Gesture::Idle);
    assert!(window.fake.writes().is_empty());
}

#[test]
fn the_ghost_says_where_the_card_would_go_and_at_which_level() {
    let mut window = lifted(&chapters(), "01-one#gamma", "01-one#beta");
    let says = |window: &mut Window, reference: &str, across: f32, down: f32| {
        let at = window.at(reference, across, down);
        window.drift(at);
        let (_, level, place) = window.ghost().unwrap();
        (aimed(window), level, place)
    };
    let to = |reference: &str, placement| Some((reference.to_owned(), placement, true));
    let level = |text: &str| Some(text.to_owned());
    assert_eq!(says(&mut window, "01-one#gamma", 0.3, 0.8), (to("01-one#gamma", Placement::After), level("##"), "After “Gamma”".into()));
    assert_eq!(says(&mut window, "01-one#deep", 0.3, 0.2), (to("01-one#deep", Placement::Before), level("## → ###"), "In front of “Deep”".into()));
    assert_eq!(says(&mut window, "01-one#alpha", 0.95, 0.5), (to("01-one#alpha", Placement::Child), level("## → ###"), "Into “Alpha”".into()));
    let refused = says(&mut window, "02-two#other", 0.3, 0.8);
    assert_eq!(refused, (Some(("02-two#other".into(), Placement::After, false)), None, "Sections move within their own chapter.".into()));
    let bad = window.app.state.theme.look(true).on_page().color.bad;
    assert_eq!(window.element("ghost-place").unwrap().text_color, Some(bad));
    let [left, top, _, _] = window.place("columns-canvas");
    window.drift((left + 4.0, top + 4.0));
    assert_eq!(window.ghost().unwrap().2, "Move over a card to choose where it goes");
    assert_eq!(aimed(&window), None);
}

#[test]
fn letting_go_moves_the_section_with_all_that_is_under_it() {
    for (over, across, down, expected) in [
        ("01-one#gamma", 0.3, 0.8, ["# One", "## Beta", "## Gamma", "## Alpha", "### Deep", "### Deeper"]),
        ("01-one#beta", 0.95, 0.5, ["# One", "## Beta", "### Alpha", "#### Deep", "#### Deeper", "## Gamma"]),
        ("01-one#one", 0.95, 0.5, ["# One", "## Beta", "## Gamma", "## Alpha", "### Deep", "### Deeper"]),
    ] {
        let mut window = lifted(&chapters(), "01-one#gamma", "01-one#alpha");
        let at = window.at(over, across, down);
        window.drift(at);
        window.up(at);
        assert_eq!(window.outline()[..6], expected, "onto {over}");
        assert_eq!(window.chosen(), Some("01-one#alpha"));
        assert_eq!(window.fake.writes().len(), 1);
        assert_eq!(*window.gesture(), Gesture::Idle);
        assert!(window.ghost().is_none());
        let at = window.head("01-one#gamma");
        window.hit(at);
        assert_eq!(window.chosen(), Some("01-one#gamma"), "the next click works again");
    }
}

#[test]
fn the_drop_goes_by_where_the_pointer_is_let_go() {
    let mut window = lifted(&chapters(), "01-one#gamma", "01-one#alpha");
    let first = window.at("01-one#beta", 0.3, 0.8);
    window.drift(first);
    let last = window.at("01-one#gamma", 0.3, 0.8);
    window.up(last);
    assert_eq!(window.outline()[..4], ["# One", "## Beta", "## Gamma", "## Alpha"]);
}

#[test]
fn nothing_is_written_for_a_place_that_refuses_the_card_or_for_no_place_at_all() {
    for (over, across, down) in [("02-two#other", 0.3, 0.8), ("01-one#deep", 0.95, 0.5), ("01-one#alpha", 0.3, 0.2)] {
        let mut window = lifted(&chapters(), "01-one#gamma", "01-one#alpha");
        let at = window.at(over, across, down);
        window.drift(at);
        assert!(aimed(&window).is_some_and(|(_, _, allowed)| !allowed), "{over}: {:?}", window.aim());
        window.up(at);
        assert!(window.fake.writes().is_empty());
        assert_eq!(window.chosen(), Some("01-one#gamma"), "the click at the end of a drag selects nothing");
        assert_eq!(*window.gesture(), Gesture::Idle);
    }
    let mut window = lifted(&chapters(), "01-one#gamma", "01-one#alpha");
    let [left, top, _, _] = window.place("columns-canvas");
    window.drift((left + 4.0, top + 4.0));
    window.up((left + 4.0, top + 4.0));
    assert!(window.fake.writes().is_empty() && window.ghost().is_none());
}

#[test]
fn escape_gives_the_card_back_and_the_release_after_it_does_nothing() {
    let mut window = lifted(&chapters(), "01-one#gamma", "01-one#alpha");
    let at = window.at("01-one#gamma", 0.3, 0.8);
    window.drift(at);
    assert!(aimed(&window).is_some());
    window.app.key(rune::KeyEvent::from(Key::Escape));
    window.frames(3);
    assert!(window.ghost().is_none() && window.gesture().dragged().is_none());
    window.drift((at.0, at.1 + 30.0));
    assert!(window.ghost().is_none() && window.gesture().dragged().is_none());
    window.up(at);
    assert!(window.fake.writes().is_empty());
    assert_eq!(window.chosen(), Some("01-one#gamma"));
}

#[test]
fn a_drag_starts_from_the_head_of_a_card_and_from_nowhere_else() {
    let start = |window: &mut Window, (x, y): (f32, f32)| {
        window.down((x, y));
        window.drift((x, y + 20.0));
        let lifted = window.gesture().dragged().map(str::to_owned);
        window.up((x, y + 20.0));
        lifted
    };
    let mut window = open(&chapters());
    window.choose("01-one#beta");
    let body = window.body("01-one#gamma");
    assert_eq!(start(&mut window, body), None);
    let opening = window.middle_of("preamble");
    assert_eq!(start(&mut window, opening), None);
    window.choose("01-one#beta");
    let edit = window.within("01-one#beta", "edit").unwrap().rect;
    assert_eq!(start(&mut window, (edit[0] + edit[2] / 2.0, edit[1] + edit[3] / 2.0)), None);
    window.choose("01-one#beta");
    let head = window.head("01-one#gamma");
    window.button(PointerButton::Middle, head, (head.0, head.1 + 20.0));
    assert!(window.fake.writes().is_empty());
    window.does(|state, tx| store::set_read_only(state, tx, true));
    let head = window.head("01-one#gamma");
    assert_eq!(start(&mut window, head), None);
}

fn tall() -> String {
    let sections: String = (0..40).map(|at| format!("## S{at}\n\nWords of section {at}.\n\n")).collect();
    format!("# One\n\n{sections}")
}

#[test]
fn holding_a_card_at_the_edge_scrolls_the_column_and_the_aim_follows_what_comes_under_it() {
    let mut window = lifted(&[("01-one.md", &tall())], "01-one#one", "01-one#s1");
    let [left, top, width, height] = window.view_of(1);
    let before = window.offset(1);
    let edge = (left + width * 0.3, top + height - 8.0);
    window.drift(edge);
    window.frames(60);
    let scrolled = window.offset(1);
    assert!(scrolled > before + 200.0, "the column moved from {before} to {scrolled}");
    let first = aimed(&window);
    window.frames(60);
    assert!(window.offset(1) > scrolled);
    assert_ne!(aimed(&window), first);
    window.frames(400);
    assert!(!window.cards_of(1).is_empty());
    let still = (left + width * 0.3, top + height * 0.4);
    window.drift(still);
    let resting = window.offset(1);
    window.frames(20);
    assert_eq!(window.offset(1), resting, "the middle of a column does not scroll");
    let (over, placement, allowed) = aimed(&window).expect("a card is under the pointer");
    assert!(allowed);
    window.up(still);
    let outline = window.outline();
    let title = |reference: &str| format!("## S{}", reference.rsplit('s').next().unwrap());
    let place = |name: &str| outline.iter().position(|title| title == name).unwrap();
    let (moved, target) = (place("## S1"), place(&title(&over)));
    assert_eq!(moved, if placement == Placement::Before { target - 1 } else { target + 1 }, "{placement:?} {over} in {outline:?}");
}

#[test]
fn a_column_that_scrolls_under_a_still_pointer_changes_the_aim() {
    let mut window = lifted(&[("01-one.md", &tall())], "01-one#one", "01-one#s1");
    let at = window.at("01-one#s3", 0.3, 0.8);
    window.drift(at);
    assert_eq!(aimed(&window).map(|(over, ..)| over).as_deref(), Some("01-one#s3"));
    window.app.update(|_, tx| tx.scroll_to_instant("column-1", 0.0, 700.0));
    window.frames(4);
    let under = aimed(&window).map(|(over, ..)| over);
    assert!(under.is_some() && under.as_deref() != Some("01-one#s3"), "{under:?}");
}

#[test]
fn a_view_that_goes_away_takes_the_drag_with_it() {
    let mut window = lifted(&chapters(), "01-one#gamma", "01-one#alpha");
    window.does(|state, tx| store::set_layout(state, tx, sakuban_ui::state::Layout::Page));
    window.does(|state, tx| store::set_layout(state, tx, sakuban_ui::state::Layout::Columns));
    assert_eq!(*window.gesture(), Gesture::Idle);
    assert!(window.ghost().is_none());
    window.up((400.0, 400.0));
    assert!(window.fake.writes().is_empty());
}

#[test]
fn a_section_that_disappears_while_it_is_held_is_not_moved() {
    let mut window = lifted(&chapters(), "01-one#gamma", "01-one#beta");
    window.fake.change("01-one.md", &ONE.replace("## Beta\n\nBody of beta.\n\n", ""));
    window.still();
    let at = window.at("01-one#gamma", 0.3, 0.8);
    window.drift(at);
    window.up(at);
    assert!(window.fake.writes().is_empty());
    assert_eq!(*window.gesture(), Gesture::Idle);
}
