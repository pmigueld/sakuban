use std::collections::BTreeSet;

use rune::{Key, LiveRegion};
use sakuban_ui::kit::gallery::SCENES;

use super::screen::Screen;

const PRESSED: [&str; 14] = [
    "button",
    "radio-button",
    "tab",
    "text-input",
    "multiline-text-input",
    "combo-box",
    "check-box",
    "switch",
    "link",
    "menu-item",
    "menu-item-radio",
    "menu-item-check-box",
    "list-box-option",
    "editable-combo-box",
];

fn space() -> Key {
    Key::Text(" ".into())
}

#[test]
fn everything_that_can_be_pressed_has_a_name_and_a_key_of_its_own() {
    for (scene, _) in SCENES {
        let screen = Screen::open(scene);
        assert!(screen.runtime.duplicate_keys().is_empty(), "{scene}: {:?}", screen.runtime.duplicate_keys());
        for (key, seen) in screen.all() {
            assert!(!PRESSED.contains(&seen.role.as_str()) || !seen.name.is_empty(), "{scene}: {key} is a {} without a name", seen.role);
        }
    }
}

#[test]
fn tab_reaches_every_control_and_a_group_as_one() {
    for scene in ["kit-actions", "kit-forms", "kit-overlays", "kit-facts", "kit-structure", "kit-prose"] {
        let mut screen = Screen::open(scene);
        let in_a_group = |role: &str| matches!(role, "radio-button" | "tab");
        let wanted: BTreeSet<String> = screen
            .all()
            .into_iter()
            .filter(|(key, seen)| {
                let locked = key == "locked-name" || key == "locked-role-trigger" || seen.is("read-only");
                PRESSED.contains(&seen.role.as_str()) && !in_a_group(&seen.role) && !locked
            })
            .map(|(key, _)| key)
            .collect();
        let mut reached = Vec::new();
        loop {
            screen.press(Key::Tab);
            if reached.first() == Some(&screen.focused()) {
                break;
            }
            reached.push(screen.focused());
            assert!(reached.len() < 60, "{scene}: {reached:?}");
        }
        let (grouped, alone): (Vec<_>, Vec<_>) = reached.into_iter().partition(|key| in_a_group(&screen.see(key).role));
        assert_eq!(alone.iter().filter(|key| !key.ends_with("-handle")).cloned().collect::<BTreeSet<_>>(), wanted, "{scene}");
        let groups: &[&str] = if scene == "kit-actions" { &["board-0", "small-board-0", "no-board-0", "tabs-0"] } else { &[] };
        assert_eq!(grouped, groups, "{scene}");
    }
}

#[test]
fn a_button_answers_to_enter_space_and_a_click_unless_it_is_disabled() {
    let mut screen = Screen::open("kit-actions");
    for (key, by) in [("plain", Some(Key::Enter)), ("primary", Some(space())), ("quiet", None)] {
        screen.runtime.update(|state, _| (SCENES[0].1)(state));
        match by {
            Some(by) => {
                screen.focus(key);
                screen.press(by);
            }
            None => screen.click(key),
        }
        assert_eq!(screen.answer(), "Pressed", "{key}");
        screen = Screen::open("kit-actions");
    }
    screen.focus("disabled");
    screen.press(Key::Enter);
    screen.press(space());
    screen.click("disabled");
    assert!(screen.see("disabled").is("disabled"));
    assert_eq!(screen.answer(), "Nothing chosen yet");
}

#[test]
fn an_icon_button_is_named_and_shows_its_name_as_a_tooltip() {
    let screen = Screen::open("kit-actions");
    assert_eq!((screen.see("bold").role.as_str(), screen.see("bold").name.as_str()), ("button", "Bold"));
    let tips: Vec<_> = screen.runtime.help_regions().iter().map(|(_, tip)| tip.as_str()).collect();
    assert!(tips.contains(&"Bold") && tips.contains(&"Close this panel"), "{tips:?}");
}

#[test]
fn a_tooltip_shows_when_the_pointer_rests_and_when_the_keyboard_arrives() {
    let mut screen = Screen::open("kit-actions");
    let [x, y, width, height] = screen.place("bold");
    screen.runtime.pointer_move(x + width / 2.0, y + height / 2.0);
    screen.wait(2.0);
    assert_eq!(screen.runtime.help_tooltip().map(|(tip, _)| tip.to_owned()).as_deref(), Some("Bold"));
    screen.runtime.pointer_move(1.0, 1.0);
    screen.wait(2.0);
    assert_eq!(screen.runtime.help_tooltip(), None);
    screen.focus("with-icon");
    while screen.focused() != "italic" {
        screen.press(Key::Tab);
    }
    screen.wait(2.0);
    assert_eq!(screen.runtime.help_tooltip().map(|(tip, _)| tip.to_owned()).as_deref(), Some("Italic"));
}

#[test]
fn a_toggle_says_whether_it_is_on() {
    let mut screen = Screen::open("kit-actions");
    assert!(screen.see("live").is("unchecked"));
    screen.focus("live");
    screen.press(space());
    assert!(screen.see("live").is("checked"));
    screen.press(Key::Enter);
    assert!(screen.see("live").is("unchecked"));
}

#[test]
fn arrows_move_the_choice_in_a_segmented_control() {
    let mut screen = Screen::open("kit-actions");
    let chosen = |screen: &Screen| [0, 1, 2].map(|at| screen.see(&format!("board-{at}")).is("checked"));
    assert_eq!(screen.see("board").role, "radio-group");
    screen.focus("board-0");
    screen.press(Key::Right);
    assert_eq!((chosen(&screen), screen.focused().as_str()), ([false, true, false], "board-1"));
    screen.press(Key::End);
    assert_eq!((chosen(&screen), screen.focused().as_str()), ([false, false, true], "board-2"));
    screen.press(Key::Right);
    assert_eq!((chosen(&screen), screen.focused().as_str()), ([true, false, false], "board-0"));
    screen.click("board-2");
    assert_eq!(chosen(&screen), [false, false, true]);
}

#[test]
fn arrows_move_the_choice_in_tabs() {
    let mut screen = Screen::open("kit-actions");
    let chosen = |screen: &Screen| [0, 1, 2].map(|at| screen.see(&format!("tabs-{at}")).is("selected"));
    screen.focus("tabs-0");
    screen.press(Key::Right);
    assert_eq!((chosen(&screen), screen.focused().as_str()), ([false, true, false], "tabs-1"));
    screen.press(Key::End);
    assert_eq!((chosen(&screen), screen.focused().as_str()), ([false, false, true], "tabs-2"));
    screen.press(Key::Home);
    assert_eq!((chosen(&screen), screen.focused().as_str()), ([true, false, false], "tabs-0"));
}

#[test]
fn a_field_takes_text_and_answers_to_enter_and_escape() {
    let mut screen = Screen::open("kit-forms");
    screen.focus("name");
    screen.write("!");
    assert_eq!(screen.written("name"), "Ada Lovelace!");
    screen.press(Key::Enter);
    assert_eq!(screen.answer(), "Submitted");
    screen.press(Key::Escape);
    assert_eq!(screen.answer(), "Escaped");
}

#[test]
fn a_field_is_described_by_its_note_and_by_what_is_wrong() {
    let screen = Screen::open("kit-forms");
    let handle = screen.see("handle");
    assert_eq!((handle.name.as_str(), handle.description.as_str(), handle.is("invalid")), ("Handle", "Shown on your public profile.", false));
    let email = screen.see("email");
    assert_eq!((email.name.as_str(), email.description.as_str(), email.is("invalid")), ("Email", "Enter an email address.", true));
    assert_eq!(screen.see("Email-error").role, "alert");
}

#[test]
fn a_multi_line_field_grows_with_its_text_up_to_its_limit() {
    let mut screen = Screen::open("kit-forms");
    let height = |screen: &Screen| screen.place("note")[3];
    screen.focus("note");
    let mut heights = vec![height(&screen)];
    for _ in 0..6 {
        screen.press(Key::Enter);
        heights.push(height(&screen));
    }
    assert!(heights[0] < heights[1] && heights[1] < heights[2] && heights[2] < heights[3], "{heights:?}");
    assert_eq!(heights[4], heights[6]);
    assert_eq!(screen.written("note"), "First line\nSecond line\n\n\n\n\n\n");
}

#[test]
fn a_select_is_opened_searched_and_closed_from_the_keyboard() {
    let mut screen = Screen::open("kit-forms");
    screen.focus("role-trigger");
    for opens in [Key::Down, Key::Enter, space()] {
        screen.press(opens.clone());
        assert!(screen.is_open("role-content"), "{opens:?}");
        assert!(screen.see("role-trigger").is("expanded"));
        assert_eq!(screen.focused(), "role-option-viewer");
        screen.press(Key::Escape);
        assert!(!screen.is_open("role-content"), "{opens:?}");
        assert_eq!(screen.focused(), "role-trigger");
    }
    screen.press(Key::Enter);
    screen.press(Key::Down);
    assert_eq!(screen.focused(), "role-option-editor");
    screen.press(Key::Enter);
    assert!(!screen.is_open("role-content"));
    assert_eq!((screen.focused().as_str(), screen.written("role-trigger").as_str()), ("role-trigger", "Editor"));
    screen.click("role-trigger");
    screen.click("role-option-owner");
    assert_eq!(screen.written("role-trigger"), "Owner");
    screen.click("locked-role-trigger");
    assert!(!screen.is_open("locked-role-content"));
}

#[test]
fn a_checkbox_and_a_switch_turn_with_space_and_a_click() {
    let mut screen = Screen::open("kit-forms");
    for (key, role) in [("terms", "check-box"), ("digest", "switch")] {
        let before = screen.see(key);
        assert_eq!(before.role, role);
        screen.focus(key);
        screen.press(space());
        assert_ne!(screen.see(key).is("checked"), before.is("checked"), "{key}");
        screen.click(key);
        assert_eq!(screen.see(key).is("checked"), before.is("checked"), "{key}");
    }
    for key in ["alerts", "backups"] {
        screen.focus(key);
        screen.press(space());
        assert!(screen.see(key).is("checked") && screen.see(key).is("disabled"), "{key}");
    }
}

#[test]
fn a_menu_is_walked_and_answered_from_the_keyboard() {
    let mut screen = Screen::open("kit-overlays");
    screen.focus("section-more");
    for opens in [Key::Down, Key::Enter, space()] {
        screen.press(opens.clone());
        assert_eq!((screen.see("section-menu-menu").role.as_str(), screen.see("section-menu-menu").name.as_str()), ("menu", "More actions"), "{opens:?}");
        assert!(screen.see("section-more").is("expanded"));
        assert!(screen.focused().starts_with("section-menu/"), "{}", screen.focused());
        screen.press(Key::Escape);
        assert!(!screen.is_open("section-menu-menu"));
        assert_eq!(screen.focused(), "section-more");
    }
    screen.press(Key::Enter);
    screen.press(Key::Home);
    assert_eq!(screen.focused(), "section-menu/rename");
    screen.press(Key::Down);
    screen.press(Key::Enter);
    assert_eq!(screen.answer(), "Duplicated");
    assert!(!screen.is_open("section-menu-menu"));
    assert_eq!(screen.focused(), "section-more");
}

#[test]
fn a_menu_says_what_is_ticked_and_leaves_what_is_disabled_alone() {
    let mut screen = Screen::open("kit-menu");
    assert!(screen.see("section-menu/ready").is("checked") && screen.see("section-menu/done").is("unchecked"));
    assert_eq!(screen.see("section-menu/lit").role, "menu-item-check-box");
    assert!(screen.see("section-menu/share").is("disabled"));
    screen.click("section-menu/share");
    assert!(screen.is_open("section-menu-menu"));
    screen.press(Key::Escape);
    assert_eq!(screen.answer(), "Nothing chosen yet");
}

#[test]
fn a_submenu_opens_to_the_right_and_closes_to_the_left() {
    let mut screen = Screen::open("kit-menu");
    screen.focus("section-menu/move");
    screen.press(Key::Right);
    assert!(screen.see("section-menu/move").is("expanded"));
    assert_eq!(screen.see("section-menu/move-sub-menu").name, "Move");
    assert_eq!(screen.focused(), "section-menu/move/up");
    screen.press(Key::Left);
    assert!(screen.see("section-menu/move").is("collapsed"));
    assert_eq!(screen.focused(), "section-menu/move");
    screen.press(Key::Right);
    screen.press(Key::Down);
    screen.press(Key::Enter);
    assert!(!screen.is_open("section-menu-menu") && !screen.is_open("section-menu/move-sub-menu"));
    assert_eq!(screen.answer(), "Moved down");
}

#[test]
fn a_popover_takes_the_focus_and_gives_it_back() {
    let mut screen = Screen::open("kit-overlays");
    screen.focus("details-button");
    screen.press(Key::Enter);
    assert_eq!((screen.see("details-content").role.as_str(), screen.see("details-content").name.as_str()), ("dialog", "Details"));
    assert!(screen.see("details-button").is("expanded"));
    assert_eq!(screen.focused(), "details-refresh");
    screen.press(Key::Enter);
    screen.press(Key::Escape);
    assert!(!screen.is_open("details-content"));
    assert_eq!((screen.focused().as_str(), screen.answer().as_str()), ("details-button", "Refreshed"));
    screen.click("details-button");
    assert!(screen.is_open("details-content"));
    screen.click_at(1000.0, 850.0);
    assert!(!screen.is_open("details-content"));
}

#[test]
fn a_dialog_keeps_the_focus_until_it_closes() {
    let mut screen = Screen::open("kit-overlays");
    screen.focus("open-sheet");
    screen.press(Key::Enter);
    let sheet = screen.see("sheet");
    assert_eq!((sheet.role.as_str(), sheet.name.as_str(), sheet.description.as_str()), ("dialog", "Name this copy", "Everyone who opens the folder sees this name."));
    assert!(sheet.is("modal"));
    let mut walked = vec![screen.focused()];
    for _ in 0..3 {
        screen.press(Key::Tab);
        walked.push(screen.focused());
    }
    assert_eq!(walked, ["sheet-name", "sheet-cancel", "sheet-save", "sheet-name"]);
    screen.press_shift(Key::Tab);
    assert_eq!(screen.focused(), "sheet-save");
    screen.press(Key::Escape);
    assert!(!screen.is_open("sheet"));
    assert_eq!(screen.focused(), "open-sheet");
}

#[test]
fn a_question_starts_on_the_safe_answer_and_ignores_clicks_beside_it() {
    let mut screen = Screen::open("kit-overlays");
    screen.focus("open-question");
    screen.press(Key::Enter);
    let question = screen.see("question");
    assert_eq!((question.role.as_str(), question.name.as_str()), ("alert-dialog", "Delete this section?"));
    assert_eq!(question.description, "Its 3 subsections go with it. History keeps a copy.");
    assert_eq!(screen.focused(), "question-cancel");
    screen.click_at(1000.0, 850.0);
    assert!(screen.is_open("question"));
    screen.press(Key::Escape);
    assert!(!screen.is_open("question"));
    assert_eq!((screen.focused().as_str(), screen.answer().as_str()), ("open-question", "Nothing chosen yet"));
    screen.press(Key::Enter);
    screen.press(Key::Tab);
    screen.press(Key::Enter);
    assert!(!screen.is_open("question"));
    assert_eq!(screen.answer(), "Deleted");
}

#[test]
fn the_palette_is_searched_and_answered_without_leaving_the_field() {
    let mut screen = Screen::open("kit-overlays");
    screen.focus("open-palette");
    screen.press(Key::Enter);
    let lit = |screen: &Screen| screen.all().into_iter().filter(|(_, seen)| seen.role == "list-box-option" && seen.is("selected")).map(|(_, seen)| seen.name).collect::<Vec<_>>();
    assert_eq!((screen.focused().as_str(), screen.see("finder-list").role.as_str()), ("finder-query", "list-box"));
    assert_eq!(lit(&screen), ["Overview, intro"]);
    screen.press(Key::Up);
    assert_eq!(lit(&screen), ["Compare columns, command"]);
    screen.press(Key::Down);
    screen.press(Key::Down);
    assert_eq!((lit(&screen), screen.active()), (vec!["Opening a folder, intro".into()], "finder-Opening a folder".into()));
    screen.write("run");
    assert_eq!(lit(&screen), ["Runs, agents"]);
    assert_eq!(screen.focused(), "finder-query");
    screen.press(Key::Down);
    screen.press(Key::Enter);
    assert!(!screen.is_open("finder"));
    assert_eq!((screen.answer().as_str(), screen.focused().as_str()), ("Reviewing a run", "open-palette"));
    screen.press(Key::Enter);
    screen.write("zzz");
    assert!(screen.all().iter().any(|(_, seen)| seen.role == "status" && seen.name == "Nothing matches."));
    screen.press(Key::Enter);
    assert!(screen.is_open("finder"));
    screen.press(Key::Escape);
    assert!(!screen.is_open("finder"));
}

#[test]
fn a_notice_is_announced_dismissed_and_goes_by_itself() {
    let mut screen = Screen::open("kit-overlays");
    let notices = |screen: &Screen| screen.all().into_iter().filter(|(_, seen)| seen.name == "Project saved").map(|(_, seen)| seen).collect::<Vec<_>>();
    let start = notices(&screen).len();
    screen.click("open-notice");
    assert_eq!(notices(&screen).len(), start + 1);
    assert!(notices(&screen).iter().all(|seen| seen.role == "status" && seen.is("live-polite")), "{:?}", notices(&screen));
    let failed = screen.all().into_iter().find(|(_, seen)| seen.name == "Couldn't reach the server").unwrap().1;
    assert_eq!(failed.role, "alert");
    screen.focus("toast-2-dismiss");
    screen.press(Key::Enter);
    assert!(!screen.all().iter().any(|(_, seen)| seen.name == "Couldn't reach the server"));
    screen.wait(30.0);
    assert_eq!(notices(&screen).len(), start);
}

#[test]
fn copying_says_so_for_a_moment() {
    let mut screen = Screen::open("kit-facts");
    let tips = |screen: &Screen| screen.runtime.help_regions().iter().map(|(_, tip)| tip.clone()).collect::<Vec<_>>();
    screen.focus("copy-command");
    screen.press(Key::Enter);
    assert_eq!(screen.runtime.take_copy_request().as_deref(), Some("sakuban open ."));
    assert!(screen.runtime.take_announcements().contains(&("Copied".into(), LiveRegion::Polite)));
    assert_eq!(tips(&screen), ["Copied"]);
    assert_eq!(screen.see("copy-command").name, "Copy command");
    screen.wait(1.5);
    assert_eq!(tips(&screen), ["Copy command"]);
}

#[test]
fn a_meter_says_how_full_it_is() {
    let screen = Screen::open("kit-facts");
    let half = screen.see("meter-half");
    assert_eq!((half.role.as_str(), half.name.as_str(), half.value.as_str()), ("meter", "Context used", "50"));
}

#[test]
fn a_collapsible_folds_from_the_keyboard() {
    let mut screen = Screen::open("kit-structure");
    assert!(screen.see("outline-toggle").is("expanded") && screen.is_open("outline-content"));
    screen.focus("outline-toggle");
    screen.press(Key::Enter);
    assert!(screen.see("outline-toggle").is("collapsed") && !screen.is_open("outline-content"));
    screen.press(space());
    assert!(screen.see("outline-toggle").is("expanded") && screen.is_open("outline-content"));
    screen.click("archive-toggle");
    assert!(screen.is_open("archive-content"));
}

#[test]
fn the_divider_moves_with_the_arrows_and_stops_at_the_least_width() {
    let mut screen = Screen::open("kit-structure");
    let width = |screen: &Screen| screen.place("split-first")[2];
    let start = width(&screen);
    screen.focus("halves-handle");
    screen.press(Key::Right);
    assert_eq!(width(&screen).round(), (start + 16.0).round());
    screen.press(Key::Left);
    assert_eq!(width(&screen).round(), start.round());
    for _ in 0..60 {
        screen.press(Key::Left);
    }
    assert_eq!(width(&screen).round(), 160.0);
}

#[test]
fn a_scroll_area_moves_from_the_keyboard() {
    let mut screen = Screen::open("kit-structure");
    let top = |screen: &Screen| screen.place("line-1")[1];
    let start = top(&screen);
    screen.click("line-3");
    screen.press(Key::PageDown);
    assert!(top(&screen) < start - 100.0, "{start} {}", top(&screen));
}
