use rune::{Cx, El, Key};
use sakuban_core::{Run, RunStatus, SectionStatus};
use sakuban_ui::document::{READING_LINE, SECTION_ACTIONS, focus_selected, section_key};
use sakuban_ui::state::{Layout, MarginTab};
use sakuban_ui::{AppState, document, kit, store};

use super::page::{COMMAND, Page};
use crate::support::{Fake, finished_run, run};

const HEIGHT: f32 = 700.0;
const ENGINE: &str = "Opening words.\n\n# Engine <!-- section:id=\"engine\" status=\"ready\" -->\n\nParts of [[#usage]].\n\n## Runs\n\nMany <b>runs</b> and [a script](javascript:alert(1)).\n\n### Usage\n\nCounts, as in [[#runs|the runs]] and [[#nowhere]].\n\n## Limits\n\nFew.\n";

fn shown(state: &AppState, cx: &mut Cx<AppState>) -> El {
    kit::root(state, cx, document::view)
}

fn over(fake: Fake) -> Page {
    Page::showing(shown, fake, (1000.0, HEIGHT))
}

fn engine() -> Page {
    over(Fake::desktop(&[("01-engine.md", ENGINE), ("02-notes.md", "Only words.\n")]))
}

fn long() -> Page {
    let files: Vec<(String, String)> = (0..12)
        .map(|chapter| {
            let sections: String = (0..25)
                .map(|at| {
                    format!("## Part {chapter} {at}\n\n{}\n\n", "Words that fill the page and wrap over a few lines. ".repeat(1 + (chapter * 7 + at * 5) % 9))
                })
                .collect();
            (format!("{chapter:02}-chapter.md"), format!("# Chapter {chapter}\n\nSee [[11-chapter#part-11-20]].\n\n{sections}"))
        })
        .collect();
    let files: Vec<(&str, &str)> = files.iter().map(|(path, content)| (path.as_str(), content.as_str())).collect();
    over(Fake::desktop(&files))
}

fn key(id: &str) -> String {
    section_key(&format!("01-engine#{id}"))
}

fn select(page: &mut Page, reference: &str) {
    page.act(|state, tx| store::select(state, tx, Some(reference), true));
}

fn part(chapter: usize, at: usize) -> String {
    format!("{chapter:02}-chapter#part-{chapter}-{at}")
}

fn top(page: &Page, reference: &str) -> f32 {
    page.at(&section_key(reference))[1]
}

fn sections(page: &Page) -> Vec<String> {
    page.app.elements().into_iter().filter_map(|element| element.key).filter(|key| key.starts_with("section:")).collect()
}

#[test]
fn every_chapter_is_drawn_in_order_as_one_page_without_markers() {
    let page = engine();
    let order: Vec<f32> = ["rule:01-engine", "preamble:01-engine", &key("engine"), &key("runs"), &key("usage"), &key("limits"), "rule:02-notes"]
        .into_iter()
        .map(|key| page.at(key)[1])
        .collect();
    assert!(order.is_sorted() && order[0] < order[6], "{order:?}");
    assert!(page.says("01-engine.md") && page.says("Opening words.") && page.says("Add a section"));
    assert!(!page.says("section:id"));
    let level = |name: &str| page.seen().into_iter().find(|seen| seen.role == "heading" && seen.name.contains(name)).is_some();
    assert!(["Engine", "Runs", "Usage", "Limits"].into_iter().all(level));
    assert_eq!(page.app.duplicate_keys(), []);
}

#[test]
fn html_and_script_links_in_the_text_stay_text() {
    let page = engine();
    assert!(page.says("Many <b>runs</b>"));
    assert!(!page.is_built("javascript:alert(1)"));
}

#[test]
fn links_carry_the_title_of_their_section_their_own_words_or_say_that_they_are_broken() {
    let page = engine();
    let links: Vec<String> = page.seen().into_iter().filter(|seen| seen.role == "link").map(|seen| seen.name).collect();
    assert_eq!(links, ["Usage", "the runs", "#nowhere"]);
}

#[test]
fn a_press_selects_a_section_and_a_link_goes_to_its_section() {
    let mut page = engine();
    page.click("title");
    assert_eq!(page.app.state.selected.as_deref(), Some("01-engine#engine"));
    let selected = page.see(&key("engine"));
    assert_eq!((selected.role.as_str(), selected.name.as_str()), ("region", "Engine"));
    page.app.click("sakuban-link:0");
    page.settle();
    assert_eq!(page.app.state.selected.as_deref(), Some("01-engine#usage"));
}

#[test]
fn a_plain_click_on_the_words_selects_and_a_drag_over_them_copies_them_instead() {
    let mut page = engine();
    let clipboard = rune::clipboard::memory();
    page.app.use_clipboard(&clipboard);
    let words = |page: &Page, id: &str| {
        let inside = format!("{}/", key(id));
        let texts: Vec<[f32; 4]> = page
            .app
            .elements()
            .into_iter()
            .filter(|element| element.path.contains(&inside) && element.path.contains("/text/"))
            .map(|element| element.rect)
            .collect();
        texts.into_iter().max_by(|a, b| a[1].total_cmp(&b[1])).unwrap()
    };
    let [x, y, _, height] = words(&page, "limits");
    let middle = y + height / 2.0;
    page.press_at((x + 8.0, middle), 1);
    assert_eq!(page.app.state.selected.as_deref(), Some("01-engine#limits"));

    let [x, y, _, height] = words(&page, "limits");
    let (from, middle) = ((x + 0.5, y + height / 2.0), y + height / 2.0);
    page.act(|state, tx| store::select(state, tx, Some("01-engine#engine"), false));
    page.app.pointer_move(from.0, from.1);
    page.app.pointer_down(from.0, from.1);
    for step in 1..=10_u8 {
        page.app.pointer_move(from.0 + 8.0 * f32::from(step), middle);
        page.app.frame(1.0 / 60.0);
    }
    page.app.pointer_up(from.0 + 80.0, middle);
    page.settle();
    assert_eq!(page.app.selected_text().as_deref(), Some("Few."));
    assert_eq!(page.app.state.selected.as_deref(), Some("01-engine#engine"), "a drag selects words, not the section");
    page.press_with(Key::Command('c'), COMMAND);
    assert_eq!(clipboard.text().as_deref().map(String::as_str), Some("Few."));
}

#[test]
fn the_selection_marks_what_stands_above_it_and_what_lies_beneath() {
    let mut page = engine();
    select(&mut page, "01-engine#runs");
    assert!(page.within(&key("engine"), "rail-lineage"));
    assert!(page.within(&key("runs"), "rail-selected"));
    assert!(page.within(&key("usage"), "rail-within"));
    assert!(["rail-lineage", "rail-within", "rail-selected"].into_iter().all(|rail| !page.within(&key("limits"), rail)));
}

#[test]
fn the_line_beside_a_section_is_thicker_while_the_section_is_edited() {
    let mut page = engine();
    let wide = |page: &Page, rail: &str| {
        let ends = format!("/{rail}");
        page.app.elements().into_iter().find(|element| element.path.ends_with(&ends)).map(|element| element.rect[2])
    };
    select(&mut page, "01-engine#runs");
    assert_eq!((wide(&page, "rail-selected"), wide(&page, "rail-editing")), (Some(2.0), None));
    page.act(|state, tx| store::start_editing(state, tx, "01-engine#runs"));
    assert_eq!((wide(&page, "rail-selected"), wide(&page, "rail-editing")), (None, Some(3.0)));
    select(&mut page, "01-engine#limits");
    assert_eq!((wide(&page, "rail-selected"), wide(&page, "rail-editing")), (Some(2.0), None));
}

#[test]
fn highlighting_dims_every_section_outside_the_context() {
    let mut page = engine();
    select(&mut page, "01-engine#usage");
    let opacity = |page: &Page, id: &str| page.app.presented(&format!("{}/surface", key(id))).unwrap().1;
    assert_eq!(opacity(&page, "limits"), 1.0);
    page.act(store::toggle_context_highlight);
    assert!((opacity(&page, "limits") - 0.28).abs() < 0.01, "{}", opacity(&page, "limits"));
    assert_eq!((opacity(&page, "usage"), opacity(&page, "engine")), (1.0, 1.0));
}

#[test]
fn a_double_click_opens_the_editor_in_the_type_of_the_page_and_never_while_reading() {
    let mut page = engine();
    let at = |page: &Page| {
        let [x, y, _, height] = page.at(&key("limits"));
        (x + 90.0, y + height - 14.0)
    };
    page.act(|state, tx| store::set_read_only(state, tx, true));
    page.press_at(at(&page), 2);
    assert!(page.app.state.editing.is_none());
    page.act(|state, tx| store::set_read_only(state, tx, false));
    let before = page.at(&key("limits"));
    page.press_at(at(&page), 2);
    assert_eq!(page.app.state.editing_ref(), Some("01-engine#limits"));
    assert_eq!((page.focused().as_str(), page.app.state.draft.body.text.as_str()), ("draft-body", "Few."));
    assert_eq!(page.at(&key("limits"))[1], before[1], "the section stays where it was");
    page.press_at((page.at("draft-title")[0] + 4.0, page.at("draft-title")[1] + 4.0), 1);
    assert_eq!(page.focused(), "draft-title");
}

#[test]
fn only_the_selected_section_has_buttons_and_none_has_while_reading() {
    let mut page = engine();
    let buttons = ["section-run", "section-edit", "section-more", "keys"];
    let holders = |page: &Page, part: &str| ["engine", "runs", "usage", "limits"].into_iter().filter(|id| page.within(&key(id), part)).collect::<Vec<_>>();
    assert!(buttons.into_iter().all(|part| holders(&page, part).is_empty()));
    select(&mut page, "01-engine#runs");
    assert!(buttons.into_iter().all(|part| holders(&page, part) == ["runs"]));
    for (button, name) in [("section-run", "Run this section"), ("section-edit", "Edit this section"), ("section-more", "More actions")] {
        assert_eq!(page.see(button).name, name);
    }
    page.act(|state, tx| store::set_read_only(state, tx, true));
    assert!(buttons.into_iter().all(|part| holders(&page, part).is_empty()));
    assert!(!page.says("Add a section") && !page.is_built("raw-text"));
}

#[test]
fn the_buttons_run_edit_and_open_the_menu() {
    let mut page = engine();
    select(&mut page, "01-engine#runs");
    page.act(|state, _| state.margin_open = false);
    page.click("section-run");
    assert_eq!((page.app.state.margin_open, page.app.state.margin_tab), (true, MarginTab::Runs));
    page.click("section-more");
    assert!(page.app.state.popup_open(SECTION_ACTIONS) && page.says("Add section below"));
    page.press(Key::Escape);
    page.click("section-edit");
    assert_eq!(page.app.state.editing_ref(), Some("01-engine#runs"));
}

#[test]
fn escape_from_the_menu_opened_by_key_gives_the_focus_back_to_the_section() {
    let mut page = engine();
    select(&mut page, "01-engine#runs");
    page.act(|state, tx| focus_selected(state, tx));
    assert_eq!(page.focused(), key("runs"));
    page.act(|state, _| state.open_popup(SECTION_ACTIONS));
    page.press(Key::Escape);
    assert!(!page.app.state.popup_open(SECTION_ACTIONS));
    assert_eq!(page.focused(), key("runs"));
}

#[test]
fn the_status_stands_beside_the_heading_and_so_does_what_the_runs_did() {
    let of = |id: &str, status| Run { section_ref: "01-engine#runs".into(), status, ..run(id) };
    let mut page =
        over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![of("one", RunStatus::Succeeded), of("two", RunStatus::Failed), finished_run("three")]));
    assert_eq!(page.app.state.spec.section("01-engine#engine").unwrap().status, Some(SectionStatus::Ready));
    assert!(page.says("ready"));
    let runs = page.see("runs");
    assert!(runs.name.starts_with("3 runs · ") || runs.name.starts_with("2 runs · "), "{runs:?}");
    page.act(|state, _| state.margin_open = false);
    page.click("runs");
    assert_eq!((page.app.state.selected.as_deref(), page.app.state.margin_open), (Some("01-engine#runs"), true));
}

#[test]
fn a_chapter_without_sections_offers_its_first_one() {
    let mut page = engine();
    page.click("add-section");
    assert!(page.fake.on_disk("02-notes.md").unwrap().contains("# "));
    assert!(page.app.state.editing_ref().is_some_and(|reference| reference.starts_with("02-notes#")));
    assert_eq!(page.focused(), "draft-title");
}

#[test]
fn only_the_rows_near_the_view_are_built_wherever_it_stands() {
    let mut page = long();
    for reference in [part(0, 1), part(6, 12), part(11, 24)] {
        select(&mut page, &reference);
        let built = sections(&page);
        assert!(built.contains(&section_key(&reference)));
        assert!((4..120).contains(&built.len()), "{} of 312", built.len());
    }
}

#[test]
fn every_section_the_selection_moves_to_lands_at_the_reading_line() {
    let mut page = long();
    for (chapter, at) in [(9, 3), (2, 20), (5, 0), (0, 5), (11, 2), (4, 24)] {
        let reference = part(chapter, at);
        select(&mut page, &reference);
        assert!((top(&page, &reference) - READING_LINE).abs() <= 1.0, "{reference} is at {}", top(&page, &reference));
        assert_eq!(page.app.state.viewed.as_deref(), Some(reference.as_str()));
        page.wait(1.0);
        assert!((top(&page, &reference) - READING_LINE).abs() <= 1.0, "{reference} stays");
    }
}

#[test]
fn a_section_that_already_shows_in_the_upper_part_stays_where_it_is() {
    let mut page = long();
    select(&mut page, &part(3, 4));
    let mut next = 4;
    while top(&page, &part(3, next + 1)) < HEIGHT * 0.6 {
        next += 1;
    }
    assert!(next > 4);
    let before = top(&page, &part(3, next));
    select(&mut page, &part(3, next));
    assert_eq!(top(&page, &part(3, next)), before);
}

#[test]
fn walking_down_the_page_brings_each_section_into_view() {
    let mut page = long();
    select(&mut page, &part(1, 0));
    for _ in 0..40 {
        page.act(|state, tx| store::move_selection(state, tx, sakuban_core::NavDirection::Next));
        let selected = page.app.state.selected.clone().unwrap();
        let at = top(&page, &selected);
        assert!((-1.0..HEIGHT * 0.6).contains(&at), "{selected} is at {at}");
    }
}

#[test]
fn a_link_lands_on_a_section_that_was_not_built() {
    let mut page = long();
    assert!(!page.is_built(&section_key("11-chapter#part-11-20")));
    page.click("sakuban-link:0");
    assert_eq!(page.app.state.selected.as_deref(), Some("11-chapter#part-11-20"));
    assert!((top(&page, "11-chapter#part-11-20") - READING_LINE).abs() <= 1.0);
}

#[test]
fn the_reader_can_always_take_over_from_a_reveal() {
    let mut page = long();
    select(&mut page, &part(3, 4));
    page.app.update(|state, tx| store::select(state, tx, Some(&part(3, 8)), true));
    for _ in 0..4 {
        page.app.frame(1.0 / 60.0);
    }
    page.wheel(-2000.0);
    page.wait(1.0);
    assert!(!page.is_built(&section_key(&part(3, 8))) || (top(&page, &part(3, 8)) - READING_LINE).abs() > 200.0);
}

#[test]
fn the_section_under_the_line_near_the_top_is_the_one_in_view() {
    let mut page = engine();
    assert_eq!(page.app.state.viewed, None, "a chapter's opening is no section");
    let mut page_down = long();
    select(&mut page_down, &part(7, 7));
    assert_eq!(page_down.app.state.viewed.as_deref(), Some(part(7, 7).as_str()));
    page.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")));
    assert_eq!(page.app.state.viewed, None);
}

#[test]
fn the_page_returns_to_the_selection_when_it_is_shown_again() {
    let mut page = long();
    let reference = part(8, 8);
    select(&mut page, &reference);
    page.act(|state, tx| store::set_layout(state, tx, Layout::Columns));
    page.act(|state, tx| store::set_layout(state, tx, Layout::Page));
    assert!((0.0..HEIGHT * 0.6).contains(&top(&page, &reference)));
}

#[test]
fn the_text_being_written_is_kept_and_takes_keys_while_it_is_out_of_view() {
    let mut page = long();
    let reference = part(1, 3);
    page.act(|state, tx| store::start_editing(state, tx, &reference));
    page.write("One.");
    page.act(|state, tx| store::select(state, tx, Some(&reference), false));
    for _ in 0..10 {
        page.wheel(-3000.0);
    }
    assert!(page.app.state.editing_ref().is_some());
    page.write(" Two.");
    assert!(page.app.state.draft.body.text.ends_with("One. Two."));
}

#[test]
fn an_editor_opened_out_of_view_comes_into_view_and_takes_the_keys() {
    let mut page = long();
    let reference = part(10, 10);
    page.act(|state, tx| store::start_editing(state, tx, &reference));
    assert!((0.0..HEIGHT).contains(&top(&page, &reference)));
    page.write("One.");
    assert!(page.app.state.draft.body.text.ends_with("One."));
}

#[test]
fn a_section_added_below_opens_and_lands_in_view() {
    let mut page = long();
    let reference = part(6, 24);
    page.act(|state, tx| store::add_section(state, tx, &reference, false));
    let edited = page.app.state.editing_ref().unwrap().to_owned();
    assert!((0.0..HEIGHT * 0.6).contains(&top(&page, &edited)), "{}", top(&page, &edited));
    assert_eq!(page.focused(), "draft-title");
}

#[test]
fn writing_makes_the_section_grow_without_moving_what_stands_above_it() {
    let mut page = long();
    let reference = part(5, 5);
    select(&mut page, &reference);
    page.act(|state, tx| store::start_editing(state, tx, &reference));
    let (above, below) = (top(&page, &reference), top(&page, &part(5, 6)));
    for _ in 0..3 {
        page.press(Key::Enter);
    }
    assert_eq!(top(&page, &reference), above);
    assert!(top(&page, &part(5, 6)) > below + 60.0);
}

#[test]
fn the_list_of_links_shows_over_the_page() {
    let mut page = engine();
    page.act(|state, tx| store::start_editing(state, tx, "01-engine#runs"));
    page.write(" [[lim");
    let [_, y, ..] = page.at("draft-links");
    let caret = page.app.input_caret("draft-body").unwrap();
    assert!(y >= caret[1] + caret[3] && y < caret[1] + caret[3] + 12.0, "{y} under {caret:?}");
    page.press(Key::Enter);
    assert!(page.app.state.draft.body.text.ends_with(" [[#limits|Limits]]"));
}

#[test]
fn a_drag_goes_on_from_one_section_into_the_next() {
    let mut page = engine();
    let clipboard = rune::clipboard::memory();
    page.app.use_clipboard(&clipboard);
    let [x, y, ..] = page.at(&key("usage"));
    let [_, below, _, height] = page.at(&key("limits"));
    let (from, to) = ((x + 57.0, y + 60.0), (x + 400.0, below + height - 14.0));
    page.app.pointer_move(from.0, from.1);
    page.app.pointer_down(from.0, from.1);
    for step in 1..=10_u8 {
        let part = f32::from(step) / 10.0;
        page.app.pointer_move(from.0 + (to.0 - from.0) * part, from.1 + (to.1 - from.1) * part);
        page.app.frame(1.0 / 60.0);
    }
    page.app.pointer_up(to.0, to.1);
    page.settle();
    page.press_with(Key::Command('c'), COMMAND);
    let copied = clipboard.text().as_deref().map(String::to_owned).unwrap_or_default();
    let at = |words: &str| copied.find(words).unwrap_or_else(|| panic!("{words} is not in {copied:?}"));
    assert!(at("the runs") < at("Limits") && at("Limits") < at("Few."), "{copied:?}");
}
