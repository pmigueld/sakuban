use rune::{Cx, El, Ime, Key};
use sakuban_core::Request;
use sakuban_ui::document::{EditorPlace, draft_editor};
use sakuban_ui::{AppState, kit, store};

use super::page::{COMMAND, PLAIN, Page, SHIFT};
use crate::support::Fake;

const SHELF: &str = "# Shelf\n\nBooks.\n\n## Loans\n\nWho has what.\n\n### Late\n\nPast due.\n";
const MEMBERS: &str = "# Members\n\nPeople.\n";
const LOANS: &str = "01-shelf#loans";
const TITLE: &str = "draft-title";
const BODY: &str = "draft-body";

fn on_page(state: &AppState, cx: &mut Cx<AppState>) -> El {
    kit::root(state, cx, |state, cx| rune::col().w_full().px(40.0).py(40.0).child(draft_editor(state, cx, EditorPlace::Page)))
}

fn in_a_card(state: &AppState, cx: &mut Cx<AppState>) -> El {
    kit::root(state, cx, |state, cx| rune::col().w(300.0).child(draft_editor(state, cx, EditorPlace::Card)))
}

fn nothing_open() -> Page {
    Page::showing(on_page, Fake::desktop(&[("01-shelf.md", SHELF), ("02-members.md", MEMBERS)]), (900.0, 700.0))
}

fn editing(reference: &str) -> Page {
    let mut page = nothing_open();
    page.act(|state, tx| store::start_editing(state, tx, reference));
    page
}

fn first_card() -> Page {
    let mut page = Page::showing(in_a_card, Fake::desktop(&[]), (900.0, 700.0));
    page.act(store::open_first_card);
    page
}

fn shelf(page: &Page) -> String {
    page.fake.on_disk("01-shelf.md").unwrap()
}

fn fields(page: &Page) -> (String, String) {
    (page.app.state.draft.title.text.clone(), page.app.state.draft.body.text.clone())
}

#[test]
fn the_title_and_the_text_are_apart_with_the_level_the_tree_gives() {
    let page = editing(LOANS);
    assert_eq!(fields(&page), ("Loans".into(), "Who has what.".into()));
    assert_eq!((page.see(TITLE).name, page.see(BODY).name), ("Title".into(), "Text".into()));
    assert!(page.says("H2"));
}

#[test]
fn the_caret_starts_at_the_end_of_the_text_of_a_section_that_has_a_title() {
    let mut page = editing(LOANS);
    assert_eq!(page.focused(), BODY);
    page.write(" Yes.");
    assert_eq!(fields(&page).1, "Who has what. Yes.");
}

#[test]
fn a_new_section_starts_with_its_placeholder_title_chosen_so_writing_replaces_it() {
    let mut page = nothing_open();
    page.act(|state, tx| store::add_section(state, tx, LOANS, false));
    assert_eq!(page.focused(), TITLE);
    page.write("Fines");
    assert_eq!(fields(&page).0, "Fines");
}

#[test]
fn return_moves_from_the_title_to_the_start_of_the_text() {
    let mut page = editing(LOANS);
    page.click(TITLE);
    page.press(Key::Enter);
    assert_eq!(page.focused(), BODY);
    page.write("So: ");
    assert_eq!(fields(&page), ("Loans".into(), "So: Who has what.".into()));
}

#[test]
fn a_line_break_never_gets_into_the_title() {
    for (mods, broken) in [(SHIFT, false), (PLAIN, false)] {
        let mut page = editing(LOANS);
        page.click(TITLE);
        page.press_with(Key::Enter, mods);
        assert_eq!(fields(&page).0.contains('\n'), broken);
    }
    let mut page = editing(LOANS);
    page.click(TITLE);
    page.press_with(Key::Command('a'), COMMAND);
    page.app.ime(Ime::Commit("Paid\nloans\r\nonly".into()));
    page.settle();
    assert_eq!(fields(&page).0, "Paid loans only");
    page.press_with(Key::Command('z'), COMMAND);
    assert_eq!(fields(&page).0, "Loans");
}

#[test]
fn the_down_arrow_leaves_the_title_only_from_its_end_and_the_up_arrow_the_text_only_from_its_start() {
    let mut page = editing(LOANS);
    page.click(TITLE);
    page.press(Key::Home);
    page.press(Key::Down);
    assert_eq!(page.focused(), TITLE);
    page.press(Key::End);
    page.press(Key::Down);
    assert_eq!(page.focused(), BODY);
    page.press(Key::Right);
    page.press(Key::Up);
    assert_eq!(page.focused(), BODY);
    page.press(Key::Home);
    page.press(Key::Up);
    assert_eq!(page.focused(), TITLE);
    page.write("!");
    assert_eq!(fields(&page).0, "Loans!");
}

#[test]
fn backspace_in_an_empty_text_goes_back_to_the_title() {
    let mut page = editing(LOANS);
    page.press_with(Key::Command('a'), COMMAND);
    page.press(Key::Backspace);
    assert_eq!((page.focused().as_str(), fields(&page).1.as_str()), (BODY, ""));
    page.press(Key::Backspace);
    assert_eq!((page.focused().as_str(), fields(&page).0.as_str()), (TITLE, "Loans"));
}

#[test]
fn both_ways_to_save_write_the_title_and_the_text_from_either_field() {
    for key in [Key::Enter, Key::Command('s')] {
        for field in [TITLE, BODY] {
            let mut page = editing(LOANS);
            page.write(" Yes.");
            page.click(field);
            page.press_with(key.clone(), COMMAND);
            assert_eq!(shelf(&page), SHELF.replace("Who has what.", "Who has what. Yes."), "{key:?} in {field}");
            assert!(page.app.state.editing.is_none());
        }
    }
}

#[test]
fn return_and_tab_in_the_text_do_what_they_do_in_any_text() {
    let mut page = editing(LOANS);
    page.press(Key::Enter);
    page.write("More.");
    assert_eq!(fields(&page).1, "Who has what.\nMore.");
    page.press(Key::Tab);
    assert_eq!((page.focused().as_str(), fields(&page).1.as_str()), ("draft-save", "Who has what.\nMore."));
}

#[test]
fn what_was_typed_can_be_taken_back_in_the_field() {
    let mut page = editing(LOANS);
    page.write(" Yes.");
    page.press_with(Key::Command('z'), COMMAND);
    assert_eq!(fields(&page).1, "Who has what.");
    assert!(!store::has_unsaved_text(&page.app.state));
}

#[test]
fn a_composition_keeps_return_and_escape_for_itself() {
    let mut page = editing(LOANS);
    page.app.ime(Ime::Preedit("ほん".into(), None, Vec::new()));
    page.settle();
    page.press(Key::Escape);
    page.press(Key::Enter);
    assert!(page.app.state.editing.is_some());
    page.app.ime(Ime::Commit("本".into()));
    page.settle();
    assert_eq!(fields(&page).1.trim_end(), "Who has what.本");
}

#[test]
fn the_fields_hold_still_while_the_text_is_on_its_way() {
    let mut page = editing(LOANS);
    page.write(" Yes.");
    page.fake.hold_writes();
    page.press_with(Key::Enter, COMMAND);
    assert!(page.see("draft-save").name.contains("Saving…"));
    page.write("lost");
    page.press(Key::Escape);
    assert_eq!(fields(&page).1, "Who has what. Yes.");
    page.fake.release(0);
    page.settle();
    assert!(page.app.state.editing.is_none() && shelf(&page).contains("Who has what. Yes."));
}

#[test]
fn a_refused_text_stays_with_the_reason_and_the_caret() {
    let mut page = editing(LOANS);
    page.write(" Yes.");
    page.fake.fail_next_write("The disk is full.");
    page.press_with(Key::Enter, COMMAND);
    let note = page.see("draft-note");
    assert!(note.role == "alert" && note.name.contains("Not saved.") && note.name.contains("The disk is full."), "{note:?}");
    assert_eq!(page.focused(), BODY);
    page.write(" Still.");
    assert_eq!(fields(&page).1, "Who has what. Yes. Still.");
    assert!(page.find("draft-note").is_none());
}

#[test]
fn it_asks_for_a_title_rather_than_saving_without_one() {
    let mut page = editing(LOANS);
    page.click(TITLE);
    page.press_with(Key::Command('a'), COMMAND);
    page.press(Key::Backspace);
    page.click("draft-save");
    let note = page.see("draft-note");
    assert_eq!((note.role.as_str(), note.name.as_str()), ("alert", "Give it a title first."));
    assert_eq!((page.focused().as_str(), shelf(&page).as_str()), (TITLE, SHELF));
    assert!(page.see(TITLE).is("invalid"), "{:?}", page.see(TITLE));
}

#[test]
fn escape_closes_at_once_when_nothing_was_typed() {
    let mut page = editing(LOANS);
    page.press(Key::Escape);
    assert!(page.app.state.editing.is_none());
}

#[test]
fn escape_asks_once_and_the_second_escape_discards() {
    let mut page = editing(LOANS);
    page.write(" Yes.");
    page.press(Key::Escape);
    assert_eq!(page.see("draft-bar").role, "alert");
    assert!(page.says("Discard what you wrote?") && page.find("draft-save").is_none());
    page.press(Key::Escape);
    assert!(page.app.state.editing.is_none());
    assert_eq!(shelf(&page), SHELF);
}

#[test]
fn writing_on_answers_the_question() {
    let mut page = editing(LOANS);
    page.write(" Yes.");
    page.press(Key::Escape);
    page.write(" On.");
    assert!(page.find("draft-save").is_some());
    assert_eq!(fields(&page).1, "Who has what. Yes. On.");
}

#[test]
fn keeping_the_text_returns_to_the_field_it_was_written_in() {
    for field in [TITLE, BODY] {
        let mut page = editing(LOANS);
        page.click(field);
        page.press(Key::End);
        page.write("!");
        page.press(Key::Escape);
        page.click("draft-keep");
        assert_eq!(page.focused(), field);
        assert!(page.find("draft-save").is_some());
    }
}

#[test]
fn the_discard_button_asks_first_and_the_caret_goes_back_to_the_text() {
    let mut page = editing(LOANS);
    page.write(" Yes.");
    page.click("draft-discard");
    assert_eq!((page.see("draft-bar").role.as_str(), page.focused().as_str()), ("alert", BODY));
    page.click("draft-discard-now");
    assert!(page.app.state.editing.is_none());
    assert_eq!(shelf(&page), SHELF);
}

#[test]
fn the_buttons_take_escape_and_command_return_as_the_fields_do() {
    let mut page = editing(LOANS);
    page.write(" Yes.");
    page.press(Key::Tab);
    assert_eq!(page.focused(), "draft-save");
    page.press(Key::Escape);
    assert_eq!((page.see("draft-bar").role.as_str(), page.focused().as_str()), ("alert", BODY));
    page.click("draft-keep");
    page.press(Key::Tab);
    page.press(Key::Tab);
    assert_eq!(page.focused(), "draft-discard");
    page.press_with(Key::Enter, COMMAND);
    assert!(page.app.state.editing.is_none());
    assert!(shelf(&page).contains("Who has what. Yes."));
}

#[test]
fn the_first_card_cannot_be_closed_while_it_is_empty() {
    let mut page = first_card();
    assert_eq!(page.focused(), TITLE);
    assert!(page.find("draft-discard").is_none() && !page.says("H1"));
    page.press(Key::Escape);
    assert!(page.app.state.editing.is_some() && page.find("draft-save").is_some());
}

#[test]
fn the_first_card_asks_before_it_drops_what_was_written_and_becomes_the_first_chapter() {
    let mut page = first_card();
    page.write("Library");
    page.press(Key::Escape);
    assert!(page.says("Discard what you wrote?"));
    page.click("draft-keep");
    page.press(Key::Enter);
    page.write("Lends [[books");
    assert!(page.find("draft-links").is_none());
    page.press_with(Key::Enter, COMMAND);
    let written = page.fake.writes();
    assert_eq!(written.len(), 1);
    assert!(written[0].1.starts_with("# Library") && written[0].1.contains("Lends [[books"), "{written:?}");
}

#[test]
fn brackets_offer_sections_and_the_chosen_link_goes_into_the_text() {
    let mut page = editing(LOANS);
    page.write(" See [[mem");
    let list = page.see("draft-links");
    assert_eq!((list.role.as_str(), list.name.as_str()), ("list-box", "Link to a section"));
    page.press(Key::Enter);
    assert_eq!(fields(&page).1, "Who has what. See [[02-members#members|Members]]");
    page.write(".");
    assert_eq!(fields(&page).1, "Who has what. See [[02-members#members|Members]].");
    assert!(page.find("draft-links").is_none());
    let marked = page.fake.on_disk("02-members.md").unwrap();
    assert!(marked.contains("section:id=\"members\""), "{marked}");
}

#[test]
fn a_link_in_the_same_chapter_leaves_the_chapter_out_and_the_arrows_go_round() {
    let mut page = editing(LOANS);
    page.write(" [[l");
    let picked = |page: &Page| page.seen().into_iter().filter(|seen| seen.role == "list-box-option").position(|seen| seen.is("selected"));
    let count = page.seen().iter().filter(|seen| seen.role == "list-box-option").count();
    assert_eq!((picked(&page), count), (Some(0), 3));
    page.press(Key::Up);
    assert_eq!(picked(&page), Some(2));
    page.press(Key::Down);
    page.press(Key::Down);
    assert_eq!(picked(&page), Some(1));
    page.press(Key::Tab);
    assert_eq!(fields(&page).1, "Who has what. [[#late|Late]]");
    assert_eq!(page.focused(), BODY);
}

#[test]
fn a_press_on_an_offered_section_writes_its_link_where_the_caret_is() {
    let mut page = editing(LOANS);
    page.press(Key::Home);
    page.write("[[late");
    page.click("draft-link-0");
    assert_eq!((fields(&page).1.as_str(), page.focused().as_str()), ("[[#late|Late]]Who has what.", BODY));
}

#[test]
fn escape_closes_the_list_without_asking_about_the_text_until_more_is_typed() {
    let mut page = editing(LOANS);
    page.write(" [[l");
    page.press(Key::Escape);
    assert!(page.find("draft-links").is_none() && page.find("draft-save").is_some());
    page.write("a");
    assert!(page.find("draft-links").is_some());
}

#[test]
fn a_change_on_disk_while_writing_is_refused_with_its_reason() {
    let mut page = editing(LOANS);
    page.write(" Yes.");
    page.fake.change("01-shelf.md", &SHELF.replace("Who has what.", "Someone else wrote."));
    page.settle();
    assert_eq!(fields(&page).1, "Who has what. Yes.");
    page.press_with(Key::Enter, COMMAND);
    assert!(page.see("draft-note").name.contains("changed on disk while you were editing"));
    assert!(shelf(&page).contains("Someone else wrote."));
    assert!(!page.fake.sent().iter().any(|request| matches!(request, Request::WriteFile { .. })));
}
