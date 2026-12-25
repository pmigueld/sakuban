use std::fs;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use sakuban_core::{ApiError, RunEndReason, RunStatus};
use sakuban_engine::runs::engine::RunOptions;
use sakuban_engine::runs::processes::{alive, exists, group_alive};
use serde_json::json;

use super::bench::{Bench, GRACE, fakes, paths_of, shell, target, wait, wait_until};

#[test]
fn a_running_agent_is_stopped_and_what_it_wrote_is_kept() {
    let bench = Bench::new();
    let runs = bench.engine();
    let run = runs.one("sleep");
    bench.wait_told(&run.id, "ready");
    let (pid, agent) = (runs.pid(&run.id), bench.wait_pid(&run.id, "pid"));
    let after = runs.cancel(&run.id).unwrap();
    assert_eq!((after.status, after.end_reason), (RunStatus::Cancelled, Some(RunEndReason::Cancelled)));
    assert!(!alive(pid, None) && !exists(agent));
    assert_eq!(paths_of(&after.outcome.unwrap().files), ["partial.txt"]);
    assert_eq!(runs.proc(&run.id), None);
}

#[test]
fn an_agent_that_ignores_being_asked_is_killed_after_the_grace_period() {
    let bench = Bench::new();
    let runs = bench.engine();
    let run = runs.one("stubborn");
    bench.wait_told(&run.id, "ready");
    let agent = bench.wait_pid(&run.id, "pid");
    let asked = Instant::now();
    let after = runs.cancel(&run.id).unwrap();
    assert_eq!(after.status, RunStatus::Cancelled);
    assert!(asked.elapsed() >= GRACE, "{:?}", asked.elapsed());
    wait_until("the agent to be gone", || !exists(agent));
}

#[test]
fn a_waiting_run_is_cancelled_without_ever_starting() {
    let bench = Bench::parallel(1);
    let runs = bench.engine();
    let started = runs.many(&fakes(&["sleep", "ok"]));
    let cancelled = runs.cancel(&started[1].id).unwrap();
    assert_eq!((cancelled.status, cancelled.started_at), (RunStatus::Cancelled, None));
    runs.cancel(&started[0].id).unwrap();
    assert_eq!(bench.told(&started[1].id, "stdin"), None);
    assert!(runs.says(&started[1].id, "Cancelled before it started"));
}

#[test]
fn a_run_past_its_time_limit_is_stopped_as_a_timeout() {
    let bench = Bench::with(json!({ "runTimeoutMinutes": 0.01 }), json!({}));
    let runs = bench.engine();
    let end = runs.whole("sleep");
    assert_eq!((end.status, end.end_reason), (RunStatus::Failed, Some(RunEndReason::Timeout)));
    assert!(runs.says(&end.id, "Stopping: the run exceeded 0.01 minutes"));
}

#[test]
fn a_run_cancelled_and_deleted_while_its_worktree_is_made_leaves_nothing_behind() {
    let bench = Bench::new();
    let runs = bench.engine();
    let (id, answered) = thread::scope(|scope| {
        let starting = scope.spawn(|| runs.many(&fakes(&["ok"])));
        let id = wait("the run to be recorded", || runs.list().unwrap().first().map(|run| run.id.clone()));
        let cancelled = runs.cancel(&id).unwrap();
        assert_eq!((cancelled.status, cancelled.end_reason), (RunStatus::Cancelled, Some(RunEndReason::Cancelled)));
        runs.delete_run(&id).unwrap();
        (id, starting.join().unwrap())
    });
    assert_eq!(answered.iter().map(|run| &run.id).collect::<Vec<_>>(), [&id]);
    assert_eq!(bench.told(&id, "stdin"), None);
    assert!(!Path::new(answered[0].worktree_path.as_ref().unwrap()).exists());
    assert_eq!(bench.git(&["branch", "--list", "sakuban/*"]), "");
    assert_eq!(bench.git(&["worktree", "list"]).lines().count(), 1);
    assert!(runs.list().unwrap().is_empty());
    runs.close();
    let left = fs::read_dir(bench.root.join(".sakuban/runs")).unwrap().flatten().filter(|entry| entry.file_name().to_string_lossy().starts_with(&id));
    assert_eq!(left.map(|entry| entry.path()).collect::<Vec<_>>(), Vec::<std::path::PathBuf>::new());
}

#[test]
fn a_run_cancelled_while_its_agent_is_being_started_is_stopped_as_soon_as_there_is_a_process() {
    let bench = Bench::new();
    let runs = bench.engine();
    for _ in 0..5 {
        let run = runs.one("sleep");
        let after = runs.cancel(&run.id).unwrap();
        assert_eq!((after.status, after.end_reason), (RunStatus::Cancelled, Some(RunEndReason::Cancelled)));
        assert_eq!(runs.proc(&run.id), None);
        if let Some(pid) = bench.told(&run.id, "pid").and_then(|pid| pid.parse().ok()) {
            wait_until("the agent to be gone", || !exists(pid));
        }
    }
}

#[test]
fn a_second_cancel_is_answered_with_the_same_ending() {
    let bench = Bench::new();
    let runs = bench.engine();
    let run = runs.one("sleep");
    bench.wait_told(&run.id, "ready");
    let answers = thread::scope(|scope| {
        let asked = [(); 4].map(|()| scope.spawn(|| runs.cancel(&run.id).unwrap().status));
        asked.map(|asked| asked.join().unwrap())
    });
    assert_eq!(answers, [RunStatus::Cancelled; 4]);
    assert_eq!(runs.log(&run.id).iter().filter(|event| event.text == "Cancelling").count(), 1);
    assert_eq!(runs.cancel(&run.id).unwrap().status, RunStatus::Cancelled);
    assert!(matches!(runs.cancel("20260101-000000000-aaaaaa"), Err(ApiError::NotFound(_))));
}

#[test]
fn others_are_followed_while_one_is_finalised_and_its_place_is_free_only_afterwards() {
    let bench = Bench::parallel(2);
    let runs = bench.engine();
    let started = runs.many(&fakes(&["ok", "hold", "ok"]));
    let third = runs.done(&started[2].id);
    assert_eq!(runs.now(&started[1].id).status, RunStatus::Running);
    bench.allow("go");
    let ends = started.iter().map(|run| runs.done(&run.id)).collect::<Vec<_>>();
    assert!(ends.iter().all(|run| run.status == RunStatus::Succeeded && !run.outcome.as_ref().unwrap().files.is_empty()));
    assert!(super::bench::ms(third.started_at.as_ref()) >= super::bench::ms(ends[0].finished_at.as_ref()));
}

#[test]
fn what_an_agent_leaves_running_is_killed_after_the_grace_period() {
    let script = "sh -c 'trap \"\" TERM; echo $$ > helper.pid; while [ -f helper.pid ]; do sleep 0.05; done' & while [ ! -s helper.pid ]; do sleep 0.01; done; echo left it running";
    let agent = json!({ "label": "Lingering", "command": shell(script), "prompt": "stdin", "parser": "text" });
    let bench = Bench::with(json!({ "agents": { "lingering": agent } }), json!({}));
    let runs = bench.engine_with(RunOptions { grace: Duration::from_millis(200), ..Bench::options() });
    let run = runs.many(&[target("lingering", None)]).remove(0);
    let pid = wait("the helper", || fs::read_to_string(Path::new(run.worktree_path.as_ref()?).join("helper.pid")).ok()?.trim().parse::<u32>().ok());
    let end = runs.done(&run.id);
    assert_eq!(end.status, RunStatus::Succeeded);
    wait_until("the helper to be killed", || !exists(pid));
}

#[test]
fn closing_right_after_a_run_ended_still_stops_what_it_left_running() {
    let bench = Bench::new();
    let runs = bench.engine();
    let end = runs.whole("leave-a-child");
    let child = bench.wait_pid(&end.id, "child");
    runs.close();
    wait_until("the child to be gone", || !exists(child));
}

#[test]
fn a_run_ends_when_its_wrapper_recorded_the_exit_even_if_the_wrapper_lingers() {
    for (code, status) in [(0, RunStatus::Succeeded), (3, RunStatus::Failed)] {
        for after in ["exit \"$code\"", "exec sleep 30"] {
            let agent = json!({ "label": "Agent", "command": shell(&format!("echo said-{code}; exit {code}")), "prompt": "stdin", "parser": "text" });
            let bench = Bench::with(json!({ "agents": { "agent": agent } }), json!({}));
            let script = format!(
                "exit_file=\"$1\"; shift; \"$@\"; code=$?; printf '{{\"code\":%d,\"signal\":null}}' \"$code\" > \"$exit_file.tmp\"; mv \"$exit_file.tmp\" \"$exit_file\"; {after}"
            );
            let wrapper = ["/bin/sh", "-c", &script, "sakuban-wrapper"].map(str::to_owned).to_vec();
            let runs = bench.engine_with(RunOptions { wrapper, ..Bench::options() });
            let run = runs.many(&[target("agent", None)]).remove(0);
            let pid = wait("the wrapper", || runs.proc(&run.id)?["pid"].as_u64().or(Some(0))).try_into().unwrap_or(0_u32);
            let end = runs.done(&run.id);
            assert_eq!((end.status, end.exit_code), (status, Some(code)));
            assert!(runs.says(&run.id, &format!("said-{code}")));
            wait_until("the wrapper to be gone", || pid == 0 || !group_alive(pid));
        }
    }
}
