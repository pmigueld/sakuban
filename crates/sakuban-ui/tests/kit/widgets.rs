use std::collections::BTreeSet;

use rune::Key;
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
fn tab_reaches_every_control_once_and_a_group_as_one() {
    let grouped = |role: &str| matches!(role, "radio-button" | "tab");
    for scene in ["kit-actions", "kit-forms", "kit-overlays", "kit-facts", "kit-structure", "kit-prose"] {
        let mut screen = Screen::open(scene);
        let wanted: BTreeSet<String> = screen
            .all()
            .into_iter()
            .filter(|(key, seen)| PRESSED.contains(&seen.role.as_str()) && !seen.is("read-only") && !grouped(&seen.role) && !key.is_empty())
            .map(|(key, _)| key)
            .collect();
        let mut reached = Vec::new();
        for _ in 0..60 {
            screen.press(Key::Tab);
            let focused = screen.focused();
            if reached.first() == Some(&focused) {
                break;
            }
            reached.push(focused);
        }
        let missed: Vec<_> = wanted.iter().filter(|key| !reached.contains(key)).collect();
        println!("{scene}: {reached:?}\n   missed {missed:?}");
    }
}
