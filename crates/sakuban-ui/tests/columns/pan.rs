use rune::PointerButton;
use sakuban_ui::columns::gesture::Gesture;
use sakuban_ui::store;

use super::canvas::{near, open};
use crate::support::Window;

fn wide() -> Window {
    let sections: String =
        (0..30).map(|at| format!("## S{at}\n\nWords.\n\n### T{at}\n\nWords.\n\n#### U{at}\n\nWords.\n\n##### V{at}\n\nWords.\n\n")).collect();
    let mut window = open(&[("01-one.md", &format!("# One\n\n{sections}"))]);
    window.choose("01-one#s6");
    window
}

fn desk(window: &Window) -> (f32, f32) {
    let [left, top, width, _] = window.view_of(0);
    let card = window.card("01-one#one");
    let y = card[1] + card[3] + 60.0;
    assert!(y > top);
    (left + width / 2.0, y)
}

#[test]
fn pulling_the_empty_desk_moves_the_canvas_and_the_column_under_the_pointer() {
    let mut window = wide();
    let (x, y) = desk(&window);
    let (across, down, other) = (window.across(), window.offset(0), window.offset(1));
    window.down((x, y));
    window.drift((x - 2.0, y));
    assert!(matches!(window.gesture(), Gesture::Pressed(_)));
    assert!(near(window.across(), across));
    window.drift((x - 80.0, y - 20.0));
    assert!(matches!(window.gesture(), Gesture::Panning(_)));
    assert!(near(window.across(), across + 80.0), "{} from {across}", window.across());
    assert!(near(window.offset(0), (down + 20.0).min(window.furthest(0))), "{} from {down}", window.offset(0));
    assert!(near(window.offset(1), other));
    window.drift((x + 30.0, y));
    assert!(near(window.across(), across - 30.0), "{} from {across}", window.across());
    let chosen = window.chosen().map(str::to_owned);
    window.up((x + 30.0, y));
    assert_eq!(*window.gesture(), Gesture::Idle);
    assert_eq!(window.chosen().map(str::to_owned), chosen);
    assert!(near(window.across(), across - 30.0), "a pan stays where it was let go");
}

#[test]
fn a_press_on_a_card_pans_nothing_and_the_middle_button_pans_from_anywhere() {
    let mut window = wide();
    let (x, y) = window.body("01-one#s7");
    let (across, down) = (window.across(), window.offset(1));
    window.down((x, y));
    window.drift((x - 60.0, y - 60.0));
    window.up((x - 60.0, y - 60.0));
    assert!(near(window.across(), across) && near(window.offset(1), down));

    window.choose("01-one#s6");
    let from = window.body("01-one#s7");
    let (across, down) = (window.across(), window.offset(1));
    window.button(PointerButton::Middle, from, (from.0 - 60.0, from.1 - 90.0));
    assert!(near(window.across(), across + 60.0), "{} from {across}", window.across());
    assert!(near(window.offset(1), down + 90.0), "{} from {down}", window.offset(1));
    assert_eq!(window.chosen(), Some("01-one#s6"));
}

#[test]
fn the_other_button_never_pans() {
    let mut window = wide();
    let (x, y) = desk(&window);
    let across = window.across();
    window.app.secondary_down(x, y);
    window.drift((x - 80.0, y));
    assert!(near(window.across(), across));
    assert_eq!(*window.gesture(), Gesture::Idle);
}

#[test]
fn a_pan_cannot_leave_the_ends_of_the_canvas() {
    let mut window = wide();
    let (x, y) = desk(&window);
    window.down((x, y));
    window.drift((x + 20.0, y));
    window.drift((x + 3000.0, y + 3000.0));
    assert_eq!((window.across(), window.offset(0)), (0.0, 0.0));
    window.drift((x - 9000.0, y - 9000.0));
    let end = window.app.scroll_max_f64("columns-canvas").unwrap().0 as f32;
    assert!(near(window.across(), end) && near(window.offset(0), window.furthest(0)));
    window.up((x, y));
}

#[test]
fn a_pan_stops_when_the_pointer_is_lost() {
    let mut window = wide();
    let (x, y) = desk(&window);
    window.down((x, y));
    window.drift((x - 50.0, y));
    assert!(window.gesture().held());
    window.app.cancel_pointer();
    window.still();
    let across = window.across();
    window.drift((x - 200.0, y));
    assert!(near(window.across(), across));
    assert_eq!(*window.gesture(), Gesture::Idle);
}

#[test]
fn a_column_scrolls_on_its_own() {
    let mut window = wide();
    let offsets = |window: &Window| (0..5).map(|depth| window.offset(depth)).collect::<Vec<_>>();
    let before = offsets(&window);
    let (x, y) = window.head("01-one#s6");
    window.app.wheel(x, y, 60.0);
    window.still();
    let after = offsets(&window);
    assert!(!near(before[1], after[1]));
    for depth in [0, 2, 3, 4] {
        assert!(near(before[depth], after[depth]), "column {depth} moved too");
    }
    window.does(|state, tx| store::select(state, tx, Some("01-one#s6"), true));
    assert!(near(window.offset(1), before[1]));
}
