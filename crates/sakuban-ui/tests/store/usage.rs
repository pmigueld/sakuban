use sakuban_core::{Request, SectionStatus};
use sakuban_ui::store;

use crate::support::{Desk, Fake, Window};

const CHAPTER: &str = "# Shelf\n\nBooks to read.\n\n## Loans\n\nWho has what.\n";

#[test]
fn a_desk_drives_the_store_and_the_fake_says_what_was_asked() {
    let mut desk = Desk::with(&[("01-shelf.md", CHAPTER)]);
    desk.fake.forget_what_was_asked();
    desk.fake.hold_writes();

    desk.act(|state, tx| store::set_status(state, tx, "01-shelf#loans", Some(SectionStatus::Ready)));
    assert_eq!(desk.section("01-shelf#loans").status, Some(SectionStatus::Ready));
    assert_eq!(desk.fake.on_disk("01-shelf.md").as_deref(), Some(CHAPTER));

    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.fake.on_disk("01-shelf.md"), Some(desk.content("01-shelf")));
    assert_eq!(desk.fake.count(|request| matches!(request, Request::WriteFile { .. })), 1);

    desk.fake.fail_next_write("The disk is full");
    desk.act(|state, tx| store::set_status(state, tx, "01-shelf#loans", None));
    assert_eq!(desk.said(), ["The disk is full"]);
}

#[test]
fn a_window_runs_the_whole_interface_over_the_same_fake() {
    let mut window = Window::over(Fake::browser(&[("01-shelf.md", CHAPTER)]), (900.0, 600.0));
    assert_eq!(window.app.state.spec.sections().count(), 2);

    window.act(|state, tx| store::select(state, tx, Some("01-shelf#loans"), true));
    window.fake.change("01-shelf.md", "# Shelf\n\nEmpty now.\n");
    window.settle();
    assert_eq!((window.app.state.selected.as_deref(), window.app.state.spec.sections().count()), (None, 1));
}
