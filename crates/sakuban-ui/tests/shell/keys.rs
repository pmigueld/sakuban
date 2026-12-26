use rune::{Key, KeyEvent, Mods};
use sakuban_ui::contents::row_key;
use sakuban_ui::shell::{Group, SHORTCUTS, shortcut, shortcut_groups, shortcut_key, shortcut_keys};
use sakuban_ui::state::{Layout, MarginTab, Overlay, View};
use sakuban_ui::store;

use super::{letter, open};
use crate::support::{Window, run};

const SHIFT_COMMAND: Mods = Mods { shift: true, cmd: true, ..Mods::NONE };

fn on_the_page() -> Window {
    let mut window = open();
    window.act(|state, tx| {
        store::set_layout(state, tx, Layout::Page);
        store::select(state, tx, Some("01-engine#runs"), false);
        tx.blur();
    });
    window
}

fn selected(window: &Window) -> &str {
    window.app.state.selected.as_deref().unwrap_or_default()
}

#[test]
fn letters_and_arrows_pressed_on_the_document_move_the_selection() {
    let mut window = on_the_page();
    for (key, expected) in [
        (letter('j'), "01-engine#agents"),
        (letter('k'), "01-engine#runs"),
        (Key::Down, "01-engine#agents"),
        (Key::Up, "01-engine#runs"),
        (letter('h'), "01-engine#engine"),
        (letter('l'), "01-engine#runs"),
        (Key::Left, "01-engine#engine"),
        (Key::Right, "01-engine#runs"),
    ] {
        window.press(key.clone());
        assert_eq!(selected(&window), expected, "{key:?}");
    }
}

#[test]
fn a_letter_with_a_modifier_is_another_key() {
    let mut window = on_the_page();
    for mods in [Mods::SHIFT, Mods::ALT, Mods::CTRL, Mods { cmd: true, logo: true, ..Mods::NONE }] {
        window.press_with(letter('j'), mods);
        assert_eq!(selected(&window), "01-engine#runs", "{mods:?}");
    }
}

#[test]
fn in_columns_the_arrows_walk_the_column() {
    let mut window = open();
    window.act(|state, tx| store::select(state, tx, Some("01-engine#runs"), false));
    window.press(Key::Down);
    assert_eq!(selected(&window), "01-engine#agents");
    window.press(Key::Down);
    assert_eq!(
        selected(&window),
        sakuban_core::column_neighbor(&window.app.state.spec, Some("01-engine#agents"), sakuban_core::MoveDirection::Down)
            .as_deref()
            .unwrap_or("01-engine#agents")
    );
}

#[test]
fn comparing_leaves_the_moving_keys_without_effect() {
    let mut window = on_the_page();
    window.act(|state, tx| store::set_view(state, tx, View::Compare));
    window.press(letter('j'));
    window.press(letter('r'));
    assert_eq!((selected(&window), window.app.state.view), ("01-engine#runs", View::Compare));
}

#[test]
fn keys_pressed_inside_a_control_that_keeps_its_own_do_nothing_to_the_document() {
    let mut window = on_the_page();
    for key in ["view-0".to_owned(), row_key("section", "02-interface#margin")] {
        window.focus(&key);
        assert_eq!(window.focused(), key);
        for pressed in [letter('j'), letter('x'), letter('['), Key::Down, letter('?')] {
            window.focus(&key);
            window.press(pressed);
        }
        let state = &window.app.state;
        assert!(state.contents_open && !state.context_highlight && state.overlay.is_none(), "{key}");
        assert_eq!(selected(&window), "01-engine#runs", "{key}");
    }
    window.focus("reading-mode");
    window.press(letter('j'));
    assert_eq!(selected(&window), "01-engine#agents", "a button does not keep letters");
}

#[test]
fn typing_in_a_field_stays_in_the_field_and_only_the_finder_opens_from_there() {
    let mut window = on_the_page();
    window.tap("new-chapter");
    assert_eq!(window.focused(), "new-chapter-title");
    window.write("jr[");
    assert_eq!(selected(&window), "01-engine#runs");
    assert!(window.app.state.contents_open);
    window.press_with(Key::Command('k'), Mods::CMD);
    assert_eq!(window.app.state.overlay, Some(Overlay::Switcher));
}

#[test]
fn the_finder_opens_and_closes_from_anywhere_and_takes_the_place_of_the_sheet() {
    let mut window = on_the_page();
    window.press_with(letter('?'), Mods::SHIFT);
    assert_eq!(window.app.state.overlay, Some(Overlay::Shortcuts));
    window.press_with(Key::Command('k'), Mods::CMD);
    assert_eq!(window.app.state.overlay, Some(Overlay::Switcher));
    window.press_with(Key::Command('k'), Mods::CMD);
    assert_eq!(window.app.state.overlay, None);
}

#[test]
fn nothing_behind_an_open_sheet_menu_or_question_hears_the_keys() {
    let mut window = on_the_page();
    window.act(|state, tx| store::set_shortcut_sheet_open(state, tx, true));
    window.press(letter('j'));
    window.act(|state, tx| store::set_shortcut_sheet_open(state, tx, false));
    window.tap("appearance");
    window.press(letter('j'));
    window.press(Key::Escape);
    assert_eq!(selected(&window), "01-engine#runs");
    assert!(!window.app.state.any_popup_open());
}

#[test]
fn enter_edits_the_selected_section_unless_something_with_the_focus_takes_it() {
    let mut window = on_the_page();
    window.focus("reading-mode");
    window.press(Key::Enter);
    assert!(window.app.state.editing.is_none() && window.app.state.read_only);
    window.press(Key::Enter);
    assert!(!window.app.state.read_only);
    window.app.update(|_, tx| tx.blur());
    window.press(Key::Enter);
    assert_eq!(window.app.state.editing_ref(), Some("01-engine#runs"));
}

#[test]
fn a_section_is_added_above_below_and_beneath_the_selected_one() {
    for (key, mods, expected) in [
        (Key::Enter, SHIFT_COMMAND, "# Engine\n\nHow work is done.\n\n## New section\n\n## Runs <!--"),
        (Key::Enter, Mods::CMD, "A run is one try.\n\n## New section\n\n## Agents"),
        (Key::Right, Mods::CMD, "A run is one try.\n\n### New section\n\n## Agents"),
    ] {
        let mut window = on_the_page();
        window.press_with(key.clone(), mods);
        let written = window.fake.on_disk("01-engine.md").unwrap();
        assert!(written.contains(expected), "{key:?} {mods:?}: {written}");
    }
}

#[test]
fn a_section_moves_among_its_siblings_and_undo_and_redo_go_back_and_forth() {
    let mut window = on_the_page();
    let before = window.fake.on_disk("01-engine.md").unwrap();
    window.press_with(Key::Down, Mods::ALT);
    let moved = window.fake.on_disk("01-engine.md").unwrap();
    assert!(moved.find("## Agents") < moved.find("## Runs"));
    window.press_with(Key::Command('z'), Mods::CMD);
    assert_eq!(window.fake.on_disk("01-engine.md").unwrap(), before);
    window.press_with(Key::Command('z'), SHIFT_COMMAND);
    assert_eq!(window.fake.on_disk("01-engine.md").unwrap(), moved);
    window.press_with(Key::Up, Mods::ALT);
    assert_eq!(window.fake.on_disk("01-engine.md").unwrap(), before);
}

#[test]
fn control_y_does_an_undone_change_again() {
    let shortcut = shortcut("redo").unwrap();
    let on_a_mac = KeyEvent { key: letter('y'), mods: Mods::CTRL };
    let elsewhere = KeyEvent { key: Key::Command('y'), mods: Mods { cmd: true, ctrl: true, ..Mods::NONE } };
    let with_command = KeyEvent { key: Key::Command('y'), mods: Mods { cmd: true, logo: true, ..Mods::NONE } };
    assert_eq!([on_a_mac, elsewhere, with_command].map(|event| shortcut.matches(&event)), [true, true, false]);
}

#[test]
fn reading_mode_leaves_out_every_key_that_changes_the_document() {
    let mut window = on_the_page();
    let before = window.fake.on_disk("01-engine.md").unwrap();
    window.act(|state, tx| store::set_read_only(state, tx, true));
    for (key, mods) in [
        (Key::Enter, Mods::NONE),
        (letter('m'), Mods::NONE),
        (Key::Enter, Mods::CMD),
        (Key::Enter, SHIFT_COMMAND),
        (Key::Right, Mods::CMD),
        (Key::Down, Mods::ALT),
        (Key::Command('z'), Mods::CMD),
        (Key::Command('z'), SHIFT_COMMAND),
    ] {
        window.press_with(key, mods);
    }
    assert!(window.app.state.editing.is_none() && !window.app.state.any_popup_open());
    assert_eq!(window.fake.on_disk("01-engine.md").unwrap(), before);
    window.press(letter('j'));
    assert_eq!(selected(&window), "01-engine#agents");
}

#[test]
fn the_other_letters_open_what_their_labels_say() {
    let mut window = on_the_page();
    window.act(|state, tx| {
        store::set_margin_tab(state, tx, MarginTab::Links);
        store::toggle_margin(state, tx);
    });
    window.press(letter('r'));
    assert_eq!((window.app.state.margin_open, window.app.state.margin_tab), (true, MarginTab::Runs));
    window.press(letter(']'));
    assert!(!window.app.state.margin_open);
    window.press(letter('['));
    assert!(!window.app.state.contents_open);
    window.press(letter('m'));
    assert!(window.app.state.popup_open("section-actions"));
}

#[test]
fn escape_closes_the_open_run_first_and_then_the_highlight() {
    let mut window = on_the_page();
    window.fake.set_runs(vec![run("r1")]);
    window.act(store::load_runs_and_agents);
    window.act(|state, tx| store::open_run(state, tx, Some("r1")));
    window.press(letter('x'));
    assert!(window.app.state.context_highlight && window.app.state.open_run.is_some());
    window.press(Key::Escape);
    assert!(window.app.state.context_highlight && window.app.state.open_run.is_none());
    window.press(Key::Escape);
    assert!(!window.app.state.context_highlight);
}

#[test]
fn the_table_names_its_keys_as_the_old_one_did() {
    let keys = |id| shortcut_keys(id);
    let expected = [
        ("find", "⌘ K"),
        ("previous", "↑ / K"),
        ("edit", "Enter"),
        ("more", "M"),
        ("add-above", "⌘ ⇧ Enter"),
        ("add-below", "⌘ Enter"),
        ("add-subsection", "⌘ →"),
        ("move-up", "⌥ ↑"),
        ("redo", "⌘ ⇧ Z or Ctrl Y"),
        ("run", "R"),
        ("shortcuts", "?"),
    ];
    for (id, said) in expected {
        assert_eq!(keys(id), said, "{id}");
    }
    assert_eq!(["run", "more", "edit"].map(shortcut_key), ["r", "m", "Enter"]);
    assert_eq!(shortcut_keys("nothing"), "");
}

#[test]
fn every_shortcut_is_listed_once_and_reading_mode_lists_only_those_that_work() {
    let listed: Vec<&str> = shortcut_groups(false).iter().flat_map(|(_, rows)| rows.iter().map(|row| row.id)).collect();
    assert_eq!(listed, SHORTCUTS.iter().map(|shortcut| shortcut.id).collect::<Vec<_>>());
    let reading = shortcut_groups(true);
    assert!(reading.iter().all(|(group, rows)| *group != Group::History && rows.iter().all(|row| !row.edits)));
    assert_eq!(reading.iter().map(|(_, rows)| rows.len()).sum::<usize>(), SHORTCUTS.iter().filter(|shortcut| !shortcut.edits).count());
}
