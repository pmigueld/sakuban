use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::thread;

use sakuban_core::{ApiError, CompileOptions, DiffScope, RunEndReason, RunEventKind, RunScope, RunStatus, SpecWorkspace, compile_context};
use sakuban_engine::runs::processes::start_time;
use sakuban_engine::runs::store::new_run_id;
use sakuban_engine::workspace::list_spec_files;
use serde_json::json;

use super::bench::{Bench, GOALS, Runs, STAND_IN, fakes, ms, paths_of, read_json, refusal, shell, target, wait};
use crate::files::support::commit_all;

fn revision(runs: &Runs) -> String {
    let workspace = SpecWorkspace::build(&list_spec_files(&runs.ctx).unwrap(), None);
    compile_context(&workspace, GOALS, RunScope::Slice, &CompileOptions::default()).unwrap().revision
}

#[test]
fn a_dirty_specification_is_snapshotted_without_touching_the_index_or_the_files() {
    let bench = Bench::new();
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a better feature.");
    bench.write("spec/03-new.md", "# New chapter\n\nUntracked.\n");
    bench.write("src/app.txt", "app, staged\n");
    bench.git(&["add", "src/app.txt"]);
    let index = || fs::read(bench.root.join(".git/index")).unwrap();
    let (index_before, status_before, head) = (index(), bench.git(&["status", "--porcelain"]), bench.git(&["rev-parse", "HEAD"]));

    let runs = bench.engine();
    let run = runs.one("ok");
    assert!(index() == index_before);
    assert_eq!(bench.git(&["status", "--porcelain"]), status_before);
    assert_eq!(bench.git(&["rev-parse", "HEAD"]), head);
    assert_eq!(bench.read("src/app.txt"), "app, staged\n");

    let base = run.base_commit.clone().unwrap();
    assert_eq!(run.start_commit.as_ref(), Some(&head));
    assert_eq!(run.start_branch.as_deref(), Some("main"));
    assert_ne!(base, head);
    assert_eq!(bench.git(&["rev-parse", &format!("{base}^")]), head);
    assert_eq!(run.branch, Some(format!("sakuban/goals-{}", run.id)));
    let worktree = Path::new(run.worktree_path.as_ref().unwrap());
    assert!(worktree.starts_with(&runs.ctx.worktree_dir) && !worktree.starts_with(&bench.root));
    assert!(fs::read_to_string(worktree.join("spec/01-intro.md")).unwrap().contains("Build a better feature."));
    assert!(worktree.join("spec/03-new.md").exists());
    assert_eq!(fs::read_to_string(worktree.join("src/app.txt")).unwrap(), "app\n");

    let end = runs.done(&run.id);
    assert_eq!((end.status, end.end_reason, end.exit_code, end.error.as_deref()), (RunStatus::Succeeded, Some(RunEndReason::Completed), Some(0), None));
    let outcome = end.outcome.unwrap();
    assert!(outcome.spec_files.is_empty());
    assert_eq!(paths_of(&outcome.files), ["notes.txt", "src/feature.txt"]);
    assert_eq!(outcome.summary.as_deref(), Some("Built the feature. Checked by reading it back."));
    let received = bench.told(&run.id, "stdin").unwrap();
    assert_eq!(received, runs.context(&run.id).unwrap());
    assert!(received.contains("Build a better feature."));
    let real = fs::canonicalize(worktree).unwrap();
    assert_eq!(bench.told(&run.id, "cwd").as_deref(), real.to_str());
    let env = serde_json::from_str::<serde_json::Value>(&bench.told(&run.id, "env").unwrap()).unwrap();
    assert_eq!(fs::canonicalize(env["PWD"].as_str().unwrap()).unwrap(), real);
    assert_eq!((&env["OLDPWD"], &env["INIT_CWD"]), (&json!(""), &json!("")));
}

#[test]
fn usage_comes_from_the_result_and_not_from_repeated_live_events() {
    let bench = Bench::new();
    let runs = bench.engine();
    let end = runs.whole("ok");
    let counts = &end.usage.counts;
    let read = (counts.input_tokens, counts.output_tokens, counts.cache_read_tokens, counts.cache_write_tokens, counts.reasoning_tokens);
    assert_eq!(read, (Some(55), Some(141), Some(300), Some(50), Some(7)));
    assert_eq!((counts.cost_usd, end.usage.turns, end.usage.complete, end.usage.cost_is_estimate), (Some(0.0125), Some(2), true, true));
    assert_eq!(end.usage.by_model.keys().collect::<Vec<_>>(), ["fake-helper", "fake-model-1"]);
    assert_eq!(end.resolved_model.as_deref(), Some("fake-model-1"));
    assert_eq!(end.session_id.as_deref(), Some("11111111-1111-4111-8111-111111111111"));
    assert_eq!(end.command, [STAND_IN, "agent", "ok"]);
    let log = runs.log(&end.id);
    let count = |kind| log.iter().filter(|event| event.kind == kind).count();
    assert_eq!((count(RunEventKind::Tool), count(RunEventKind::ToolResult), count(RunEventKind::Text)), (1, 1, 1));
    assert_eq!(log.iter().map(|event| event.seq).collect::<Vec<_>>(), (1..=log.len() as u64).collect::<Vec<_>>());
}

#[test]
fn a_start_is_refused_when_the_specification_is_not_the_one_the_author_saw() {
    let bench = Bench::new();
    let runs = bench.engine();
    let seen = revision(&runs);
    bench.edit("spec/01-intro.md", "Build a feature.", "Build something else.");
    let start = |expected: &str| runs.start(GOALS, RunScope::Slice, &fakes(&["ok"]), Some(expected));
    let current = revision(&runs);
    assert_eq!(start(&seen).unwrap_err(), ApiError::Outdated { revision: current.clone() });
    assert!(runs.list().unwrap().is_empty());
    let run = start(&current).unwrap().remove(0);
    assert_eq!(run.revision, current);
    runs.done(&run.id);
}

#[test]
fn what_cannot_be_started_is_refused_before_anything_is_made() {
    let bench = Bench::new();
    let runs = bench.engine();
    let start = |section: &str, targets: &[_]| runs.start(section, RunScope::Slice, targets, None);
    assert!(matches!(start(" ", &fakes(&["ok"])), Err(ApiError::Invalid(_))));
    assert!(matches!(start(GOALS, &[]), Err(ApiError::Invalid(_))));
    assert!(matches!(start(GOALS, &fakes(&["ok"; 13])), Err(ApiError::Invalid(_))));
    assert!(matches!(start(GOALS, &fakes(&["--model"])), Err(ApiError::Invalid(_))));
    assert!(matches!(start("01-intro#nowhere", &fakes(&["ok"])), Err(ApiError::NotFound(_))));
    assert!(start(GOALS, &[target("nobody", None)]).is_err());
    assert!(runs.list().unwrap().is_empty());
    assert_eq!(bench.git(&["branch", "--list", "sakuban/*"]), "");
}

#[test]
fn requests_at_once_get_branches_and_worktrees_of_their_own_and_wait_for_them() {
    let bench = Bench::parallel(4);
    let runs = bench.engine();
    let started = thread::scope(|scope| {
        let asked = [1, 6, 1].map(|count| {
            scope.spawn({
                let runs = &runs;
                move || runs.many(&fakes(&vec!["ok"; count]))
            })
        });
        asked.into_iter().flat_map(|asked| asked.join().unwrap()).collect::<Vec<_>>()
    });
    let ends = started.iter().map(|run| runs.done(&run.id)).collect::<Vec<_>>();
    assert_eq!(ends.iter().map(|run| (run.status, run.error.as_deref())).collect::<Vec<_>>(), vec![(RunStatus::Succeeded, None); 8]);
    assert_eq!(ends.iter().filter_map(|run| run.branch.as_ref()).collect::<BTreeSet<_>>().len(), 8);
    assert_eq!(ends.iter().filter_map(|run| run.worktree_path.as_ref()).collect::<BTreeSet<_>>().len(), 8);
    assert_eq!(bench.git(&["branch", "--list", "sakuban/*"]).lines().count(), 8);
}

#[test]
fn the_lock_names_this_process_and_when_it_started() {
    let bench = Bench::new();
    let runs = bench.engine();
    let lock = read_json(&runs.ctx.data_dir.join("server.lock")).unwrap();
    assert_eq!(lock["pid"], std::process::id());
    assert_eq!(lock["startTime"].as_str(), start_time(std::process::id(), true).as_deref());
    assert!(lock["startTime"].is_string() && lock["startedAt"].is_string() && lock["instance"].is_string());
    runs.close();
    assert!(!runs.ctx.data_dir.join("server.lock").exists());
}

#[test]
fn everything_an_agent_wrote_before_it_was_looked_at_is_kept() {
    let quick = |script: &str| json!({ "label": "Quick agent", "command": shell(script), "prompt": "stdin", "parser": "text" });
    let agents = json!({ "quick": quick("echo hello-from-a-quick-agent; exit 0"), "failing": quick("echo goodbye-from-a-quick-agent; echo why >&2; exit 3") });
    let bench = Bench::with(json!({ "agents": agents }), json!({}));
    let runs = bench.engine();
    let started = runs.many(&[target("quick", None), target("failing", None), target("quick", None)]);
    let ends = started.iter().map(|run| runs.done(&run.id)).collect::<Vec<_>>();
    assert_eq!(ends.iter().map(|run| run.status).collect::<Vec<_>>(), [RunStatus::Succeeded, RunStatus::Failed, RunStatus::Succeeded]);
    assert!(runs.says(&ends[0].id, "hello-from-a-quick-agent") && runs.says(&ends[2].id, "hello-from-a-quick-agent"));
    assert!(runs.says(&ends[1].id, "goodbye-from-a-quick-agent") && runs.says(&ends[1].id, "why"));
}

#[test]
fn a_run_that_could_not_start_gives_its_place_to_the_next() {
    let needy = json!({ "label": "Needy agent", "command": [STAND_IN, "agent", "{model}"], "prompt": "stdin", "parser": "text" });
    let bench = Bench::with(json!({ "agents": { "needy": needy } }), json!({ "maxParallelRuns": 1 }));
    let runs = bench.engine();
    let started = runs.many(&[target("needy", None), target("fake", Some("ok"))]);
    let first = runs.done(&started[0].id);
    assert_eq!((first.status, first.end_reason), (RunStatus::Failed, Some(RunEndReason::SpawnFailed)));
    assert_eq!(runs.done(&started[1].id).status, RunStatus::Succeeded);
}

#[test]
fn only_the_agent_waits_for_a_free_place_and_its_worktree_is_made_at_once() {
    let bench = Bench::parallel(1);
    let runs = bench.engine();
    let started = runs.start(GOALS, RunScope::Chain, &fakes(&["hold", "ok"]), None).unwrap();
    assert!(started.iter().all(|run| Path::new(run.worktree_path.as_ref().unwrap()).exists()));
    assert_eq!(started[0].revision, started[1].revision);
    bench.wait_told(&started[0].id, "ready");
    assert_eq!(runs.now(&started[1].id).status, RunStatus::Queued);
    bench.allow("go");
    let second = runs.done(&started[1].id);
    assert_eq!(second.status, RunStatus::Succeeded);
    assert!(ms(second.started_at.as_ref()) >= ms(runs.now(&started[0].id).finished_at.as_ref()));
}

#[test]
fn leftovers_are_committed_with_trailers_and_changes_to_the_specification_are_proposals() {
    let bench = Bench::new();
    let runs = bench.engine();
    let end = runs.whole("spec");
    let outcome = end.outcome.clone().unwrap();
    assert_eq!(end.status, RunStatus::Succeeded);
    assert_eq!(paths_of(&outcome.spec_files), ["spec/01-intro.md"]);
    assert_eq!(paths_of(&outcome.files), ["notes.txt", "src/feature.txt"]);
    assert_eq!((outcome.added, outcome.removed), (3, 0));
    assert_eq!(outcome.commits.iter().map(|commit| commit.subject.as_str()).collect::<Vec<_>>(), ["Sakuban: work Fake agent left uncommitted", "Add feature"]);
    let message = bench.git(&["log", "-1", "--format=%B", outcome.head_commit.as_ref().unwrap()]);
    let trailers = [("Run", end.id.as_str()), ("Section", GOALS), ("Revision", &end.revision), ("Model", "fake-model-1")];
    for (name, value) in trailers {
        assert!(message.contains(&format!("Sakuban-{name}: {value}")), "{message}");
    }
    assert_eq!(bench.status(), "");

    let code = runs.diff(&end.id, None, DiffScope::Code, None).unwrap();
    assert_eq!(paths_of(&code.files), ["notes.txt", "src/feature.txt"]);
    assert!(!code.diff.contains("spec/01-intro.md"));
    let spec = runs.diff(&end.id, None, DiffScope::Spec, None).unwrap();
    assert_eq!(paths_of(&spec.files), ["spec/01-intro.md"]);
    assert!(spec.diff.contains("+A proposed clarification."));
    let one = |scope| runs.diff(&end.id, Some("src/feature.txt"), scope, None).unwrap();
    assert_eq!(paths_of(&one(DiffScope::All).files), ["src/feature.txt"]);
    assert!(one(DiffScope::Spec).files.is_empty());
}

#[test]
fn finished_results_are_compared_in_the_direction_and_scope_asked_for() {
    let bench = Bench::new();
    let runs = bench.engine();
    let from = runs.whole("ok");
    let to = runs.one("hold");
    let diff = |id: &str, path: Option<&str>, scope, against: &str| runs.diff(id, path, scope, Some(against));
    assert!(refusal(diff(&from.id, None, DiffScope::All, &to.id)).contains("in progress"));
    assert!(refusal(diff(&to.id, None, DiffScope::All, &from.id)).contains("in progress"));
    bench.allow("go");
    runs.done(&to.id);
    assert!(matches!(diff(&to.id, None, DiffScope::All, &new_run_id()), Err(ApiError::NotFound(_))));
    let code = diff(&to.id, None, DiffScope::Code, &from.id).unwrap();
    assert_eq!(paths_of(&code.files), ["src/feature.txt"]);
    assert!(code.diff.contains(&format!("-feature for {}", from.id)) && code.diff.contains(&format!("+feature for {}", to.id)));
    for (path, scope, against) in
        [("notes.txt", DiffScope::All, &from.id), ("spec/01-intro.md", DiffScope::Code, &from.id), ("src/feature.txt", DiffScope::All, &to.id)]
    {
        assert_eq!(diff(&to.id, Some(path), scope, against).unwrap(), Default::default());
    }
}

#[test]
fn a_running_run_shows_what_its_worktree_holds_so_far() {
    let bench = Bench::new();
    let runs = bench.engine();
    let run = runs.one("sleep");
    bench.wait_told(&run.id, "ready");
    let worktree = Path::new(run.worktree_path.as_ref().unwrap());
    fs::write(worktree.join("src/app.txt"), "changed\n").unwrap();
    let diff = runs.diff(&run.id, None, DiffScope::All, None).unwrap();
    assert_eq!(paths_of(&diff.files), ["src/app.txt"]);
    runs.cancel(&run.id).unwrap();
}

#[test]
fn an_agent_that_fails_or_is_killed_is_told_apart_and_keeps_its_work() {
    let bench = Bench::new();
    let runs = bench.engine();
    let failed = runs.whole("fail");
    assert_eq!((failed.status, failed.end_reason, failed.exit_code), (RunStatus::Failed, Some(RunEndReason::AgentError), Some(1)));
    assert_eq!(failed.error.as_deref(), Some("error_during_execution"));

    let killed = runs.whole("die");
    assert_eq!((killed.status, killed.end_reason, killed.resets_at), (RunStatus::Failed, Some(RunEndReason::AgentError), None));
    assert!(killed.error.unwrap().contains("signal SIGKILL"));
    assert!(killed.agent_exited_at.is_some());
    assert_eq!(paths_of(&killed.outcome.unwrap().files), ["partial.txt"]);
    assert!(runs.log(&killed.id).iter().any(|event| event.kind == RunEventKind::Text && event.text == "Working on it."));
}

#[test]
fn when_the_agent_exited_is_kept_apart_from_when_the_run_was_recorded() {
    let bench = Bench::new();
    let runs = bench.engine();
    let end = runs.whole("ok");
    let exit = read_json(&runs.run_file(&end.id, "exit.json")).unwrap();
    assert_eq!(end.agent_exited_at.as_deref(), exit["at"].as_str());
    assert!(ms(end.started_at.as_ref()) <= ms(end.agent_exited_at.as_ref()));
    assert!(ms(end.agent_exited_at.as_ref()) <= ms(end.finished_at.as_ref()));
}

#[test]
fn a_repository_without_commits_and_one_in_the_middle_of_a_merge_say_why_runs_cannot_start() {
    let bench = Bench::uncommitted(json!({}), json!({}));
    let runs = bench.engine();
    let start = || refusal(runs.start(GOALS, RunScope::Slice, &fakes(&["ok"]), None));
    assert!(start().contains("no commits yet"));
    commit_all(&bench.root, "Initial");
    fs::write(bench.root.join(".git/MERGE_HEAD"), format!("{}\n", bench.git(&["rev-parse", "HEAD"]))).unwrap();
    assert!(start().contains("merge is in progress"), "{}", start());
    fs::remove_file(bench.root.join(".git/MERGE_HEAD")).unwrap();
    let run = wait("the merge to be forgotten", || runs.start(GOALS, RunScope::Slice, &fakes(&["ok"]), None).ok()).remove(0);
    assert_eq!(runs.done(&run.id).status, RunStatus::Succeeded);
}

#[test]
fn a_credential_on_the_command_line_reaches_the_agent_and_not_the_record() {
    let script = "echo \"$@\" > ../given; exec \"$0\" agent ok";
    let extra = ["--api-key", "SECRET-ONE", "--token=SECRET-TWO", "--quiet"];
    let mine = json!({ "command": ["/bin/sh", "-c", script, STAND_IN], "parser": "claude-stream-json", "extraArgs": extra });
    let bench = Bench::with(json!({ "agents": { "mine": mine } }), json!({}));
    let runs = bench.engine();
    let end = runs.done(&runs.many(&[target("mine", None)]).remove(0).id);
    assert_eq!(end.status, RunStatus::Succeeded);
    assert_eq!(end.command, ["/bin/sh", "-c", script, STAND_IN, "--api-key", "<hidden>", "--token=<hidden>", "--quiet"]);
    assert_eq!(fs::read_to_string(runs.ctx.worktree_dir.join("given")).unwrap().trim(), extra.join(" "));
    runs.close();
    for entry in fs::read_dir(bench.root.join(".sakuban/runs")).unwrap() {
        let file = entry.unwrap().path();
        assert!(!fs::read_to_string(&file).unwrap_or_default().contains("SECRET"), "{}", file.display());
    }

    let mut record = read_json(&bench.record(&end.id)).unwrap();
    record["command"] = json!(["mine", "--api-key", "SECRET-OLD"]);
    fs::write(bench.record(&end.id), record.to_string()).unwrap();
    assert_eq!(bench.engine().now(&end.id).command, ["mine", "--api-key", "<hidden>"]);
}
