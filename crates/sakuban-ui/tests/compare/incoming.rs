use std::collections::BTreeMap;

use rune::{App, AppSpec, Env, col};
use sakuban_core::{
    ApiError, IncomingEntry, IncomingListing, ProposalDecision, ProposalFile, ProposalKind, Request, chapter_key_of, hash_text, list_proposals,
};
use sakuban_ui::AppState;
use sakuban_ui::document::EditorPlace;
use sakuban_ui::incoming::{chapter_incoming, incoming_section, new_chapters, section_badge};
use sakuban_ui::state::MarginTab;

use crate::support::{Chance, Desk, Fake, Window, shared};

const PATH: &str = "01-intro.md";
const INTRO: &str = "---\ntitle: Introduction\n---\n\n# Intro <!-- section:id=\"intro\" -->\n\nThe product in one line.\n\n## Goals <!-- section:id=\"goals\" -->\n\nBuild a feature.\n";
const ACCEPT: &str = "proposal-accept-0";

fn entry(id: &str, proposed: &str) -> IncomingEntry {
    IncomingEntry {
        id: id.into(),
        path: PATH.into(),
        base: Some(INTRO.into()),
        proposed: Some(proposed.into()),
        who: "agent-x".into(),
        when: "2026-11-14T01:00:00.000Z".into(),
    }
}

fn changed() -> String {
    INTRO.replace("Build a feature.", "Build two features.")
}

fn showing(chapter: &str, entries: Vec<IncomingEntry>) -> Window {
    showing_in(900.0, chapter, entries)
}

fn showing_in(height: f32, chapter: &str, entries: Vec<IncomingEntry>) -> Window {
    let fake = Fake::desktop(&[(PATH, chapter)]).with_incoming(IncomingListing { entries, decisions: BTreeMap::new() });
    let (backend, inbox) = (shared(&fake), fake.inbox.clone());
    let mut spec = AppSpec::new(
        "Test",
        (900.0, 900.0),
        || unreachable!(),
        |state: &AppState, cx| {
            sakuban_ui::kit::root(state, cx, |state, cx| {
                let look = state.look(cx);
                col()
                    .w_full()
                    .h_full()
                    .children(section_badge(state, look, "01-intro#goals", EditorPlace::Page))
                    .children(chapter_incoming(state, look, PATH))
                    .children(new_chapters(state, look, EditorPlace::Page))
                    .children(incoming_section(state, look, "01-intro#goals"))
            })
        },
    );
    spec.poll = Some(|state: &mut AppState, now, tx| state.poll(now, tx));
    let app = App::new(spec).init(move || AppState::new(backend, inbox)).headless_runtime((900.0, height), Env::new(true, 1.0));
    let mut window = Window { app, fake };
    window.fake.connect(true);
    window.fake.opens("/ws");
    window.settle();
    window
}

fn decided(window: &Window, key: &str, decision: Option<ProposalDecision>) -> usize {
    window.fake.count(|request| matches!(request, Request::DecideIncoming { key: asked, decision: made, .. } if asked == key && *made == decision))
}

#[test]
fn the_badge_selects_its_section_and_opens_the_runs_tab() {
    let mut window = showing(INTRO, vec![entry("q", &changed())]);
    window.click("queued-page-01-intro#goals");
    let state = &window.app.state;
    assert_eq!((state.selected.as_deref(), state.margin_open, state.margin_tab), (Some("01-intro#goals"), true, MarginTab::Runs));
}

#[test]
fn nothing_is_shown_where_nothing_waits() {
    let window = showing(INTRO, Vec::new());
    assert!(!window.said("queued") && !window.said("Queued"));
}

#[test]
fn accepting_writes_over_the_text_it_was_compared_with_and_keeps_the_decision() {
    let mut window = showing(INTRO, vec![entry("q", &changed())]);
    assert!(window.said("agent-x") && window.said("two"));
    window.click(ACCEPT);
    assert_eq!(window.fake.writes(), [(PATH.to_owned(), changed(), Some(hash_text(INTRO)))]);
    assert_eq!(decided(&window, "01-intro.md#goals", Some(ProposalDecision::Accepted)), 1);
    assert!(!window.shows(ACCEPT));
}

#[test]
fn an_edit_of_the_author_is_merged_and_spoken_of_as_the_change_and_not_the_program() {
    let mut window = showing(&INTRO.replace("Build a feature.", "Build a feature.\n\nThen ship it."), vec![entry("q", &changed())]);
    assert!(window.said("the change’s are merged around them"));
    window.click(ACCEPT);
    assert_eq!(window.fake.on_disk(PATH), Some(INTRO.replace("Build a feature.", "Build two features.\n\nThen ship it.")));
}

#[test]
fn overlapping_edits_wait_for_a_choice_in_every_part() {
    let mut window = showing(&INTRO.replace("Build a feature.", "Build nothing."), vec![entry("q", &changed())]);
    window.click(ACCEPT);
    assert!(window.fake.writes().is_empty() && window.see("proposal-apply-0").is("disabled"));
    window.click("proposal-choose-0-theirs-0");
    window.click("proposal-apply-0");
    assert_eq!(window.fake.on_disk(PATH), Some(changed()));
}

#[test]
fn a_text_that_changes_while_choosing_makes_the_review_start_again() {
    let mut window = showing(&INTRO.replace("Build a feature.", "Build nothing."), vec![entry("q", &changed())]);
    window.click(ACCEPT);
    window.fake.change(PATH, &INTRO.replace("Build a feature.", "Build something."));
    window.settle();
    assert!(window.said("nothing was applied") && !window.shows("proposal-apply-0"));
    window.click("proposal-review-0");
    assert!(window.shows(ACCEPT) && window.fake.writes().is_empty());
}

#[test]
fn reading_mode_shows_the_change_and_no_way_to_decide() {
    let mut window = showing(INTRO, vec![entry("q", &changed())]);
    window.act(|state, _| state.read_only = true);
    assert!(window.said("two"));
    assert!(!window.shows(ACCEPT) && !window.shows("proposal-decline-0"));
}

#[test]
fn a_decline_that_cannot_be_saved_stays_and_asks_again() {
    let mut window = showing(INTRO, vec![entry("q", &changed())]);
    window.fake.plan(|request| matches!(request, Request::DecideIncoming { .. }), Err(ApiError::Failed("The disk is full".into())));
    window.click("proposal-decline-0");
    assert!(window.said("That did not go through") && !window.said("Declined."));
    assert!(window.app.state.notices.iter().any(|notice| notice.text.contains("The disk is full")));
    window.click("proposal-review-0");
    window.click("proposal-decline-0");
    assert!(!window.shows("proposal-decline-0"));
}

#[test]
fn a_declined_change_can_be_reconsidered_while_its_entry_is_shown() {
    let both = changed().replace("one line.", "two lines.");
    let mut window = showing(INTRO, vec![entry("q", &both)]);
    window.click("proposal-decline-0");
    window.click("proposals-q-declined-toggle");
    window.click("proposal-reconsider-0");
    assert_eq!(decided(&window, "01-intro.md#intro", None), 1);
    assert!(window.shows("proposal-accept-0"));
}

#[test]
fn the_chapter_wide_part_can_be_declined_and_closes_its_review() {
    let mut window = showing(INTRO, vec![entry("wide", &INTRO.replace("title: Introduction", "title: Intro"))]);
    assert_eq!(window.see("queued-01-intro.md-open").name, "1 chapter-wide change queued from a program");
    window.click("queued-01-intro.md-open");
    assert!(window.said("agent-x"));
    window.click("queued-keep");
    assert_eq!(decided(&window, "beyond", Some(ProposalDecision::Declined)), 1);
    assert!(window.fake.writes().is_empty() && !window.app.state.any_popup_open() && !window.said("chapter-wide"));
}

#[test]
fn a_chapter_that_is_not_in_the_folder_is_offered_and_added() {
    let text = "# New\n\nMade by a program.\n";
    let mut window = showing(INTRO, vec![IncomingEntry { path: "03-new.md".into(), base: None, ..entry("new", text) }]);
    assert!(window.said("1 queued chapter · not in your folder yet"));
    window.click("queued-03-new.md-open");
    window.click(ACCEPT);
    assert_eq!(window.fake.writes(), [("03-new.md".to_owned(), text.to_owned(), None)]);
    assert_eq!(decided(&window, "03-new.md", Some(ProposalDecision::Accepted)), 1);
}

#[test]
fn an_entry_that_disappears_takes_its_badge_and_its_review_with_it() {
    let mut window = showing(INTRO, vec![entry("q", &changed().replace("title: Introduction", "title: Intro"))]);
    window.click("queued-01-intro.md-open");
    window.act(|state, _| state.incoming = None);
    let state = &window.app.state;
    assert_eq!((state.incoming_ui.count("01-intro#goals"), state.incoming_ui.chapter_count(PATH)), (0, 0));
    assert!(!state.any_popup_open() && !window.said("agent-x"));
}

type Item = (String, &'static str);

fn chapter(items: &[Item]) -> String {
    let section = |(id, body): &Item| format!("\n\n## Section {id} <!-- section:id=\"{id}\" -->\n\n{body}");
    format!("# Chapter <!-- section:id=\"root\" -->\n\nThe chapter in one line.{}", items.iter().map(section).collect::<String>())
}

#[test]
fn every_open_proposal_can_be_reached_whatever_was_queued() {
    const BODIES: [&str; 4] = ["Alpha.", "Beta.", "Gamma.", "Delta."];
    let start: Vec<Item> = (0..3).map(|at| (format!("s{at}"), BODIES[at])).collect();
    Chance::each(150, |chance| {
        let mut edited = || {
            let mut items = start.clone();
            for turn in 0..chance.below(4) {
                let at = chance.below(items.len());
                match chance.below(3) {
                    0 => items[at].1 = BODIES[chance.below(4)],
                    1 => items.insert(at, (format!("p{turn}"), BODIES[chance.below(4)])),
                    _ if items.len() > 1 => drop(items.remove(at)),
                    _ => {}
                }
            }
            chapter(&items)
        };
        let (proposed, current, base) = (edited(), edited(), chapter(&start));
        let file = ProposalFile { path: PATH.into(), base: Some(base.clone()), proposed: Some(proposed.clone()) };
        let set = list_proposals(&[file], &|_| Some(current.clone()));
        let decided: BTreeMap<_, _> =
            set.proposals.iter().filter(|_| chance.below(3) == 0).map(|proposal| (proposal.key.clone(), ProposalDecision::Declined)).collect();
        let open: Vec<_> = set.proposals.iter().filter(|proposal| !decided.contains_key(&proposal.key)).collect();

        let mut desk = Desk::with(&[(PATH, &current)]);
        desk.act(|state, _| {
            state.incoming = Some(vec![IncomingEntry { base: Some(base), ..entry("q", &proposed) }].into());
            state.incoming_decisions = BTreeMap::from([("q".to_owned(), decided.clone())]).into();
        });
        let shown = &desk.state.incoming_ui;
        for proposal in &open {
            let beside = if proposal.kind == ProposalKind::Add { &proposal.before_id } else { &proposal.section_id };
            let reached = match beside {
                Some(id) => shown.count(&format!("{}#{id}", chapter_key_of(PATH))),
                None => shown.chapter_count(PATH),
            };
            assert_eq!(reached, 1, "{proposal:?}");
        }
        assert!(set.beyond.is_empty() || shown.chapter_count(PATH) == 1);
        if open.is_empty() && set.beyond.is_empty() {
            assert_eq!(shown.chapter_count(PATH), 0);
        }
        assert!(shown.created().is_empty());
    });
}

#[test]
fn the_review_ends_inside_a_low_window_so_that_its_last_button_can_be_reached() {
    let long = format!("---\ntitle: Intro\n---\n{}", changed().replace("Build", &"Many more words. ".repeat(300)));
    let mut window = showing_in(360.0, INTRO, vec![entry("q", &long)]);
    window.click("queued-01-intro.md-open");
    window.wait(1.0);
    let [_, top, _, height] = window.place("queued-review");
    assert!(top + height <= 360.0, "{top} {height}");
}
