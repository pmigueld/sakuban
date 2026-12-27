use std::time::Instant;

use sakuban_core::*;
use sakuban_ui::state::{AgentDiscovery, Layout, MarginTab, Phase, RunRecord};
use sakuban_ui::store;
use sakuban_ui::{HostReply, Inbound, Opening, RecentFolder};

use crate::support::*;

const ENGINE: &str = "# Engine\n\nIntro.\n\n## Runs\n\nA run uses a worktree.";

fn reads(fake: &Fake) -> usize {
    fake.count(|request| *request == Request::Workspace)
}

fn load(desk: &mut Desk) {
    desk.act(store::load_workspace);
}

#[test]
fn opens_the_folder_the_host_names_and_follows_the_connection() {
    let fake = Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![run("r1")]).with_agents(vec![agent("claude", "Claude Code")]);
    let mut desk = Desk::over(fake);
    assert_eq!(desk.state.phase, Phase::Ready);
    let info = desk.state.info.clone().unwrap();
    assert_eq!((info.name.as_str(), info.root.as_str(), info.spec_dir.as_str()), ("ws", "/ws", "spec"));
    assert_eq!(desk.state.spec.chapters.iter().map(|chapter| chapter.key.as_str()).collect::<Vec<_>>(), ["01-engine"]);
    assert_eq!(desk.state.runs.iter().map(|run| run.id.as_str()).collect::<Vec<_>>(), ["r1"]);
    assert_eq!(desk.state.agents, AgentDiscovery::Ready(vec![agent("claude", "Claude Code")]));
    assert_eq!((desk.state.run_record.clone(), desk.state.connected), (RunRecord::Read, true));
    desk.fake.connect(false);
    desk.settle();
    assert!(!desk.state.connected);
}

#[test]
fn waits_on_the_welcome_page_until_a_folder_is_open() {
    let mut desk = Desk::closed(Fake::desktop(&[]));
    let recent = vec![RecentFolder { id: "/ws".into(), name: "ws".into(), path: "/ws".into() }];
    desk.fake.connect(true);
    desk.fake.host_says(HostReply { recent: Some(recent.clone()), problem: Some("That folder is gone.".into()), ..HostReply::default() });
    desk.settle();
    assert_eq!((desk.state.phase.clone(), desk.fake.sent()), (Phase::Welcome, vec![]));
    assert_eq!((desk.state.host.recent(), desk.state.host.problem.as_deref()), (&*recent, Some("That folder is gone.")));
}

#[test]
fn the_recent_folders_go_when_the_list_is_cleared() {
    let mut desk = Desk::closed(Fake::desktop(&[]));
    let recent = vec![RecentFolder { id: "/ws".into(), name: "ws".into(), path: "/ws".into() }];
    desk.fake.host_says(HostReply { recent: Some(recent.clone()), ..HostReply::default() });
    desk.fake.host_says(HostReply { problem: Some("That folder is gone.".into()), ..HostReply::default() });
    desk.settle();
    assert_eq!(desk.state.host.recent(), recent);
    desk.fake.host_says(HostReply { recent: Some(Vec::new()), ..HostReply::default() });
    desk.settle();
    assert_eq!(desk.state.host.recent(), []);
}

#[test]
fn a_host_that_only_has_something_to_say_does_not_close_the_folder() {
    let mut desk = Desk::with(&[("01-engine.md", ENGINE)]);
    desk.fake.host_says(HostReply { notice: Some("Three files were imported.".into()), ..HostReply::default() });
    desk.fake.host_says(HostReply { problem: Some("That folder cannot be read.".into()), ..HostReply::default() });
    desk.settle();
    assert_eq!((desk.state.phase.clone(), reads(&desk.fake)), (Phase::Ready, 1));
    assert_eq!(desk.said(), ["Three files were imported.", "That folder cannot be read."]);
}

#[test]
fn another_folder_starts_from_nothing_and_ignores_answers_for_the_first() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![run("r1")]));
    desk.act(|state, tx| store::select(state, tx, Some("01-engine#runs"), false));
    desk.act(|state, tx| store::set_status(state, tx, "01-engine#runs", Some(SectionStatus::Done)));
    desk.fake.hold(|_| true);
    load(&mut desk);
    desk.fake.remove_unseen("01-engine.md");
    desk.fake.change_unseen("09-other.md", "# Other");
    desk.fake.set_runs(Vec::new());
    desk.open_folder("/elsewhere");
    assert_eq!((desk.state.phase.clone(), desk.state.files.len(), desk.state.runs.len()), (Phase::Loading, 0, 0));
    desk.fake.release_with(0, Err(ApiError::Failed("Too late".into())));
    desk.settle();
    assert_eq!(desk.state.phase, Phase::Loading);
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!((desk.state.phase.clone(), desk.state.selected.as_deref(), desk.history()), (Phase::Ready, None, (0, 0)));
    assert_eq!(desk.state.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["09-other.md"]);
}

#[test]
fn says_why_a_workspace_could_not_be_opened_and_shows_it_opening_on_a_retry() {
    let mut desk = Desk::closed(Fake::desktop(&[("01-engine.md", ENGINE)]));
    desk.fake.plan(|request| *request == Request::Workspace, Err(ApiError::Failed("The folder cannot be read".into())));
    desk.open_folder("/ws");
    assert_eq!(desk.state.phase, Phase::Failed("The folder cannot be read".into()));
    desk.fake.hold(|request| *request == Request::Workspace);
    load(&mut desk);
    assert_eq!(desk.state.phase, Phase::Loading);
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.state.phase, Phase::Ready);
}

#[test]
fn a_browser_copy_asks_only_for_what_it_can_answer() {
    let mut desk = Desk::over(Fake::browser(&[("01-engine.md", ENGINE)]));
    load(&mut desk);
    desk.act(store::load_runs_and_agents);
    desk.act(store::load_incoming);
    assert_eq!(desk.fake.sent(), [Request::Workspace, Request::Workspace]);
    assert_eq!((desk.state.run_record.clone(), desk.state.agents.clone()), (RunRecord::Read, AgentDiscovery::Empty));
    assert!(desk.state.notices.is_empty());
}

#[test]
fn a_request_the_copy_cannot_answer_is_refused_without_being_sent() {
    let mut desk = Desk::over(Fake::browser(&[]));
    desk.fake.forget_what_was_asked();
    desk.act(|state, _| {
        state.call(Request::Checkpoint { message: "One".into() }, |state, tx, result| {
            assert_eq!(result, Err(ApiError::Unsupported("This copy of Sakuban cannot do that.".into())));
            store::notify(state, tx, sakuban_ui::state::NoticeKind::Info, "refused");
        });
    });
    assert_eq!((desk.said(), desk.fake.sent()), (vec!["refused"], vec![]));
}

#[test]
fn an_empty_workspace_opens_with_both_side_columns_closed_and_leaves_them_alone_after() {
    let mut desk = Desk::with(&[]);
    assert!(!desk.state.contents_open && !desk.state.margin_open);
    desk.act(store::toggle_contents);
    load(&mut desk);
    assert!(desk.state.contents_open && !desk.state.margin_open);
    let desk = Desk::with(&[("01-engine.md", ENGINE)]);
    assert!(desk.state.contents_open && desk.state.margin_open);
}

#[test]
fn keeps_what_the_stream_said_while_the_snapshot_was_on_its_way() {
    let mut desk = Desk::with(&[("01-engine.md", ENGINE)]);
    desk.fake.hold(|request| *request == Request::Workspace);
    load(&mut desk);
    let late = desk.fake.held().len();
    assert_eq!(late, 1);

    let waiting = RunsAvailability { available: false, reason: Some("Make a first commit.".into()), blocker: Some(RunsBlocker::NoCommits) };
    desk.fake.push(ServerEvent::Files { changed: vec![file("02-new.md", "# New\n\n## Part\n\nMore.")], removed: vec![], git: None, runs: None });
    desk.fake.push(ServerEvent::Files { changed: vec![file("01-engine.md", "# Engine\n\nNewer text.\n")], removed: vec![], git: None, runs: None });
    desk.fake.push(ServerEvent::Git { git: None, runs: Some(waiting.clone()) });
    desk.settle();
    desk.act(|state, tx| store::start_editing(state, tx, "02-new#part"));

    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.content("01-engine"), "# Engine\n\nNewer text.\n");
    assert_eq!((desk.state.selected.as_deref(), desk.state.editing_ref()), (Some("02-new#part"), Some("02-new#part")));
    assert_eq!((desk.state.runs_available.clone(), desk.state.git.clone()), (waiting, None));
    assert!(desk.state.notices.is_empty());
}

#[test]
fn drops_a_chapter_that_is_in_neither_the_snapshot_nor_the_events() {
    let mut desk = Desk::with(&[("01-engine.md", ENGINE), ("09-gone.md", "# Gone")]);
    desk.act(|state, tx| store::select(state, tx, Some("09-gone#gone"), false));
    desk.fake.remove_unseen("09-gone.md");
    load(&mut desk);
    assert!(desk.state.spec.chapter("09-gone").is_none());
    assert_eq!(desk.state.selected, None);
}

#[test]
fn reads_again_after_a_connection_that_was_up_came_back_and_not_before() {
    let mut desk = Desk::closed(Fake::desktop(&[("01-engine.md", ENGINE)]));
    desk.open_folder("/ws");
    desk.fake.connect(true);
    desk.settle();
    assert_eq!(reads(&desk.fake), 1);
    desk.fake.connect(false);
    desk.settle();
    desk.fake.change_unseen("01-engine.md", "# Engine\n\nChanged while nobody listened.");
    assert_eq!(reads(&desk.fake), 1);
    desk.fake.connect(true);
    desk.settle();
    assert_eq!((reads(&desk.fake), desk.content("01-engine").as_str()), (2, "# Engine\n\nChanged while nobody listened."));
}

#[test]
fn an_event_about_a_run_from_before_the_list_was_asked_for_is_not_laid_over_it() {
    let mut desk = Desk::closed(Fake::desktop(&[("01-engine.md", ENGINE)]));
    desk.fake.connect(true);
    desk.fake.hold(|request| *request == Request::Workspace);
    desk.open_folder("/ws");
    desk.fake.push(ServerEvent::Run(Box::new(run("R"))));
    desk.fake.connect(false);
    desk.settle();
    desk.fake.set_runs(vec![finished_run("R")]);
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.state.runs.iter().map(|run| run.status).collect::<Vec<_>>(), [RunStatus::Succeeded]);
}

#[test]
fn an_event_about_a_run_that_arrived_while_the_list_was_on_its_way_wins() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![run("R"), finished_run("OLD")]));
    desk.act(|state, _| state.compare_ids = vec!["NEW".into(), "GONE".into()]);
    desk.fake.hold(|request| *request == Request::Runs);
    desk.act(store::load_runs_and_agents);
    desk.fake.push(ServerEvent::Run(Box::new(finished_run("R"))));
    desk.fake.push(ServerEvent::Run(Box::new(Run { status: RunStatus::Queued, ..run("NEW") })));
    desk.settle();
    desk.act(|state, tx| store::open_run(state, tx, Some("NEW")));
    desk.act(|state, _| state.compare_ids = vec!["NEW".into(), "GONE".into()]);
    desk.fake.stop_holding();
    desk.settle();
    let runs: Vec<_> = desk.state.runs.iter().map(|run| (run.id.as_str(), run.status)).collect();
    assert_eq!(runs, [("NEW", RunStatus::Queued), ("R", RunStatus::Succeeded), ("OLD", RunStatus::Succeeded)]);
    assert_eq!((desk.state.open_run.as_deref(), desk.state.compare_ids.clone()), (Some("NEW"), vec!["NEW".to_owned()]));
}

#[test]
fn closes_a_run_that_is_no_longer_in_the_list() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![run("r1")]));
    desk.act(|state, tx| store::open_run(state, tx, Some("r1")));
    desk.fake.set_runs(Vec::new());
    load(&mut desk);
    assert_eq!((desk.state.runs.len(), desk.state.open_run.as_deref()), (0, None));
}

#[test]
fn leaves_the_runs_on_screen_when_a_later_read_fails_and_says_why() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![run("R")]));
    let before = desk.state.runs.clone();
    desk.fake.plan(|request| *request == Request::Runs, Err(ApiError::Failed("The runs could not be read".into())));
    load(&mut desk);
    assert!(std::sync::Arc::ptr_eq(&before[0], &desk.state.runs[0]));
    assert_eq!(desk.state.run_record, RunRecord::Unread("The runs could not be read".into()));
    load(&mut desk);
    assert_eq!(desk.state.run_record, RunRecord::Read);
}

#[test]
fn keeps_the_agents_it_found_through_a_later_lookup_even_one_that_fails() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_agents(vec![agent("claude", "Claude Code")]));
    let found = desk.state.agents.clone();
    desk.fake.hold(|request| *request == Request::Agents);
    desk.act(store::load_runs_and_agents);
    assert_eq!(desk.state.agents, found);
    desk.fake.release_with(0, Err(ApiError::Failed("No answer".into())));
    desk.settle();
    assert_eq!(desk.state.agents, found);
}

#[test]
fn says_it_is_looking_again_when_a_failed_lookup_is_retried() {
    let mut desk = Desk::closed(Fake::desktop(&[("01-engine.md", ENGINE)]).with_agents(vec![agent("claude", "Claude Code")]));
    desk.fake.plan(|request| *request == Request::Agents, Err(ApiError::Failed("No answer".into())));
    desk.open_folder("/ws");
    assert_eq!(desk.state.agents, AgentDiscovery::Failed("No answer".into()));
    desk.fake.hold(|request| *request == Request::Agents);
    desk.act(store::load_runs_and_agents);
    assert_eq!(desk.state.agents, AgentDiscovery::Loading);
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.state.agents, AgentDiscovery::Ready(vec![agent("claude", "Claude Code")]));
}

#[test]
fn live_events_are_kept_in_order_without_repeats_and_only_while_the_run_works() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![run("r1"), finished_run("r2")]));
    for (id, seq) in [("r1", 1), ("r1", 2), ("r1", 2), ("r1", 1), ("r1", 3), ("r2", 1)] {
        desk.fake.push(ServerEvent::RunEvent { run_id: id.into(), event: run_event(seq, &format!("line {seq}")) });
    }
    desk.settle();
    assert_eq!(desk.state.live_events["r1"].iter().map(|event| event.seq).collect::<Vec<_>>(), [1, 2, 3]);
    assert!(!desk.state.live_events.contains_key("r2"));
    desk.fake.push(ServerEvent::Run(Box::new(finished_run("r1"))));
    desk.settle();
    assert!(desk.state.live_events.is_empty());
}

#[test]
fn a_run_that_was_removed_leaves_nothing_behind() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![run("r1"), run("r2")]));
    desk.fake.push(ServerEvent::RunEvent { run_id: "r1".into(), event: run_event(1, "line") });
    desk.act(|state, tx| store::open_run(state, tx, Some("r1")));
    desk.act(|state, _| state.compare_ids = vec!["r1".into(), "r2".into()]);
    desk.fake.push(ServerEvent::RunRemoved { id: "r1".into() });
    desk.settle();
    assert_eq!(desk.state.runs.iter().map(|run| run.id.as_str()).collect::<Vec<_>>(), ["r2"]);
    assert_eq!((desk.state.open_run.as_deref(), desk.state.compare_ids.clone()), (None, vec!["r2".to_owned()]));
    assert!(desk.state.live_events.is_empty());
}

#[test]
fn reads_the_queue_when_it_opens_and_whenever_it_is_told_to() {
    let entry = IncomingEntry { id: "e1".into(), path: "01-engine.md".into(), base: None, proposed: None, who: "a script".into(), when: String::new() };
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_incoming(IncomingListing { entries: vec![entry.clone()], ..Default::default() }));
    assert_eq!(desk.state.incoming.as_deref(), Some(&vec![entry]));
    let before = desk.fake.count(|request| *request == Request::Incoming);
    desk.fake.push(ServerEvent::Incoming);
    desk.settle();
    assert_eq!(desk.fake.count(|request| *request == Request::Incoming), before + 1);
    desk.fake.push(ServerEvent::IncomingLost { path: "01-engine.md".into(), reason: "it is too long.".into(), rescued_path: Some("/tmp/saved.md".into()) });
    desk.settle();
    assert_eq!(
        desk.said(),
        ["A program changed 01-engine.md while Sakuban saved, and the queue could not keep it: it is too long. Its text is in /tmp/saved.md."]
    );
}

#[test]
fn the_page_ends_on_the_newest_text_whatever_order_events_drops_and_answers_come_in() {
    Chance::each(150, |chance| {
        let mut desk = Desk::with(&[("x.md", "0")]);
        desk.fake.hold(|request| *request == Request::Workspace);
        let (mut newest, mut up) = (0, true);
        for _ in 0..chance.between(1, 14) {
            match chance.below(6) {
                0 | 1 => {
                    newest += 1;
                    if up { desk.fake.change("x.md", &newest.to_string()) } else { desk.fake.change_unseen("x.md", &newest.to_string()) }
                }
                2 => load(&mut desk),
                3 => {
                    up = !up;
                    desk.fake.connect(up);
                }
                4 if !desk.fake.held().is_empty() => desk.fake.release(0),
                _ => drop(desk.settle()),
            }
        }
        desk.fake.connect(true);
        desk.settle();
        desk.fake.stop_holding();
        desk.settle();
        assert_eq!(desk.content("x"), newest.to_string());
        assert!(!desk.state.waits_for_a_reply());
    });
}

#[test]
fn opens_on_the_section_the_address_names_and_keeps_the_address_on_the_selection() {
    let mut desk = Desk::over(Fake::browser(&[("01-engine.md", ENGINE)]).with_address("01-engine#runs"));
    assert_eq!((desk.state.selected.as_deref(), desk.state.scroll_nonce), (Some("01-engine#runs"), 1));
    desk.act(|state, tx| store::select(state, tx, Some("01-engine#engine"), false));
    desk.act(|state, tx| store::select(state, tx, Some("01-engine#engine"), true));
    desk.act(|state, tx| store::select(state, tx, None, false));
    let shown = desk.fake.shown_addresses();
    assert_eq!(shown, [Some("01-engine#runs".to_owned()), Some("01-engine#engine".to_owned()), None]);
    let desk = Desk::over(Fake::browser(&[("01-engine.md", ENGINE)]).with_address("01-engine#gone"));
    assert_eq!((desk.state.selected.as_deref(), desk.fake.shown_addresses()), (None, vec![None]));
}

#[test]
fn news_from_a_folder_that_is_no_longer_open_changes_nothing() {
    let mut desk = Desk::with(&[("01-engine.md", ENGINE)]);
    let (first, second) = (desk.state.host.opening, Opening(7));
    desk.fake.host_says(HostReply { open: Some("/elsewhere".into()), opening: second, ..HostReply::default() });
    desk.settle();
    let late = |opening, path: &str| Inbound::Event {
        opening,
        event: ServerEvent::Files { changed: vec![file(path, "# Late")], removed: Vec::new(), git: None, runs: None },
    };
    desk.fake.inbox.push(late(first, "08-first.md"));
    desk.fake.inbox.push(late(second, "09-second.md"));
    desk.settle();
    assert_eq!(desk.state.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["01-engine.md", "09-second.md"]);
    assert_eq!(desk.fake.openings().last(), Some(&second));
}

#[test]
fn another_folder_starts_with_nothing_of_the_last_one_but_the_preferences() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", ENGINE)]).with_runs(vec![run("r1")]).with_agents(vec![agent("claude", "Claude Code")]));
    assert!(matches!(desk.state.agents, AgentDiscovery::Ready(_)));
    desk.act(|state, tx| {
        store::set_scope(state, tx, RunScope::Chain);
        store::toggle_context_highlight(state, tx);
        store::set_margin_tab(state, tx, MarginTab::Links);
        store::set_layout(state, tx, Layout::Page);
        store::set_read_only(state, tx, true);
        store::toggle_contents(state, tx);
    });
    let (contents, margin) = (desk.state.contents_open, desk.state.margin_open);
    desk.state.runs_available = RunsAvailability { available: true, ..RunsAvailability::default() };
    desk.fake.hold(|_| true);
    desk.open_folder("/elsewhere");
    let state = &desk.state;
    assert_eq!((&state.agents, &state.run_record, state.runs.len()), (&AgentDiscovery::Loading, &RunRecord::Pending, 0));
    assert_eq!((state.scope, state.context_highlight, state.margin_tab), (RunScope::Slice, false, MarginTab::default()));
    assert_eq!((&state.runs_available, state.run_mode), (&RunsAvailability::default(), RunMode::default()));
    assert_eq!((state.layout, state.read_only, state.contents_open, state.margin_open), (Layout::Page, true, contents, margin));
    desk.fake.plan(|request| *request == Request::Agents, Err(ApiError::Failed("No answer".into())));
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!(desk.state.agents, AgentDiscovery::Failed("No answer".into()));
}

fn seconds_to_read(count: usize) -> f64 {
    let files: Vec<SpecFile> = (0..count).map(|at| file(&format!("chapters/of/a/large/specification/{at:06}.md"), "# A")).collect();
    let runs: Vec<Run> = (0..count).map(|at| run(&format!("20261114-061502123-{at:06}"))).collect();
    let fake = Fake::desktop(&[]).with_runs(runs);
    files.iter().for_each(|file| fake.change_unseen(&file.path, &file.content));
    let mut desk = Desk::over(fake);
    assert_eq!((desk.state.files.len(), desk.state.runs.len()), (count, count));
    let start = Instant::now();
    desk.act(store::load_workspace);
    desk.fake.push(ServerEvent::Files { changed: files, removed: vec![], git: None, runs: None });
    desk.settle();
    start.elapsed().as_secs_f64()
}

#[test]
fn reading_a_folder_takes_time_in_step_with_its_size() {
    let (mut four_small, mut one_large) = (f64::INFINITY, f64::INFINITY);
    for round in 1..=20 {
        four_small = four_small.min((0..4).map(|_| seconds_to_read(1500)).sum());
        one_large = one_large.min(seconds_to_read(6000));
        if round >= 3 && one_large < four_small * 2.3 {
            return;
        }
    }
    panic!("one large folder took {:.1} times as long as four of a quarter its size ({one_large:.3} s, {four_small:.3} s)", one_large / four_small);
}
