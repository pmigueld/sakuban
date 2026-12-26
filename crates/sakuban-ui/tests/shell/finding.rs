use rune::Key;
use sakuban_ui::shell::{Kind, plain_line, search_spec};
use sakuban_ui::state::Overlay;
use sakuban_ui::store;
use serde::Deserialize;

use super::{open, spec_of};

#[derive(Deserialize)]
struct Golden {
    lines: Vec<(String, String)>,
    specs: Vec<Searched>,
}

#[derive(Deserialize)]
struct Searched {
    files: Vec<(String, String)>,
    found: Vec<(String, Vec<[String; 5]>)>,
}

fn golden() -> Golden {
    serde_json::from_str(include_str!("finding.json")).unwrap()
}

#[test]
fn finds_what_the_old_one_found_in_the_same_order_and_words() {
    let golden = golden();
    assert!(golden.specs.iter().map(|searched| searched.found.len()).sum::<usize>() > 400);
    for Searched { files, found } in golden.specs {
        let spec = spec_of(&files);
        for (query, expected) in found {
            let hits: Vec<[String; 5]> = search_spec(&spec, &query, 12)
                .into_iter()
                .map(|hit| {
                    let kind = match hit.kind {
                        Kind::Chapter => "chapter",
                        Kind::Section => "section",
                        Kind::Text => "text",
                    };
                    [kind.into(), hit.reference, hit.title, hit.context, hit.chapter]
                })
                .collect();
            assert_eq!(hits, expected, "{query:?} in {files:?}");
        }
    }
}

#[test]
fn a_line_of_markdown_is_said_as_plainly_as_before() {
    for (line, expected) in golden().lines {
        assert_eq!(plain_line(&line), expected, "{line:?}");
    }
}

#[test]
fn an_exact_title_comes_first_even_after_twelve_chapters_that_start_with_it() {
    let mut files: Vec<(String, String)> = (10..22).map(|at| (format!("{at}-runs-{at}.md"), format!("# Runs {at}\n\nText.\n"))).collect();
    files.push(("90-last.md".into(), "# Last\n\n## Runs\n\nText.\n".into()));
    let hits = search_spec(&spec_of(&files), "runs", 12);
    assert_eq!((hits.len(), hits[0].reference.as_str()), (12, "90-last#runs"));
}

#[test]
fn a_title_section_is_found_by_its_own_id() {
    let files = [("a.md".to_owned(), "# Title <!-- section:id=\"quite-other\" -->\n\nText.\n".to_owned())];
    let hits = search_spec(&spec_of(&files), "quite-other", 12);
    assert_eq!(hits.iter().map(|hit| (hit.kind, hit.reference.as_str())).collect::<Vec<_>>(), [(Kind::Section, "a#quite-other")]);
}

#[test]
fn lists_the_chapters_first_then_what_matches_and_goes_there() {
    let mut window = open();
    window.tap("find");
    assert_eq!(window.focused(), "switcher-query");
    assert_eq!(window.names("list-box-option"), ["Engine, 01-engine.md, Chapter", "Interface, 02-interface.md, Chapter"]);
    window.write("mar");
    assert_eq!(window.names("list-box-option"), ["Margin, 02-interface#margin, Interface"]);
    let before = window.app.state.scroll_nonce;
    window.press(Key::Enter);
    let state = &window.app.state;
    assert_eq!((state.overlay, state.selected.as_deref()), (None, Some("02-interface#margin")));
    assert!(state.scroll_nonce > before);
    assert!(window.focused().ends_with("02-interface#margin"));
}

#[test]
fn the_arrows_choose_a_row_and_a_click_does_too() {
    let mut window = open();
    window.tap("find");
    window.press(Key::Down);
    assert!(window.with_role("list-box-option")[1].is("selected"));
    window.press(Key::Enter);
    assert_eq!(window.app.state.selected.as_deref(), Some("02-interface#interface"));
    window.tap("find");
    window.tap("switcher-chapter:01-engine#engine");
    assert_eq!(window.app.state.selected.as_deref(), Some("01-engine#engine"));
}

#[test]
fn starts_empty_and_on_the_first_row_each_time_and_says_when_nothing_matches() {
    let mut window = open();
    window.tap("find");
    window.press(Key::Down);
    window.press(Key::Escape);
    assert_eq!(window.app.state.overlay, None);
    window.tap("find");
    assert!(window.with_role("list-box-option")[0].is("selected"));
    window.write("zzz");
    assert!(window.names("list-box-option").is_empty() && window.said("Nothing in the specification matches."));
    window.press(Key::Escape);
    window.tap("find");
    assert_eq!(window.names("list-box-option").len(), 2);
}

#[test]
fn enter_never_takes_a_row_that_moved_under_the_highlight() {
    let mut window = open();
    window.tap("find");
    window.press(Key::Down);
    assert!(window.with_role("list-box-option")[1].is("selected"));
    window.fake.change("00-first.md", "# First\n\nText.\n");
    window.rest();
    assert!(window.with_role("list-box-option")[0].is("selected"));
    window.press(Key::Enter);
    assert_eq!(window.app.state.selected.as_deref(), Some("00-first#first"));
}

#[test]
fn keeps_up_with_the_document_while_it_is_open() {
    let mut window = open();
    window.tap("find");
    window.fake.change("03-new.md", "# Newcomer\n\nText.\n");
    window.rest();
    assert_eq!(window.names("list-box-option").len(), 3);
    assert_eq!(window.app.state.overlay, Some(Overlay::Switcher));
}

#[test]
fn the_list_of_shortcuts_follows_reading_mode() {
    let mut window = open();
    window.act(|state, tx| store::set_shortcut_sheet_open(state, tx, true));
    window.rest();
    assert!(window.said("⌘ is Cmd on macOS and Ctrl elsewhere."));
    assert_eq!(window.names("list-item").len(), sakuban_ui::shell::SHORTCUTS.len());
    assert!(window.names("list-item").contains(&"⌘ ⇧ Z or Ctrl Y: Redo it".to_owned()));
    window.act(|state, tx| store::set_read_only(state, tx, true));
    window.rest();
    let reading = window.names("list-item");
    assert!(reading.iter().all(|row| !row.contains("Undo") && !row.contains("Edit the selected")), "{reading:?}");
    window.press(Key::Escape);
    assert_eq!(window.app.state.overlay, None);
}
