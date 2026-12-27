use rune::{Key, Mods};
use sakuban_core::{GitState, RunStatus, ServerEvent};
use sakuban_ui::state::{Layout, MarginTab, Overlay, View};
use sakuban_ui::theme::{Accent, Mode, Palette};
use sakuban_ui::{HostRequest, RecentFolder, store};

use super::{files, letter, open, open_over, open_sized};
use crate::support::{Fake, Window, run};

fn chosen(window: &Window) -> Vec<String> {
    let on = |key: &str| window.find(key).filter(|seen| seen.is("selected") || seen.is("checked")).map(|seen| seen.name);
    ["view-0", "view-1"].into_iter().filter_map(on).collect()
}

fn pressed(window: &Window, key: &str) -> bool {
    let seen = window.see(key);
    seen.is("pressed") || seen.is("checked")
}

#[test]
fn the_switch_shows_the_layout_in_use_and_none_while_comparing() {
    let mut window = open();
    assert_eq!(chosen(&window), ["Columns"]);
    window.act(|state, tx| store::set_layout(state, tx, Layout::Page));
    assert_eq!(chosen(&window), ["Document"]);
    window.act(|state, tx| store::set_view(state, tx, View::Compare));
    assert_eq!(chosen(&window), [""; 0]);
}

#[test]
fn choosing_a_layout_shows_it_keeps_it_and_leaves_compare() {
    for (from, key, expected, kept) in [(Layout::Columns, "view-1", Layout::Page, "page"), (Layout::Page, "view-0", Layout::Columns, "columns")] {
        for comparing in [false, true] {
            let mut window = open();
            window.act(|state, tx| {
                store::set_layout(state, tx, from);
                if comparing {
                    store::set_view(state, tx, View::Compare);
                }
            });
            window.tap(key);
            assert_eq!((window.app.state.view, window.app.state.layout), (View::Document, expected));
            assert!(window.fake.hosted().contains(&HostRequest::StorePreference { key: "sakuban_layout".into(), value: kept.into() }));
        }
    }
}

#[test]
fn the_toggles_say_what_is_open_and_open_and_close_it() {
    let mut window = open();
    assert!(pressed(&window, "toggle-contents") && pressed(&window, "toggle-margin") && !pressed(&window, "reading-mode"));
    let tips = ["toggle-contents", "toggle-margin", "reading-mode"].map(|key| window.hover(key));
    assert_eq!(tips, ["Contents ( [ )", "Margin ( ] )", "Reading mode"]);
    window.tap("toggle-contents");
    window.tap("toggle-margin");
    window.tap("reading-mode");
    assert!(!pressed(&window, "toggle-contents") && !pressed(&window, "toggle-margin") && pressed(&window, "reading-mode"));
    assert_eq!(window.hover("reading-mode"), "Reading mode is on: the document cannot be changed");
    assert!(!window.app.state.contents_open && !window.app.state.margin_open && window.app.state.read_only);
}

#[test]
fn the_margin_toggle_leaves_compare_for_the_document_with_its_margin() {
    let mut window = open();
    window.act(|state, tx| store::set_view(state, tx, View::Compare));
    assert!(!pressed(&window, "toggle-margin"));
    window.tap("toggle-margin");
    assert_eq!((window.app.state.view, window.app.state.margin_open), (View::Document, true));
}

#[test]
fn reading_mode_starts_once_the_open_text_is_saved_and_not_while_it_cannot_be() {
    let mut window = open();
    let edit = |window: &mut Window| {
        window.act(|state, tx| store::start_editing(state, tx, "01-engine#runs"));
        window.act(|state, tx| {
            state.draft.body.replace_text("Changed.");
            store::draft_changed(state, tx);
        });
    };
    edit(&mut window);
    window.fake.fail_next_write("The disk is full");
    window.tap("reading-mode");
    assert!(!window.app.state.read_only && window.app.state.editing.is_some());
    window.tap("reading-mode");
    assert!(window.app.state.read_only && window.app.state.editing.is_none());
    assert!(window.fake.on_disk("01-engine.md").unwrap().contains("Changed."));
}

#[test]
fn the_only_run_in_progress_opens_with_its_section_and_the_runs_tab() {
    let mut window = open_over(Fake::desktop(&files()).with_runs(vec![run("r1")]));
    assert_eq!(window.see("runs-in-progress").name, "1 run in progress");
    window.act(|state, tx| {
        store::set_margin_tab(state, tx, MarginTab::Links);
        store::toggle_margin(state, tx);
    });
    let before = window.app.state.scroll_nonce;
    window.tap("runs-in-progress");
    let state = &window.app.state;
    assert_eq!(state.selected.as_deref(), Some("01-engine#runs"));
    assert_eq!((state.margin_open, state.margin_tab, state.open_run.as_deref()), (true, MarginTab::Runs, Some("r1")));
    assert!(state.scroll_nonce > before);
}

#[test]
fn several_runs_in_progress_are_offered_by_section_and_agent() {
    let elsewhere = sakuban_core::Run { section_ref: "02-interface#margin".into(), section_title: "Old name".into(), ..run("r3") };
    let waiting = sakuban_core::Run { status: RunStatus::Queued, ..run("r2") };
    let mut window = open_over(Fake::desktop(&files()).with_runs(vec![run("r1"), waiting, elsewhere]));
    assert_eq!(window.see("runs-in-progress").name, "3 runs in progress");
    window.tap("runs-in-progress");
    assert_eq!(window.names("menu-item"), ["Runs · Claude Code", "Runs · Claude Code (2)", "Margin · Claude Code"]);
    window.tap("runs-menu/r3");
    let state = &window.app.state;
    assert_eq!((state.selected.as_deref(), state.open_run.as_deref()), (Some("02-interface#margin"), Some("r3")));
    assert!(!state.any_popup_open());
}

#[test]
fn a_run_whose_section_is_gone_opens_without_moving_the_selection() {
    let lost = sakuban_core::Run { section_ref: "09-gone#gone".into(), section_title: "Gone".into(), ..run("r1") };
    let mut window = open_over(Fake::desktop(&files()).with_runs(vec![lost]));
    window.act(|state, tx| store::select(state, tx, Some("02-interface#margin"), false));
    window.tap("runs-in-progress");
    assert_eq!(window.app.state.selected.as_deref(), Some("02-interface#margin"));
    assert_eq!(window.app.state.open_run.as_deref(), Some("r1"));
}

#[test]
fn the_branch_says_how_many_chapters_are_uncommitted_and_opens_history() {
    let mut window = open();
    assert_eq!(window.see("branch").name, "main");
    assert!(window.tip("On main. The specification matches the last commit."));
    let git = |branch: Option<&str>, head: Option<&str>, dirty: &[&str]| {
        Some(GitState { branch: branch.map(Into::into), head: head.map(Into::into), dirty_spec_files: dirty.iter().map(|path| (*path).into()).collect() })
    };
    for (now, name, tip) in [
        (git(Some("main"), Some("abc"), &["01-engine.md"]), "main +1", "1 chapter with uncommitted changes. Open History to make a checkpoint."),
        (git(None, Some("0123456789"), &[]), "0123456", "On a detached commit. The specification matches the last commit."),
        (git(None, None, &["a.md", "b.md"]), "no commits +2", "2 chapters with uncommitted changes. Open History to make a checkpoint."),
    ] {
        window.fake.push(ServerEvent::Git { git: now, runs: None });
        window.rest();
        assert_eq!(window.see("branch").name, name);
        assert!(window.tip(tip), "{tip}");
    }
    window.act(store::toggle_margin);
    window.tap("branch");
    assert_eq!((window.app.state.margin_open, window.app.state.margin_tab), (true, MarginTab::History));
    window.fake.push(ServerEvent::Git { git: None, runs: None });
    window.rest();
    assert!(window.find("branch").is_none());
}

#[test]
fn says_when_the_connection_dropped() {
    let mut window = open();
    assert!(window.find("reconnecting").is_none());
    window.fake.connect(false);
    window.rest();
    assert_eq!(window.see("reconnecting").name, "Reconnecting");
    window.fake.connect(true);
    window.rest();
    assert!(window.find("reconnecting").is_none());
}

#[test]
fn find_and_the_list_of_shortcuts_open_from_the_header() {
    let mut window = open();
    assert_eq!(window.see("find").name, "Find");
    window.tap("find");
    assert_eq!(window.app.state.overlay, Some(Overlay::Switcher));
    window.press(Key::Escape);
    window.tap("shortcuts");
    assert_eq!(window.app.state.overlay, Some(Overlay::Shortcuts));
}

#[test]
fn the_appearance_menu_offers_three_choices_and_stays_open() {
    let mut window = open();
    window.tap("appearance");
    let offered = ["Neutral", "Catppuccin", "Solarized", "Auto", "Light", "Dark", "Blue", "Emerald", "Violet", "Amber"];
    assert_eq!(window.names("menu-item-radio"), offered);
    let ticked =
        |window: &Window| -> Vec<String> { window.with_role("menu-item-radio").into_iter().filter(|seen| seen.is("checked")).map(|seen| seen.name).collect() };
    assert_eq!(ticked(&window), ["Neutral", "Auto", "Blue"]);
    for key in ["catppuccin", "dark", "violet"] {
        window.tap(&format!("appearance-menu/{key}"));
        assert!(window.app.state.popup_open("appearance-menu"), "{key}");
    }
    assert_eq!(ticked(&window), ["Catppuccin", "Dark", "Violet"]);
    let now = window.app.state.theme.preferences;
    assert_eq!((now.palette, now.mode, now.accent), (Palette::Catppuccin, Mode::Dark, Accent::Violet));
    window.press(Key::Escape);
    assert!(!window.app.state.any_popup_open());
    assert_eq!(window.focused(), "appearance");
}

#[test]
fn the_browser_has_its_files_in_the_header_and_no_branch_or_runs() {
    let mut window = open_over(Fake::browser(&files()));
    assert!(window.find("branch").is_none() && window.find("runs-in-progress").is_none());
    window.tap("files");
    assert_eq!(window.names("menu-item"), ["Import .md files…", "Export a copy"]);
    window.tap("files-menu/export");
    assert!(window.fake.hosted().contains(&HostRequest::ExportFiles));
}

#[test]
fn a_desktop_without_a_menu_bar_opens_folders_from_the_header() {
    let mut window = open();
    let recent = |name: &str| RecentFolder { id: name.into(), name: name.into(), path: format!("~/{name}") };
    window.act(move |state, _| state.host.recent = Some(vec![recent("notes"), recent("atlas")]));
    window.tap("files");
    assert_eq!(window.names("menu-item"), ["Open a folder…", "~/notes", "~/atlas"]);
    window.tap("files-menu/open");
    assert!(window.fake.hosted().contains(&HostRequest::ChooseFolder));
    window.app.set_has_native_menubar(true);
    window.settle();
    assert!(window.find("files").is_none());
}

#[test]
fn without_a_menu_bar_the_window_itself_takes_the_shortcuts_of_one() {
    let asked = |window: &Window| window.fake.hosted().iter().filter(|request| **request == HostRequest::ChooseFolder).count();
    let mut window = open();
    window.press_with(Key::Command('o'), Mods::CMD);
    assert_eq!(asked(&window), 1);
    window.press_with(Key::Command('o'), Mods { shift: true, ..Mods::CMD });
    assert_eq!(asked(&window), 1);
    window.app.set_has_native_menubar(true);
    window.settle();
    window.press_with(Key::Command('o'), Mods::CMD);
    assert_eq!(asked(&window), 1);
    assert!(window.app.core_mut().take_quit_consent().is_none());
    let mut window = open();
    window.press_with(Key::Function(11), Mods::NONE);
    assert!(window.app.take_full_screen_request().is_some());
    window.press_with(Key::Command('q'), Mods::CMD);
    assert!(window.app.core_mut().take_quit_consent().is_some());
    let mut web = open_sized(Fake::browser(&files()), (1200.0, 800.0));
    web.press_with(Key::Command('o'), Mods::CMD);
    assert_eq!(asked(&web), 0);
}

#[test]
fn everything_in_the_header_stays_inside_a_narrow_window() {
    let fake = Fake::desktop(&files()).with_runs(vec![run("r1"), run("r2")]);
    let window = open_sized(fake, (860.0, 600.0));
    for key in ["toggle-contents", "view", "runs-in-progress", "branch", "find", "appearance", "toggle-margin"] {
        let [x, _, width, _] = window.place(key);
        assert!(x >= 0.0 && x + width <= 860.0, "{key} at {x} with {width}");
    }
    let mut last = 0.0;
    for key in ["toggle-contents", "view", "runs-in-progress", "branch", "find", "shortcuts", "reading-mode", "appearance", "toggle-margin"] {
        let [x, _, width, _] = window.place(key);
        assert!(x >= last, "{key} lies over the one before it");
        last = x + width;
    }
    assert_eq!(letter('a'), Key::Text("a".into()));
}
