use super::*;
use rune::{Key, KeyEvent};
use sakuban_core::{
    AgentModel, ApiError, IncomingEntry, IncomingListing, IsolationMode, Reply, Request, RunEndReason, RunStatus, RunsAvailability, RunsBlocker,
};
use sakuban_ui::state::{AgentDiscovery, MarginTab, RunRecord, View};

use crate::support::{agent, script};

fn launcher(agents: AgentDiscovery) -> Window {
    let mut w = holding(Vec::new());
    w.act(|s, _| s.agents = agents);
    w
}

fn ready() -> Window {
    launcher(AgentDiscovery::Ready(vec![agent("demo", "Demo")]))
}

fn write(w: &mut Window, field: &str, words: &str) {
    w.click(field);
    for letter in words.chars() {
        w.app.key(KeyEvent::from(Key::Text(letter.to_string())));
    }
    w.settle();
}

#[test]
fn a_run_starts_once_however_often_the_button_is_pressed_and_can_start_again() {
    let mut w = ready();
    assert!(says(&w, "Choose a model to run") && is(&w, "margin-start", "disabled"));
    w.click("margin-model-0-0");
    assert!(says(&w, "Run on 1 model"));
    w.fake.hold(|r| matches!(r, Request::StartRuns { .. }));
    w.click("margin-start");
    assert!(says(&w, "Starting…"));
    let started = |w: &Window| w.fake.count(|r| matches!(r, Request::StartRuns { .. }));
    assert_eq!(started(&w), 1);
    w.fake.release_with(0, Err(ApiError::Failed("no".into())));
    w.settle();
    assert!(says(&w, "Run on 1 model"));
    w.click("margin-start");
    assert_eq!(started(&w), 2);
}

#[test]
fn a_model_typed_by_hand_is_added_picked_and_kept() {
    let mut w = ready();
    write(&mut w, "margin-typed-0", "x/y");
    w.app.key(KeyEvent::from(Key::Enter));
    w.settle();
    assert!(says(&w, "Run on 1 model"));
    w.click("margin-start");
    let asked = w.fake.sent().into_iter().find_map(|r| if let Request::StartRuns { targets, .. } = r { Some(targets) } else { None }).unwrap();
    assert_eq!(asked[0].model.as_deref(), Some("x/y"));
    let kept = w.fake.hosted().iter().map(|request| format!("{request:?}")).collect::<String>();
    assert!(kept.contains("sakuban_run_targets") && kept.contains("x/y"));
}

#[test]
fn a_long_list_of_models_is_found_by_typing() {
    let mut many = agent("demo", "Demo");
    many.models = (0..30).map(|at| AgentModel { id: format!("model-{at}"), label: format!("Model {at}") }).collect();
    let mut w = launcher(AgentDiscovery::Ready(vec![many]));
    assert!(says(&w, "Type to find a model.") && !shows(&w, "margin-model-0-7"));
    write(&mut w, "margin-filter-0", "MODEL-17");
    assert!(shows(&w, "margin-model-0-17") && !shows(&w, "margin-model-0-7"));
}

#[test]
fn each_agent_says_how_it_is_isolated_what_it_bills_and_why_it_cannot_run() {
    let mut boxed = agent("boxed", "Boxed");
    boxed.available = false;
    boxed.reason = Some("Docker is not running, so its tools have nowhere to run.".into());
    boxed.isolation = IsolationMode::Container;
    boxed.billing_note = Some("Draws on paid extra usage.".into());
    let w = launcher(AgentDiscovery::Ready(vec![agent("demo", "Demo"), boxed]));
    for words in ["on your machine", "tools in a container", "Docker is not running, so its tools have nowhere to run.", "Draws on paid extra usage."] {
        assert!(says(&w, words), "{words}");
    }
    assert!(!shows(&w, "margin-typed-1"));
}

#[test]
fn failed_discovery_is_told_from_an_empty_one_and_both_can_be_tried_again() {
    let mut w = launcher(AgentDiscovery::Failed("The lookup broke".into()));
    assert!(says(&w, "Could not check which agents are installed.") && says(&w, "The lookup broke"));
    w.click("margin-retry");
    assert!(says(&w, "No agent is installed on this machine."));
    assert!(shows(&w, "margin-retry"));
    w.act(|s, _| s.agents = AgentDiscovery::Loading);
    assert!(says(&w, "Looking for agents…"));
}

#[test]
fn history_is_offered_only_where_a_first_checkpoint_is_what_runs_wait_for() {
    let mut w = ready();
    let blocked = |blocker| RunsAvailability { available: false, reason: Some("Run `git init` first.".into()), blocker };
    w.act(|s, _| {
        s.runs_available = blocked(Some(RunsBlocker::NoCommits));
        s.git.as_mut().unwrap().dirty_spec_files = vec![PATH.into()];
    });
    assert!(says(&w, "git init") && !says(&w, "`git init`"));
    w.click("margin-first");
    assert_eq!(w.app.state.margin_tab, MarginTab::History);
    w.act(|s, t| {
        s.runs_available = blocked(None);
        store::set_margin_tab(s, t, MarginTab::Runs);
    });
    assert!(!shows(&w, "margin-first"));
}

#[test]
fn reading_mode_and_a_reading_copy_replace_the_launcher_and_keep_the_list() {
    let mut w = holding(vec![ended("a")]);
    w.act(|s, _| s.read_only = true);
    assert!(says(&w, "Reading mode is on") && !shows(&w, "margin-scope") && shows(&w, "margin-run-0"));
    w.act(|s, _| s.run_mode = RunMode::ReadOnly);
    assert!(says(&w, "This copy shows runs but does not start them.") && shows(&w, "margin-run-0"));
}

#[test]
fn an_unread_record_never_says_that_nothing_has_run() {
    let mut w = holding(Vec::new());
    assert!(says(&w, "No runs yet"));
    w.act(|s, _| s.run_record = RunRecord::Unread("Run records unavailable".into()));
    assert!(says(&w, "The record of runs could not be read: Run records unavailable"));
    assert!(!says(&w, "No runs yet") && !says(&w, "Nothing has been run"));
}

#[test]
fn ticking_a_run_does_not_open_it_and_two_can_be_compared() {
    let mut w = holding(vec![ended("a"), ended("b")]);
    w.click("margin-check-0");
    assert_eq!((w.app.state.compare_ids.len(), w.app.state.open_run.is_none()), (1, true));
    assert!(!shows(&w, "margin-compare"));
    w.click("margin-check-1");
    assert!(says(&w, "All 2 runs:"));
    w.click("margin-compare");
    assert_eq!(w.app.state.view, View::Compare);
}

#[test]
fn runs_in_progress_say_that_edits_are_kept() {
    let mut w = holding(vec![going("a")]);
    assert!(says(&w, "The run on this section works from the version it started with. Edits you make now are kept"));
    w.act(|s, _| s.runs.push(Arc::new(Run { status: RunStatus::Queued, ..going("b") })));
    assert!(says(&w, "2 runs on this section work from the version they started with."));
    for id in ["a", "b"] {
        edit(&mut w, id, |run| run.status = RunStatus::Succeeded);
    }
    assert!(!says(&w, "started with"));
}

#[test]
fn a_run_says_why_it_failed_and_how_its_check_went() {
    let done = Some("2026-11-14T01:06:00.000Z");
    let w = holding(vec![
        Run { status: RunStatus::Failed, end_reason: Some(RunEndReason::UsageLimit), check: Some(script(done, true)), ..ended("a") },
        Run { check: Some(script(done, false)), ..ended("b") },
        Run { check: Some(script(None, false)), ..ended("c") },
    ]);
    for words in ["· Usage limit", "Check passed", "Check failed", "Checking…", "proposes spec changes", "spec changed since"] {
        assert!(says(&w, words), "{words}");
    }
}

#[test]
fn a_chain_from_above_is_listed_apart_with_where_it_came_from() {
    let mut w = holding(vec![Run { covered_refs: vec![SHELF.into(), LOANS.into()], scope: RunScope::Chain, ..ended("a") }]);
    w.act(|s, t| store::select(s, t, Some(LOANS), false));
    assert!(says(&w, "Covered by chains above") && says(&w, "from Shelf") && says(&w, "No runs yet"));
}

#[test]
fn agents_already_found_stay_when_a_later_lookup_fails() {
    let mut w = ready();
    w.fake.plan(|r| matches!(r, Request::Agents), Err(ApiError::Failed("later".into())));
    w.act(store::load_runs_and_agents);
    assert!(shows(&w, "margin-model-0-0"));
    w.fake.plan(|r| matches!(r, Request::Agents), Ok(Reply::Agents(Vec::new())));
    w.act(store::load_runs_and_agents);
    assert!(says(&w, "No agent is installed on this machine."));
}

#[test]
fn changes_queued_from_outside_come_before_the_launcher() {
    let entry = IncomingEntry {
        id: "q".into(),
        path: PATH.into(),
        base: Some(TEXT.into()),
        proposed: Some(TEXT.replace("for a week", "for a month")),
        who: "agent-x".into(),
        when: "2026-11-14T01:00:00.000Z".into(),
    };
    let mut w = opened(Fake::desktop(FILES).with_incoming(IncomingListing { entries: vec![entry], decisions: Default::default() }));
    assert!(!shows(&w, "queued-section"));
    w.act(|s, t| store::select(s, t, Some(LOANS), true));
    assert!(says(&w, "agent-x") && top(&w, "queued-section") < top(&w, "runs-start"));
    press(&mut w, "proposal-accept-0");
    assert_eq!(w.fake.on_disk(PATH), Some(TEXT.replace("for a week", "for a month")));
    w.wait(1.);
    assert!(!shows(&w, "queued-section"));
}
