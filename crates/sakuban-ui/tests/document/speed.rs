use std::time::Instant;

use rune::{Key, KeyEvent};
use sakuban_ui::state::Layout;
use sakuban_ui::store;

use crate::shell::open_sized;
use crate::support::{Fake, Window};

const FRAME: f64 = 1.0 / 60.0;
const KEYS: usize = 200;
const WORDS: &str = "Words that fill the page, with `code` and a [[#part-3|link]] in between. ";

fn chapter(parts: usize, repeats: usize) -> String {
    let parts: String = (0..parts).map(|at| format!("## Part {at}\n\n{}\n\n", WORDS.repeat(repeats))).collect();
    format!("# Large\n\n{parts}")
}

fn window(files: &[(String, String)], layout: Layout) -> Window {
    let files: Vec<_> = files.iter().map(|(path, text)| (path.as_str(), text.as_str())).collect();
    let mut window = open_sized(Fake::desktop(&files), sakuban_ui::WINDOW_SIZE);
    window.act(|state, tx| store::set_layout(state, tx, layout));
    window.rest();
    window
}

fn report(what: &str, mut step: impl FnMut(usize)) {
    let mut taken: Vec<f64> = (0..KEYS)
        .map(|at| {
            let clock = Instant::now();
            step(at);
            clock.elapsed().as_secs_f64() * 1000.0
        })
        .collect();
    taken.sort_by(f64::total_cmp);
    println!("{what}: median {:.1} ms, 95 of 100 under {:.1} ms, longest {:.1} ms", taken[KEYS / 2], taken[KEYS * 95 / 100], taken[KEYS - 1]);
}

fn type_on(what: &str, window: &mut Window) {
    report(what, |at| {
        window.app.key(KeyEvent::from(Key::Text(char::from(b'a' + (at % 26) as u8).to_string())));
        window.app.frame(FRAME);
    });
}

#[test]
#[ignore = "measures; run it alone, in release"]
fn typing_and_moving_in_large_documents() {
    let one = [("01-large.md".to_owned(), chapter(14, 100))];
    println!("the chapter has {} characters", one[0].1.len());
    let long = [("01-large.md".to_owned(), format!("# Large\n\n{}\n", format!("{WORDS}\n\n").repeat(1350)))];
    println!("the long section has {} characters", long[0].1.len());
    let many: Vec<_> = (0..200).map(|at| (format!("{at:03}-chapter.md"), chapter(20, 3))).collect();
    println!("the workspace has {} characters in {} sections", many.iter().map(|(_, text)| text.len()).sum::<usize>(), many.len() * 21);

    for layout in [Layout::Page, Layout::Columns] {
        let mut window = window(&one, layout);
        window.act(|state, tx| store::start_editing(state, tx, "01-large#part-7"));
        window.rest();
        type_on(&format!("{layout:?}: a letter in a section of 7 KB"), &mut window);
    }
    let mut whole = window(&one, Layout::Page);
    whole.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-large")));
    whole.rest();
    type_on("Page: a letter at the start of a raw chapter of 100 KB", &mut whole);

    let mut section = window(&long, Layout::Page);
    section.act(|state, tx| store::start_editing(state, tx, "01-large#large"));
    section.rest();
    type_on("Page: a letter at the end of one section of 100 KB", &mut section);

    for layout in [Layout::Page, Layout::Columns] {
        let mut window = window(&many, layout);
        report(&format!("{layout:?}: choosing another section among 4200"), |at| {
            window.app.update(|state, tx| store::select(state, tx, Some(&format!("{:03}-chapter#part-{}", at % 200, at % 20)), true));
            window.app.frame(FRAME);
        });
        window.act(|state, tx| store::start_editing(state, tx, "100-chapter#part-7"));
        window.rest();
        type_on(&format!("{layout:?}: a letter with 4200 sections open"), &mut window);
    }
}
#[test]
fn ten_thousand_children_reuse_marks_and_alignment() {
    let files = [("01-large.md".to_owned(), chapter(10000, 1))];
    for layout in [Layout::Columns, Layout::Page] {
        let mut w = window(&files, layout);
        w.act(|s, t| {
            s.margin_open = false;
            store::select(s, t, Some("01-large#large"), true);
            store::start_editing(s, t, "01-large#large")
        });
        w.rest();
        let work = |w: &Window| (w.app.state.document_ui.mark_builds.get(), w.app.state.columns_ui.work().goals);
        let before = work(&w);
        for _ in 0..3 {
            w.app.key(KeyEvent::from(Key::Text("x".into())));
            w.app.frame(FRAME);
        }
        assert_eq!(before, work(&w), "{layout:?}");
    }
}
#[test]
fn highlight_dims_only_unsent_openings() {
    let mut w = window(&[("a.md".into(), "Before\n\n# A".into()), ("b.md".into(), "Outside\n\n# B".into())], Layout::Page);
    w.act(|s, t| {
        store::select(s, t, Some("a#a"), true);
        s.context_highlight = true
    });
    w.rest();
    assert!(w.app.elements().iter().any(|e| e.key.as_deref() == Some("dim-opening:b")));
    assert!(!w.app.elements().iter().any(|e| e.key.as_deref() == Some("dim-opening:a")));
}
