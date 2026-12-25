use sakuban_ui::store;

use super::canvas::{Canvas, WIDE};
use crate::support::Fake;

const SHOP: &str = "# Shop\n\nSells things.\n\n## Cart\n\nHolds what is chosen.\n\n### Totals\n\nAdds up.\n\n### Discounts\n\nTakes off.\n\n## Orders\n\nWhat was bought.\n\n### Returns\n\nSent back.\n";

fn centre_of(canvas: &Canvas, references: &[&str]) -> f32 {
    let first = canvas.card(references[0]);
    let last = canvas.card(references[references.len() - 1]);
    (first[1] + last[1] + last[3]) / 2.0
}

fn middle_of_columns(canvas: &Canvas) -> f32 {
    let [_, y, _, height] = canvas.rect("columns-canvas").unwrap();
    y + height / 2.0
}

fn close(a: f32, b: f32) -> bool {
    (a - b).abs() <= 1.0
}

#[test]
fn selecting_a_card_brings_its_relatives_into_line_with_it() {
    for still in [true, false] {
        let mut canvas = Canvas::over(Fake::desktop(&[("01-shop.md", SHOP)]), WIDE, still);
        canvas.select("01-shop#cart");
        let middle = middle_of_columns(&canvas);
        let [x, _, width, _] = canvas.card("01-shop#cart");
        assert!(close(x + width / 2.0, WIDE.0 / 2.0), "the column of the selected card is in the middle, not at {x}");
        assert!(close(centre_of(&canvas, &["01-shop#shop"]), middle));
        assert!(close(centre_of(&canvas, &["01-shop#cart"]), middle), "{:?} against {middle}", canvas.card("01-shop#cart"));
        assert!(close(centre_of(&canvas, &["01-shop#totals", "01-shop#discounts"]), middle));
        assert!(canvas.app.state.columns_ui.is_aligned());
    }
}

#[test]
fn a_second_look_at_the_selected_card_brings_it_back() {
    let mut canvas = Canvas::with(&[("01-shop.md", SHOP)]);
    canvas.select("01-shop#cart");
    let there = canvas.column(1);
    canvas.app.wheel(600.0, 400.0, 90.0);
    canvas.settle();
    assert!(!close(canvas.column(1), there));
    canvas.act(|state, tx| store::select(state, tx, Some("01-shop#cart"), true));
    assert!(close(canvas.column(1), there));
}

#[test]
fn look() {
    let mut canvas = Canvas::with(&[("01-shop.md", SHOP)]);
    let show = |canvas: &Canvas, what: &str| {
        println!(
            "== {what}: across {} columns {:?} aligned {}",
            canvas.across(),
            [canvas.column(0), canvas.column(1), canvas.column(2)],
            canvas.app.state.columns_ui.is_aligned()
        );
        for element in canvas.app.elements() {
            let Some(key) = &element.key else { continue };
            if key.starts_with("card:") || key.starts_with("column") || key == "rows" || key == "slot" || key == "before" {
                println!("{key} {:?}", element.rect);
            }
        }
        println!("max {:?} {:?}", canvas.app.scroll_max_f64("columns-canvas"), canvas.app.scroll_max_f64("column-1"));
    };
    show(&canvas, "opened");
    canvas.app.update(|state, tx| store::select(state, tx, Some("01-shop#cart"), true));
    for frame in 0..4 {
        canvas.app.frame(1.0 / 60.0);
        show(&canvas, &format!("frame {frame}"));
    }
    canvas.settle();
    show(&canvas, "settled");
}
