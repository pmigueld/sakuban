use super::*;
use rune::{Key, KeyEvent};
use sakuban_core::{Commit, GitState, Reply, Request, SectionVersion};
use sakuban_ui::state::MarginTab;

#[test]
fn a_browser_offers_context_and_links_alone_and_opens_on_context() {
    let mut w = opened(Fake::browser(FILES));
    assert_eq!(w.app.state.margin_tab, MarginTab::Context);
    let tabs: Vec<_> = seen(&w).into_iter().filter(|seen| seen.role == "tab" && seen.key.starts_with("margin-tabs")).map(|seen| seen.name).collect();
    assert_eq!(tabs, ["Context", "Links"]);
    w.click("margin-tabs-1");
    assert_eq!(w.app.state.margin_tab, MarginTab::Links);
    w.click("margin-close");
    assert!(!w.app.state.margin_open);
}

#[test]
fn four_tabs_are_named_and_the_arrow_keys_move_between_them() {
    let mut w = opened(Fake::desktop(FILES));
    let tabs: Vec<_> = seen(&w).into_iter().filter(|seen| seen.role == "tab" && seen.key.starts_with("margin-tabs")).map(|seen| seen.name).collect();
    assert_eq!(tabs, ["Runs", "Context", "History", "Links"]);
    assert!(is(&w, "margin-tabs-0", "selected"));
    w.click("margin-tabs-1");
    w.app.key(KeyEvent::from(Key::Right));
    w.settle();
    assert_eq!(w.app.state.margin_tab, MarginTab::History);
    w.act(|s, t| store::set_margin_tab(s, t, MarginTab::Links));
    assert!(is(&w, "margin-tabs-3", "selected"));
}

#[test]
fn every_tab_asks_for_a_section_while_none_is_selected() {
    let mut w = opened(Fake::desktop(FILES));
    w.act(|s, t| store::select(s, t, None, false));
    for tab in [MarginTab::Runs, MarginTab::Context, MarginTab::History, MarginTab::Links] {
        w.act(|s, t| store::set_margin_tab(s, t, tab));
        assert!(says(&w, "Select a section in the document"), "{tab:?}");
    }
    assert!(says(&w, "No section selected"));
}

#[test]
fn the_context_tab_sets_the_scope_and_shows_what_is_sent() {
    let mut w = opened(Fake::desktop(FILES));
    w.click("margin-tabs-1");
    assert!(says(&w, "Lineage") || says(&w, "References"));
    w.click("margin-scope-1");
    assert_eq!(w.app.state.scope, RunScope::Chain);
    w.click("margin-highlight");
    assert!(w.app.state.context_highlight);
    let clipboard = rune::clipboard::memory();
    w.app.use_clipboard(&clipboard);
    w.click("margin-copy");
    let sent = w.app.state.context_of(SHELF, RunScope::Chain).unwrap();
    assert_eq!(clipboard.text().unwrap().as_str(), sent.text.as_str());
}

#[test]
fn links_lead_both_ways_and_a_broken_one_says_so() {
    let mut w = opened(Fake::desktop(FILES));
    w.click("margin-tabs-3");
    assert!(says(&w, "[[#nowhere]]") && says(&w, "not found"));
    w.click("margin-out-0");
    assert_eq!(w.app.state.selected.as_deref(), Some(LOANS));
    w.click("margin-in-0");
    assert_eq!(w.app.state.selected.as_deref(), Some(SHELF));
}

#[test]
fn a_run_of_a_removed_section_stands_under_its_own_heading() {
    let mut w = holding(vec![Run { section_ref: "01-shelf#gone".into(), section_title: "Gone terms".into(), ..ended("old") }]);
    w.act(|s, t| {
        store::open_run(s, t, Some("old"));
        store::select(s, t, Some(SHELF), false);
    });
    w.act(|s, t| store::open_run(s, t, Some("old")));
    assert!(says(&w, "Gone terms") && says(&w, "no longer in the specification"));
}

fn version(source: &str, subject: &str) -> SectionVersion {
    let commit =
        Commit { sha: "a".repeat(40), short_sha: "aaaaaaa".into(), author: "A".into(), date: "2026-11-14T00:00:00.000Z".into(), subject: subject.into() };
    SectionVersion { commit: Some(commit), title: "Loans".into(), source: source.into() }
}

fn history(versions: Vec<SectionVersion>) -> Window {
    let fake = Fake::desktop(FILES);
    fake.plan(|r| matches!(r, Request::SectionHistory { .. }), Ok(Reply::Versions(versions)));
    let mut w = opened(fake);
    w.act(|s, t| store::select(s, t, Some(LOANS), false));
    w.click("margin-tabs-2");
    w
}

fn asked(w: &Window) -> usize {
    w.fake.count(|r| matches!(r, Request::SectionHistory { .. }))
}

#[test]
fn the_working_copy_follows_the_text_and_goes_on_revert_without_reading_history_again() {
    let mut w = history(vec![version("## Loans\n\nBooks go out for a month.", "Saved")]);
    assert!(says(&w, "Uncommitted changes") && says(&w, "Saved"));
    w.fake.change(PATH, &TEXT.replace("a week", "a day"));
    w.settle();
    assert!(says(&w, "a day") && says(&w, "Uncommitted changes"));
    w.fake.change(PATH, &TEXT.replace("a week", "a month"));
    w.settle();
    assert!(!says(&w, "Uncommitted changes") && says(&w, "The section as first written."));
    assert_eq!(asked(&w), 1);
}

#[test]
fn an_opened_version_stays_open_through_edits_and_a_new_head_reads_history_again() {
    let mut w = history(vec![version("## Loans\n\nOne.", "Second"), version("## Loans\n\nTwo.", "First")]);
    w.click("margin-version-2");
    assert!(is(&w, "margin-version-2", "expanded"));
    w.fake.change(PATH, &TEXT.replace("# Shelf", "# Shelf\n\nMore."));
    w.settle();
    assert!(is(&w, "margin-version-2", "expanded"));
    assert_eq!(asked(&w), 1);
    w.act(|s, _| s.git = Some(GitState { head: Some("b".repeat(40)), ..GitState::default() }));
    assert_eq!(asked(&w), 2);
}

#[test]
fn every_commit_of_the_chapter_is_read_when_asked_for() {
    let mut w = history(Vec::new());
    assert_eq!(w.fake.count(|r| matches!(r, Request::History { .. })), 0);
    w.click("margin-commits");
    assert_eq!(w.fake.count(|r| matches!(r, Request::History { .. })), 1);
    assert!(says(&w, "This chapter has not been committed yet."));
}

#[test]
fn a_checkpoint_takes_the_message_and_clears_it_only_when_it_was_made() {
    let mut w = opened(Fake::desktop(FILES));
    w.click("margin-tabs-2");
    w.act(|s, _| s.git.as_mut().unwrap().dirty_spec_files = (1..=6).map(|at| format!("{at}.md")).collect());
    assert!(says(&w, "6 chapters changed since the last commit: 1.md, 2.md, 3.md, 4.md and 2 more"));
    let made =
        |w: &Window| w.fake.sent().into_iter().filter_map(|r| if let Request::Checkpoint { message } = r { Some(message) } else { None }).collect::<Vec<_>>();
    w.click("margin-message");
    for letter in "Loans".chars() {
        w.app.key(KeyEvent::from(Key::Text(letter.to_string())));
    }
    w.fake.plan(|r| matches!(r, Request::Checkpoint { .. }), Err(sakuban_core::ApiError::Failed("locked".into())));
    w.click("margin-checkpoint");
    w.click("margin-checkpoint");
    assert_eq!(made(&w), ["Loans", "Loans"]);
    w.act(|s, _| s.git.as_mut().unwrap().dirty_spec_files = vec!["1.md".into()]);
    w.click("margin-checkpoint");
    assert_eq!(made(&w).last().unwrap(), "Update specification");
}

#[test]
fn a_folder_without_git_says_how_to_start_a_history() {
    let mut w = opened(Fake::desktop(FILES));
    w.act(|s, _| s.git = None);
    w.click("margin-tabs-2");
    assert!(says(&w, "This workspace is not a git repository"));
}
#[test]
fn history_with_colliding_keys() {
    let mut w = Window::with(&[("a.MD", "\n\n# X"), ("a.md", "# Y")]);
    w.act(|s, t| {
        s.git = Some(Default::default());
        store::select(s, t, Some("a#x"), true);
        store::open_margin(s, t, Some(MarginTab::History))
    });
    assert!(says(&w, "Show every commit to a.MD"));
}
#[test]
fn every_view_shows_a_folder_in_which_two_files_are_one_chapter() {
    let texts = ["\n\n# X\n\n## In\n\nOne. [[#y]]", "# Y", "# X\n\nTwo.\n\n### In\n\n# In"];
    for (first, second) in [(0, 1), (1, 0), (0, 2), (2, 0), (2, 2)].map(|(first, second)| (texts[first], texts[second])) {
        for reference in ["a#x", "a#in"] {
            let mut w = Window::with(&[("a.MD", first), ("a.md", second)]);
            w.act(|s, t| {
                s.git = Some(Default::default());
                store::select(s, t, Some(reference).filter(|reference| s.spec.section(reference).is_some()), true);
                store::open_margin(s, t, None);
            });
            for layout in [sakuban_ui::state::Layout::Columns, sakuban_ui::state::Layout::Page] {
                w.act(|s, t| store::set_layout(s, t, layout));
                for tab in [MarginTab::Runs, MarginTab::Context, MarginTab::History, MarginTab::Links] {
                    w.act(|s, t| store::set_margin_tab(s, t, tab));
                }
                w.act(|s, t| store::start_editing(s, t, reference));
                w.act(|s, t| store::open_raw_chapter(s, t, Some("a")));
                assert!(w.app.state.editing.is_none());
            }
        }
    }
}
#[test]
fn browser_has_no_run_button() {
    let mut w = opened(Fake::browser(FILES));
    for layout in [sakuban_ui::state::Layout::Columns, sakuban_ui::state::Layout::Page] {
        w.act(|s, t| store::set_layout(s, t, layout));
        assert!(!says(&w, "Run this section"));
    }
}
