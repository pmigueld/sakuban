use sakuban_core::{SpecWorkspace, alignment_targets};
use sakuban_ui::store;

use super::canvas::{chapters, near, open, open_over};
use crate::support::{Chance, Fake, Window};

fn wanted(window: &Window, references: &[String], max: f32, depth: usize) -> (f32, f32) {
    let [_, top, _, height] = window.view_of(depth);
    let first = window.card(&references[0]);
    let last = window.card(&references[references.len() - 1]);
    let offset = window.offset(depth);
    let [from, to] = [first[1] - top + offset, last[1] + last[3] - top + offset];
    let goal = if to - from <= height - 24.0 { (from + to - height) / 2.0 } else { from - 12.0 };
    (offset, goal.clamp(0.0, max))
}

fn assert_in_line(window: &Window, spec: &SpecWorkspace) {
    for (depth, references) in alignment_targets(spec, window.chosen()) {
        let mut references = references;
        let place = |reference: &String| spec.sections().position(|section| section.reference == *reference);
        references.sort_by_key(place);
        let (offset, goal) = wanted(window, &references, window.furthest(depth), depth);
        assert!(near(offset, goal), "column {depth} of {:?} is at {offset}, not at {goal}", window.chosen());
    }
    assert!(window.app.state.columns_ui.is_aligned());
}

#[test]
fn selecting_a_card_brings_its_relatives_into_line_with_it_and_its_column_to_the_middle() {
    let mut window = open(&chapters());
    let spec = window.app.state.spec.clone();
    for section in spec.sections() {
        window.choose(&section.reference);
        assert_in_line(&window, &spec);
        let [left, _, width, _] = window.place("columns-canvas");
        let [x, _, card, _] = window.card(&section.reference);
        assert!(near(x + card / 2.0, left + width / 2.0), "{} is at {x}", section.reference);
    }
}

#[test]
fn every_selection_ends_in_line_whatever_the_heights_of_the_cards() {
    Chance::each(6, |chance| {
        let mut chapter = |name: &str| {
            let sections = chance.many(8, 22, |chance| {
                format!("{} {name} {}\n\n{}\n", "#".repeat(chance.between(2, 4)), chance.words(1, 2), chance.words(0, 160))
            });
            format!("# {name}\n\n{}", sections.concat())
        };
        let (one, two) = (chapter("One"), chapter("Two"));
        let mut window = open(&[("01-one.md", &one), ("02-two.md", &two)]);
        let spec = window.app.state.spec.clone();
        let references: Vec<String> = spec.sections().map(|section| section.reference.clone()).collect();
        for _ in 0..8 {
            let reference = chance.pick(&references).clone();
            window.choose(&reference);
            let shown = window.card(&reference);
            let [_, top, _, height] = window.view_of(spec.section(&reference).unwrap().depth);
            assert!(shown[1] < top + height && shown[1] + shown[3] > top, "{reference} is out of sight at {shown:?}");
            let depth = spec.section(&reference).unwrap().depth;
            let (offset, goal) = wanted(&window, &[reference.clone()], window.furthest(depth), depth);
            assert!(near(offset, goal), "{reference} is at {offset}, not at {goal}");
            assert!(window.app.state.columns_ui.is_aligned());
        }
    });
}

#[test]
fn the_first_card_stands_at_the_top_until_something_is_selected() {
    let mut window = open(&chapters());
    window.does(|state, tx| store::select(state, tx, None, true));
    let mut reopened = Window::over(Fake::desktop(&chapters()), sakuban_ui::WINDOW_SIZE);
    reopened.does(|state, tx| store::select(state, tx, None, true));
    for window in [&window, &reopened] {
        for depth in 0..2 {
            let [_, top, _, _] = window.view_of(depth);
            let first = window.cards_of(depth)[0].clone();
            let above = if depth == 0 { window.element("preamble").unwrap().rect[1] } else { window.card(&first)[1] };
            let offset = window.offset(depth);
            assert!(near(above - top, 12.0) || near(offset, window.furthest(depth)), "column {depth} starts at {}", above - top);
        }
    }
}

#[test]
fn the_columns_keep_in_line_when_the_side_columns_open_and_when_the_window_changes() {
    let mut window = open(&chapters());
    window.choose("01-one#alpha");
    let spec = window.app.state.spec.clone();
    for toggle in [store::toggle_contents, store::toggle_margin, store::toggle_contents, store::toggle_margin] {
        window.does(toggle);
        assert_in_line(&window, &spec);
        let [left, _, width, _] = window.place("columns-canvas");
        let [x, _, card, _] = window.card("01-one#alpha");
        assert!(near(x + card / 2.0, left + width / 2.0));
    }
    window.app.set_viewport((1000.0, 640.0), 1.0);
    window.still();
    assert_in_line(&window, &spec);
}

#[test]
fn a_second_look_at_the_selected_card_brings_it_back_and_no_edit_elsewhere_does() {
    let long = format!("{}\n\n{}", super::canvas::ONE, "## More\n\nWords.\n\n".repeat(12));
    let mut window = open(&[("01-one.md", &long)]);
    window.choose("01-one#beta");
    let there = window.offset(1);
    let (x, y) = window.head("01-one#beta");
    window.app.wheel(x, y, 120.0);
    window.still();
    let away = window.offset(1);
    assert!(!near(away, there));
    window.frames(30);
    assert!(near(window.offset(1), away), "a column that was scrolled by hand stays where it was put");
    window.choose("01-one#beta");
    assert!(near(window.offset(1), there));
}

#[test]
fn a_hand_on_a_gliding_column_stops_that_column_and_no_other() {
    let long: String = (0..30).map(|at| format!("## S{at}\n\nWords.\n\n### Under {at}\n\nWords.\n\n")).collect();
    let mut window = open(&[("01-one.md", &format!("# One\n\n{long}"))]);
    window.choose("01-one#s3");
    window.app.update(|state, tx| store::select(state, tx, Some("01-one#s12"), true));
    window.frames(4);
    let (x, y) = window.middle_of("column-1");
    window.app.wheel(x, y, 5.0);
    window.app.frame(1.0 / 60.0);
    window.still();
    let spec = window.app.state.spec.clone();
    let there = |window: &Window, reference: &str, depth: usize| {
        let (offset, goal) = wanted(window, &[reference.into()], window.furthest(depth), depth);
        near(offset, goal)
    };
    assert_eq!(spec.section("01-one#s12").unwrap().depth, 1);
    let shown = window.cards().contains(&"01-one#s12".to_owned());
    assert!(!shown || !there(&window, "01-one#s12", 1), "the wheel had to stop the glide");
    assert!(there(&window, "01-one#under-12", 2), "the other column goes on");
}

#[test]
fn a_narrow_canvas_keeps_its_columns_wide_enough_to_read() {
    for (size, width) in [((700.0, 600.0), 256.0), ((900.0, 700.0), 300.0), ((1360.0, 860.0), 384.0)] {
        let window = open_over(Fake::desktop(&chapters()), size);
        assert!(near(window.view_of(0)[2], width), "{size:?} gives {}", window.view_of(0)[2]);
    }
}
