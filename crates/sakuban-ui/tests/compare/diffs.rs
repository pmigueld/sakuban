use std::cell::RefCell;

use rune::{App, AppSpec, Env, Runtime, ScrollSpec, col};
use sakuban_ui::AppState;
use sakuban_ui::runs::{Diff, diff_view};

thread_local!(static SHOWN: RefCell<Diff> = RefCell::default());

fn drawn(lines: impl Iterator<Item = String>) -> Runtime<AppState> {
    let lines = lines.collect::<Vec<_>>().join("\n");
    SHOWN.set(Diff::parse(&format!("diff --git a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -0,0 +1 @@\n{lines}")));
    let spec = AppSpec::new("Diff", (600.0, 400.0), AppState::for_scene, |state: &AppState, _| {
        let diff = SHOWN.with_borrow(Clone::clone);
        let page = col().w_full().h_full().scroll(ScrollSpec { stick_bottom: false });
        page.child(diff_view(state.theme.look(false), "diff", &diff, true))
    });
    let mut app = App::new(spec).headless_runtime((600.0, 400.0), Env::new(true, 1.0));
    app.frame(0.0);
    app
}

#[test]
fn a_very_large_diff_builds_only_the_lines_near_the_view() {
    let app = drawn((0..100_000).map(|at| format!("+line {at}")));
    assert!(app.accessibility_json().to_string().contains("+line 3"));
    let built = app.elements().len();
    assert!((20..1000).contains(&built), "{built}");
}

#[test]
fn a_very_long_line_is_cut_and_copied_whole() {
    let long = format!("+{}", "é".repeat(9000));
    let mut app = drawn([long.clone()].into_iter());
    let clipboard = rune::clipboard::memory();
    app.use_clipboard(&clipboard);
    assert!(!app.accessibility_json().to_string().contains(&long));
    app.click("copy-line");
    app.frame(0.0);
    assert_eq!(clipboard.text().as_deref().map(String::as_str), Some(long.as_str()));
}
