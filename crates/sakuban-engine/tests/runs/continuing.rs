use std::fs;
use std::path::Path;
use std::thread;

use sakuban_core::{ApiError, Continuation, ProposalDecision, Run, RunEndReason, RunStatus, RunVerdict};
use sakuban_engine::Fallible;
use serde_json::json;

use super::bench::{Bench, Host, Runs, fakes, paths_of, read_json, refusal, shell, target, wait, wait_until};
use crate::files::support::INTRO;

const SESSION_GONE: &str = "worktree has been removed";

fn claude(runs: &Runs, model: &str) -> Run {
    runs.done(&runs.many(&[target("claude", Some(model))]).remove(0).id)
}

fn args(bench: &Bench, id: &str) -> Vec<String> {
    serde_json::from_str(&bench.wait_told(id, "args")).unwrap()
}

fn after<'a>(args: &'a [String], name: &str) -> Option<&'a String> {
    args.get(args.iter().position(|arg| arg == name)? + 1)
}

fn at_once(ask: impl Fn() -> Fallible<Run> + Sync) -> (Vec<Run>, Vec<String>) {
    let answers = thread::scope(|scope| {
        let asked = [(); 4].map(|()| scope.spawn(&ask));
        asked.map(|asked| asked.join().unwrap())
    });
    let (made, refused): (Vec<_>, Vec<_>) = answers.into_iter().partition(Result::is_ok);
    (made.into_iter().map(Result::unwrap).collect(), refused.into_iter().map(refusal).collect())
}

#[test]
fn claude_code_is_started_with_its_flags_and_a_session_sakuban_chose() {
    let bench = Bench::new();
    let runs = bench.engine();
    let targets = [sakuban_core::RunTarget { effort: Some("low".into()), ..target("claude", Some("haiku")) }];
    let run = runs.many(&targets).remove(0);
    let session = run.session_id.clone().unwrap();
    assert_eq!(session.len(), 36);
    let end = runs.done(&run.id);
    assert_eq!(end.status, RunStatus::Succeeded);
    let args = args(&bench, &run.id);
    let flags = "-p --output-format stream-json --verbose --setting-sources user --permission-mode auto --permission-prompts none --disallowedTools";
    let expected = flags.split(' ').chain(["Bash(git push *)", "--session-id", &session, "--model", "haiku", "--effort", "low"]);
    assert_eq!(args, expected.collect::<Vec<_>>());
    assert_eq!(end.command[1..], args);
    assert_eq!((end.agent_version.as_deref(), end.resolved_model.as_deref()), (Some("9.9.9"), Some("claude-haiku-test")));
}

#[test]
fn a_run_is_continued_with_what_changed_in_the_same_worktree_and_session() {
    let bench = Bench::new();
    let runs = bench.engine();
    let first = claude(&runs, "haiku");
    assert!(refusal(runs.continue_run(&first.id)).contains("Nothing in the specification"));
    bench.write("spec/01-intro.md", &INTRO.replace("Build a feature.", "Build a feature that also logs."));
    let next = runs.continue_run(&first.id).unwrap();
    assert_eq!((next.parent_run_id.as_ref(), next.continuation, next.status), (Some(&first.id), Some(Continuation::Changes), RunStatus::Queued));
    let place = |run: &Run| (run.branch.clone(), run.worktree_path.clone(), run.session_id.clone(), run.base_commit.clone());
    assert_eq!(place(&next), place(&first));
    assert_ne!(next.revision, first.revision);
    let end = runs.done(&next.id);
    assert_eq!(end.status, RunStatus::Succeeded);

    let args = args(&bench, &next.id);
    assert_eq!(after(&args, "--resume"), first.session_id.as_ref());
    assert!(after(&args, "--session-id").is_none() && after(&args, "--permission-mode").is_some());
    let note = bench.told(&next.id, "stdin").unwrap();
    assert_eq!(note, runs.context(&next.id).unwrap());
    let parts = ["## What changed", "-Build a feature. See [[02-other#detail]].", "+Build a feature that also logs. See [[02-other#detail]]."];
    assert!(parts.iter().all(|part| note.contains(part)) && !note.contains("<brief>"), "{note}");
    let outcome = end.outcome.unwrap();
    assert_eq!((paths_of(&outcome.files), outcome.added), (vec!["work.txt"], 2));
    assert_eq!(outcome.summary.as_deref(), Some("Updated for the new specification."));
    assert_eq!((end.usage.counts.input_tokens, end.usage.counts.output_tokens), (Some(10), Some(20)));
    assert!(refusal(runs.continue_run(&first.id)).contains("already continued"));
}

#[test]
fn a_run_is_continued_and_resumed_once_however_many_ask_at_once() {
    let bench = Bench::new();
    let runs = bench.engine();
    let first = claude(&runs, "haiku");
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    let (made, refused) = at_once(|| runs.continue_run(&first.id));
    assert_eq!((made.len(), refused.len()), (1, 3));
    assert_eq!(runs.done(&made[0].id).status, RunStatus::Succeeded);

    let limited = claude(&runs, "limit");
    let (resumed, refused) = at_once(|| runs.resume(&limited.id));
    assert_eq!((resumed.len(), refused.len()), (1, 3));
    runs.done(&resumed[0].id);
    assert!(refusal(runs.resume(&limited.id)).contains("already continued"));
    runs.close();
    let mut ids = bench.engine().list().unwrap().into_iter().map(|run| run.id).collect::<Vec<_>>();
    ids.sort();
    let mut expected = vec![first.id, made[0].id.clone(), limited.id, resumed[0].id.clone()];
    expected.sort();
    assert_eq!(ids, expected);
}

#[test]
fn a_run_stopped_by_a_usage_limit_says_until_when_and_is_resumed_where_it_was() {
    let bench = Bench::new();
    let runs = bench.engine();
    let first = claude(&runs, "limit");
    assert_eq!(
        (first.status, first.end_reason, first.resets_at.as_deref()),
        (RunStatus::Failed, Some(RunEndReason::UsageLimit), Some("2026-09-21T14:13:20.000Z"))
    );
    assert!(first.error.as_ref().unwrap().to_lowercase().contains("usage limit"));
    let next = runs.resume(&first.id).unwrap();
    assert_eq!((next.continuation, next.resets_at.as_ref(), next.outcome.as_ref()), (Some(Continuation::Resume), None, None));
    assert_eq!((&next.revision, &next.session_id, &next.worktree_path), (&first.revision, &first.session_id, &first.worktree_path));
    assert_eq!(runs.done(&next.id).status, RunStatus::Succeeded);
    assert_eq!(after(&args(&bench, &next.id), "--resume"), first.session_id.as_ref());
    let note = bench.told(&next.id, "stdin").unwrap();
    assert!(note.starts_with(&format!("<sakuban_resume run=\"{}\" target=\"01-intro#goals\"", first.id)), "{note}");
    assert!(note.contains("usage limit") && note.contains("the specification has not changed"));
    let work = fs::read_to_string(Path::new(first.worktree_path.as_ref().unwrap()).join("work.txt")).unwrap();
    assert_eq!(work, format!("started {}\ncontinued {}\n", first.id, next.id));
}

#[test]
fn an_unfinished_run_is_continued_instead_once_the_specification_changed() {
    let bench = Bench::new();
    let runs = bench.engine();
    let first = claude(&runs, "limit");
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    assert!(refusal(runs.resume(&first.id)).contains("Continue it instead"));
    let next = runs.continue_run(&first.id).unwrap();
    runs.done(&next.id);
    let note = bench.told(&next.id, "stdin").unwrap();
    assert!(note.contains("Your last turn did not finish: the account behind you reached its usage limit."), "{note}");
}

#[test]
fn a_run_that_cannot_be_carried_on_says_why() {
    let bench = Bench::new();
    let runs = bench.engine();
    let (custom, failed) = (runs.whole("ok"), runs.whole("fail"));
    let (finished, limited) = (claude(&runs, "haiku"), claude(&runs, "limit"));
    assert!(refusal(runs.resume(&finished.id)).contains("finished"));
    refusal(runs.resume(&failed.id));
    runs.remove_worktree(&limited.id).unwrap();
    assert!(refusal(runs.resume(&limited.id)).contains(SESSION_GONE));
    bench.edit("spec/01-intro.md", "Build a feature.", "Changed.");
    assert!(refusal(runs.continue_run(&custom.id)).contains("cannot resume"));
    runs.remove_worktree(&finished.id).unwrap();
    assert!(refusal(runs.continue_run(&finished.id)).contains(SESSION_GONE));
    let running = runs.one("sleep");
    assert!(refusal(runs.continue_run(&running.id)).contains("still in progress"));
    runs.cancel(&running.id).unwrap();
    assert!(matches!(runs.continue_run("20260101-000000000-aaaaaa"), Err(ApiError::NotFound(_))));
}

#[test]
fn a_session_or_model_from_a_record_that_cannot_go_on_a_command_line_is_refused() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = claude(&first, "limit");
    first.close();
    let whole = read_json(&bench.record(&run.id)).unwrap();
    for (field, value) in [("sessionId", json!("--dangerous")), ("sessionId", json!("a b")), ("model", json!("--flag")), ("sessionId", json!(null))] {
        let mut record = whole.clone();
        record[field] = value.clone();
        fs::write(bench.record(&run.id), record.to_string()).unwrap();
        let runs = bench.engine();
        assert!(runs.resume(&run.id).is_err(), "{field} {value}");
        assert_eq!(runs.list().unwrap().len(), 1);
    }
}

#[test]
fn code_is_applied_staged_and_the_specification_is_left_alone() {
    let bench = Bench::new();
    let runs = bench.engine();
    let end = runs.whole("spec");
    let applied = runs.apply_code(&end.id).unwrap();
    assert_eq!((applied.files, applied.branch.as_deref(), applied.run.verdict), (2, Some("main"), Some(RunVerdict::Adopted)));
    assert!(applied.run.applied_at.is_some());
    assert_eq!(bench.status(), "A  notes.txt\nA  src/feature.txt");
    assert_eq!(bench.read("src/feature.txt"), format!("feature for {}\nline two\n", end.id));
    assert_eq!(bench.read("spec/01-intro.md"), INTRO);
    assert!(refusal(runs.apply_code(&end.id)).contains("nothing was changed"));
    assert_eq!(bench.status(), "A  notes.txt\nA  src/feature.txt");
}

#[test]
fn nothing_at_all_is_applied_when_one_file_does_not_fit() {
    let bench = Bench::new();
    let runs = bench.engine();
    let end = runs.whole("spec");
    bench.write("src/feature.txt", "mine, in the way\n");
    let before = bench.status();
    assert!(refusal(runs.apply_code(&end.id)).contains("nothing was changed"));
    assert_eq!((bench.status(), bench.read("src/feature.txt").as_str()), (before, "mine, in the way\n"));
    assert!(!bench.root.join("notes.txt").exists());
    let run = runs.now(&end.id);
    assert_eq!((run.verdict, run.applied_at), (None, None));
}

#[test]
fn proposals_show_each_chapter_before_and_after_and_decisions_survive_a_restart() {
    let bench = Bench::new();
    let runs = bench.engine();
    let end = runs.whole("spec");
    let files = runs.proposals(&end.id).unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!((files[0].path.as_str(), files[0].base.as_deref()), ("01-intro.md", Some(INTRO)));
    assert_eq!(files[0].proposed, Some(format!("{INTRO}\nA proposed clarification.\n")));
    let key = "01-intro.md#non-goals";
    let decide = |key: &str, decision| runs.decide_proposal(&end.id, key, decision);
    assert_eq!(decide(key, Some(ProposalDecision::Declined)).unwrap().proposal_decisions.len(), 1);
    assert_eq!(decide("__proto__", Some(ProposalDecision::Accepted)).unwrap().proposal_decisions.len(), 2);
    assert_eq!(decide("__proto__", None).unwrap().proposal_decisions.len(), 1);
    assert!(matches!(decide("", None), Err(ApiError::Invalid(_))));
    assert!(matches!(decide(&"x".repeat(1001), None), Err(ApiError::Invalid(_))));
    runs.close();
    let fresh = bench.engine();
    assert_eq!(json!(fresh.now(&end.id).proposal_decisions), json!({ key: "declined" }));
    let plain = fresh.whole("ok");
    assert_eq!(fresh.proposals(&plain.id).unwrap(), []);
}

#[test]
fn a_deleted_run_takes_its_worktree_and_branch_with_it_unless_another_shares_them() {
    let bench = Bench::new();
    let runs = bench.engine();
    let parent = claude(&runs, "limit");
    let child = runs.done(&runs.resume(&parent.id).unwrap().id);
    let worktree = Path::new(parent.worktree_path.as_ref().unwrap());
    runs.delete_run(&parent.id).unwrap();
    assert!(worktree.exists() && bench.git(&["branch", "--list", "sakuban/*"]).contains(child.branch.as_ref().unwrap()));
    bench.git(&["worktree", "add", "-q", "--force", bench.home.join("elsewhere").to_str().unwrap(), child.branch.as_ref().unwrap()]);
    assert!(refusal(runs.delete_run(&child.id)).contains("is checked out in"));
    bench.git(&["worktree", "remove", "--force", bench.home.join("elsewhere").to_str().unwrap()]);
    runs.delete_run(&child.id).unwrap();
    assert!(!worktree.exists());
    assert_eq!(bench.git(&["branch", "--list", "sakuban/*"]), "");
    assert!(runs.list().unwrap().is_empty());
    let running = runs.many(&fakes(&["sleep"])).remove(0);
    assert!(refusal(runs.delete_run(&running.id)).contains("still in progress"));
    assert!(refusal(runs.remove_worktree(&running.id)).contains("still in progress"));
    runs.cancel(&running.id).unwrap();
}

#[test]
fn a_run_is_deleted_without_git_but_not_when_git_cannot_be_run_for_another_reason() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = first.whole("ok");
    first.close();
    let worktree = Path::new(run.worktree_path.as_ref().unwrap());
    let broken = bench.home.join("broken");
    bench.write("../home/broken/git", "not a program");
    let mut host = Host::finding_programs_in(&broken, &bench);
    let answer = host.ask(&format!("delete {}", run.id));
    assert_ne!(answer, "deleted");
    assert!(worktree.exists() && bench.record(&run.id).exists(), "{answer}");
    host.kill();
    fs::remove_file(broken.join("git")).unwrap();
    let mut host = Host::finding_programs_in(&broken, &bench);
    assert_eq!(host.ask(&format!("delete {}", run.id)), "deleted");
    assert!(!worktree.exists() && !bench.record(&run.id).exists());
}

fn deleted_between(bench: &Bench, runs: &Runs, model: &str, last: impl FnOnce()) -> (Run, Run) {
    let first = claude(runs, model);
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    let middle = runs.done(&wait("the check to end", || runs.continue_run(&first.id).ok()).id);
    bench.edit("spec/01-intro.md", "also logs", "logs and counts");
    if runs.ctx.scripts.check.is_some() {
        runs.settled(&middle.id);
    }
    last();
    let last = wait("the check to end", || runs.continue_run(&middle.id).ok());
    bench.edit("spec/01-intro.md", "logs and counts", "logs, counts and more");
    wait("the check to end", || runs.delete_run(&middle.id).ok());
    (first, last)
}

#[test]
fn no_agent_starts_where_a_later_run_is_being_checked_even_if_the_one_between_was_deleted() {
    let check = "[ ! -e ../../../log/hold ] || { touch ../../../log/ready; while [ ! -e ../../../log/go ]; do sleep 0.01; done; }";
    let bench = Bench::with(json!({ "scripts": { "check": shell(check) } }), json!({ "maxParallelRuns": 2 }));
    let runs = bench.engine();
    let (first, last) = deleted_between(&bench, &runs, "haiku", || bench.allow("hold"));
    wait_until("the check to run", || bench.log.join("ready").exists());
    assert_eq!(runs.now(&last.id).status, RunStatus::Succeeded);
    let why = refusal(runs.continue_run(&first.id));
    assert!(why.contains(&format!("already continued by run {}", last.id)), "{why}");
    assert_eq!(runs.list().unwrap().len(), 2);
    bench.allow("go");
    runs.settled(&last.id);
    assert!(refusal(runs.continue_run(&first.id)).contains("already continued"));
    wait("the check to be let go", || runs.delete_run(&last.id).ok());
    assert_eq!(runs.done(&runs.continue_run(&first.id).unwrap().id).status, RunStatus::Succeeded);
}

#[test]
fn no_agent_starts_where_another_one_works_whatever_their_records_say_of_each_other() {
    let bench = Bench::parallel(2);
    let runs = bench.engine();
    bench.allow("go");
    let (first, last) = deleted_between(&bench, &runs, "wait", || fs::remove_file(bench.log.join("go")).unwrap());
    bench.wait_told(&last.id, "ready");
    runs.close();
    bench.rewrite(&last.id, json!({ "createdAt": "2020-01-01T00:00:00.000Z" }));
    let fresh = bench.engine();
    let why = refusal(fresh.continue_run(&first.id));
    assert!(why.contains(&format!("run {} is still working in this run’s worktree", last.id)), "{why}");
    bench.allow("go");
    assert_eq!(fresh.done(&last.id).status, RunStatus::Succeeded);
}
