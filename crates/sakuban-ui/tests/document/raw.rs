use rune::{Cx, El, Key};
use sakuban_ui::state::{Layout, View};
use sakuban_ui::{AppState, document, kit, store};

use super::page::{COMMAND, Page};
use crate::support::Fake;

const ENGINE: &str = "# Engine\n\nParts.\n\n## Runs\n\nMany.\n";
const TYPED: &str = "More.\n# Engine\n\nParts.\n\n## Runs\n\nMany.\n";
const SOURCE: &str = "draft-body";

fn shown(state: &AppState, cx: &mut Cx<AppState>) -> El {
    kit::root(state, cx, document::view)
}

fn open() -> Page {
    let mut page = Page::showing(shown, Fake::desktop(&[("01-engine.md", ENGINE), ("02-other.md", "# Other\n")]), (1000.0, 700.0));
    page.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")));
    page
}

fn typed() -> Page {
    let mut page = open();
    page.write("More.");
    page.press(Key::Enter);
    page
}

fn text(page: &Page) -> &str {
    &page.app.state.draft.body.text
}

fn written(page: &Page) -> Vec<String> {
    page.fake.writes().into_iter().map(|(_, content, _)| content).collect()
}

#[test]
fn the_whole_file_opens_in_the_place_of_its_sections_with_the_caret_at_its_start() {
    let page = open();
    let source = page.see(SOURCE);
    assert_eq!((source.name.as_str(), text(&page), page.focused().as_str()), ("Chapter source", ENGINE, SOURCE));
    assert!(page.says("The whole file, exactly as it is on disk.") && page.see("draft-save").name == "Save chapter");
    assert!(!page.is_built("section:01-engine#runs") && page.is_built("section:02-other#other"));
    assert_eq!(text(&typed()), TYPED);
}

#[test]
fn it_is_saved_once_when_the_keys_are_pressed_twice() {
    for key in [Key::Enter, Key::Command('s')] {
        let mut page = typed();
        page.press_with(key.clone(), COMMAND);
        page.press_with(key, COMMAND);
        assert_eq!(written(&page), [TYPED]);
        assert!(page.app.state.editing.is_none() && page.is_built("section:01-engine#runs"));
    }
}

#[test]
fn escape_closes_it_unchanged_and_asks_once_when_it_was_changed() {
    let mut page = open();
    page.press(Key::Escape);
    assert!(page.app.state.editing.is_none());

    let mut page = typed();
    page.press(Key::Escape);
    assert!(page.says("Discard what you wrote?") && text(&page) == TYPED);
    page.click("draft-keep");
    assert!(!page.says("Discard what you wrote?") && page.focused() == SOURCE);
    page.press(Key::Escape);
    page.press(Key::Escape);
    assert!(page.app.state.editing.is_none() && written(&page).is_empty());
}

#[test]
fn a_change_on_disk_is_told_at_once_and_never_written_over() {
    let mut page = typed();
    page.fake.change("01-engine.md", "# Engine\n\nOutside.\n");
    page.settle();
    let told = page.see("draft-changed");
    assert!(told.role == "status" && told.name.contains("This file has changed on disk since you opened it"), "{told:?}");
    page.click("draft-save");
    assert!(written(&page).is_empty() && text(&page) == TYPED);
    assert!(page.see("draft-note").name.contains("Not saved. This chapter changed on disk while you were editing"));
    assert!(page.find("draft-changed").is_none());
}

#[test]
fn it_keeps_its_text_while_a_section_elsewhere_is_selected() {
    let mut page = typed();
    page.act(|state, tx| store::select(state, tx, Some("02-other#other"), true));
    assert!(text(&page) == TYPED && written(&page).is_empty());
}

#[test]
fn it_is_saved_before_anything_takes_its_place() {
    type Leave = (fn(&mut AppState, &mut rune::Tx), fn(&AppState) -> bool);
    let ways: [Leave; 3] = [
        (|state, tx| store::set_layout(state, tx, Layout::Columns), |state| state.layout == Layout::Columns),
        (|state, tx| store::set_view(state, tx, View::Compare), |state| state.view == View::Compare),
        (|state, tx| store::start_editing(state, tx, "02-other#other"), |state| state.editing_ref() == Some("02-other#other")),
    ];
    for (leave, landed) in ways {
        let mut page = typed();
        page.act(leave);
        assert_eq!(written(&page), [TYPED]);
        assert!(page.app.state.raw_chapter_key().is_none() && landed(&page.app.state));
    }
}

#[test]
fn it_stays_open_when_the_save_that_leaving_asked_for_is_refused() {
    let mut page = typed();
    page.fake.fail_next_write("The disk is full");
    page.act(|state, tx| store::set_view(state, tx, View::Compare));
    assert_eq!((page.app.state.view, text(&page)), (View::Document, TYPED));
    assert!(page.see("draft-note").name.contains("The disk is full"));
}

#[test]
fn its_button_is_pressed_while_it_is_open_and_saves_and_closes_it() {
    let mut page = open();
    let pressed = page.seen().into_iter().find(|seen| seen.name == "Edit this chapter as raw text").unwrap();
    assert!(pressed.is("pressed") || pressed.is("checked"), "{pressed:?}");
    page.write("More.");
    page.press(Key::Enter);
    page.click("raw-text");
    assert_eq!(written(&page), [TYPED]);
    assert!(page.app.state.editing.is_none());
}

#[test]
fn it_is_saved_before_reading_mode_which_never_draws_it() {
    let mut page = typed();
    page.act(|state, tx| store::set_read_only(state, tx, true));
    assert!(page.app.state.read_only && written(&page) == [TYPED]);
    assert!(!page.is_built(SOURCE) && !page.is_built("raw-text"));
}

#[test]
fn it_closes_with_a_notice_when_its_file_is_deleted() {
    let mut page = typed();
    page.act(|state, tx| store::delete_chapter(state, tx, "01-engine"));
    assert!(page.app.state.editing.is_none());
    let said: Vec<&str> = page.app.state.notices.iter().map(|notice| notice.text.as_str()).collect();
    assert!(said.contains(&"The chapter you were editing is no longer in the folder, so what you typed was not saved."), "{said:?}");
}

#[test]
fn the_caret_and_the_buttons_stay_in_sight_in_a_long_file() {
    let long: String = (0..400).map(|at| format!("Line {at} of the file.\n\n")).collect();
    let mut page = Page::showing(shown, Fake::desktop(&[("01-long.md", &long)]), (1000.0, 700.0));
    page.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-long")));
    let bottom = |page: &Page| page.app.presented("draft-bar").map(|([_, y, _, height], _)| y + height).unwrap();
    assert!((bottom(&page) - 700.0).abs() < 1.0, "{}", bottom(&page));
    page.press_with(Key::Down, COMMAND);
    page.write("The end.");
    assert!(text(&page).ends_with("The end."));
    let (x, y, height) = page.app.input_caret("draft-body").map(|[x, y, _, height]| (x, y, height)).unwrap();
    assert!(x > 0.0 && y > 0.0 && y + height <= 700.0, "{y} {height}");
}
