use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::mpsc;
use std::time::{Duration, Instant};

use sakuban_core::{RunEndReason, RunStatus, ScriptResult};
use sakuban_engine::context::ScriptConfig;
use sakuban_engine::runs::processes::{exists, group_alive};
use sakuban_engine::runs::scripts::{Because, ScriptHandle, ScriptOptions, start_script};
use serde_json::{Value, json};

use super::bench::{Bench, fakes, ms, paths_of, refusal, shell, target, wait, wait_until};
use crate::files::support::{Folder, git};

const MEDDLE: &str =
    "echo changed >> src/app.txt; echo x > junk.txt; mkdir -p deps made/deep; echo x > deps/cache; echo x > made/deep/file; rm notes.txt; echo '3 passed'";

struct Started {
    handle: ScriptHandle,
    pid: mpsc::Receiver<u32>,
    done: mpsc::Receiver<ScriptResult>,
}

impl Started {
    fn result(&self) -> ScriptResult {
        self.done.recv_timeout(Duration::from_secs(20)).unwrap()
    }
}

fn run(folder: &Folder, command: &[&str], minutes: f64) -> Started {
    let config = ScriptConfig { command: command.iter().map(|part| (*part).to_owned()).collect(), timeout_minutes: minutes };
    let env = BTreeMap::from([("PATH".to_owned(), "/usr/bin:/bin".to_owned())]);
    let options = ScriptOptions { config, cwd: folder.path().into(), env, log_file: folder.join("log.txt"), grace: Duration::from_millis(300) };
    let ((spawned, pid), (ended, done)) = (mpsc::channel(), mpsc::channel());
    let handle = start_script(options, move |pid| spawned.send(pid).map_err(|error| error.to_string()), move |result| ended.send(result).unwrap());
    Started { handle, pid, done }
}

fn sh(folder: &Folder, script: &str) -> Started {
    run(folder, &["/bin/sh", "-c", script], 5.0)
}

#[test]
fn a_command_runs_to_its_end_and_its_result_and_last_lines_are_kept() {
    let folder = Folder::new();
    let started = sh(&folder, "echo first; echo second >&2; exit 0");
    assert_eq!((started.handle.started.finished_at.as_ref(), started.handle.started.passed), (None, false));
    let end = started.result();
    assert_eq!((end.passed, end.exit_code, end.signal.as_deref(), end.error.as_deref()), (true, Some(0), None, None));
    assert_eq!(end.output_tail, "first\nsecond");
    assert_eq!(end.started_at, started.handle.started.started_at);

    let failed = sh(&folder, "echo third; exit 4").result();
    assert_eq!((failed.passed, failed.exit_code, failed.error.as_deref(), failed.output_tail.as_str()), (false, Some(4), None, "third"));
    let log = fs::read_to_string(folder.join("log.txt")).unwrap();
    assert_eq!(log, "$ /bin/sh -c echo first; echo second >&2; exit 0\nfirst\nsecond\n$ /bin/sh -c echo third; exit 4\nthird\n");

    let long = sh(&folder, "i=0; while [ $i -lt 100 ]; do i=$((i+1)); echo \"line $i\"; done").result();
    assert!(long.output_tail.ends_with("line 99\nline 100") && !long.output_tail.contains("line 1\n"));
    let wide = sh(&folder, "head -c 9000 /dev/zero | tr '\\0' x").result();
    assert_eq!(wide.output_tail, "x".repeat(4000));
}

#[test]
fn a_command_past_its_time_limit_is_stopped() {
    let folder = Folder::new();
    let end = run(&folder, &["/bin/sh", "-c", "exec sleep 60"], 0.005).result();
    assert_eq!((end.passed, end.error.as_deref()), (false, Some("Stopped after 0.005 minutes")));
}

#[test]
fn stopping_a_command_stops_everything_it_started_and_counts_once() {
    for (script, stubborn) in [
        ("sleep 60 & sleep 60 & echo up; wait", false),
        ("trap '' TERM; sh -c \"trap '' TERM; while :; do sleep 0.02; done\" & echo up; while :; do sleep 0.02; done", true),
    ] {
        let folder = Folder::new();
        let started = sh(&folder, script);
        let pid = started.pid.recv_timeout(Duration::from_secs(10)).unwrap();
        wait_until("the command to be up", || fs::read_to_string(folder.join("log.txt")).is_ok_and(|log| log.lines().any(|line| line == "up")));
        let asked = Instant::now();
        started.handle.stop(Because::Cancelled);
        started.handle.stop(Because::Shutdown);
        let end = started.result();
        assert_eq!((end.passed, end.error.as_deref()), (false, Some("Stopped")));
        assert!(!group_alive(pid));
        assert_eq!(asked.elapsed() >= Duration::from_millis(300), stubborn);
        started.handle.stop(Because::Cancelled);
        assert!(started.done.recv_timeout(Duration::from_secs(5)).is_err());
    }
}

#[test]
fn what_a_command_leaves_running_is_waited_for_and_stopped_and_its_verdict_stands() {
    let folder = Folder::new();
    let started = sh(&folder, "sh -c \"trap '' TERM; echo \\$\\$ > child; while :; do sleep 0.02; done\" & while [ ! -s child ]; do sleep 0.01; done; exit 0");
    let end = started.result();
    let child = fs::read_to_string(folder.join("child")).unwrap().trim().parse().unwrap();
    assert!(!exists(child));
    assert_eq!((end.passed, end.exit_code), (true, Some(0)));
}

#[test]
fn a_command_that_cannot_start_says_why_at_once() {
    let folder = Folder::new();
    let end = run(&folder, &["/no/such/program"], 5.0).result();
    assert!(!end.passed && end.finished_at.is_some());
    assert!(end.error.unwrap().starts_with("The command could not be started: "));
}

fn bench(scripts: Value) -> Bench {
    let bench = Bench::scripts(scripts);
    bench.write(".git/info/exclude", "deps/\n");
    bench
}

fn status_of(path: Option<&String>) -> String {
    git(Path::new(path.unwrap()), &["status", "--porcelain", "--untracked-files=all"])
}

#[test]
fn setup_runs_before_the_agent_and_never_again_for_a_continuation() {
    let install = "mkdir -p deps; printf x >> deps/installed; echo installed";
    let bench = bench(json!({ "setup": shell(install) }));
    let runs = bench.engine();
    let end = runs.done(&runs.many(&[target("claude", Some("haiku"))]).remove(0).id);
    let setup = end.setup.unwrap();
    assert_eq!((end.status, setup.passed, setup.exit_code, setup.output_tail.as_str()), (RunStatus::Succeeded, true, Some(0), "installed"));
    assert_eq!(json!(setup.command), shell(install));
    assert!(ms(setup.finished_at.as_ref()) <= ms(end.started_at.as_ref()));
    assert_eq!(fs::read_to_string(runs.run_file(&end.id, "setup.log")).unwrap(), format!("$ /bin/sh -c {install}\ninstalled\n"));
    assert_eq!(paths_of(&end.outcome.unwrap().files), ["work.txt"]);
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    let next = runs.done(&runs.continue_run(&end.id).unwrap().id);
    assert_eq!((next.status, next.setup), (RunStatus::Succeeded, None));
    assert_eq!(fs::read_to_string(Path::new(&end.worktree_path.unwrap()).join("deps/installed")).unwrap(), "x");
}

#[test]
fn a_setup_that_fails_or_is_cancelled_never_starts_the_agent_and_frees_its_place() {
    let bench = Bench::with(
        json!({ "scripts": { "setup": shell("if [ -e ../../../log/hang ]; then exec sleep 60; fi; echo no network; exit 4") } }),
        json!({ "maxParallelRuns": 1 }),
    );
    let runs = bench.engine();
    for run in runs.many(&fakes(&["ok", "ok"])) {
        let end = runs.done(&run.id);
        assert_eq!((end.status, end.end_reason, end.started_at.as_ref()), (RunStatus::Failed, Some(RunEndReason::SetupFailed), None));
        let setup = end.setup.unwrap();
        assert_eq!((setup.passed, setup.exit_code, setup.output_tail.as_str()), (false, Some(4), "no network"));
        assert!(end.error.unwrap().contains("Setup failed"));
        assert_eq!(bench.told(&run.id, "stdin"), None);
    }
    bench.allow("hang");
    let run = runs.one("ok");
    wait_until("setup to start", || runs.now(&run.id).setup.is_some());
    let end = runs.cancel(&run.id).unwrap();
    assert_eq!((end.status, end.setup.unwrap().error.as_deref()), (RunStatus::Cancelled, Some("Stopped")));
    assert_eq!(bench.told(&run.id, "stdin"), None);
    assert_eq!(runs.script(&run.id), None);
}

#[test]
fn a_check_runs_after_success_only_and_what_it_changed_is_undone_whatever_its_verdict() {
    let nested =
        "git init -q nested; echo a > nested/a.txt; git -C nested add -A; git -C nested -c user.name=C -c user.email=c@example.com commit -q -m fixture";
    for (script, code) in [
        (format!("{MEDDLE}; exit 0"), 0),
        (format!("{MEDDLE}; exit 2"), 2),
        (format!("{nested}; git add -A; {MEDDLE}; git commit -q -am more; git checkout -q --detach HEAD~1"), 0),
    ] {
        let bench = bench(json!({ "check": shell(&script) }));
        let runs = bench.engine();
        let end = runs.settled(&runs.one("ok").id);
        assert_eq!((end.status, end.end_reason, end.error.as_deref()), (RunStatus::Succeeded, Some(RunEndReason::Completed), None));
        let check = end.check.as_ref().unwrap();
        assert_eq!((check.passed, check.exit_code, check.error.as_deref()), (code == 0, Some(code), None), "{}", check.output_tail);
        assert!(ms(end.agent_exited_at.as_ref()) <= ms(Some(&check.started_at)));
        assert_eq!(status_of(end.worktree_path.as_ref()), "");
        let worktree = Path::new(end.worktree_path.as_ref().unwrap());
        assert_eq!(fs::read_to_string(worktree.join("src/app.txt")).unwrap(), "app\n");
        assert!(worktree.join("deps/cache").exists() && worktree.join("notes.txt").exists() && !worktree.join("nested").exists());
        assert_eq!(paths_of(&end.outcome.unwrap().files), ["notes.txt", "src/feature.txt"]);
        let failed = runs.whole("fail");
        wait("the run to be let go", || runs.remove_worktree(&failed.id).ok());
        assert_eq!(runs.now(&failed.id).check, None);
    }
}

#[test]
fn a_worktree_is_kept_while_its_check_runs_and_stopping_the_check_leaves_the_ending_alone() {
    let bench = bench(json!({ "check": shell("exec sleep 60") }));
    let runs = bench.engine();
    let run = runs.done(&runs.many(&[target("claude", Some("haiku"))]).remove(0).id);
    wait_until("the check to start", || runs.now(&run.id).check.is_some());
    assert!(refusal(runs.delete_run(&run.id)).contains("check is still running"));
    assert!(refusal(runs.remove_worktree(&run.id)).contains("check is still running"));
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    assert!(refusal(runs.continue_run(&run.id)).contains("check is still running"));
    let end = runs.cancel(&run.id).unwrap();
    assert_eq!((end.status, end.end_reason), (RunStatus::Succeeded, Some(RunEndReason::Completed)));
    assert_eq!(end.check.unwrap().error.as_deref(), Some("Stopped"));
    wait("the run to be let go", || runs.delete_run(&run.id).ok());
}

#[test]
fn a_credential_given_to_a_command_of_the_workspace_is_used_and_not_recorded() {
    let command =
        |name: &str| json!(["/bin/sh", "-c", format!("echo \"$@\" > ../../../log/{name}.given"), "sh", "--api-key", "SECRET-ONE", "--token=SECRET-TWO"]);
    let bench = bench(json!({ "setup": command("setup"), "check": command("check") }));
    let runs = bench.engine();
    let end = runs.settled(&runs.one("ok").id);
    for (name, result) in [("setup", end.setup.unwrap()), ("check", end.check.unwrap())] {
        assert!(result.passed);
        assert_eq!(result.command[4..], ["--api-key", "<hidden>", "--token=<hidden>"]);
        assert_eq!(fs::read_to_string(bench.log.join(format!("{name}.given"))).unwrap().trim(), "--api-key SECRET-ONE --token=SECRET-TWO");
    }
    runs.close();
    for entry in fs::read_dir(bench.root.join(".sakuban/runs")).unwrap() {
        let file = entry.unwrap().path();
        assert!(!fs::read_to_string(&file).unwrap().contains("SECRET"), "{}", file.display());
    }
    let mut record = super::bench::read_json(&bench.record(&end.id)).unwrap();
    record["check"]["command"] = json!(["check", "--api-key", "SECRET-OLD"]);
    fs::write(bench.record(&end.id), record.to_string()).unwrap();
    assert_eq!(bench.engine().now(&end.id).check.unwrap().command, ["check", "--api-key", "<hidden>"]);
}
