use rune::{Cx, El, Key};
use sakuban_core::SectionStatus;
use sakuban_ui::document::{SECTION_ACTIONS, section_menu};
use sakuban_ui::{AppState, kit};

use super::page::Page;
use crate::support::{Fake, run};

const CHAPTER: &str = "# Shelf\n\nBooks.\n\n## Loans\n\nWho has what.\n\n### Late\n\nSee [[#loans]].\n\n## Returns\n\nSee [[#loans]].\n";

fn more(state: &AppState, cx: &mut Cx<AppState>) -> El {
    kit::root(state, cx, |state, cx| {
        let look = state.look(cx);
        let section = state.selected.as_deref().and_then(|reference| state.spec.section(reference));
        let trigger = kit::icon_button(look, "more", &kit::icons::ELLIPSIS, "More actions").el();
        rune::col().children(section.map(|section| kit::menu(look, state, SECTION_ACTIONS, trigger, kit::Align::End, section_menu(state, section))))
    })
}

fn on(reference: &str) -> Page {
    let runs = vec![sakuban_core::Run { section_ref: "01-shelf#loans".into(), ..run("one") }];
    let mut page = Page::showing(more, Fake::desktop(&[("01-shelf.md", CHAPTER)]).with_runs(runs), (900.0, 700.0));
    page.act(|state, _| {
        state.selected = Some(reference.into());
        state.open_popup(SECTION_ACTIONS);
    });
    page
}

fn choose(reference: &str, item: &str) -> Page {
    let mut page = on(reference);
    page.click(&format!("{SECTION_ACTIONS}/{item}"));
    page
}

fn titles(page: &Page) -> Vec<String> {
    page.app.state.spec.sections().map(|section| format!("{} {}", section.level, section.title)).collect()
}

#[test]
fn each_action_changes_the_section_it_was_opened_on() {
    assert_eq!(titles(&choose("01-shelf#returns", "move-up")), ["1 Shelf", "2 Returns", "2 Loans", "3 Late"]);
    assert_eq!(titles(&choose("01-shelf#loans", "move-down")), ["1 Shelf", "2 Returns", "2 Loans", "3 Late"]);
    assert_eq!(titles(&choose("01-shelf#returns", "demote")), ["1 Shelf", "2 Loans", "3 Late", "3 Returns"]);
    assert_eq!(titles(&choose("01-shelf#late", "promote")), ["1 Shelf", "2 Loans", "2 Late", "2 Returns"]);
    assert_eq!(titles(&choose("01-shelf#returns", "add-above")), ["1 Shelf", "2 Loans", "3 Late", "2 New section", "2 Returns"]);
    assert_eq!(titles(&choose("01-shelf#returns", "add-below")), ["1 Shelf", "2 Loans", "3 Late", "2 Returns", "2 New section"]);
    assert_eq!(titles(&choose("01-shelf#returns", "add-subsection")), ["1 Shelf", "2 Loans", "3 Late", "2 Returns", "3 New section"]);
}

#[test]
fn marking_the_status_a_section_has_takes_it_away() {
    let mut page = choose("01-shelf#loans", "mark-ready");
    let status = |page: &Page| page.app.state.spec.section("01-shelf#loans").unwrap().status;
    assert_eq!(status(&page), Some(SectionStatus::Ready));

    page.act(|state, _| state.open_popup(SECTION_ACTIONS));
    page.click(&format!("{SECTION_ACTIONS}/mark-ready"));
    assert_eq!(status(&page), None);
}

#[test]
fn what_a_heading_cannot_do_is_not_offered() {
    let page = on("01-shelf#shelf");
    assert!(page.see(&format!("{SECTION_ACTIONS}/promote")).is("disabled"));
    assert!(!page.see(&format!("{SECTION_ACTIONS}/demote")).is("disabled"));
}

#[test]
fn deleting_asks_first_and_says_what_goes_and_what_stays() {
    let mut page = choose("01-shelf#loans", "delete");
    assert!(page.says("Delete this section?"));
    assert!(page.says(
        "This removes \"Loans\" and everything beneath it from 01-shelf.md. 2 sections link to it and will point at nothing. \
         Its 1 run stays in the record and is listed under the section again when Undo brings it back. Undo brings it back."
    ));
    assert_eq!(titles(&page).len(), 4);

    page.press(Key::Escape);
    assert_eq!(titles(&page).len(), 4);

    page.act(|state, _| state.open_popup(SECTION_ACTIONS));
    page.click(&format!("{SECTION_ACTIONS}/delete"));
    page.click("question-confirm");
    assert_eq!(titles(&page), ["1 Shelf", "2 Returns"]);
}

#[test]
fn a_section_that_changed_while_the_question_was_open_is_kept() {
    let mut page = choose("01-shelf#loans", "delete");
    page.fake.change("01-shelf.md", &CHAPTER.replace("Who has what.", "Who has what, and since when."));
    page.settle();
    page.click("question-confirm");
    assert_eq!(titles(&page).len(), 4);
    assert!(page.app.state.notices[0].text.contains("changed while the question was open"));
}
