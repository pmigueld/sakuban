use sakuban_core::{MoveDirection, NavDirection, RunScope, ServerEvent};
use sakuban_ui::HostRequest;
use sakuban_ui::state::{Layout, MarginTab, Overlay, View};
use sakuban_ui::store::{self, preferences};

use crate::support::*;

const TREE: &str = "# One\n\n## Two\n\n### Three\n\n# Four";

fn desk() -> Desk {
    Desk::over(Fake::desktop(&[("01-doc.md", TREE), ("02-more.md", "# Five")]).with_runs(vec![
        sakuban_core::Run { section_ref: "01-doc#two".into(), ..finished_run("r1") },
        sakuban_core::Run { section_ref: "gone#gone".into(), ..finished_run("r2") },
    ]))
}

fn kept(desk: &Desk) -> Vec<(String, String)> {
    let kept = desk.fake.hosted().into_iter().filter_map(|request| match request {
        HostRequest::StorePreference { key, value } => Some((key, value)),
        _ => None,
    });
    kept.collect()
}

#[test]
fn selecting_another_section_leaves_its_runs_and_comes_back_to_the_document() {
    let mut desk = desk();
    desk.act(|state, tx| store::open_run(state, tx, Some("r1")));
    desk.act(|state, tx| store::toggle_compare(state, tx, "r1"));
    desk.act(|state, tx| store::set_view(state, tx, View::Compare));
    let scrolled = desk.state.scroll_nonce;
    desk.act(|state, tx| store::select(state, tx, Some("01-doc#two"), false));
    assert_eq!((desk.state.view, desk.state.open_run.as_deref(), desk.state.compare_ids.len()), (View::Document, Some("r1"), 1));
    desk.act(|state, tx| store::select(state, tx, Some("01-doc#one"), true));
    assert_eq!((desk.state.open_run.as_deref(), desk.state.compare_ids.len(), desk.state.scroll_nonce), (None, 0, scrolled + 1));
}

#[test]
fn moves_through_the_document_and_within_a_column() {
    let mut desk = desk();
    let mut go = |direction| {
        desk.act(|state, tx| store::move_selection(state, tx, direction));
        desk.state.selected.clone().unwrap_or_default()
    };
    assert_eq!(go(NavDirection::Next), "01-doc#one");
    assert_eq!(go(NavDirection::Child), "01-doc#two");
    assert_eq!(go(NavDirection::Next), "01-doc#three");
    assert_eq!(go(NavDirection::Parent), "01-doc#two");
    assert_eq!(go(NavDirection::Prev), "01-doc#one");
    assert_eq!(go(NavDirection::Prev), "01-doc#one");
    desk.act(|state, tx| store::move_in_column(state, tx, MoveDirection::Down));
    assert_eq!(desk.state.selected.as_deref(), Some("01-doc#four"));
}

#[test]
fn a_selection_whose_section_goes_is_let_go() {
    let mut desk = desk();
    desk.act(|state, tx| store::select(state, tx, Some("01-doc#two"), false));
    desk.act(|state, _| state.viewed = Some("01-doc#one".into()));
    desk.fake.push(ServerEvent::Files { changed: vec![file("01-doc.md", "# One")], removed: vec![], git: None, runs: None });
    desk.settle();
    assert_eq!((desk.state.selected.as_deref(), desk.state.viewed.as_deref()), (None, Some("01-doc#one")));
}

#[test]
fn opening_a_run_shows_its_section_and_the_runs_in_the_margin() {
    let mut desk = desk();
    desk.act(store::toggle_margin);
    desk.act(|state, tx| store::set_margin_tab(state, tx, MarginTab::Links));
    desk.act(|state, tx| store::open_run(state, tx, Some("r1")));
    assert_eq!((desk.state.selected.as_deref(), desk.state.open_run.as_deref()), (Some("01-doc#two"), Some("r1")));
    assert_eq!((desk.state.margin_open, desk.state.margin_tab, desk.state.scroll_nonce), (true, MarginTab::Runs, 1));
    desk.act(|state, tx| store::open_run(state, tx, Some("r2")));
    assert_eq!((desk.state.selected.as_deref(), desk.state.open_run.as_deref()), (Some("01-doc#two"), Some("r2")));
    desk.act(|state, tx| store::open_run(state, tx, Some("unknown")));
    assert_eq!(desk.state.open_run.as_deref(), Some("r2"));
    desk.act(|state, tx| store::open_run(state, tx, None));
    assert_eq!(desk.state.open_run, None);
}

#[test]
fn what_the_author_chose_is_kept_under_the_keys_it_always_had() {
    let mut desk = desk();
    desk.act(|state, tx| store::set_layout(state, tx, Layout::Page));
    desk.act(|state, tx| store::set_layout(state, tx, Layout::Columns));
    desk.act(store::toggle_contents);
    desk.act(store::toggle_margin);
    desk.act(|state, tx| store::open_margin(state, tx, Some(MarginTab::History)));
    desk.act(|state, tx| store::set_read_only(state, tx, true));
    let expected = [
        ("sakuban_layout", "page"),
        ("sakuban_layout", "columns"),
        ("sakuban_contents_open", "false"),
        ("sakuban_margin_open", "false"),
        ("sakuban_margin_open", "true"),
        ("sakuban_read_only", "true"),
    ];
    assert_eq!(kept(&desk), expected.map(|(key, value)| (key.to_owned(), value.to_owned())));
    assert_eq!(desk.state.margin_tab, MarginTab::History);

    let again = Desk::over(desk.fake.clone());
    assert_eq!((again.state.layout, again.state.contents_open, again.state.margin_open, again.state.read_only), (Layout::Columns, false, true, true));
}

#[test]
fn a_first_visit_opens_on_the_columns_and_the_slice_with_both_side_columns() {
    let desk = desk();
    assert_eq!((desk.state.layout, desk.state.scope), (Layout::Columns, RunScope::Slice));
    assert!(desk.state.contents_open && desk.state.margin_open && !desk.state.read_only);
    let page = Desk::over(Fake::desktop(&[("01-doc.md", TREE)]).with_preference(preferences::LAYOUT, "page"));
    assert_eq!(page.state.layout, Layout::Page);
}

#[test]
fn a_narrow_window_closes_the_side_columns_without_that_being_a_choice() {
    let mut desk = desk();
    desk.act(|state, tx| store::fit_width(state, tx, 1140.0));
    assert!(desk.state.contents_open && desk.state.margin_open);
    desk.act(|state, tx| store::fit_width(state, tx, 1000.0));
    assert!(desk.state.contents_open && !desk.state.margin_open);
    desk.act(|state, tx| store::fit_width(state, tx, 700.0));
    assert!(!desk.state.contents_open && !desk.state.margin_open);
    assert_eq!(kept(&desk), []);
}

#[test]
fn the_switches_of_the_page_do_what_they_say() {
    let mut desk = desk();
    desk.act(|state, tx| store::set_scope(state, tx, RunScope::Chain));
    desk.act(store::toggle_context_highlight);
    desk.act(|state, tx| store::toggle_compare(state, tx, "a"));
    desk.act(|state, tx| store::toggle_compare(state, tx, "b"));
    desk.act(|state, tx| store::toggle_compare(state, tx, "a"));
    assert_eq!((desk.state.scope, desk.state.context_highlight, desk.state.compare_ids.clone()), (RunScope::Chain, true, vec!["b".to_owned()]));
    desk.act(|state, tx| store::set_switcher_open(state, tx, true));
    desk.act(|state, tx| store::set_shortcut_sheet_open(state, tx, false));
    assert_eq!(desk.state.overlay, Some(Overlay::Switcher));
    desk.act(|state, tx| store::set_switcher_open(state, tx, false));
    assert_eq!(desk.state.overlay, None);
}
