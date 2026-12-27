use rune::WindowPlacement;
use sakuban_app::menu::{ACTIONS, items};
use sakuban_app::window::{place_from, place_text, title};
use sakuban_ui::shell::shortcut;

fn place() -> WindowPlacement {
    WindowPlacement { position: (10, 20), content_position: (10, 48), content_size: (900, 700), scale: 2.0, ..WindowPlacement::default() }
}

#[test]
fn the_window_comes_back_where_it_was() {
    let back = place_from(&place_text(&place()).unwrap()).unwrap();
    let given_to_rune = if cfg!(target_os = "macos") { (10, 48) } else { (10, 20) };
    assert_eq!((back.position, back.content_position, back.content_size, back.scale, back.maximized), (given_to_rune, (10, 48), (900, 700), 2.0, false));
}

#[test]
fn a_hidden_or_full_screen_window_is_not_remembered() {
    assert!(place_text(&WindowPlacement { minimized: true, ..place() }).is_none());
    assert!(place_text(&WindowPlacement { full_screen: true, ..place() }).is_none());
    assert!(place_text(&WindowPlacement { content_size: (0, 0), ..place() }).is_none());
}

#[test]
fn a_damaged_place_is_ignored() {
    for text in ["", "{}", "[1]", r#"{"position":[0,0],"content_position":[0,0],"content_size":[0,5],"scale":1.0,"maximized":false}"#] {
        assert!(place_from(text).is_none(), "{text}");
    }
}

#[test]
fn the_title_names_the_folder() {
    assert_eq!((title(None), title(Some("notes"))), ("Sakuban".into(), "notes — Sakuban".into()));
}

#[test]
fn every_action_in_the_menus_is_one_the_window_knows() {
    let ids = ACTIONS.map(|(_, id, _)| id);
    assert!(ids.iter().all(|id| shortcut(id).is_some()), "{ids:?}");
    assert_eq!(items(true, &[]).len(), ACTIONS.len() + 2);
}
