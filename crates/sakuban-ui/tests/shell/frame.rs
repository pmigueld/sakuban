use sakuban_core::Request;
use sakuban_ui::state::{Layout, Phase, View};
use sakuban_ui::{HostRequest, store};

use super::{files, open, open_over, open_sized};
use crate::support::Fake;

const PARTS: [&str; 6] = ["contents", "columns", "document", "compare", "margin", "standing"];

fn parts(window: &crate::support::Window) -> Vec<&'static str> {
    PARTS.into_iter().filter(|part| window.shows(part)).collect()
}

#[test]
fn shows_the_layout_in_use_between_the_two_side_columns() {
    let mut window = open();
    window.act(|state, tx| store::set_layout(state, tx, Layout::Page));
    assert_eq!(parts(&window), ["contents", "document", "margin"]);
    window.act(|state, tx| store::set_layout(state, tx, Layout::Columns));
    assert_eq!(parts(&window), ["contents", "columns", "margin"]);
}

#[test]
fn compare_takes_the_place_of_the_document_and_of_the_margin() {
    let mut window = open();
    window.act(|state, tx| store::set_view(state, tx, View::Compare));
    window.rest();
    assert_eq!(parts(&window), ["contents", "compare"]);
}

#[test]
fn either_side_column_can_be_closed() {
    let mut window = open();
    window.act(store::toggle_contents);
    assert_eq!(parts(&window), ["columns", "margin"]);
    window.act(store::toggle_margin);
    assert_eq!(parts(&window), ["columns"]);
}

#[test]
fn an_empty_specification_is_left_to_the_columns_whatever_the_layout() {
    let mut window = open_over(Fake::desktop(&[]).with_preference("sakuban_layout", "page"));
    assert_eq!(window.app.state.layout, Layout::Page);
    assert!(parts(&window).is_empty() && window.shows("waiting"));
    window.act(store::toggle_contents);
    assert_eq!(parts(&window), ["contents"]);
}

#[test]
fn a_narrow_window_starts_with_its_side_columns_closed_and_floats_the_one_that_is_opened() {
    let wide = open_sized(Fake::desktop(&files()), (1200.0, 800.0));
    assert_eq!(parts(&wide), ["contents", "columns", "margin"]);

    let mut middling = open_sized(Fake::desktop(&files()), (1000.0, 800.0));
    assert_eq!(parts(&middling), ["contents", "columns"]);
    let before = middling.place("middle");
    middling.act(store::toggle_margin);
    middling.rest();
    assert_eq!(middling.place("middle"), before);
    assert_eq!(middling.place("margin-column"), [608.0, 44.0, 392.0, 756.0]);

    let mut narrow = open_sized(Fake::desktop(&files()), (700.0, 600.0));
    assert_eq!(parts(&narrow), ["columns"]);
    narrow.act(store::toggle_contents);
    narrow.rest();
    assert_eq!(narrow.place("contents-column"), [0.0, 44.0, 256.0, 556.0]);
    assert_eq!(narrow.place("middle"), [0.0, 44.0, 700.0, 556.0]);
}

#[test]
fn says_that_it_opens_and_why_it_could_not() {
    let fake = Fake::desktop(&files());
    fake.hold(|request| matches!(request, Request::Workspace));
    let mut window = open_over(fake);
    assert!(matches!(window.app.state.phase, Phase::Loading));
    assert!(window.said("Opening the workspace…"));
    assert!(window.shows("top-bar"));

    window.fake.release_with(0, Err(sakuban_core::ApiError::Failed("The folder is gone".into())));
    window.rest();
    assert!(window.said("The workspace could not be opened"));
    assert!(window.said("The folder is gone"));
    window.tap("open-another");
    assert!(window.fake.hosted().contains(&HostRequest::ChooseFolder));

    window.fake.stop_holding();
    window.tap("try-again");
    assert!(matches!(window.app.state.phase, Phase::Ready));
    assert_eq!(parts(&window), ["contents", "columns", "margin"]);
}
