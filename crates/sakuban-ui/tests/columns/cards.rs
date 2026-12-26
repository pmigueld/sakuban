use rune::Key;
use sakuban_core::{Request, RunScope};
use sakuban_ui::state::{Layout, MarginTab};
use sakuban_ui::{WINDOW_SIZE, store};

use super::canvas::{ONE, chapters, open, open_over};
use crate::support::{Fake, Window, finished_run, run};

fn fill(window: &Window, reference: &str) -> rune::Color {
    window.element(&sakuban_ui::columns::card_key(reference)).unwrap_or_else(|| panic!("no card of {reference}")).fill
}

fn reads(window: &mut Window) {
    window.does(|state, tx| store::set_read_only(state, tx, true));
}

#[test]
fn draws_one_column_per_depth_evenly_lit_until_something_is_selected() {
    let mut window = open(&chapters());
    window.does(|state, tx| store::select(state, tx, None, true));
    assert_eq!(window.cards_of(0), ["01-one#one", "02-two#two"]);
    assert_eq!(window.cards_of(1), ["01-one#alpha", "01-one#beta", "01-one#gamma", "02-two#other"]);
    assert_eq!(window.cards_of(2), ["01-one#deep", "01-one#deeper"]);
    let near = fill(&window, "01-one#one");
    assert!(window.cards().iter().all(|card| fill(&window, card) == near));
    assert!(window.element("slot").is_none());
    assert!(window.element("trail").is_none());
}

#[test]
fn a_click_selects_a_card_and_lights_what_belongs_to_it() {
    let mut window = open(&chapters());
    let at = window.head("01-one#alpha");
    window.hit(at);
    assert_eq!(window.chosen(), Some("01-one#alpha"));
    let color = window.app.state.theme.look(true).color;
    let lit = |window: &Window, reference: &str| {
        let fill = fill(window, reference);
        [("full", color.card), ("near", color.card_near), ("far", color.card_far)].into_iter().find(|(_, known)| *known == fill).map(|(name, _)| name)
    };
    for (reference, light) in [
        ("01-one#alpha", "full"),
        ("01-one#deep", "full"),
        ("01-one#deeper", "full"),
        ("01-one#one", "near"),
        ("01-one#beta", "near"),
        ("01-one#gamma", "near"),
        ("02-two#two", "far"),
        ("02-two#other", "far"),
    ] {
        assert_eq!(lit(&window, reference), Some(light), "{reference}");
    }
    let card = window.see("card:01-one#alpha");
    assert_eq!((card.role.as_str(), card.name.as_str()), ("article", "Alpha"));
    assert_eq!(window.current(), ["trail/step-1", "card:01-one#alpha"]);

    let below = window.body("01-one#beta");
    window.hit(below);
    assert_eq!(window.chosen(), Some("01-one#beta"), "the text of a card selects it too");
}

#[test]
fn highlighting_the_context_lights_what_is_sent_instead_of_the_tree() {
    let mut window = open(&chapters());
    window.choose("01-one#beta");
    window.does(|state, tx| {
        store::set_scope(state, tx, RunScope::Slice);
        store::toggle_context_highlight(state, tx);
    });
    let color = window.app.state.theme.look(true).color;
    let state = &window.app.state;
    let context = state.context_of("01-one#beta", state.scope).expect("its context");
    assert!(!context.included_refs.is_empty());
    for card in window.cards() {
        let sent = card == "01-one#beta" || context.included_refs.contains(&card);
        assert_eq!(fill(&window, &card), if sent { color.card } else { color.card_far }, "{card}");
    }
}

#[test]
fn keeps_a_place_for_a_subsection_beside_the_selected_card_and_adds_one_there() {
    let mut window = open(&chapters());
    window.choose("01-one#alpha");
    let slot = window.element("slot").expect("the place");
    assert!(slot.path.contains("/column-2/"));
    assert!(slot.rect[1] > window.card("01-one#deeper")[1]);

    window.choose("01-one#deep");
    assert!(window.element("slot").unwrap().path.contains("/column-3/"), "a column of its own beside the deepest cards");

    window.does(|state, tx| store::start_editing(state, tx, "01-one#deep"));
    assert!(window.element("slot").is_none());
    window.does(|state, tx| store::settle_editing(state, tx, |_, _, _| {}));
    window.choose("01-one#beta");
    let at = window.middle_of("slot");
    window.hit(at);
    assert_eq!(window.outline(), ["# One", "## Alpha", "### Deep", "### Deeper", "## Beta", "### New section", "## Gamma", "# Two", "## Other"]);
    assert_eq!(window.edits(), window.chosen());
    assert!(window.element("slot").is_none());

    let mut reading = open(&chapters());
    reading.choose("01-one#alpha");
    reads(&mut reading);
    assert!(reading.element("slot").is_none());
}

#[test]
fn a_section_of_the_sixth_level_offers_no_subsection() {
    let deep = "# A\n\n## B\n\n### C\n\n#### D\n\n##### E\n\n###### F\n";
    let mut window = open(&[("01-a.md", deep)]);
    window.choose("01-a#e");
    assert!(window.element("slot").is_some());
    window.choose("01-a#f");
    assert!(window.element("slot").is_none());
}

#[test]
fn an_opening_text_is_a_card_that_is_not_a_section_and_opens_the_raw_chapter() {
    let mut window = open(&chapters());
    let at = window.middle_of("preamble");
    let before = window.chosen().map(str::to_owned);
    window.hit(at);
    assert_eq!(window.chosen().map(str::to_owned), before);
    assert_eq!(window.see("preamble").name, "The chapter’s opening text, before its first heading. Double-click to edit it in the chapter’s raw text.");
    window.hit_twice(at);
    assert_eq!(window.app.state.raw_chapter_key(), Some("01-one"));

    let mut reading = open(&chapters());
    reads(&mut reading);
    let at = reading.middle_of("preamble");
    reading.hit_twice(at);
    assert_eq!(reading.app.state.raw_chapter_key(), None);
}

#[test]
fn a_chapter_without_sections_offers_its_first_one() {
    let mut window = open(&[("01-one.md", ONE), ("02-bare.md", "Only an opening.\n"), ("03-none.md", "")]);
    let offers: Vec<_> = window.app.elements().into_iter().filter(|element| element.key.as_deref() == Some("add-first")).collect();
    assert_eq!(offers.len(), 2);
    let [x, y, width, height] = offers[1].rect;
    window.hit((x + width / 2.0, y + height / 2.0));
    assert_eq!(window.outline().last().map(String::as_str), Some("# New section"));
    assert!(window.chosen().unwrap().starts_with("03-none#"));

    reads(&mut window);
    assert!(window.element("add-first").is_none());
}

#[test]
fn a_double_click_edits_a_card_in_place_and_does_not_when_reading() {
    let mut window = open(&chapters());
    let at = window.head("01-one#beta");
    window.hit_twice(at);
    assert_eq!(window.edits(), Some("01-one#beta"));
    assert_eq!(window.focused(), "draft-body");
    assert_eq!(window.with_role("multiline-text-input").iter().filter(|field| field.under.contains(&"card:01-one#beta".to_owned())).count(), 2);

    let mut reading = open(&chapters());
    reads(&mut reading);
    let at = reading.head("01-one#beta");
    reading.hit_twice(at);
    assert_eq!(reading.edits(), None);
    assert_eq!(reading.chosen(), Some("01-one#beta"));
}

#[test]
fn the_selected_card_offers_its_controls_by_name_and_none_when_reading() {
    let mut window = open(&chapters());
    let controls = ["Run this section", "Edit this section", "More actions", "Add a section above", "Add a section below", "Add a subsection"];
    window.does(|state, tx| store::select(state, tx, None, true));
    assert!(!window.names("button").iter().any(|name| controls.contains(&name.as_str())));
    window.choose("01-one#beta");
    let names = window.names("button");
    for control in controls {
        assert_eq!(names.iter().filter(|name| *name == control).count(), 1, "{control} among {names:?}");
    }
    assert!(!names.contains(&String::new()), "every button says what it does: {names:?}");
    assert!(window.within("01-one#beta", "keys").is_some());
    assert!(window.within("01-one#beta", "grip").is_some());
    reads(&mut window);
    let names = window.names("button");
    assert!(!names.iter().any(|name| controls.contains(&name.as_str())), "{names:?}");
    assert!(window.within("01-one#beta", "keys").is_none());
    assert!(window.within("01-one#beta", "grip").is_none());
}

#[test]
fn the_buttons_on_the_edges_of_a_card_add_a_section_above_and_below_it() {
    for (button, expected) in [("above", 4), ("below", 5)] {
        let mut window = open(&chapters());
        window.choose("01-one#beta");
        let at = window.middle_of(button);
        window.hit(at);
        assert_eq!(window.outline()[expected], "## New section", "{button}: {:?}", window.outline());
        assert_eq!(window.outline().len(), 9);
        assert_eq!(window.edits(), window.chosen());
    }
}

#[test]
fn a_control_of_the_selected_card_leaves_the_selection_alone() {
    let mut window = open(&chapters());
    window.choose("01-one#beta");
    let asked = window.app.state.scroll_nonce;
    let run = window.within("01-one#beta", "run").unwrap().rect;
    window.hit((run[0] + run[2] / 2.0, run[1] + run[3] / 2.0));
    assert!(window.app.state.margin_open);
    assert_eq!(window.app.state.margin_tab, MarginTab::Runs);
    assert_eq!((window.chosen(), window.app.state.scroll_nonce), (Some("01-one#beta"), asked));
    let edit = window.within("01-one#beta", "edit").unwrap().rect;
    window.hit((edit[0] + edit[2] / 2.0, edit[1] + edit[3] / 2.0));
    assert_eq!(window.edits(), Some("01-one#beta"));
}

#[test]
fn more_actions_opens_the_menu_of_the_section() {
    let mut window = open(&chapters());
    window.choose("01-one#beta");
    let more = window.within("01-one#beta", "more").unwrap().rect;
    window.hit((more[0] + more[2] / 2.0, more[1] + more[3] / 2.0));
    let items = window.with_role("menu-item");
    assert!(items.len() >= 5, "{items:?}");
    window.type_key(Key::Escape);
    assert!(window.with_role("menu-item").is_empty());
    window.type_key(Key::Enter);
    assert_eq!(window.app.state.editing_ref(), Some("01-one#beta"));
    assert_eq!(window.chosen(), Some("01-one#beta"));
}

#[test]
fn a_card_shows_its_status_and_its_runs_and_the_runs_open_beside_it() {
    let source = "# Engine\n\nHow.\n\n## Runs <!-- section:id=\"runs\" status=\"done\" -->\n\nA run.\n\n## Agents\n\nWho.\n";
    let fake = Fake::desktop(&[("01-engine.md", source)]).with_runs(vec![run("one"), finished_run("two")]);
    let mut window = open_over(fake, WINDOW_SIZE);
    window.choose("01-engine#agents");
    assert!(window.all().iter().any(|seen| format!("{} {}", seen.name, seen.description).contains("Status: done")));
    let runs = window.within("01-engine#runs", "runs").expect("the count of its runs");
    assert!(window.names("button").contains(&"2 runs. Show them".to_owned()));
    assert!(window.within("01-engine#agents", "runs").is_none());
    let [x, y, width, height] = runs.rect;
    window.hit((x + width / 2.0, y + height / 2.0));
    assert_eq!(window.chosen(), Some("01-engine#runs"));
    assert_eq!((window.app.state.margin_open, window.app.state.margin_tab), (true, MarginTab::Runs));
}

#[test]
fn the_trail_names_the_way_to_the_selection_and_leads_back_along_it() {
    let mut window = open(&chapters());
    window.choose("01-one#deep");
    let steps: Vec<(String, bool)> = window
        .all()
        .into_iter()
        .filter(|seen| seen.key.starts_with("step-"))
        .map(|seen| (seen.name.clone(), window.current().contains(&format!("trail/{}", seen.key))))
        .collect();
    assert_eq!(steps, [("One".into(), false), ("Alpha".into(), false), ("Deep".into(), true)]);
    assert_eq!(window.see("trail").name, "Path to the selected section");
    let at = window.middle_of("step-1");
    window.hit(at);
    assert_eq!(window.chosen(), Some("01-one#alpha"));
}

#[test]
fn a_link_in_a_card_goes_to_the_section_it_names() {
    let mut window = open(&[("01-one.md", "# One\n\nSee [the last one](#last).\n\n## Mid\n\nWords.\n\n## Last\n\nEnd.\n")]);
    window.does(|state, tx| store::select(state, tx, None, true));
    let link = window.with_role("link");
    assert_eq!(link.len(), 1, "{link:?}");
    window.app.click_by_role("link", &link[0].name);
    window.still();
    assert_eq!(window.chosen(), Some("01-one#last"));
}

#[test]
fn the_keys_walk_within_a_column_and_across_and_take_the_focus_along() {
    let mut window = open(&chapters());
    window.choose("01-one#one");
    for (key, reference) in [
        (Key::Right, "01-one#alpha"),
        (Key::Down, "01-one#beta"),
        (Key::Down, "01-one#gamma"),
        (Key::Down, "02-two#other"),
        (Key::Up, "01-one#gamma"),
        (Key::Up, "01-one#beta"),
        (Key::Up, "01-one#alpha"),
        (Key::Right, "01-one#deep"),
        (Key::Left, "01-one#alpha"),
        (Key::Left, "01-one#one"),
    ] {
        window.type_key(key);
        assert_eq!(window.chosen(), Some(reference));
        assert_eq!(window.focused(), sakuban_ui::columns::card_key(reference));
    }
    window.type_key(Key::Enter);
    assert_eq!(window.edits(), Some("01-one#one"));
}

#[test]
fn a_drawn_card_follows_its_text_and_keeps_its_place_through_another_layout() {
    let mut window = open(&chapters());
    window.choose("01-one#beta");
    window.fake.change("01-one.md", &ONE.replace("Body of beta.", "Another body."));
    window.still();
    let shown = |window: &Window, words: &str| window.app.elements().iter().any(|element| element.text.as_deref().is_some_and(|text| text.contains(words)));
    assert!(shown(&window, "Another body.") && !shown(&window, "Body of beta."));
    let at = window.offset(1);
    window.does(|state, tx| store::set_layout(state, tx, Layout::Page));
    window.does(|state, tx| store::set_layout(state, tx, Layout::Columns));
    assert_eq!(window.chosen(), Some("01-one#beta"));
    assert!(super::canvas::near(window.offset(1), at));
}

#[test]
fn an_empty_specification_waits_with_its_first_card_open() {
    let mut window = open(&[]);
    assert!(window.element("first-card").is_some());
    let text = |window: &Window, key: &str| window.element(key).and_then(|element| element.text);
    assert_eq!(text(&window, "first-path").as_deref(), Some("spec/00-….md"));
    assert_eq!(text(&window, "first-state").as_deref(), Some("· not saved yet"));
    window.write("My plan");
    assert_eq!(text(&window, "first-path").as_deref(), Some("spec/00-my-plan.md"));
    assert_eq!(window.fake.count(|request| matches!(request, Request::WriteFile { .. })), 0);
}

#[test]
fn an_empty_specification_that_is_only_read_says_so() {
    let mut window = open(&[]);
    window.does(|state, tx| store::set_read_only(state, tx, true));
    let note = window.element("waiting-note").and_then(|note| note.text);
    assert_eq!(note.as_deref(), Some("Nothing is written here yet. Leave reading mode to write the first card."));
    assert!(window.element("first-card").is_none());
}

#[test]
fn a_picture_in_a_card_shows_as_soon_as_it_has_arrived() {
    let url = "https://example.com/shelf.png";
    let source = format!("# One\n\n![A shelf]({url})\n\n## Two\n\nWords.\n");
    let mut window = open(&[("01-one.md", &source)]);
    window.choose("01-one#two");
    assert_eq!(window.fake.pictures(), [url]);
    let before = window.card("01-one#one")[3];
    let shown = window.app.elements().iter().filter(|element| element.role == "image").count();
    window.fake.inbox.push(sakuban_ui::Inbound::Picture { url: url.into(), result: Ok(crate::store::pictures::PNG.into()) });
    for _ in 0..400 {
        window.app.frame(super::canvas::FRAME);
        std::thread::sleep(std::time::Duration::from_millis(1));
        if window.card("01-one#one")[3] != before {
            break;
        }
    }
    window.still();
    assert_ne!((window.card("01-one#one")[3], window.app.elements().iter().filter(|element| element.role == "image").count()), (before, shown));
}

#[test]
fn a_drag_over_the_words_of_a_card_takes_the_words_and_leaves_the_cards_alone() {
    let mut window = open(&chapters());
    window.choose("01-one#beta");
    let clipboard = rune::clipboard::memory();
    window.app.use_clipboard(&clipboard);
    let words = |window: &Window| window.app.elements().into_iter().find(|element| element.text.as_deref() == Some("Body of gamma.")).unwrap().rect;
    let [x, y, _, height] = words(&window);
    let (across, middle) = (window.across(), y + height / 2.0);
    window.down((x + 0.5, middle));
    for step in 1..=12_u8 {
        window.drift((x + 0.5 + 12.0 * f32::from(step), middle));
    }
    window.up((x + 144.0, middle));
    assert_eq!(window.app.selected_text().as_deref(), Some("Body of gamma."));
    assert_eq!(window.chosen(), Some("01-one#beta"));
    assert!(super::canvas::near(window.across(), across));
    assert_eq!(*window.gesture(), sakuban_ui::columns::gesture::Gesture::Idle);
    window.press_with(Key::Command('c'), rune::Mods { cmd: true, ..rune::Mods::NONE });
    assert_eq!(clipboard.text().as_deref().map(String::as_str), Some("Body of gamma."));

    let [x, y, _, height] = words(&window);
    window.hit((x + 20.0, y + height / 2.0));
    assert_eq!(window.chosen(), Some("01-one#gamma"));
    let [x, y, _, height] = words(&window);
    window.hit_twice((x + 20.0, y + height / 2.0));
    assert_eq!(window.edits(), Some("01-one#gamma"));
}
