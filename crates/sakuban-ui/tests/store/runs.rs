use std::collections::BTreeSet;
use std::rc::Rc;
use std::sync::Arc;

use sakuban_core::*;
use sakuban_ui::store::format::parse_time;
use sakuban_ui::store::runs::*;

use crate::support::*;

const STATUSES: [RunStatus; 5] = [RunStatus::Queued, RunStatus::Running, RunStatus::Succeeded, RunStatus::Failed, RunStatus::Cancelled];

fn stopped() -> Run {
    Run {
        status: RunStatus::Failed,
        end_reason: Some(RunEndReason::UsageLimit),
        session_id: Some("session-1".into()),
        worktree_path: Some("/tmp/wt/r".into()),
        started_at: Some("2026-11-14T01:00:01.000Z".into()),
        agent_exited_at: Some("2026-11-14T01:01:01.000Z".into()),
        finished_at: Some("2026-11-14T01:01:20.000Z".into()),
        ..run("r")
    }
}

fn all(runs: impl IntoIterator<Item = Run>) -> Vec<Arc<Run>> {
    runs.into_iter().map(Arc::new).collect()
}

fn at(time: &str) -> i64 {
    parse_time(time).unwrap()
}

#[test]
fn a_run_lasts_until_its_agent_exited_and_counts_on_until_then() {
    let now = at("2026-11-14T01:00:11.000Z");
    assert_eq!(run_duration_ms(&stopped(), now), Some(60_000));
    let recorded = Run { agent_exited_at: None, ..stopped() };
    assert_eq!(run_duration_ms(&recorded, now), Some(79_000));
    let going = Run { status: RunStatus::Running, finished_at: None, ..recorded };
    assert_eq!(run_duration_ms(&going, now), Some(10_000));
    assert_eq!(run_duration_ms(&going, now - 60_000), Some(0));
    assert_eq!(run_duration_ms(&Run { started_at: None, ..stopped() }, now), None);
    assert_eq!(run_duration_ms(&Run { started_at: Some("not a date".into()), ..stopped() }, now), None);
    assert_eq!(script_duration_ms(&script(Some("2026-11-14T01:05:30.000Z"), true), now), Some(30_000));
    assert_eq!(script_duration_ms(&script(None, false), at("2026-11-14T01:05:12.000Z")), Some(12_000));
}

#[test]
fn only_a_failed_run_says_why_it_ended() {
    assert_eq!(ending_label(&stopped()), Some("Usage limit"));
    assert_eq!(ending_label(&Run { end_reason: Some(RunEndReason::SignIn), ..stopped() }), Some("Signed out"));
    assert_eq!(ending_label(&Run { end_reason: None, ..stopped() }), None);
    for status in STATUSES.into_iter().filter(|status| *status != RunStatus::Failed) {
        assert_eq!(ending_label(&Run { status, ..stopped() }), None);
    }
}

#[test]
fn a_label_joins_what_is_known() {
    assert_eq!(run_label(&run("r")), "Claude Code");
    assert_eq!(run_label(&Run { effort: Some("high".into()), ..run("r") }), "Claude Code · high");
    assert_eq!(run_label(&Run { model: Some("fable".into()), effort: Some("high".into()), ..run("r") }), "Claude Code · fable · high");
}

#[test]
fn a_check_is_running_until_it_finished_and_then_passed_or_failed() {
    let with = |check| check_state(&Run { check, ..run("r") });
    assert_eq!(with(None), CheckState::None);
    assert_eq!(with(Some(script(None, false))), CheckState::Running);
    assert_eq!(with(Some(script(Some("2026-11-14T01:05:30.000Z"), true))), CheckState::Passed);
    assert_eq!(with(Some(script(Some("2026-11-14T01:05:30.000Z"), false))), CheckState::Failed);
}

#[test]
fn a_stopped_run_can_be_resumed_only_when_everything_it_needs_is_still_there() {
    let resumable = |run: Run| can_resume(&run, &all([run.clone()]), Staleness::Current);
    assert!(resumable(stopped()));
    assert!(resumable(Run { status: RunStatus::Cancelled, end_reason: Some(RunEndReason::Cancelled), ..stopped() }));
    assert!(resumable(Run { session_saved: Some(true), ..stopped() }));
    for refused in [
        Run { status: RunStatus::Succeeded, end_reason: Some(RunEndReason::Completed), ..stopped() },
        Run { status: RunStatus::Running, end_reason: None, ..stopped() },
        Run { status: RunStatus::Queued, end_reason: None, ..stopped() },
        Run { end_reason: Some(RunEndReason::SetupFailed), ..stopped() },
        Run { end_reason: Some(RunEndReason::SpawnFailed), ..stopped() },
        Run { started_at: None, ..stopped() },
        Run { session_id: None, ..stopped() },
        Run { session_id: Some(String::new()), ..stopped() },
        Run { started_at: Some(String::new()), ..stopped() },
        Run { worktree_path: Some(String::new()), ..stopped() },
        Run { session_saved: Some(false), ..stopped() },
        Run { worktree_path: None, ..stopped() },
        Run { worktree_removed: true, ..stopped() },
        Run { check: Some(script(None, false)), ..stopped() },
    ] {
        assert!(!resumable(refused));
    }
    let child = Run { parent_run_id: Some("r".into()), ..run("child") };
    assert!(!can_resume(&stopped(), &all([stopped(), child]), Staleness::Current));
    assert!(!can_resume(&stopped(), &all([stopped()]), Staleness::Stale));
    assert!(!can_resume(&stopped(), &all([stopped()]), Staleness::Orphaned));
}

#[test]
fn a_section_shows_a_run_that_goes_on_before_the_newest_one() {
    Chance::each(200, |chance| {
        let statuses = chance.many(0, 5, |chance| *chance.pick(&STATUSES));
        let runs = all(statuses.iter().map(|status| Run { status: *status, ..run("r") }));
        let going = [RunStatus::Running, RunStatus::Queued].into_iter().find(|status| statuses.contains(status));
        assert_eq!(section_run_status(&runs), going.or(statuses.first().copied()));
    });
}

#[test]
fn runs_are_grouped_by_section_newest_first_with_dots_badges_and_totals_that_agree() {
    Chance::each(200, |chance| {
        let mut count = 0;
        let runs = all(chance.many(0, 8, |chance| {
            count += 1;
            let counts = TokenCounts {
                input_tokens: chance.maybe(|chance| chance.below(1000) as u64),
                cost_usd: chance.maybe(|chance| chance.below(8) as f64 / 4.0),
                ..TokenCounts::default()
            };
            Run {
                section_ref: (*chance.pick(&["a#s", "a#t", "b#s"])).into(),
                status: *chance.pick(&STATUSES),
                created_at: format!("2026-01-{:02}T00:00:00.000Z", chance.between(1, 28)),
                usage: RunUsage { counts, ..RunUsage::default() },
                ..run(&format!("r{count}"))
            }
        }));
        let groups = group_runs_by_ref(&runs);
        let grouped: BTreeSet<&str> = groups.values().flatten().map(|run| run.id.as_str()).collect();
        assert_eq!((grouped.len(), groups.values().map(Vec::len).sum::<usize>()), (runs.len(), runs.len()));
        let (dots, badges) = (section_run_dots(&runs), run_badges(&runs));
        for (reference, group) in &groups {
            assert!(group.iter().all(|run| run.section_ref == *reference));
            assert!(group.is_sorted_by(|a, b| a.created_at >= b.created_at));
            assert_eq!(dots[reference], SectionRunDots { count: group.len(), status: section_run_status(group) });
            assert_eq!(badges[reference], RunBadge { count: group.len(), active: group.iter().any(|run| run.is_active()) });
        }
        assert_eq!((dots.len(), badges.len()), (groups.len(), groups.len()));

        let total = sum_tokens(&runs);
        let input: Vec<u64> = runs.iter().filter_map(|run| run.usage.counts.input_tokens).collect();
        let cost: Vec<f64> = runs.iter().filter_map(|run| run.usage.counts.cost_usd).collect();
        assert_eq!(total.input_tokens, (!input.is_empty()).then(|| input.iter().sum()));
        assert_eq!(total.cost_usd, (!cost.is_empty()).then(|| cost.iter().sum()));
        assert_eq!((total.output_tokens, total.reasoning_tokens), (None, None));
    });
}

#[test]
fn a_section_lists_the_runs_started_on_it_and_the_ones_that_covered_it() {
    let own = Run { section_ref: "a#s".into(), covered_refs: vec!["a#s".into()], ..run("own") };
    let above = Run { section_ref: "a#top".into(), covered_refs: vec!["a#top".into(), "a#s".into()], ..run("above") };
    let runs = all([own, above, run("other")]);
    assert_eq!(section_runs(&runs, "a#s").iter().map(|run| run.id.as_str()).collect::<Vec<_>>(), ["own", "above"]);
}

const DOC: &str = "# Engine\n\nIntro.\n\n## Runs\n\nA run uses a worktree.\n\n## Agents\n\nTwo of them.";

#[test]
fn what_the_page_works_out_is_kept_until_what_it_came_from_changes() {
    let mut desk = Desk::over(Fake::desktop(&[("01-engine.md", DOC)]).with_runs(vec![finished_run("old"), run("new")]));
    let (dots, badges, active) = (desk.state.run_dots(), desk.state.run_badges(), desk.state.active_runs());
    assert_eq!((badges["01-engine#runs"], active[0].id.as_str()), (RunBadge { count: 2, active: true }, "new"));
    desk.fake.push(ServerEvent::RunEvent { run_id: "new".into(), event: run_event(1, "line") });
    desk.settle();
    assert!(Rc::ptr_eq(&dots, &desk.state.run_dots()) && Rc::ptr_eq(&badges, &desk.state.run_badges()) && Rc::ptr_eq(&active, &desk.state.active_runs()));
    desk.fake.push(ServerEvent::Run(Box::new(finished_run("new"))));
    desk.settle();
    assert_eq!((desk.state.run_badges()["01-engine#runs"].active, desk.state.active_runs().len()), (false, 0));
    assert_eq!(desk.state.run_dots()["01-engine#runs"].status, Some(RunStatus::Succeeded));
}

#[test]
fn a_run_is_stale_once_the_text_it_was_given_changed_and_orphaned_without_its_section() {
    let mut desk = Desk::with(&[("01-engine.md", DOC)]);
    let context = desk.state.context_of("01-engine#runs", RunScope::Slice).unwrap();
    let options = CompileOptions { spec_dir: Some("spec".into()) };
    assert_eq!(*context, compile_context(&desk.state.spec, "01-engine#runs", RunScope::Slice, &options).unwrap());
    assert!(Rc::ptr_eq(&context, &desk.state.context_of("01-engine#runs", RunScope::Slice).unwrap()));
    assert_eq!(desk.state.current_revision("01-engine#runs", RunScope::Slice).as_ref(), Some(&context.revision));

    let mine = Run { revision: context.revision.clone(), ..run("r") };
    assert_eq!(desk.state.staleness(&mine), Staleness::Current);
    assert_eq!(desk.state.staleness(&Run { scope: RunScope::Chain, ..mine.clone() }), Staleness::Stale);
    assert_eq!(desk.state.staleness(&Run { section_ref: "gone#gone".into(), ..mine.clone() }), Staleness::Orphaned);
    desk.fake.change("01-engine.md", &DOC.replace("worktree", "worktree of its own"));
    desk.settle();
    assert_eq!(desk.state.staleness(&mine), Staleness::Stale);
    desk.fake.change("01-engine.md", DOC);
    desk.settle();
    assert_eq!(desk.state.staleness(&mine), Staleness::Current);
}

#[test]
fn a_total_too_large_to_count_harms_nothing() {
    let huge = |cost: f64| {
        let counts = TokenCounts { input_tokens: Some(u64::MAX), cost_usd: Some(cost), ..TokenCounts::default() };
        Run { usage: RunUsage { counts, ..RunUsage::default() }, ..run("r") }
    };
    let total = sum_tokens(&all([huge(1e308), huge(1e308)]));
    assert_eq!((total.input_tokens, total.cost_usd), (Some(u64::MAX), None));
    assert_eq!(sum_tokens(&all([huge(f64::INFINITY)])).cost_usd, None);
}
