use rune::{Key, KeyEvent, Mods};
use sakuban_ui::state::{Layout, Overlay};
use sakuban_ui::store::{self, EditEvent, Editing, KeptDraft, SectionDraft, UnsavedDraft};
use sakuban_ui::{HostReply, Opening};

use crate::shell::open_sized;
use crate::support::{Fake, Window};

const ENGINE: &str = "# Engine\n\nIntro.\n\n## Runs\n\nA run is one try.\n\n## Agents\n\nWho does it.\n";
const WITHOUT_RUNS: &str = "# Engine\n\nIntro.\n\n## Agents\n\nWho does it.\n";
const RUNS: &str = "01-engine#runs";
const TYPED: &str = "A run is one try. More.";
const BODY: &str = "draft-body";
const PANEL: &str = "orphan";
const WHY: &str = "draft-lost";
const SAVE: &str = "draft-save";
const LAYOUTS: [Layout; 2] = [Layout::Page, Layout::Columns];
const COMMAND: Mods = Mods { cmd: true, ..Mods::NONE };

type Loss = fn(&mut Window);

const LOSSES: [Loss; 3] = [
    |window| window.fake.remove("01-engine.md"),
    |window| window.fake.change("01-engine.md", WITHOUT_RUNS),
    |window| window.act(|state, tx| store::remove_section(state, tx, RUNS)),
];

fn long() -> String {
    (0..60).map(|at| format!("## Part {at}\n\n{}\n\n", "Words that fill the page. ".repeat(12))).collect()
}

fn window(layout: Layout, size: (f32, f32)) -> Window {
    let other = format!("# Other\n\n{}", long());
    let mut window = open_sized(Fake::desktop(&[("01-engine.md", ENGINE), ("02-other.md", &other)]), size);
    window.act(|state, tx| store::set_layout(state, tx, layout));
    window
}

fn typing(layout: Layout) -> Window {
    let mut window = window(layout, sakuban_ui::WINDOW_SIZE);
    window.act(|state, tx| store::start_editing(state, tx, RUNS));
    window.rest();
    window.write(" More.");
    assert_eq!((window.focused().as_str(), text(&window)), (BODY, TYPED));
    window
}

fn raw() -> Window {
    let mut window = window(Layout::Page, sakuban_ui::WINDOW_SIZE);
    window.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")));
    window.rest();
    window.write("More.");
    window
}

fn first_card(layout: Layout) -> Window {
    let mut window = open_sized(Fake::desktop(&[]), sakuban_ui::WINDOW_SIZE);
    window.act(|state, tx| store::set_layout(state, tx, layout));
    window.rest();
    window.focus("draft-title");
    window.write("Plan");
    window
}

fn lose(window: &mut Window) {
    window.fake.remove("01-engine.md");
    window.rest();
}

fn text(window: &Window) -> &str {
    &window.app.state.draft.body.text
}

fn told(window: &Window) -> String {
    let why = window.find(WHY).or_else(|| window.find("draft-note")).unwrap().name;
    assert_eq!(window.see(&window.focused()).description, why);
    why
}

fn drawn_at(window: &Window, key: &str) -> f32 {
    window.app.elements().into_iter().find(|element| element.key.as_deref() == Some(key) && !element.exiting).unwrap().rect[1]
}

fn fields(window: &Window) -> usize {
    window.app.elements().iter().filter(|element| element.key.as_deref() == Some(BODY) && !element.exiting).count()
}

#[test]
fn a_draft_whose_place_goes_moves_above_the_text_with_its_caret_and_selection() {
    for layout in LAYOUTS {
        for loss in LOSSES {
            let mut window = typing(layout);
            assert!(!window.shows(PANEL));
            window.app.update(|state, _| state.draft.body.set_selection(2, 5));
            loss(&mut window);
            window.rest();
            assert_eq!((window.shows(PANEL), fields(&window), window.focused().as_str()), (true, 1, BODY), "{layout:?}");
            assert_eq!(told(&window).trim_start_matches("Not saved. "), window.app.state.orphaned_draft().unwrap());
            let shown = if layout == Layout::Page { "document" } else { "columns" };
            let ([_, top, _, height], [_, under, ..]) = (window.place(PANEL), window.place(shown));
            assert!(under >= top + height - 1.0, "{shown} is under it: {under} and {top} + {height}");
            window.write("try");
            assert_eq!(text(&window), "A try is one try. More.");
        }
    }
}

#[test]
fn a_raw_chapter_and_a_first_card_are_kept_the_same_way() {
    let mut window = raw();
    lose(&mut window);
    assert_eq!((window.shows(PANEL), fields(&window), window.focused().as_str()), (true, 1, BODY));
    assert!(!window.shows("draft-title") && told(&window).starts_with("The chapter you were editing"));
    window.write(" On.");
    assert!(text(&window).starts_with("More. On.# Engine"));

    for layout in LAYOUTS {
        let mut window = first_card(layout);
        window.fake.change("00-early.md", "# Early\n");
        window.rest();
        assert_eq!((window.shows(PANEL), fields(&window), window.focused().as_str()), (true, 1, "draft-title"));
        assert!(told(&window).starts_with("A chapter appeared in the folder"));
        window.write("s");
        assert_eq!(window.app.state.draft.title.text, "Plans");
    }
}

#[test]
fn a_screen_reader_hears_why_in_the_field_it_lands_in() {
    let mut window = typing(Layout::Page);
    lose(&mut window);
    let why = window.app.state.orphaned_draft().unwrap();
    let panel = window.see(PANEL);
    assert_eq!((panel.role.as_str(), panel.name.as_str()), ("region", "Unsaved text"));
    assert_eq!((window.see(BODY).description.as_str(), window.see("draft-title").description.as_str()), (why, why));
    let alerts: Vec<String> = window.names("alert");
    assert_eq!(alerts, [why], "it is said once when it happens");
}

#[test]
fn its_text_can_be_selected_and_copied() {
    let mut window = typing(Layout::Columns);
    let clipboard = rune::clipboard::memory();
    window.app.use_clipboard(&clipboard);
    lose(&mut window);
    window.press_with(Key::Command('a'), COMMAND);
    window.press_with(Key::Command('c'), COMMAND);
    assert_eq!(clipboard.text().as_deref().map(String::as_str), Some(TYPED));
}

#[test]
fn its_button_saves_it_as_a_chapter() {
    let mut window = typing(Layout::Page);
    lose(&mut window);
    assert_eq!(window.see(SAVE).name, "Save as a new chapter");
    window.tap(SAVE);
    assert!(window.app.state.editing.is_none() && !window.shows(PANEL));
    assert_eq!(window.fake.on_disk("03-runs.md").as_deref(), Some("# Runs\n\nA run is one try. More.\n"));
    assert_eq!(window.app.state.selected.as_deref(), Some("03-runs#runs"));

    let mut window = raw();
    lose(&mut window);
    assert_eq!(window.see(SAVE).name, "Save as a chapter again");
    window.tap(SAVE);
    assert_eq!(window.fake.on_disk("01-engine.md"), Some(format!("More.{ENGINE}")));
    assert!(window.app.state.editing.is_none() && !window.shows(PANEL));

    let mut window = first_card(Layout::Columns);
    window.fake.change("00-early.md", "# Early\n");
    window.rest();
    assert_eq!(window.see(SAVE).name, "Save as another chapter");
    window.press_with(Key::Enter, COMMAND);
    assert!(window.app.state.editing.is_none() && window.app.state.spec.chapters.len() == 2);
}

#[test]
fn a_refusal_takes_the_place_of_the_explanation_until_more_is_written() {
    let mut window = typing(Layout::Page);
    lose(&mut window);
    let why = window.app.state.orphaned_draft().unwrap();
    window.fake.fail_next_write("The disk is full");
    window.tap(SAVE);
    assert_eq!((window.shows(PANEL), text(&window), window.shows(WHY)), (true, TYPED, false));
    assert!(window.see("draft-note").name.contains("The disk is full"));

    window.focus(BODY);
    window.write("!");
    assert!(window.shows(WHY) && !window.shows("draft-note"));

    let before = window.fake.writes().len();
    window.press_with(Key::Enter, COMMAND);
    assert_eq!((window.see("draft-note").name, window.shows(WHY)), (format!("Not saved. {why}"), false));
    assert_eq!((window.fake.writes().len(), window.focused().as_str()), (before, BODY));
}

#[test]
fn only_what_the_keys_do_is_shown_as_a_key() {
    let mut window = typing(Layout::Page);
    lose(&mut window);
    let bar =
        |window: &Window| window.all().into_iter().filter(|seen| seen.under.iter().any(|key| key == "draft-bar")).map(|seen| seen.name).collect::<Vec<_>>();
    let shown = bar(&window);
    assert!(shown.iter().any(|name| name == "discard") && !shown.iter().any(|name| name == "save" || name == "link"), "{shown:?}");
}

#[test]
fn discarding_asks_first_and_the_keys_go_on_in_the_text() {
    for layout in LAYOUTS {
        let mut window = typing(layout);
        lose(&mut window);
        window.tap("draft-discard");
        assert!(window.said("Discard what you wrote?") && window.focused() == BODY);
        window.tap("draft-keep");
        assert_eq!((window.shows(PANEL), window.focused().as_str(), text(&window)), (true, BODY, TYPED));
        window.press(Key::Escape);
        window.press(Key::Escape);
        assert!(window.app.state.editing.is_none() && !window.shows(PANEL) && window.fake.writes().is_empty());
    }
}

#[test]
fn a_first_card_that_was_emptied_can_still_be_left() {
    let mut window = first_card(Layout::Page);
    window.fake.change("00-early.md", "# Early\n");
    window.rest();
    for _ in 0..4 {
        window.press(Key::Backspace);
    }
    assert!(window.shows(PANEL) && window.shows("draft-discard"));
    window.press(Key::Escape);
    assert!(window.app.state.editing.is_none() && !window.shows(PANEL));
}

#[test]
fn a_draft_goes_back_to_its_place_when_that_returns() {
    for layout in LAYOUTS {
        for reference in [RUNS, "02-other#part-40"] {
            let mut window = window(layout, sakuban_ui::WINDOW_SIZE);
            let path = format!("{}.md", reference.split('#').next().unwrap());
            let before = window.fake.on_disk(&path).unwrap();
            window.act(|state, tx| store::start_editing(state, tx, reference));
            window.rest();
            window.write("abcdef");
            let end = text(&window).len();
            window.app.update(|state, _| state.draft.body.set_selection(end - 4, end - 2));
            window.fake.remove(&path);
            window.rest();
            assert!(window.shows(PANEL));
            window.fake.change(&path, &before);
            window.rest();
            assert_eq!((window.shows(PANEL), fields(&window), window.focused().as_str()), (false, 1, BODY), "{layout:?} {reference}");
            assert!((0.0..860.0).contains(&drawn_at(&window, BODY)), "{layout:?} {reference} is at {}", drawn_at(&window, BODY));
            window.write("-");
            assert!(text(&window).ends_with("ab-ef"), "{}", text(&window));
            window.press_with(Key::Enter, COMMAND);
            assert!(window.app.state.editing.is_none() && window.fake.on_disk(&path).unwrap().contains("ab-ef"));
        }
    }
}

#[test]
fn no_key_is_lost_while_it_moves_and_while_it_goes_back() {
    for layout in LAYOUTS {
        for reference in [RUNS, "02-other#part-40"] {
            let mut window = window(layout, sakuban_ui::WINDOW_SIZE);
            let path = format!("{}.md", reference.split('#').next().unwrap());
            let before = window.fake.on_disk(&path).unwrap();
            window.act(|state, tx| store::start_editing(state, tx, reference));
            window.rest();
            let mut keys = "0123456789abcdefghijklmnopqrstuvwxyz".chars();
            let mut hammer = |window: &mut Window| {
                for char in keys.by_ref().take(12) {
                    window.app.key(KeyEvent::from(Key::Text(char.to_string())));
                    window.app.frame(1.0 / 60.0);
                }
            };
            hammer(&mut window);
            window.fake.remove(&path);
            hammer(&mut window);
            assert!(window.shows(PANEL));
            window.fake.change(&path, &before);
            hammer(&mut window);
            window.rest();
            assert!(text(&window).ends_with("0123456789abcdefghijklmnopqrstuvwxyz"), "{layout:?} {reference}: {}", text(&window));
            assert_eq!((window.shows(PANEL), window.focused().as_str()), (false, BODY));
        }
    }
}

#[test]
fn it_never_takes_the_keys_from_another_field_or_from_a_window_on_top() {
    let mut window = typing(Layout::Page);
    window.act(|state, _| state.contents_open = true);
    window.tap("new-chapter");
    let other = window.focused();
    assert!(!other.is_empty() && !other.starts_with("draft"), "{other}");
    lose(&mut window);
    assert_eq!((window.shows(PANEL), window.focused()), (true, other));

    let mut window = typing(Layout::Page);
    window.act(|state, _| state.overlay = Some(Overlay::Switcher));
    window.rest();
    let finder = window.focused();
    assert!(!finder.is_empty() && !finder.starts_with("draft"), "{finder}");
    lose(&mut window);
    assert_eq!((window.shows(PANEL), window.focused()), (true, finder));
    window.press(Key::Escape);
    assert_eq!((window.app.state.overlay, window.focused().as_str()), (None, BODY));
}

#[test]
fn a_long_text_scrolls_and_leaves_the_buttons_and_the_page_in_sight() {
    for size in [(800.0, 600.0), (1140.0, 700.0), (640.0, 420.0)] {
        for layout in LAYOUTS {
            for raw in [false, true] {
                if raw && layout == Layout::Columns {
                    continue;
                }
                let mut window = window(layout, size);
                if raw {
                    window.act(|state, tx| store::open_raw_chapter(state, tx, Some("01-engine")));
                } else {
                    window.act(|state, tx| store::start_editing(state, tx, RUNS));
                }
                window.app.update(|state, tx| {
                    let body = format!("{}{}", state.draft.body.text, "A line.\n".repeat(80));
                    state.draft.body.replace_text(body);
                    state.draft.body.set_caret(state.draft.body.text.len());
                    store::draft_changed(state, tx);
                });
                window.rest();
                lose(&mut window);
                window.write("End.");
                let ([left, top, width, height], [_, bar, _, bar_height]) = (window.place(PANEL), window.place("draft-bar"));
                let case = format!("{size:?} {layout:?} raw {raw}: {top} + {height}, bar {bar} + {bar_height}");
                assert!(left >= 0.0 && left + width <= size.0 + 0.5 && bar + bar_height <= top + height + 0.5, "{case}");
                assert!(size.1 - (top + height) >= size.1 * 0.2, "the page still shows: {case}");
                for button in [SAVE, "draft-discard"] {
                    let [x, y, width, height] = window.place(button);
                    assert!(x >= left && x + width <= size.0 && y >= top && y + height <= size.1, "{button} {case}");
                }
                let [_, caret, _, caret_height] = window.app.input_caret(BODY).unwrap();
                assert!(caret >= top && caret + caret_height <= bar + 0.5, "the caret is at {caret}: {case}");
            }
        }
    }
}

#[test]
fn nothing_is_drawn_for_an_editor_that_has_its_place() {
    let mut window = typing(Layout::Page);
    assert!(!window.shows(PANEL) && !window.shows(WHY));
    window.act(|state, tx| store::edit(state, tx, EditEvent::Discard));
    assert!(!window.shows(PANEL));
}

#[test]
fn a_raw_chapter_goes_back_to_its_place_too() {
    let mut window = raw();
    lose(&mut window);
    window.fake.change("01-engine.md", ENGINE);
    for char in " On and on.".chars() {
        window.app.key(KeyEvent::from(Key::Text(char.to_string())));
        window.app.frame(1.0 / 60.0);
    }
    window.rest();
    assert_eq!((window.shows(PANEL), fields(&window), window.focused().as_str()), (false, 1, BODY));
    assert!(text(&window).starts_with("More. On and on.# Engine"), "{}", text(&window));
    window.press_with(Key::Enter, COMMAND);
    assert!(window.app.state.editing.is_none() && window.fake.on_disk("01-engine.md").unwrap().starts_with("More. On and on.# Engine"));
}

#[test]
fn letters_are_no_shortcuts_while_a_button_of_the_raw_chapter_has_the_keys() {
    let mut window = raw();
    window.act(|state, _| state.margin_open = false);
    window.focus(SAVE);
    let before = window.app.state.context_highlight;
    for letter in ["r", "m", "h", "c", "e", "?"] {
        window.press(Key::Text(letter.into()));
    }
    let state = &window.app.state;
    assert!(state.editing.is_some() && !state.margin_open && state.overlay.is_none() && !state.any_popup_open() && state.context_highlight == before);
}

#[test]
fn text_kept_from_the_last_time_is_shown_once_even_while_its_section_is_still_there() {
    let raw = Editing::Chapter { key: "01-engine".into(), base_hash: "older".into() };
    let section = Editing::Section { reference: RUNS.into() };
    for layout in LAYOUTS {
        for (what, label, saved) in [(section.clone(), "Save as a new chapter", "03-kept.md"), (raw.clone(), "Save as a new chapter", "01-engine-unsaved.md")] {
            let mut window = window(layout, sakuban_ui::WINDOW_SIZE);
            let draft = SectionDraft { title: "Kept".into(), body: "Typed at the end.".into() };
            let unsaved = UnsavedDraft { what, source: "## Runs\n\nOlder.".into(), draft };
            let drafts = vec![KeptDraft { id: "a".into(), unsaved }];
            window.fake.host_says(HostReply { open: Some("/again".into()), opening: Opening(9), drafts, ..HostReply::default() });
            window.rest();
            assert_eq!((window.shows(PANEL), fields(&window), window.focused().as_str()), (true, 1, BODY), "{layout:?}");
            assert!(told(&window).starts_with("Sakuban stopped before this text was saved"));
            window.write(" More.");
            assert_eq!((text(&window), window.see(SAVE).name.as_str()), ("Typed at the end. More.", label));
            window.tap(SAVE);
            assert!(window.app.state.editing.is_none() && !window.shows(PANEL));
            assert!(window.fake.on_disk(saved).unwrap().contains("Typed at the end. More."), "{saved}");
        }
    }
}
