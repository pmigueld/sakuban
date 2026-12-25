use std::collections::{BTreeMap, BTreeSet};

use rune::{Key, Mods};
use sakuban_core::{Request, SectionStatus, SpecFile, SpecWorkspace};
use sakuban_ui::contents::{ContentsRow, contents_rows, row_key};
use sakuban_ui::state::{Layout, View};
use sakuban_ui::store;
use sakuban_ui::store::runs::RunBadge;
use serde::Deserialize;

use super::{files, letter, open, open_over, open_sized, spec_of};
use crate::support::{Fake, Window, finished_run, run};

fn chapter(key: &str) -> String {
    row_key("chapter", key)
}

fn section(reference: &str) -> String {
    row_key("section", reference)
}

fn listed(window: &Window) -> Vec<String> {
    window.app.state.contents_rows().rows.iter().map(|row| row.title.clone()).collect()
}

fn sent_changes(window: &Window) -> Vec<Request> {
    let changes = |request: &Request| matches!(request, Request::DeleteFile { .. } | Request::RenameFile { .. });
    window.fake.sent().into_iter().filter(changes).collect()
}

const CHAPTERS: usize = 12;
const SECTIONS: usize = 20;

fn long() -> Vec<(String, String)> {
    let sections = |chapter: usize| -> String {
        (0..SECTIONS).map(|at| format!("\n## Sec{chapter}x{at} <!-- section:id=\"c{chapter}-s{at}\" -->\n\nWords in section {chapter}-{at}.\n")).collect()
    };
    (0..CHAPTERS).map(|chapter| (format!("{chapter:02}-toc.md"), format!("# Alpha{chapter}\n{}", sections(chapter)))).collect()
}

fn far(chapter: usize, at: usize) -> String {
    format!("{chapter:02}-toc#c{chapter}-s{at}")
}

fn open_long() -> Window {
    let long = long();
    let files: Vec<(&str, &str)> = long.iter().map(|(path, content)| (path.as_str(), content.as_str())).collect();
    let mut window = open_sized(Fake::desktop(&files), (1280.0, 700.0));
    window.act(|state, tx| store::set_layout(state, tx, Layout::Columns));
    window
}

fn in_view(window: &Window, key: &str) -> bool {
    let (Some(row), list) = (window.find(key), window.see("contents-scroll").bounds) else { return false };
    let row = row.bounds;
    row[1] >= list[1] - 0.5 && row[1] + row[3] <= list[1] + list[3] + 0.5
}

fn drawn(window: &Window) -> Vec<usize> {
    let rows = window.app.state.contents_rows();
    let shown: BTreeSet<String> = window.app.elements().into_iter().filter(|element| !element.exiting).filter_map(|element| element.key).collect();
    rows.rows.iter().enumerate().filter(|(_, row)| shown.contains(&row.key)).map(|(at, _)| at).collect()
}

fn scroll(window: &mut Window, by: f32) {
    let [x, y, width, height] = window.place("contents-scroll");
    window.app.wheel(x + width / 2.0, y + height / 2.0, -by);
    window.rest();
    window.rest();
}

#[derive(Deserialize)]
struct Golden {
    files: Vec<(String, String)>,
    selected: Option<String>,
    viewed: Option<String>,
    closed: BTreeSet<String>,
    runs: Vec<(String, usize, bool)>,
    rows: Vec<Expected>,
}

#[derive(Debug, Deserialize, PartialEq)]
struct Expected {
    kind: String,
    value: String,
    title: String,
    level: u32,
    position: usize,
    siblings: usize,
    branch: bool,
    here: bool,
    lineage: bool,
    selected: bool,
    open: Option<bool>,
    runs: usize,
    status: Option<String>,
    parent: Option<usize>,
    at: usize,
}

fn told(at: usize, row: &ContentsRow) -> Expected {
    Expected {
        kind: if row.chapter.is_some() { "chapter".into() } else { "section".into() },
        value: row.value.clone(),
        title: row.title.clone(),
        level: row.level,
        position: row.position,
        siblings: row.siblings,
        branch: row.branch,
        here: row.here,
        lineage: row.lineage,
        selected: row.selected,
        open: row.chapter.as_ref().map(|chapter| chapter.open),
        runs: row.runs.map_or(0, |runs| runs.count),
        status: row.status.map(|status: SectionStatus| serde_json::to_value(status).unwrap().as_str().unwrap().to_owned()),
        parent: row.parent,
        at,
    }
}

#[test]
fn the_rows_are_those_of_the_old_outline() {
    let golden: Vec<Golden> = serde_json::from_str(include_str!("rows.json")).unwrap();
    for case in golden {
        let spec = spec_of(&case.files);
        let runs: BTreeMap<String, RunBadge> =
            case.runs.iter().map(|(reference, count, active)| (reference.clone(), RunBadge { count: *count, active: *active })).collect();
        let built = contents_rows(&spec, case.selected.as_deref(), case.viewed.as_deref(), &case.closed, &runs);
        let told: Vec<Expected> = built.rows.iter().enumerate().map(|(at, row)| told(at, row)).collect();
        assert_eq!(told, case.rows, "{:?}", case.files);
        assert_eq!(built.at_key.len(), built.rows.len(), "two rows share a key");
    }
}

#[test]
fn is_a_tree_of_chapters_and_sections_with_levels_and_places() {
    let mut window = open();
    assert_eq!((window.see("contents").role.as_str(), window.see("contents").name.as_str()), ("navigation", "Contents"));
    assert_eq!((window.see("contents-tree").role.as_str(), window.see("contents-tree").name.as_str()), ("tree", "Chapters and sections"));
    assert_eq!(window.names("tree-item"), ["Engine", "Runs", "Agents", "Interface", "Margin"]);
    let levels: Vec<Option<u64>> = window.with_role("tree-item").iter().map(|row| row.level).collect();
    assert_eq!(levels, [1, 2, 2, 1, 2].map(Some));
    let engine = window.see(&chapter("01-engine"));
    assert!(engine.is("expanded") && !engine.is("selected"));
    let runs = window.see(&section("01-engine#runs"));
    assert!(!runs.is("expanded") && !runs.is("collapsed"));
    assert_eq!(window.hover(&chapter("01-engine")), "01-engine.md");
    assert_eq!(window.hover(&section("01-engine#runs")), "01-engine#runs");
}

#[test]
fn a_chapter_with_only_its_title_opens_nothing() {
    let window = open_over(Fake::desktop(&[("a.md", "# Alone\n\nText.\n")]));
    let alone = window.see(&chapter("a"));
    assert!(!alone.is("expanded") && !alone.is("collapsed") && !window.shows("fold-a"));
}

#[test]
fn pressing_a_row_selects_it_and_scrolls_to_it() {
    let mut window = open();
    let before = window.app.state.scroll_nonce;
    window.tap(&section("02-interface#margin"));
    assert_eq!(window.app.state.selected.as_deref(), Some("02-interface#margin"));
    assert!(window.app.state.scroll_nonce > before);
    assert!(window.see(&section("02-interface#margin")).is("selected"));
    window.tap(&chapter("01-engine"));
    assert_eq!(window.app.state.selected.as_deref(), Some("01-engine#engine"));
    let selected: Vec<String> = window.with_role("tree-item").into_iter().filter(|row| row.is("selected")).map(|row| row.name).collect();
    assert_eq!(selected, ["Engine"]);
}

#[test]
fn a_chapter_whose_first_heading_is_not_its_title_lists_every_section_and_selects_the_first() {
    let mut window = open_over(Fake::desktop(&[("a.md", "## First\n\nText.\n\n## Second\n\nText.\n")]));
    let names = window.names("tree-item");
    assert_eq!(names[1..], ["First", "Second"]);
    window.tap(&chapter("a"));
    assert_eq!(window.app.state.selected.as_deref(), Some("a#first"));
}

#[test]
fn the_arrows_walk_the_rows_and_enter_or_space_selects() {
    let mut window = open();
    window.focus(&chapter("01-engine"));
    window.press(Key::Down);
    assert_eq!(window.focused(), section("01-engine#runs"));
    assert_eq!(window.app.state.selected, None);
    window.press(Key::Enter);
    assert_eq!(window.app.state.selected.as_deref(), Some("01-engine#runs"));
    assert!(window.app.state.editing.is_none());
    window.press(Key::Down);
    window.press(Key::Text(" ".into()));
    assert_eq!(window.app.state.selected.as_deref(), Some("01-engine#agents"));
    window.press(Key::End);
    assert_eq!(window.focused(), section("02-interface#margin"));
    window.press(Key::Up);
    assert_eq!(window.focused(), chapter("02-interface"));
    window.press(Key::Home);
    assert_eq!(window.focused(), chapter("01-engine"));
}

#[test]
fn right_and_left_open_close_and_go_in_and_out() {
    let mut window = open();
    window.focus(&chapter("01-engine"));
    window.press(Key::Left);
    assert_eq!(listed(&window), ["Engine", "Interface", "Margin"]);
    assert!(window.see(&chapter("01-engine")).is("collapsed"));
    window.press(Key::Left);
    assert_eq!(window.focused(), chapter("01-engine"));
    window.press(Key::Right);
    assert_eq!(listed(&window).len(), 5);
    window.press(Key::Right);
    assert_eq!(window.focused(), section("01-engine#runs"));
    window.press(Key::Right);
    assert_eq!(window.focused(), section("01-engine#runs"));
    window.press(Key::Left);
    assert_eq!(window.focused(), chapter("01-engine"));
}

#[test]
fn a_star_opens_every_chapter_and_a_modifier_leaves_the_tree_alone() {
    let mut window = open();
    window.tap("fold-01-engine");
    window.tap("fold-02-interface");
    assert_eq!(listed(&window), ["Engine", "Interface"]);
    window.focus(&chapter("01-engine"));
    window.press_with(Key::Right, Mods::CTRL);
    assert_eq!(listed(&window).len(), 2);
    window.press(letter('*'));
    assert_eq!(listed(&window).len(), 5);
}

#[test]
fn the_indicator_folds_without_selecting() {
    let mut window = open();
    window.tap("fold-01-engine");
    assert_eq!(listed(&window), ["Engine", "Interface", "Margin"]);
    assert_eq!(window.app.state.selected, None);
    window.tap("fold-01-engine");
    assert_eq!(listed(&window).len(), 5);
}

#[test]
fn marks_the_status_and_the_runs_of_a_section() {
    let mut window = open_over(Fake::desktop(&files()).with_runs(vec![finished_run("r1"), run("r2")]));
    let said = window.see(&section("01-engine#runs")).description;
    assert_eq!(said, "Done, 2 runs, one in progress");
    let bounds = window.see(&section("01-engine#runs")).bounds;
    let [right, middle] = [bounds[0] + bounds[2], bounds[1] + bounds[3] / 2.0].map(|side| side as f32);
    assert_eq!(window.hover_at(right - 10.0, middle), "Done");
    assert_eq!(window.hover_at(right - 24.0, middle), "2 runs");
    window.fake.set_runs(vec![finished_run("r1")]);
    window.act(store::load_runs_and_agents);
    window.rest();
    assert_eq!(window.see(&section("01-engine#runs")).description, "Done, 1 run");
    assert_eq!(window.see(&section("01-engine#agents")).description, "");
}

#[test]
fn marks_where_the_page_is_read_only_while_the_page_is_shown() {
    let mut window = open();
    let here = |window: &Window| -> Vec<String> { window.app.state.contents_rows().rows.iter().filter(|row| row.here).map(|row| row.title.clone()).collect() };
    window.act(|state, tx| {
        store::set_layout(state, tx, Layout::Page);
        state.viewed = Some("01-engine#agents".into());
    });
    window.app.state.viewed = Some("01-engine#agents".into());
    assert_eq!(here(&window), ["Agents"]);
    window.app.state.layout = Layout::Columns;
    assert_eq!(here(&window), [""; 0]);
    window.app.state.layout = Layout::Page;
    window.app.state.view = View::Compare;
    assert_eq!(here(&window), [""; 0]);
}

#[test]
fn the_chapter_menu_renames_the_file_on_enter() {
    let mut window = open();
    window.tap("actions-chapter:01-engine");
    assert_eq!(window.names("menu-item"), ["Rename file", "Delete chapter"]);
    assert_eq!((window.app.state.selected.as_deref(), listed(&window).len()), (None, 5), "the menu selected or folded the chapter");
    window.tap("actions-menu-chapter:01-engine/rename");
    assert_eq!(window.focused(), "chapter-file-name");
    assert_eq!(window.see("chapter-file-name").name, "Chapter file name");
    window.press_with(Key::Command('a'), Mods::CMD);
    window.write("09-motor");
    window.press(Key::Enter);
    let Some(Request::RenameFile { from, to, .. }) = sent_changes(&window).pop() else { panic!("no rename was asked for") };
    assert_eq!((from.as_str(), to.as_str()), ("01-engine.md", "09-motor.md"));
    assert_eq!(listed(&window), ["Interface", "Margin", "Engine", "Runs", "Agents"]);
    assert!(!window.shows("chapter-file-name"));
}

#[test]
fn escape_and_leaving_the_field_keep_the_name() {
    let mut window = open();
    for leave in [true, false] {
        window.tap("actions-chapter:01-engine");
        window.tap("actions-menu-chapter:01-engine/rename");
        window.write("zz");
        if leave {
            window.press(Key::Escape);
            assert_eq!(window.focused(), chapter("01-engine"));
        } else {
            window.focus("find");
        }
        assert!(!window.shows("chapter-file-name"));
        assert_eq!(sent_changes(&window), []);
    }
}

#[test]
fn the_chapter_menu_stays_out_of_the_way_of_the_arrows() {
    let mut window = open();
    window.focus(&chapter("02-interface"));
    window.press(Key::Up);
    assert_eq!(window.focused(), section("01-engine#agents"));
    window.press(Key::Up);
    window.press(Key::Up);
    assert_eq!(window.focused(), chapter("01-engine"));
}

#[test]
fn asks_before_it_deletes_a_chapter() {
    let mut window = open();
    let ask = |window: &mut Window| {
        window.tap("actions-chapter:01-engine");
        window.tap("actions-menu-chapter:01-engine/delete");
        assert!(window.said("Delete this chapter?") && window.said("01-engine.md is removed from disk."));
    };
    ask(&mut window);
    window.tap("question-cancel");
    assert_eq!(sent_changes(&window), []);
    ask(&mut window);
    window.tap("question-confirm");
    assert!(matches!(sent_changes(&window).as_slice(), [Request::DeleteFile { path, .. }] if path == "01-engine.md"));
    assert_eq!(listed(&window), ["Interface", "Margin"]);
}

#[test]
fn does_not_delete_a_chapter_that_changed_while_the_question_was_open() {
    let mut window = open();
    window.tap("actions-chapter:01-engine");
    window.tap("actions-menu-chapter:01-engine/delete");
    window.fake.change("01-engine.md", "# Engine\n\nSomeone else wrote this.\n");
    window.rest();
    window.tap("question-confirm");
    assert_eq!(sent_changes(&window), []);
    assert!(window.said("changed while the question was open"));
}

#[test]
fn reading_mode_offers_no_new_chapter_and_no_chapter_menu() {
    let mut window = open();
    assert!(window.shows("new-chapter") && window.shows("actions-chapter:01-engine"));
    window.act(|state, tx| store::set_read_only(state, tx, true));
    window.rest();
    assert!(!window.shows("new-chapter") && !window.shows("actions-chapter:01-engine"));
    assert_eq!(window.names("tree-item").len(), 5);
}

#[test]
fn a_new_chapter_is_named_and_written() {
    let mut window = open();
    window.tap("new-chapter");
    assert_eq!((window.focused().as_str(), window.see("new-chapter-title").name.as_str()), ("new-chapter-title", "New chapter title"));
    window.press(Key::Escape);
    assert!(!window.shows("new-chapter-title"));
    assert_eq!(window.focused(), "new-chapter");
    window.tap("new-chapter");
    window.focus("find");
    assert!(!window.shows("new-chapter-title"), "an empty field stays open");
    window.tap("new-chapter");
    window.write("Paper and ink");
    window.press(Key::Enter);
    assert!(!window.shows("new-chapter-title"));
    assert!(window.fake.on_disk("03-paper-and-ink.md").unwrap().starts_with("# Paper and ink"));
    assert_eq!(listed(&window).last().unwrap(), "Paper and ink");
}

#[test]
fn a_document_of_the_first_version_can_be_brought_in_or_left() {
    let kept = r#"{"title":"Shelf","cards":{"one":{"id":"one","title":"Books","body":"Many."}}}"#;
    let mut window = open_over(Fake::desktop(&files()).with_preference("sakuban_document_v1", kept));
    assert!(window.said("This browser still holds “Shelf” from the earlier card version of Sakuban (1 card)."));
    window.tap("import-legacy");
    assert!(!window.shows("legacy"));
    assert!(listed(&window).contains(&"Shelf".to_owned()));

    let mut window = open_over(Fake::desktop(&files()).with_preference("sakuban_document_v1", kept));
    window.act(|state, tx| store::set_read_only(state, tx, true));
    window.rest();
    assert!(!window.shows("legacy"));
    window.act(|state, tx| store::set_read_only(state, tx, false));
    window.rest();
    window.tap("dismiss-legacy");
    assert!(!window.shows("legacy") && listed(&window).len() == 5);
    assert!(!open().shows("legacy"));
}

#[test]
fn draws_only_the_rows_near_what_is_seen() {
    let mut window = open_long();
    let total = CHAPTERS * (SECTIONS + 1);
    assert_eq!(listed(&window).len(), total);
    for by in [0.0, 400.0, 2000.0, 9000.0] {
        scroll(&mut window, by);
        let drawn = drawn(&window);
        assert!(!drawn.is_empty() && drawn.len() < 80, "{} rows after {by}", drawn.len());
    }
    assert!(drawn(&window).contains(&(total - 1)));
}

#[test]
fn the_keyboard_reaches_rows_that_are_not_drawn() {
    let mut window = open_long();
    window.focus(&chapter("00-toc"));
    window.press(Key::End);
    let last = section(&far(CHAPTERS - 1, SECTIONS - 1));
    assert_eq!(window.focused(), last);
    assert!(in_view(&window, &last));
    window.press(Key::Up);
    assert_eq!(window.focused(), section(&far(CHAPTERS - 1, SECTIONS - 2)));
    window.press(Key::Home);
    assert_eq!(window.focused(), chapter("00-toc"));
    assert!(in_view(&window, &chapter("00-toc")));
    for at in 0..SECTIONS {
        window.press(Key::Down);
        assert_eq!(window.focused(), section(&far(0, at)));
        assert!(in_view(&window, &section(&far(0, at))));
    }
}

#[test]
fn left_goes_to_a_chapter_that_has_scrolled_away() {
    let mut window = open_long();
    window.act(|state, tx| store::select(state, tx, Some(&far(3, 19)), true));
    window.rest();
    window.focus(&section(&far(3, 19)));
    window.press(Key::Left);
    window.rest();
    assert_eq!(window.focused(), chapter("03-toc"));
    assert!(in_view(&window, &chapter("03-toc")));
}

#[test]
fn typing_the_first_letters_of_a_title_goes_to_it() {
    let mut window = open_long();
    window.focus(&chapter("00-toc"));
    for char in "Sec7x1".chars() {
        window.app.key(rune::KeyEvent { key: letter(char), mods: Mods::NONE });
        window.app.frame(1.0 / 60.0);
    }
    window.rest();
    assert_eq!(window.focused(), section(&far(7, 1)));
    assert!(in_view(&window, &section(&far(7, 1))));
}

#[test]
fn a_selection_made_elsewhere_is_scrolled_into_view() {
    let mut window = open_long();
    let row = section(&far(9, 4));
    assert!(!window.shows(&row));
    window.act(|state, tx| store::select(state, tx, Some(&far(9, 4)), true));
    window.rest();
    assert!(in_view(&window, &row) && window.see(&row).is("selected"));

    window.act(|state, tx| store::set_layout(state, tx, Layout::Page));
    window.act(store::toggle_contents);
    window.rest();
    window.act(|state, tx| store::select(state, tx, Some(&far(4, 9)), true));
    window.act(store::toggle_contents);
    window.rest();
    assert!(in_view(&window, &section(&far(4, 9))), "the column opens away from the selection");
}

#[test]
fn the_focused_row_and_the_one_renamed_are_kept_while_they_are_out_of_sight() {
    let mut window = open_long();
    let row = section(&far(1, 2));
    window.focus(&row);
    scroll(&mut window, 4000.0);
    assert!(!in_view(&window, &row));
    window.press(Key::Down);
    assert_eq!(window.focused(), section(&far(1, 3)));
    assert!(in_view(&window, &section(&far(1, 3))));

    let mut window = open_long();
    window.tap("actions-chapter:00-toc");
    window.tap("actions-menu-chapter:00-toc/rename");
    scroll(&mut window, 4000.0);
    assert!(!in_view(&window, &chapter("00-toc")));
    window.write("x");
    window.press(Key::Enter);
    let changes = sent_changes(&window);
    assert!(matches!(changes.as_slice(), [Request::RenameFile { to, .. }] if to.contains('x')), "{changes:?}");
}

#[test]
fn folding_everything_from_deep_down_keeps_a_row_in_reach() {
    let mut window = open_long();
    window.focus(&chapter("00-toc"));
    window.press(Key::End);
    window.act(|state, _| {
        state.spec =
            std::sync::Arc::new(SpecWorkspace::build(&[SpecFile { path: "a.md".into(), content: "# One\n".into(), hash: "h".into(), mtime_ms: 0.0 }], None))
    });
    window.rest();
    assert_eq!(drawn(&window), [0]);
    window.focus("new-chapter");
    window.press(Key::Tab);
    assert_eq!(window.focused(), chapter("a"));
}

#[test]
fn a_chapter_in_a_folder_has_keys_of_its_own() {
    let mut window = open_over(Fake::desktop(&[("sub/a.md", "# Deep\n\n## Down\n\nText.\n"), ("sub/50%.md", "# Half\n\n## Rest\n\nText.\n")]));
    window.tap(&section("sub/a#down"));
    assert_eq!(window.app.state.selected.as_deref(), Some("sub/a#down"));
    window.tap("fold-sub%2F50%25");
    assert_eq!(listed(&window), ["Half", "Deep", "Down"]);
    window.tap("actions-chapter:sub%2Fa");
    window.tap("actions-menu-chapter:sub%2Fa/rename");
    assert_eq!(window.focused(), "chapter-file-name");
}
