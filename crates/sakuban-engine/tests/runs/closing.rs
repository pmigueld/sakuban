use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use sakuban_core::{Run, RunEndReason, RunStatus};
use sakuban_engine::runs::engine::{RunOptions, RunStep};
use sakuban_engine::runs::processes::exists;
use sakuban_engine::watch::Asking;
use serde_json::json;

use super::bench::{Bench, Host, Runs, fakes, read_json, shell, target, wait, wait_until};
use crate::files::support::commit_all;

const SLOWLY: &str = "sh -c 'if [ -e ../../../log/slow ]; then touch ../../../log/making; while [ ! -e ../../../log/go ]; do sleep 0.01; done; fi; cat'";

#[test]
fn a_workspace_is_let_go_only_once_git_has_made_the_worktree_it_was_making() {
    let bench = Bench::new();
    bench.git(&["config", "filter.slow.smudge", SLOWLY]);
    bench.write(".gitattributes", "src/app.txt filter=slow\n");
    commit_all(&bench.root, "Checked out slowly");
    bench.allow("slow");
    let (first, second) = (bench.engine(), bench.engine());
    let id = thread::scope(|scope| {
        let starting = scope.spawn(|| first.start(super::bench::GOALS, sakuban_core::RunScope::Slice, &fakes(&["ok"]), None));
        wait_until("git to be at work", || bench.log.join("making").exists());
        let id = first.list().unwrap()[0].id.clone();
        let closing = scope.spawn(|| first.close());
        let waits = (0..10).map(|_| (second.available(Asking::Actively), closing.is_finished(), second.now(&id).status)).collect::<Vec<_>>();
        bench.allow("go");
        assert!(waits.iter().all(|seen| *seen == (false, false, RunStatus::Queued)), "{waits:?}");
        closing.join().unwrap();
        let _ = starting.join().unwrap();
        id
    });
    assert!(second.available(Asking::Actively));
    let end = second.now(&id);
    assert_eq!((end.status, end.started_at.as_ref()), (RunStatus::Failed, None));
    second.delete_run(&id).unwrap();
    assert!(!Path::new(end.worktree_path.as_ref().unwrap()).exists());
    assert_eq!((bench.git(&["branch", "--list", "sakuban/*"]).as_str(), bench.git(&["worktree", "list"]).lines().count()), ("", 1));
}

#[test]
fn an_agent_that_was_asked_to_stop_is_gone_before_the_workspace_is_let_go_and_the_others_carry_on() {
    let bench = Bench::parallel(2);
    let runs = bench.engine();
    let started = runs.many(&fakes(&["stubborn", "hold"]));
    let agents = started.iter().map(|run| bench.wait_told(&run.id, "ready")).zip(&started).map(|(_, run)| bench.wait_pid(&run.id, "pid")).collect::<Vec<_>>();
    thread::scope(|scope| {
        scope.spawn(|| runs.cancel(&started[0].id));
        wait_until("the cancel to be under way", || runs.says(&started[0].id, "Cancelling"));
        runs.close();
    });
    assert!(!exists(agents[0]) && exists(agents[1]));
    let record = read_json(&bench.record(&started[0].id)).unwrap();
    assert_eq!((&record["status"], &record["endReason"]), (&json!("cancelled"), &json!("cancelled")));
    let fresh = bench.engine();
    assert_eq!(fresh.now(&started[1].id).status, RunStatus::Running);
    bench.allow("go");
    assert_eq!(fresh.done(&started[1].id).status, RunStatus::Succeeded);
}

const LEADS: &str =
    "while [ ! -s helper.pid ]; do sleep 0.01; done; touch ../../../log/led; trap 'exit 0' TERM; while [ ! -e ../../../log/go ]; do sleep 0.02; done";

fn with_a_helper(on_the_first_signal: &str, grace: Duration) -> (Bench, Runs, Run, u32) {
    let helper = format!("sh -c 'trap \"{on_the_first_signal}\" TERM; echo $$ > helper.pid; while [ -f helper.pid ]; do sleep 0.02; done' & {LEADS}");
    let agent = json!({ "label": "Mine", "command": shell(&helper), "prompt": "stdin", "parser": "text" });
    let bench = Bench::with(json!({ "agents": { "mine": agent } }), json!({}));
    let runs = bench.engine_with(RunOptions { grace, ..Bench::options() });
    let run = runs.many(&[target("mine", None)]).remove(0);
    wait_until("the agent to run", || bench.log.join("led").exists());
    let pid = fs::read_to_string(Path::new(run.worktree_path.as_ref().unwrap()).join("helper.pid")).unwrap().trim().parse().unwrap();
    (bench, runs, run, pid)
}

#[test]
fn what_an_agent_left_running_is_gone_before_the_workspace_is_let_go() {
    for cancelled in [false, true] {
        let (bench, runs, run, helper) = with_a_helper("", Duration::from_millis(1200));
        if cancelled {
            drop(runs.cancel(&run.id))
        } else {
            bench.allow("go")
        }
        let status = runs.done(&run.id).status;
        assert_eq!(status, if cancelled { RunStatus::Cancelled } else { RunStatus::Succeeded });
        assert!(exists(helper));
        let lock = bench.root.join(".sakuban/server.lock");
        thread::scope(|scope| {
            let closing = scope.spawn(|| runs.close());
            while exists(helper) {
                let held = lock.exists() && !closing.is_finished();
                assert!(held || !exists(helper), "{cancelled}");
                thread::sleep(Duration::from_millis(5));
            }
            closing.join().unwrap();
        });
        assert!(!lock.exists());
    }
}

#[test]
fn closing_does_not_wait_out_the_grace_period_of_what_is_gone_already() {
    let (bench, runs, run, helper) = with_a_helper("sleep 0.3; exit", Duration::from_secs(60));
    bench.allow("go");
    runs.done(&run.id);
    let since = Instant::now();
    runs.close();
    assert!(!exists(helper) && since.elapsed() < Duration::from_secs(20), "{:?}", since.elapsed());
}

#[test]
fn what_outlived_an_agent_that_ended_meanwhile_is_stopped_before_its_process_is_forgotten() {
    for is_recorded_as_ended in [false, true] {
        let grace = Duration::from_millis(300);
        let (bench, runs, run, helper) = with_a_helper("", grace);
        let leader = runs.pid(&run.id);
        runs.close();
        bench.allow("go");
        wait_until("the agent to end", || !exists(leader));
        assert!(exists(helper) && runs.proc_file(&run.id).exists());
        if is_recorded_as_ended {
            bench.rewrite(&run.id, json!({ "status": "succeeded", "endReason": "completed" }));
        }
        let fresh = bench.engine_with(RunOptions { grace, ..Bench::options() });
        assert_eq!(fresh.done(&run.id).status, RunStatus::Succeeded);
        assert!(!exists(helper), "{is_recorded_as_ended}");
        wait_until("its process to be forgotten", || !fresh.proc_file(&run.id).exists());
    }
}

#[test]
fn an_agent_whose_process_cannot_be_put_on_record_is_not_started() {
    let bench = Bench::parallel(1);
    let runs = bench.engine();
    let started = runs.many(&fakes(&["hold", "ok"]));
    bench.wait_told(&started[0].id, "ready");
    fs::create_dir(runs.proc_file(&started[1].id)).unwrap();
    bench.allow("go");
    let end = runs.done(&started[1].id);
    assert_eq!((end.status, end.end_reason, end.started_at.as_ref()), (RunStatus::Failed, Some(RunEndReason::SpawnFailed), None));
    assert!(end.error.unwrap().contains("proc.json"));
    assert_eq!(bench.told(&end.id, "stdin"), None);
    assert_eq!(runs.whole("ok").status, RunStatus::Succeeded);
}

#[test]
fn a_command_whose_process_cannot_be_put_on_record_is_not_started() {
    let bench = Bench::with(
        json!({ "scripts": { "setup": shell("touch ../../../log/$SAKUBAN_RUN_ID.setup; while [ ! -e ../../../log/go ]; do sleep 0.01; done") } }),
        json!({ "maxParallelRuns": 1 }),
    );
    let runs = bench.engine();
    let started = runs.many(&fakes(&["ok", "ok"]));
    bench.wait_told(&started[0].id, "setup");
    fs::create_dir(runs.script_file(&started[1].id)).unwrap();
    bench.allow("go");
    let end = runs.done(&started[1].id);
    assert_eq!((end.status, end.end_reason), (RunStatus::Failed, Some(RunEndReason::SetupFailed)));
    assert!(end.error.unwrap().contains("script.json"));
    assert_eq!((bench.told(&end.id, "setup"), bench.told(&end.id, "stdin")), (None, None));
}

#[test]
fn a_program_killed_while_a_command_starts_leaves_none_that_is_not_on_record() {
    let forever = "echo $$ > ../../../log/$SAKUBAN_RUN_ID.command; exec sleep 60";
    for round in 0..8 {
        let bench = Bench::scripts(json!({ "setup": shell(forever) }));
        let mut host = Host::start(&bench, 2, "ok");
        thread::sleep(Duration::from_millis(round * 3));
        host.kill();
        let runs = bench.engine();
        for id in &host.runs {
            assert!(!runs.done(id).is_active());
            thread::sleep(Duration::from_millis(30));
            if let Some(pid) = bench.told(id, "command").and_then(|pid| pid.trim().parse().ok()) {
                wait("the command to be gone", || (!exists(pid)).then_some(()));
            }
        }
    }
}

#[test]
fn an_agent_that_ends_just_as_it_is_followed_again_is_finalised_all_the_same() {
    let bench = Bench::parallel(1);
    let first = bench.engine();
    let run = first.one("hold");
    bench.wait_told(&run.id, "ready");
    let (go, exit) = (bench.log.join("go"), first.exit_file(&run.id));
    first.close();
    let step = Arc::new(move |step| {
        if step == RunStep::FollowAgain {
            fs::write(&go, "").unwrap();
            wait_until("the agent to end", || exit.exists());
            thread::sleep(Duration::from_millis(400));
        }
    });
    let second = bench.engine_with(RunOptions { step, ..Bench::options() });
    assert_eq!(second.done(&run.id).status, RunStatus::Succeeded);
    assert_eq!(second.whole("ok").status, RunStatus::Succeeded);
}
