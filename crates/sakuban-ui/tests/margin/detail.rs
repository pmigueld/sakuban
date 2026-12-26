use super::*;
use sakuban_core::{ApiError, Continuation, DiffScope, Leftovers, Reply, Request, RunEndReason, RunEnding, RunIsolation, RunStatus, RunVerdict};
use sakuban_ui::store::format_date_time;

use crate::support::script;

const RESETS: &str = "2026-11-14T09:00:00.000Z";

fn limited(id: &str) -> Run {
    Run {
        status: RunStatus::Failed,
        end_reason: Some(RunEndReason::UsageLimit),
        session_id: Some("session".into()),
        resets_at: Some(RESETS.into()),
        ..ended(id)
    }
}

fn unchanged(run: Run) -> Window {
    let id = run.id.clone();
    let mut w = showing(run);
    let now = revision(&w);
    edit(&mut w, &id, |run| run.revision = now);
    w
}

#[test]
fn a_finished_run_opens_on_its_summary_and_a_going_one_on_its_log() {
    let mut w = showing(ended("a"));
    assert!(is(&w, "detail-tabs-0", "selected") && says(&w, "Put the shelf up."));
    w.act(|s, _| s.runs.push(Arc::new(going("b"))));
    w.act(|s, t| store::open_run(s, t, Some("b")));
    assert!(says(&w, "Waiting for the agent…"));
    w.click("detail-back");
    assert!(w.app.state.open_run.is_none() && shows(&w, "margin-run-0"));
}

#[test]
fn the_context_is_read_once_and_shown_as_it_was_sent() {
    let mut w = showing(ended("a"));
    w.click("detail-tabs-4");
    assert!(says(&w, "The context of a") && !says(&w, "Put the shelf up."));
    w.click("detail-tabs-0");
    w.click("detail-tabs-4");
    assert_eq!(w.fake.count(|r| matches!(r, Request::RunContext { .. })), 1);
}

#[test]
fn a_limit_says_when_it_resets_or_that_nobody_said() {
    let mut w = showing(limited("a"));
    assert!(says(&w, "Usage limit") && says(&w, "Stopped by the account’s usage limit."));
    assert!(says(&w, &format!("The limit resets {}.", format_date_time(Some(RESETS)))));
    edit(&mut w, "a", |run| run.resets_at = None);
    assert!(says(&w, "The agent did not say when the limit resets."));
}

#[test]
fn resume_is_for_unchanged_text_and_continue_for_changed_text() {
    let mut w = unchanged(limited("a"));
    assert!(shows(&w, "detail-resume") && !shows(&w, "detail-continue"));
    edit(&mut w, "a", |run| run.revision = "older".into());
    assert!(!shows(&w, "detail-resume") && shows(&w, "detail-continue"));
    w.click("detail-continue");
    assert_eq!(w.fake.count(|r| matches!(r, Request::ContinueRun { .. })), 1);
    assert_eq!(w.app.state.open_run.as_deref(), Some("started-1"));
}

#[test]
fn neither_is_offered_without_a_session_a_start_a_worktree_or_leave_to_change() {
    let spoil: [fn(&mut Run); 5] = [
        |run| run.session_saved = Some(false),
        |run| run.started_at = None,
        |run| run.worktree_removed = true,
        |run| run.end_reason = Some(RunEndReason::SetupFailed),
        |run| run.end_reason = Some(RunEndReason::SpawnFailed),
    ];
    for (at, spoil) in spoil.into_iter().enumerate() {
        for current in [true, false] {
            let mut w = if current { unchanged(limited("a")) } else { showing(limited("a")) };
            assert!(shows(&w, "detail-resume") || shows(&w, "detail-continue"));
            edit(&mut w, "a", spoil);
            assert!(!shows(&w, "detail-resume") && !shows(&w, "detail-continue"), "{at} {current}");
        }
    }
    let mut w = unchanged(limited("a"));
    w.act(|s, _| s.read_only = true);
    assert!(!shows(&w, "detail-resume"));
}

#[test]
fn a_reading_copy_keeps_what_reads_and_offers_nothing_that_changes() {
    let mut w = showing(ended("a"));
    w.act(|s, _| s.run_mode = RunMode::ReadOnly);
    for key in ["detail-adopt", "detail-reject", "detail-remove", "detail-delete"] {
        assert!(!shows(&w, key), "{key}");
    }
    assert!(shows(&w, "detail-copy-branch"));
    w.click("detail-tabs-1");
    assert!(!shows(&w, "detail-apply") && shows(&w, "detail-file-lib%2Fmain.rs"));
    edit(&mut w, "a", |run| run.status = RunStatus::Running);
    assert!(!shows(&w, "detail-stop"));
}

#[test]
fn a_running_check_can_be_stopped_and_not_judged() {
    let mut w = showing(Run { check: Some(script(None, false)), ..ended("a") });
    assert!(says(&w, "Running…") && !shows(&w, "detail-adopt") && !shows(&w, "detail-delete"));
    w.click("detail-stop");
    assert_eq!(w.fake.count(|r| matches!(r, Request::CancelRun { .. })), 1);
}

#[test]
fn changes_without_a_known_commit_are_not_offered_and_say_why() {
    let mut w = showing(ended("a"));
    w.click("detail-tabs-1");
    assert!(shows(&w, "detail-apply"));
    edit(&mut w, "a", |run| run.outcome.as_mut().unwrap().head_commit = None);
    assert!(!shows(&w, "detail-apply") && says(&w, "no note of the commit this run ended with"));
}

#[test]
fn work_that_was_left_uncommitted_is_shown_with_the_run() {
    let why = "the run’s worktree /work/a is on no branch and not on sakuban/a".to_owned();
    let mut w = showing(Run { leftovers: Some(Leftovers::Uncommitted { why, files: vec!["work.txt".into(), "src/app.rs".into()], more: 3 }), ..ended("a") });
    assert!(says(&w, "work.txt, src/app.rs and 3 more") && says(&w, "is on no branch") && says(&w, "only in its worktree"));
    edit(&mut w, "a", |run| run.leftovers = Some(Leftovers::Committed { commit: "0123456789abcdef".into() }));
    assert!(says(&w, "01234567") && !says(&w, "work.txt"));
    edit(&mut w, "a", |run| run.leftovers = None);
    assert!(!shows(&w, "detail-leftovers"));
}

#[test]
fn what_was_undone_after_a_check_is_shown_with_its_name_and_goes_with_the_run() {
    let name = "refs/sakuban/undone/a/0123456789ab";
    let mut w = showing(Run { undone: Some(name.into()), ..ended("a") });
    assert!(says(&w, name) && says(&w, "since the check began") && shows(&w, "detail-copy-undone"));
    press(&mut w, "detail-delete");
    assert!(asked(&w).contains("kept from its check"), "{}", asked(&w));
    w.click("question-cancel");
    edit(&mut w, "a", |run| run.undone = None);
    assert!(!shows(&w, "detail-undone"));
    press(&mut w, "detail-delete");
    assert!(!asked(&w).contains("kept from its check"));
}

#[test]
fn the_questions_say_what_goes_with_a_worktree() {
    let mut w = showing(Run { isolation: Some(RunIsolation::Sandbox { sandbox: "sakuban-a".into() }), ..ended("a") });
    press(&mut w, "detail-remove");
    for said in ["is committed to the run’s branch first", "nothing is removed", "git ignores", "sandbox", "The branch and this record are kept"] {
        assert!(asked(&w).contains(said), "{said}: {}", asked(&w));
    }
    w.click("question-cancel");
    press(&mut w, "detail-delete");
    assert!(asked(&w).contains("everything in it") && asked(&w).contains("cannot be undone"));
}

fn asked(w: &Window) -> String {
    seen(w).into_iter().find(|seen| seen.key == "question").expect("a question is open").description
}

#[test]
fn the_duration_ends_when_the_agent_left() {
    let w = showing(Run { agent_exited_at: Some("2026-11-15T00:01:00.000Z".into()), finished_at: Some("2026-11-15T00:02:15.000Z".into()), ..ended("a") });
    assert!(says(&w, "Slice · 1m 00s"));
}

#[test]
fn scripts_show_their_end_and_their_output_on_request() {
    let done = Some("2026-11-14T01:06:00.000Z");
    let mut failed = script(done, false);
    failed.exit_code = Some(2);
    let mut w = showing(Run { setup: Some(script(done, true)), check: Some(failed), ..ended("a") });
    assert!(says(&w, "Setup") && says(&w, "npm test") && says(&w, "Passed") && says(&w, "Failed (exit 2)"));
    assert!(!is(&w, "detail-output-Check", "expanded"));
    w.click("detail-output-Check");
    assert!(is(&w, "detail-output-Check", "expanded") && says(&w, "ok"));
    edit(&mut w, "a", |run| {
        let check = run.check.as_mut().unwrap();
        check.exit_code = None;
        check.signal = Some("SIGKILL".into());
        check.output_tail.clear();
    });
    assert!(says(&w, "Failed (SIGKILL)") && says(&w, "The command printed nothing."));
}

#[test]
fn a_resumed_run_leads_back_to_its_parent() {
    let child = Run { parent_run_id: Some("a".into()), continuation: Some(Continuation::Resume), ..ended("b") };
    let mut w = holding(vec![limited("a"), child]);
    assert!(says(&w, "resumed"));
    w.act(|s, t| store::open_run(s, t, Some("b")));
    assert!(says(&w, "Resumes") && !says(&w, "Continues"));
    w.click("detail-parent");
    assert_eq!(w.app.state.open_run.as_deref(), Some("a"));
}

#[test]
fn an_isolated_run_names_its_place_and_one_on_the_machine_has_none() {
    let mut w = showing(Run { isolation: Some(RunIsolation::Container { volume: "volume-1".into(), image: "node".into() }), ..ended("a") });
    assert!(says(&w, "tools in a container") && says(&w, "volume-1") && says(&w, "Copy the volume name"));
    edit(&mut w, "a", |run| run.isolation = Some(RunIsolation::Sandbox { sandbox: "box-1".into() }));
    assert!(says(&w, "in a sandbox") && says(&w, "Copy the sandbox name"));
    edit(&mut w, "a", |run| run.isolation = None);
    assert!(says(&w, "on your machine") && !shows(&w, "detail-copy-isolation"));
}

#[test]
fn a_verdict_is_given_and_taken_back() {
    let mut w = showing(ended("a"));
    w.click("detail-adopt");
    assert_eq!(w.app.state.runs[0].verdict, Some(RunVerdict::Adopted));
    w.click("detail-adopt");
    assert_eq!(w.app.state.runs[0].verdict, None);
}

#[test]
fn deleting_asks_first_and_names_the_branch() {
    let mut w = showing(ended("a"));
    let deleted = |w: &Window| w.fake.count(|r| matches!(r, Request::DeleteRun { .. }));
    w.click("detail-delete");
    assert!(says(&w, "Delete this run?") && says(&w, "sakuban/a"));
    assert_eq!(deleted(&w), 0);
    w.app.key(rune::KeyEvent::from(rune::Key::Escape));
    w.settle();
    w.wait(1.0);
    assert_eq!((deleted(&w), w.app.state.runs.len()), (0, 1));
}

#[test]
fn a_file_opens_its_own_diff_in_its_own_scope() {
    let mut w = showing(ended("a"));
    w.click("detail-tabs-1");
    w.click("detail-file-lib%2F100%25.rs");
    let asked = |w: &Window, wanted: &str, within: DiffScope| {
        w.fake.count(|r| matches!(r, Request::RunDiff { path: Some(path), scope, .. } if path == wanted && *scope == within))
    };
    assert_eq!(asked(&w, "lib/100%.rs", DiffScope::Code), 1);
    w.click("detail-tabs-2");
    w.click("detail-file-01-shelf.md");
    assert_eq!(asked(&w, PATH, DiffScope::Spec), 1);
}

#[test]
fn changes_say_whether_they_were_staged_and_are_applied_once_at_a_time() {
    let mut w = showing(ended("a"));
    w.click("detail-tabs-1");
    assert!(says(&w, "0 commits since") && says(&w, "0193f0b") && says(&w, "Nothing is committed.") && !says(&w, "Applied and staged"));
    w.fake.hold(|r| matches!(r, Request::ApplyRun { .. }));
    w.click("detail-apply");
    assert!(is(&w, "detail-apply", "disabled"));
    w.fake.stop_holding();
    w.settle();
    assert!(says(&w, "Applied and staged") && says(&w, "Apply again") && !is(&w, "detail-apply", "disabled"));
}

fn stranded(id: &str) -> Run {
    Run {
        status: RunStatus::Failed,
        end_reason: Some(RunEndReason::BringOutFailed),
        isolation: Some(RunIsolation::Sandbox { sandbox: "box".into() }),
        error: Some("The daemon said no.".into()),
        agent_ending: Some(RunEnding { status: RunStatus::Succeeded, end_reason: Some(RunEndReason::Completed), error: None, resets_at: None, summary: None }),
        ..ended(id)
    }
}

#[test]
fn work_left_behind_is_asked_for_once_at_a_time_and_again_after_a_failure() {
    let mut w = showing(stranded("a"));
    assert!(says(&w, "The daemon said no.") && says(&w, "Bring the work out again"));
    let asked = |w: &Window| w.fake.count(|r| matches!(r, Request::BringOutRun { .. }));
    w.fake.hold(|r| matches!(r, Request::BringOutRun { .. }));
    w.click("detail-bring");
    assert!(says(&w, "Bringing the work out…") && is(&w, "detail-bring", "disabled"));
    w.fake.release_with(0, Err(ApiError::Failed("still there".into())));
    w.settle();
    assert!(says(&w, "Try bringing it out again"));
    w.fake.stop_holding();
    w.fake.plan(|r| matches!(r, Request::BringOutRun { .. }), Ok(Reply::Run(Box::new(ended("a")))));
    w.click("detail-bring");
    assert_eq!(asked(&w), 2);
    assert!(!shows(&w, "detail-bring"));
}

#[test]
fn a_continuation_that_started_holds_the_place_and_one_that_did_not_leaves_it() {
    let child = Run { parent_run_id: Some("a".into()), ..ended("b") };
    let mut w = holding(vec![stranded("a"), child]);
    w.act(|s, t| store::open_run(s, t, Some("a")));
    assert!(!shows(&w, "detail-bring"));
    edit(&mut w, "b", |run| {
        run.started_at = None;
        run.status = RunStatus::Failed;
    });
    assert!(shows(&w, "detail-bring"));
    w.act(|s, _| s.run_mode = RunMode::ReadOnly);
    assert!(!shows(&w, "detail-bring"));
}

#[test]
fn a_failed_read_of_the_context_says_why() {
    let mut w = showing(ended("a"));
    w.fake.plan(|r| matches!(r, Request::RunContext { .. }), Err(ApiError::Failed("The record is gone".into())));
    w.click("detail-tabs-4");
    assert!(says(&w, "The record is gone"));
}

#[test]
fn an_answer_for_the_run_shown_before_is_not_shown_under_another() {
    let mut w = holding(vec![ended("a"), ended("b")]);
    w.fake.hold(|r| matches!(r, Request::RunContext { .. }));
    w.act(|s, t| store::open_run(s, t, Some("a")));
    w.click("detail-tabs-4");
    w.act(|s, t| store::open_run(s, t, Some("b")));
    w.click("detail-tabs-4");
    w.fake.release_with(0, Ok(Reply::Context("From the first".into())));
    w.settle();
    assert!(!says(&w, "From the first"));
    w.fake.release_with(0, Ok(Reply::Context("From the second".into())));
    w.settle();
    assert!(says(&w, "From the second"));
}

#[test]
fn a_file_opens_on_what_changed_in_it_and_closes_again() {
    let mut w = holding(vec![ended("a")]);
    let diff = "diff --git a/lib/main.rs b/lib/main.rs\n--- a/lib/main.rs\n+++ b/lib/main.rs\n@@ -1 +1 @@\n-old line\n+new line\n";
    w.fake.plan(|r| matches!(r, Request::RunDiff { .. }), Ok(Reply::Diff { diff: diff.into(), files: Vec::new() }));
    w.act(|s, t| store::open_run(s, t, Some("a")));
    w.click("detail-tabs-1");
    press(&mut w, "detail-file-lib%2Fmain.rs");
    assert!(says(&w, "-old line") && says(&w, "+new line"));
    press(&mut w, "detail-file-lib%2Fmain.rs");
    w.wait(1.);
    assert!(!says(&w, "+new line"));
}

#[test]
fn nothing_on_an_open_file_is_written_in_the_faintest_ink() {
    let mut w = holding(vec![ended("a")]);
    let faint = w.app.state.theme.look(true).on_page().color.ink_3;
    let inks = |w: &Window| {
        let row = |path: &str| path.contains("detail-file-lib%2Fmain.rs") && !path.contains("-diff");
        w.app.elements().into_iter().filter(|part| row(&part.path)).filter_map(|part| part.text_color).collect::<Vec<_>>()
    };
    edit(&mut w, "a", |run| run.outcome.as_mut().unwrap().files.iter_mut().for_each(|file| file.removed = 0));
    w.act(|s, t| store::open_run(s, t, Some("a")));
    w.click("detail-tabs-1");
    assert_eq!(inks(&w).iter().filter(|ink| **ink == faint).count(), 2);
    press(&mut w, "detail-file-lib%2Fmain.rs");
    w.wait(1.);
    assert!(inks(&w).len() >= 4 && !inks(&w).contains(&faint));
}

#[test]
fn continuation_requires_a_saved_editor() {
    for resume in [false, true] {
        let mut w = if resume { unchanged(limited("a")) } else { showing(limited("a")) };
        w.act(|s, t| store::start_editing(s, t, SHELF));
        w.act(|s, t| store::edit(s, t, store::EditEvent::Body("Changed".into())));
        if !resume {
            w.fake.fail_next_write("disk full")
        }
        w.act(|s, t| if resume { store::resume_run(s, t, "a") } else { store::continue_run(s, t, "a") });
        assert_eq!(w.fake.count(|r| matches!(r, Request::ResumeRun { .. } | Request::ContinueRun { .. })), 0);
        assert_eq!(w.app.state.editing.is_none(), resume);
    }
}
#[test]
fn late_child_does_not_navigate() {
    let mut w = showing(limited("a"));
    w.fake.hold(|r| matches!(r, Request::ContinueRun { .. }));
    w.click("detail-continue");
    w.act(|s, t| store::select(s, t, Some(LOANS), true));
    w.fake.stop_holding();
    w.settle();
    assert!(w.app.state.open_run.is_none());
    assert!(w.app.state.runs.iter().any(|r| r.id == "started-1"));
}
#[test]
fn active_shortcut_must_save_raw_text() {
    let mut w = holding(vec![going("a")]);
    w.act(|s, t| {
        store::select(s, t, Some(LOANS), true);
        store::open_raw_chapter(s, t, Some("01-shelf"))
    });
    w.act(|s, t| store::edit(s, t, store::EditEvent::Body("# Changed".into())));
    w.fake.fail_next_write("full");
    w.click("runs-in-progress");
    assert!(w.app.state.open_run.is_none());
}
