use std::cell::Cell;
use std::rc::Rc;

use sakuban_core::*;
use sakuban_ui::store::{self, EditEvent};

use crate::support::*;

const DOC: &str = "# Engine\n\nIntro.\n\n## Runs\n\nA run.\n\n## New section\n";
const RUNS: &str = "01-engine#runs";

fn desk() -> Desk {
    let kept = Run { session_id: Some("s".into()), ..finished_run("old") };
    Desk::over(Fake::desktop(&[("01-engine.md", DOC)]).with_runs(vec![kept, finished_run("other")]))
}

fn target() -> RunTarget {
    RunTarget { agent_id: "claude".into(), model: Some("fable".into()), effort: None }
}

fn begin(desk: &mut Desk, reference: &str, targets: Vec<RunTarget>) -> bool {
    let answer = Rc::new(Cell::new(None));
    let told = answer.clone();
    desk.act(|state, tx| store::start_runs(state, tx, reference, RunScope::Slice, targets, move |_, _, started| told.set(Some(started))));
    answer.get().expect("nobody was told")
}

fn started(desk: &Desk) -> Vec<Request> {
    desk.fake.sent().into_iter().filter(|request| matches!(request, Request::StartRuns { .. })).collect()
}

fn ids(desk: &Desk) -> Vec<&str> {
    desk.state.runs.iter().map(|run| run.id.as_str()).collect()
}

fn type_into(desk: &mut Desk, reference: &str, event: EditEvent) {
    desk.act(|state, tx| store::start_editing(state, tx, reference));
    desk.act(|state, tx| store::edit(state, tx, event));
}

#[test]
fn a_run_gets_the_text_that_was_just_saved_and_a_marker_to_come_back_to() {
    let mut desk = desk();
    type_into(&mut desk, RUNS, EditEvent::Body("A run, rewritten just now.".into()));
    assert!(begin(&mut desk, RUNS, vec![target(), target()]));
    assert!(desk.fake.on_disk("01-engine.md").unwrap().contains("## Runs <!-- section:id=\"runs\" -->\n\nA run, rewritten just now."));
    let expected_revision = desk.state.current_revision(RUNS, RunScope::Slice);
    assert!(expected_revision.is_some() && desk.state.editing.is_none());
    assert_eq!(started(&desk), [Request::StartRuns { section_ref: RUNS.into(), scope: RunScope::Slice, targets: vec![target(), target()], expected_revision }]);
    assert_eq!(ids(&desk), ["started-1", "started-2", "old", "other"]);
}

#[test]
fn a_section_named_just_now_is_run_under_its_new_address() {
    let mut desk = desk();
    type_into(&mut desk, "01-engine#new-section", EditEvent::Title("Saving a link".into()));
    assert!(begin(&mut desk, "01-engine#new-section", vec![target()]));
    assert!(matches!(&started(&desk)[..], [Request::StartRuns { section_ref, .. }] if section_ref == "01-engine#saving-a-link"));
}

#[test]
fn nothing_starts_when_the_text_the_marker_or_the_target_is_missing() {
    let mut desk = desk();
    type_into(&mut desk, RUNS, EditEvent::Body("Text the disk will not take.".into()));
    desk.fake.fail_next_write("The disk is full");
    assert!(!begin(&mut desk, RUNS, vec![target()]));
    assert_eq!(desk.said(), ["The text being edited could not be saved, so no run was started. The editor says why."]);
    assert_eq!(desk.state.editing_ref(), Some(RUNS));

    let mut desk = self::desk();
    desk.fake.fail_next_write("The disk is full");
    assert!(!begin(&mut desk, RUNS, vec![target()]));
    assert_eq!(desk.said(), ["The disk is full"]);
    assert!(!begin(&mut desk, RUNS, vec![]) && !begin(&mut desk, "01-engine#gone", vec![target()]));
    assert!(started(&desk).is_empty());
}

#[test]
fn a_text_that_changed_as_the_run_was_starting_is_read_again_and_other_refusals_are_told_as_they_are() {
    let mut desk = desk();
    let theirs = DOC.replace("A run.", "Changed by another program.").replace("## Runs", "## Runs <!-- section:id=\"runs\" -->");
    desk.act(|state, tx| store::ensure_marker(state, tx, RUNS, |_, _, marked| assert!(marked)));
    desk.fake.change_unseen("01-engine.md", &theirs);
    assert!(!begin(&mut desk, RUNS, vec![target()]));
    assert_eq!(desk.said(), ["The specification changed on disk just as the run was starting, so nothing was started. Check the text and run again."]);
    assert_eq!((desk.content("01-engine"), desk.state.runs.len()), (theirs, 2));
    assert!(begin(&mut desk, RUNS, vec![target()]));
    desk.fake.plan(|request| matches!(request, Request::StartRuns { .. }), Err(ApiError::Refused("Too many runs are waiting.".into())));
    assert!(!begin(&mut desk, RUNS, vec![target()]));
    assert_eq!(desk.said().last(), Some(&"Too many runs are waiting."));
}

#[test]
fn a_run_told_by_an_event_first_is_listed_once() {
    let mut desk = desk();
    desk.fake.hold(|request| matches!(request, Request::StartRuns { .. } | Request::ContinueRun { .. }));
    desk.act(|state, tx| store::start_runs(state, tx, RUNS, RunScope::Slice, vec![target()], |_, _, _| {}));
    desk.fake.push(ServerEvent::Run(Box::new(Run { status: RunStatus::Running, ..run("started-1") })));
    desk.settle();
    desk.fake.release(0);
    desk.settle();
    assert_eq!((ids(&desk), desk.state.runs[0].status), (vec!["started-1", "old", "other"], RunStatus::Running));
    desk.act(|state, tx| store::open_run(state, tx, Some("old")));
    desk.act(|state, tx| store::continue_run(state, tx, "old"));
    desk.fake.push(ServerEvent::Run(Box::new(run("started-2"))));
    desk.fake.stop_holding();
    desk.settle();
    assert_eq!((desk.state.runs.iter().filter(|run| run.id == "started-2").count(), desk.state.open_run.as_deref()), (1, Some("started-2")));
}

#[test]
fn a_run_can_be_followed_decided_about_applied_and_removed() {
    let mut desk = desk();
    desk.act(|state, tx| store::open_run(state, tx, Some("old")));
    desk.act(|state, tx| store::continue_run(state, tx, "old"));
    assert_eq!((ids(&desk)[0], desk.state.open_run.as_deref()), ("started-1", Some("started-1")));
    desk.act(|state, tx| store::open_run(state, tx, Some("old")));
    desk.act(|state, tx| store::resume_run(state, tx, "old"));
    assert_eq!((desk.state.runs[0].continuation, desk.state.open_run.as_deref()), (Some(Continuation::Resume), Some("started-2")));
    let old = |desk: &Desk| desk.state.runs.iter().find(|run| run.id == "old").cloned().unwrap();
    desk.act(|state, tx| store::set_verdict(state, tx, "old", Some(RunVerdict::Adopted)));
    assert_eq!(old(&desk).verdict, Some(RunVerdict::Adopted));
    desk.act(|state, tx| store::apply_run_code(state, tx, "old", |_, _, applied| assert!(applied)));
    assert!(old(&desk).applied_at.is_some());
    desk.act(|state, tx| store::remove_run_worktree(state, tx, "old"));
    assert!(old(&desk).worktree_removed);
    desk.act(|state, tx| store::bring_out_again(state, tx, "old", |_, _, out| assert!(out)));
    desk.act(|state, tx| store::cancel_run(state, tx, "other"));
    desk.act(|state, tx| store::delete_run(state, tx, "other"));
    assert_eq!(ids(&desk), ["started-2", "started-1", "old"]);
    assert_eq!(desk.said(), ["1 changed file applied to main and staged. Review them with git before you commit."]);

    let applied = Reply::Applied { run: Box::new(finished_run("old")), files: 3, branch: None };
    desk.fake.plan(|request| matches!(request, Request::ApplyRun { .. }), Ok(applied));
    desk.act(|state, tx| store::apply_run_code(state, tx, "old", |_, _, _| {}));
    assert_eq!(desk.said()[1], "3 changed files applied to your checkout and staged. Review them with git before you commit.");
    let stuck = Reply::Run(Box::new(Run { end_reason: Some(RunEndReason::BringOutFailed), ..finished_run("old") }));
    desk.fake.plan(|request| matches!(request, Request::BringOutRun { .. }), Ok(stuck));
    desk.act(|state, tx| store::bring_out_again(state, tx, "old", |_, _, out| assert!(!out)));
}

#[test]
fn a_run_action_that_fails_changes_nothing_and_says_why() {
    let actions: [fn(&mut sakuban_ui::AppState, &mut rune::Tx); 9] = [
        |state, tx| store::continue_run(state, tx, "old"),
        |state, tx| store::resume_run(state, tx, "old"),
        |state, tx| store::set_verdict(state, tx, "old", None),
        |state, tx| store::apply_run_code(state, tx, "old", |_, _, applied| assert!(!applied)),
        |state, tx| store::bring_out_again(state, tx, "old", |_, _, out| assert!(!out)),
        |state, tx| store::cancel_run(state, tx, "old"),
        |state, tx| store::remove_run_worktree(state, tx, "old"),
        |state, tx| store::delete_run(state, tx, "old"),
        |state, tx| store::checkpoint(state, tx, "One", |_, _, made| assert!(!made)),
    ];
    for action in actions {
        let mut desk = desk();
        let before = desk.state.runs.clone();
        desk.fake.plan(|_| true, Err(ApiError::Failed("The engine stopped".into())));
        desk.act(action);
        assert_eq!((desk.said(), desk.state.runs.clone(), desk.state.open_run.as_deref()), (vec!["The engine stopped"], before, None));
    }
}

#[test]
fn a_late_checkpoint_does_not_replace_newer_news_about_the_repository() {
    let waiting = RunsAvailability { available: false, reason: Some("A merge is in progress.".into()), blocker: Some(RunsBlocker::Operation) };
    let blocked = RunsAvailability { available: false, reason: Some("Make a first commit.".into()), blocker: Some(RunsBlocker::NoCommits) };
    for news in [true, false] {
        let mut desk = desk();
        desk.fake.set_available(blocked.clone());
        desk.fake.hold(|request| matches!(request, Request::Checkpoint { .. }));
        desk.act(|state, tx| store::checkpoint(state, tx, "First checkpoint", |_, _, made| assert!(made)));
        if news {
            desk.fake.push(ServerEvent::Git { git: None, runs: Some(waiting.clone()) });
            desk.settle();
        }
        desk.fake.stop_holding();
        desk.settle();
        assert_eq!(desk.state.runs_available, if news { waiting.clone() } else { blocked.clone() });
    }
}

fn run_while_saving(files: &[(&str, &str)], edited: &str, event: EditEvent, run: &str, meanwhile: fn(&mut Desk)) -> (Desk, Vec<String>) {
    let mut desk = Desk::with(files);
    type_into(&mut desk, edited, event);
    desk.fake.hold_writes();
    desk.act(|state, tx| store::start_runs(state, tx, run, RunScope::Slice, vec![target()], |_, _, _| {}));
    meanwhile(&mut desk);
    desk.fake.stop_holding();
    desk.settle();
    let refs = started(&desk).into_iter().filter_map(|request| if let Request::StartRuns { section_ref, .. } = request { Some(section_ref) } else { None });
    let refs = refs.collect();
    (desk, refs)
}

#[test]
fn a_run_goes_to_the_section_it_was_asked_for_whatever_is_selected_while_the_text_is_saved() {
    let elsewhere: fn(&mut Desk) = |desk| desk.act(|state, tx| store::select(state, tx, Some("01-engine#engine"), false));
    let doc = [("01-engine.md", DOC)];
    let (desk, refs) = run_while_saving(&doc, RUNS, EditEvent::Body("Rewritten.".into()), RUNS, elsewhere);
    assert_eq!((refs, desk.state.selected.as_deref()), (vec![RUNS.to_owned()], Some("01-engine#engine")));
    let (_, refs) = run_while_saving(&doc, "01-engine#new-section", EditEvent::Title("Saving a link".into()), "01-engine#new-section", elsewhere);
    assert_eq!(refs, ["01-engine#saving-a-link"]);
}

#[test]
fn a_run_follows_a_section_whose_address_moves_because_the_one_before_it_got_its_name() {
    let doc = [("01-engine.md", "# Engine\n\n## New section\n\nFirst.\n\n## New section\n\nSecond.")];
    let (desk, refs) = run_while_saving(&doc, "01-engine#new-section", EditEvent::Title("Named".into()), "01-engine#new-section-2", |_| {});
    assert_eq!((refs.as_slice(), desk.section(&refs[0]).body.as_str()), (&["01-engine#new-section".to_owned()][..], "Second."));
}

#[test]
fn a_run_of_a_section_that_went_meanwhile_is_not_started_and_the_author_is_told() {
    let doc = [("01-engine.md", DOC), ("02-more.md", "# More")];
    let (desk, refs) = run_while_saving(&doc, RUNS, EditEvent::Body("Rewritten.".into()), "02-more#more", |desk| {
        desk.fake.remove("02-more.md");
        desk.settle();
    });
    assert!(refs.is_empty());
    assert_eq!(desk.said(), ["That section is no longer in the file, so no run was started."]);
}

#[test]
fn a_run_of_a_section_that_goes_while_its_marker_is_written_is_not_started() {
    let mut desk = desk();
    desk.fake.hold_writes();
    desk.act(|state, tx| store::start_runs(state, tx, RUNS, RunScope::Slice, vec![target()], |_, _, started| assert!(!started)));
    let marked = desk.fake.writes()[0].1.clone();
    desk.fake.change("01-engine.md", "# Engine");
    desk.settle();
    desk.fake.release_with(0, Ok(Reply::File(file("01-engine.md", &marked))));
    desk.settle();
    assert!(started(&desk).is_empty());
    assert_eq!(desk.said(), ["That section is no longer in the file, so no run was started."]);
}
