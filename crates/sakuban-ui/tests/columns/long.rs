use rune::Key;
use sakuban_ui::store;

use super::canvas::{FRAME, near, open};
use crate::support::Window;

fn long(sections: usize) -> Window {
    let chapters: Vec<(String, String)> = (0..sections / 100)
        .map(|chapter| {
            let sections: String = (0..99)
                .map(|at| {
                    let level = 2 + usize::from(at % 3 != 0) + usize::from(at % 9 == 8);
                    format!("{} C{chapter} S{at}\n\n{}\n\n", "#".repeat(level), "Words that say a little. ".repeat(1 + (at * 7) % 23))
                })
                .collect();
            (format!("{chapter:02}-part.md"), format!("# Part {chapter}\n\nWhat it is.\n\n{sections}"))
        })
        .collect();
    let files: Vec<(&str, &str)> = chapters.iter().map(|(path, content)| (path.as_str(), content.as_str())).collect();
    open(&files)
}

fn drawn(window: &Window) -> usize {
    window.cards().len()
}

#[test]
fn draws_only_the_cards_near_what_is_shown_in_a_long_specification() {
    let mut window = long(2000);
    assert_eq!(window.app.state.spec.sections().count(), 2000);
    let references: Vec<String> = window.app.state.spec.sections().map(|section| section.reference.clone()).collect();
    for at in [0, 700, 1999, 1250, 3] {
        window.choose(&references[at]);
        let shown = window.card(&references[at]);
        let depth = window.app.state.spec.section(&references[at]).unwrap().depth;
        let [_, top, _, height] = window.view_of(depth);
        assert!(shown[1] >= top - 1.0 && shown[1] < top + height, "{} is at {shown:?}", references[at]);
        assert!(drawn(&window) < 120, "{} cards are drawn", drawn(&window));
        assert!(window.app.state.columns_ui.is_aligned());
    }
}

#[test]
fn walking_down_a_long_column_draws_again_only_what_changed() {
    let mut window = long(2000);
    let first = window.app.state.spec.sections().nth(1).unwrap().reference.clone();
    window.choose(&first);
    for _ in 0..12 {
        window.app.key(rune::KeyEvent::from(Key::Down));
        for _ in 0..3 {
            window.app.frame(FRAME);
        }
        assert!(drawn(&window) < 140, "{} cards are drawn on the way", drawn(&window));
    }
    window.still();
    let at = window.chosen().unwrap().to_owned();
    assert_ne!(at, first);
    let depth = window.app.state.spec.section(&at).unwrap().depth;
    let [_, top, _, height] = window.view_of(depth);
    let [_, y, _, tall] = window.card(&at);
    assert!(near(y + tall / 2.0, top + height / 2.0) || near(y, top + 12.0), "{at} is at {y}");
}

#[test]
fn what_a_column_needs_is_worked_out_once_for_each_specification() {
    let mut window = long(2000);
    let spec = window.app.state.spec.clone();
    let count = window.fake.sent().len();
    let builds = |window: &mut Window, act: &mut dyn FnMut(&mut Window)| {
        let before = window.app.state.columns_ui.work();
        act(window);
        let after = window.app.state.columns_ui.work();
        [after.trees - before.trees, after.lanes - before.lanes, after.cards - before.cards]
    };
    let references: Vec<String> = spec.sections().filter(|section| section.depth == 1).map(|section| section.reference.clone()).collect();
    window.choose(&references[10]);
    let [trees, lanes, cards] = builds(&mut window, &mut |window| window.choose(&references[11]));
    assert_eq!((trees, lanes), (0, 1), "a selection changes one lane, the one that gets the place for a subsection");
    assert!(cards < 60, "{cards} cards were built for one step");
    let [trees, lanes, cards] = builds(&mut window, &mut |window| window.frames(60));
    assert_eq!([trees, lanes, cards], [0, 0, 0], "a still window works on nothing");
    assert_eq!(window.fake.sent().len(), count);
}

#[test]
fn the_page_does_not_jump_while_unseen_cards_get_their_real_height() {
    let mut window = long(500);
    window.does(|state, tx| store::select(state, tx, None, true));
    let [left, top, width, _] = window.view_of(1);
    let at = (left + width / 2.0, top + 200.0);
    window.does(|_, tx| tx.scroll_to_instant("column-1", 0.0, 9000.0));
    for _ in 0..40 {
        let seen: Vec<(String, f32)> = window.cards_of(1).into_iter().map(|card| (card.clone(), window.card(&card)[1])).collect();
        window.app.wheel(at.0, at.1, 40.0);
        window.app.frame(FRAME);
        let moved: Vec<f32> = seen.iter().filter(|(card, _)| window.cards_of(1).contains(card)).map(|(card, y)| window.card(card)[1] - y).collect();
        assert!(moved.windows(2).all(|pair| near(pair[0], pair[1])), "the cards move together: {moved:?}");
        assert!(moved.iter().all(|by| (-1.0..=80.0).contains(by)), "a step of the wheel moved them by {moved:?}");
    }
}

#[test]
fn a_far_section_is_found_and_stands_in_line_whichever_side_columns_are_open() {
    for (contents, margin) in [(false, false), (true, false), (false, true), (true, true)] {
        let mut window = long(300);
        if contents {
            window.does(store::toggle_contents);
        }
        if margin {
            window.does(store::toggle_margin);
        }
        let references: Vec<String> = window.app.state.spec.sections().map(|section| section.reference.clone()).collect();
        for at in [290, 4, 151, 299, 0] {
            window.choose(&references[at]);
            let depth = window.app.state.spec.section(&references[at]).unwrap().depth;
            let [left, top, width, height] = window.view_of(depth);
            let [x, y, card, tall] = window.card(&references[at]);
            assert!(near(x, left) && near(card, width));
            let [canvas, _, wide, _] = window.place("columns-canvas");
            assert!(near(x + card / 2.0, canvas + wide / 2.0), "{} is across at {x}", references[at]);
            let goal = if tall <= height - 24.0 { top + (height - tall) / 2.0 } else { top + 12.0 };
            assert!(near(y, goal), "{} is at {y}, not at {goal}", references[at]);
            for column in 0..depth {
                let above = window.app.state.spec.ancestors(window.app.state.spec.section(&references[at]).unwrap())[column].reference.clone();
                let [_, y, _, tall] = window.card(&above);
                assert!(y < top + height && y + tall > top, "{above} is out of sight");
            }
        }
    }
}
