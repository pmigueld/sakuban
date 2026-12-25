use std::fs;
use std::path::Path;
use std::thread;
use std::time::{Duration, Instant};

use sakuban_core::{Run, RunEndReason, RunStatus, RunsBlocker};
use sakuban_engine::runs::processes::{Ask, alive, ask_group, exists};
use sakuban_engine::watch::Asking;
use serde_json::{Value, json};

use super::bench::{Bench, Host, Runs, fakes, ms, paths_of, read_json, refusal, wait, wait_until};

fn available(runs: &Runs, asking: Asking) -> bool {
    let repo = sakuban_engine::git::repo_info(&runs.ctx.root).unwrap();
    runs.availability(repo.as_ref(), asking).unwrap().available
}

fn sleeping(bench: &Bench, runs: &Runs) -> (Run, u32) {
    let run = runs.one("sleep");
    bench.wait_told(&run.id, "ready");
    (runs.now(&run.id), runs.pid(&run.id))
}

#[test]
fn a_run_whose_process_died_meanwhile_is_finalised_when_the_program_comes_back() {
    let bench = Bench::new();
    let first = bench.engine();
    let (run, pid) = sleeping(&bench, &first);
    first.close();
    assert!(alive(pid, None));
    ask_group(pid, Ask::Kill);
    wait_until("the agent to die", || !exists(pid));

    let second = bench.engine();
    let end = second.now(&run.id);
    assert_eq!((end.status, end.end_reason), (RunStatus::Failed, Some(RunEndReason::Interrupted)));
    assert_eq!(paths_of(&end.outcome.as_ref().unwrap().files), ["partial.txt"]);
    assert!(ms(end.agent_exited_at.as_ref()) <= ms(end.finished_at.as_ref()));
    assert_eq!(second.proc(&run.id), None);
}

#[test]
fn a_run_that_ended_meanwhile_is_measured_to_when_it_ended() {
    let bench = Bench::new();
    let first = bench.engine();
    let (run, pid) = sleeping(&bench, &first);
    first.close();
    ask_group(pid, Ask::Stop);
    let exit = wait("the wrapper to record the exit", || read_json(&first.run_file(&run.id, "exit.json")));
    let since = Instant::now();
    wait_until("some time to pass", || since.elapsed() > Duration::from_millis(400));
    let end = bench.engine().done(&run.id);
    assert_eq!(end.agent_exited_at.as_deref(), exit["at"].as_str());
    assert!(ms(end.finished_at.as_ref()) - ms(end.agent_exited_at.as_ref()) >= 400);
}

#[test]
fn a_run_whose_process_outlived_the_program_is_followed_again_without_losing_or_repeating_a_line() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = first.one("talk");
    bench.allow("say-0");
    wait_until("the first line", || first.says(&run.id, "line 0"));
    first.close();
    bench.allow("say-1");
    bench.wait_told(&run.id, "said-1");

    let second = bench.engine();
    assert_eq!(second.now(&run.id).status, RunStatus::Running);
    wait_until("what was said meanwhile", || second.says(&run.id, "line 1"));
    bench.allow("stop-talking");
    bench.allow("say-2");
    let end = second.done(&run.id);
    assert_eq!((end.status, end.end_reason, end.exit_code), (RunStatus::Succeeded, Some(RunEndReason::Completed), Some(0)));
    assert!(end.usage.complete);
    assert!(second.says(&run.id, "following this run again"));
    for line in ["line 0", "line 1"] {
        assert_eq!(second.log(&run.id).iter().filter(|event| event.text == line).count(), 1, "{line}");
    }
    let seqs = second.log(&run.id).iter().map(|event| event.seq).collect::<Vec<_>>();
    assert_eq!(seqs, (1..=seqs.len() as u64).collect::<Vec<_>>());
}

#[test]
fn an_agent_goes_on_after_the_program_was_killed_and_its_ending_is_not_lost() {
    let bench = Bench::new();
    let mut host = Host::start(&bench, 2, "hold");
    assert!(host.owns);
    let ids = host.runs.clone();
    let pids = ids.iter().map(|id| bench.wait_told(id, "ready")).zip(&ids).map(|(_, id)| bench.wait_pid(id, "pid")).collect::<Vec<_>>();
    host.kill();
    assert!(pids.iter().all(|pid| exists(*pid)));
    bench.write("../home/log/go", "");
    wait_until("both agents to finish on their own", || pids.iter().all(|pid| !exists(*pid)));
    let runs = bench.engine();
    for id in &ids {
        let end = runs.done(id);
        assert_eq!((end.status, end.exit_code, end.error.as_deref()), (RunStatus::Succeeded, Some(0), None));
        assert_eq!(paths_of(&end.outcome.unwrap().files), ["notes.txt", "src/feature.txt"]);
    }
}

#[test]
fn a_second_program_leaves_the_runs_of_the_first_alone_and_takes_over_once_it_is_gone() {
    let bench = Bench::new();
    let first = bench.engine();
    let (run, _) = sleeping(&bench, &first);
    let second = bench.engine();
    assert!(!second.is_owner());
    let availability = second.availability(None, Asking::Actively).unwrap();
    assert_eq!((availability.available, availability.blocker), (false, Some(RunsBlocker::OtherServer)));
    let reason = availability.reason.unwrap();
    assert!(reason.contains(&format!("Another Sakuban server (process {})", std::process::id())), "{reason}");
    assert_eq!(second.now(&run.id).status, RunStatus::Running);
    assert!(refusal(second.cancel(&run.id)).contains("Another Sakuban server"));
    assert!(refusal(second.set_verdict(&run.id, None)).contains("Another Sakuban server"));

    first.cancel(&run.id).unwrap();
    assert_eq!(second.now(&run.id).status, RunStatus::Cancelled);
    first.close();
    assert!(!available(&second, Asking::Passively));
    assert!(!second.is_owner());
    assert!(available(&second, Asking::Actively));
    assert!(second.is_owner());
    assert!(available(&second, Asking::Passively));
}

#[test]
fn a_request_that_arrives_during_the_takeover_waits_until_the_runs_are_picked_up() {
    let bench = Bench::parallel(2);
    let first = bench.engine();
    let started = first.many(&fakes(&["sleep", "sleep"]));
    for run in &started {
        bench.wait_told(&run.id, "ready");
    }
    let (dead, living) = (&started[0].id, &started[1].id);
    let second = bench.engine();
    assert!(!second.is_owner());
    let pid = first.pid(dead);
    first.close();
    ask_group(pid, Ask::Kill);
    wait_until("the first agent to die", || !exists(pid));
    let (owns, cancelled) = thread::scope(|scope| {
        let asked = scope.spawn(|| available(&second, Asking::Actively));
        let cancelled = second.cancel(living).unwrap();
        (asked.join().unwrap(), cancelled)
    });
    assert!(owns);
    assert_eq!(cancelled.status, RunStatus::Cancelled);
    assert_eq!(second.now(dead).end_reason, Some(RunEndReason::Interrupted));
}

#[test]
fn a_run_that_was_still_waiting_is_not_started_by_the_next_program() {
    let bench = Bench::parallel(1);
    let first = bench.engine();
    let started = first.many(&fakes(&["hold", "ok"]));
    bench.wait_told(&started[0].id, "ready");
    assert_eq!(first.now(&started[1].id).status, RunStatus::Queued);
    first.close();
    let second = bench.engine();
    let waiting = second.now(&started[1].id);
    assert_eq!((waiting.status, waiting.end_reason), (RunStatus::Failed, Some(RunEndReason::Interrupted)));
    assert!(waiting.error.unwrap().contains("Start it again"));
    bench.allow("go");
    assert_eq!(second.done(&started[0].id).status, RunStatus::Succeeded);
    assert_eq!(bench.told(&started[1].id, "stdin"), None);
}

fn rewrite(bench: &Bench, id: &str, fields: Value) {
    let file = bench.record(id);
    let mut record = read_json(&file).unwrap();
    for (key, value) in fields.as_object().unwrap() {
        record[key] = value.clone();
    }
    fs::write(file, record.to_string()).unwrap();
}

#[test]
fn a_queued_record_with_a_process_is_picked_up_as_running_since_that_process_started() {
    let bench = Bench::new();
    let first = bench.engine();
    let (run, _) = sleeping(&bench, &first);
    first.close();
    rewrite(&bench, &run.id, json!({ "status": "queued", "startedAt": null }));
    let spawned = first.proc(&run.id).unwrap()["spawnedAt"].clone();
    let second = bench.engine();
    let followed = second.now(&run.id);
    assert_eq!(followed.status, RunStatus::Running);
    assert_eq!(json!(followed.started_at), spawned);
    second.cancel(&run.id).unwrap();
}

#[test]
fn a_process_that_only_shares_the_pid_is_neither_followed_nor_signalled() {
    let bench = Bench::new();
    let first = bench.engine();
    let (run, pid) = sleeping(&bench, &first);
    first.close();
    let mut proc = first.proc(&run.id).unwrap();
    proc["startTime"] = json!("Thu Jan  1 00:00:00 1970");
    fs::write(first.proc_file(&run.id), proc.to_string()).unwrap();
    let second = bench.engine();
    let end = second.now(&run.id);
    assert_eq!((end.status, end.end_reason), (RunStatus::Failed, Some(RunEndReason::Interrupted)));
    second.close();
    assert!(exists(pid));
    ask_group(pid, Ask::Kill);
}

#[test]
fn a_run_whose_time_ran_out_while_nobody_watched_is_stopped_at_once() {
    let bench = Bench::new();
    let first = bench.engine();
    let (run, pid) = sleeping(&bench, &first);
    first.close();
    rewrite(&bench, &run.id, json!({ "startedAt": "2026-01-01T00:00:00.000Z" }));
    let end = bench.engine().done(&run.id);
    assert_eq!(end.end_reason, Some(RunEndReason::Timeout));
    assert!(!exists(pid));
}

#[test]
fn records_made_elsewhere_are_ignored_and_what_they_point_at_is_not_touched() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = first.whole("ok");
    first.close();
    let elsewhere = bench.home.join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    fs::write(elsewhere.join("draft.txt"), "mine\n").unwrap();
    let mut planted = Vec::new();
    for (at, fields) in [json!({ "status": "running", "worktreePath": elsewhere }), json!({ "status": "queued" }), json!({})].iter().enumerate() {
        let id = format!("20260101-00000000{at}-planted").replace("planted", "aaaaaa");
        let text = fs::read_to_string(bench.record(&run.id)).unwrap().replace(&run.id, &id);
        fs::write(bench.record(&id), text).unwrap();
        rewrite(&bench, &id, fields.clone());
        planted.push(id);
    }
    let second = bench.engine();
    assert_eq!(second.list().unwrap().iter().map(|run| &run.id).collect::<Vec<_>>(), [&run.id]);
    for id in &planted {
        assert!(second.get(id).is_err() && second.delete_run(id).is_err() && second.cancel(id).is_err());
        assert!(bench.record(id).exists());
        assert_eq!(bench.told(id, "stdin"), None);
    }
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 1);
    second.close();

    rewrite(&bench, &run.id, json!({ "worktreePath": bench.root }));
    assert!(bench.engine().list().unwrap().is_empty());
    assert!(bench.root.join("spec/01-intro.md").exists());
}

#[test]
fn a_run_that_cannot_be_picked_up_does_not_keep_the_others_from_being_picked_up() {
    let bench = Bench::parallel(2);
    let first = bench.engine();
    let started = first.many(&fakes(&["sleep", "sleep"]));
    for run in &started {
        bench.wait_told(&run.id, "ready");
    }
    first.close();
    fs::write(first.proc_file(&started[0].id), "{ not json").unwrap();
    let second = bench.engine();
    assert_eq!(second.now(&started[1].id).status, RunStatus::Running);
    assert!(!second.now(&started[0].id).is_active());
    second.cancel(&started[1].id).unwrap();
    if let Some(pid) = bench.told(&started[0].id, "pid").and_then(|pid| pid.parse::<i32>().ok()) {
        unsafe { libc::kill(pid, libc::SIGKILL) };
    }
}

#[test]
fn a_worktree_that_vanished_does_not_keep_a_run_from_being_finalised() {
    let bench = Bench::new();
    let first = bench.engine();
    let (run, pid) = sleeping(&bench, &first);
    first.close();
    ask_group(pid, Ask::Kill);
    wait_until("the agent to die", || !exists(pid));
    fs::remove_dir_all(Path::new(run.worktree_path.as_ref().unwrap())).unwrap();
    let second = bench.engine();
    assert_eq!(second.now(&run.id).end_reason, Some(RunEndReason::Interrupted));
}
