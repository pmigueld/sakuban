use std::fs;
use std::path::Path;
use std::thread;
use std::time::Duration;

use sakuban_core::{RunEndReason, RunStatus};
use sakuban_engine::git::{repository_paths, with_repo_lock};
use sakuban_engine::runs::lock::{Claim, claim, release};
use sakuban_engine::runs::processes::{exists, group_alive, start_time};
use sakuban_engine::watch::Asking;
use serde_json::json;

use super::bench::{Bench, Host, Runs, read_json, shell, wait, wait_until};
use crate::files::support::git;

const STUBBORN: &str = "trap '' TERM; while :; do echo x >> late.txt; sleep 0.02; done";

fn lock_file(bench: &Bench) -> std::path::PathBuf {
    bench.root.join(".sakuban/server.lock")
}

fn checking(bench: &Bench, id: &str, runs: &Runs) -> u32 {
    let run = runs.now(id);
    let late = Path::new(run.worktree_path.as_ref().unwrap()).join("late.txt");
    wait_until("the check to write", || late.exists());
    let _ = bench;
    u32::try_from(wait("the check’s process", || runs.script(id))["pid"].as_u64().unwrap()).unwrap()
}

#[test]
fn another_program_takes_over_the_runs_of_one_that_was_killed_and_loses_nothing() {
    let bench = Bench::new();
    let mut host = Host::start(&bench, 2, "hold");
    assert!(host.owns);
    let runs = bench.engine();
    assert!(!runs.is_owner() && !runs.available(Asking::Actively));
    let ids = host.runs.clone();
    for id in &ids {
        bench.wait_told(id, "ready");
    }
    assert!(ids.iter().all(|id| runs.now(id).is_active()));
    host.kill();
    assert!(runs.available(Asking::Actively));
    assert_eq!(read_json(&lock_file(&bench)).unwrap()["pid"], std::process::id());
    assert!(ids.iter().all(|id| runs.now(id).status == RunStatus::Running));
    let other = Host::start(&bench, 0, "ok");
    assert!(!other.owns);
    bench.allow("go");
    for id in &ids {
        assert_eq!(runs.done(id).status, RunStatus::Succeeded);
    }
}

#[test]
fn of_many_programs_that_find_a_dead_owner_exactly_one_takes_over() {
    let bench = Bench::new();
    for _ in 0..4 {
        Host::start(&bench, 0, "ok").kill();
        let hosts = thread::scope(|scope| {
            let started = [(); 5].map(|()| scope.spawn(|| Host::start(&bench, 0, "ok")));
            started.map(|host| host.join().unwrap())
        });
        assert_eq!(hosts.iter().filter(|host| host.owns).count(), 1);
    }
}

#[test]
fn a_program_killed_at_any_moment_of_a_start_leaves_no_agent_that_nobody_follows() {
    for round in 0..12 {
        let bench = Bench::new();
        let mut host = Host::start(&bench, 2, "ok");
        thread::sleep(Duration::from_millis(round * 3));
        host.kill();
        let runs = bench.engine();
        for id in &host.runs {
            let end = runs.done(id);
            let received = bench.told(id, "stdin").is_some();
            match end.status {
                RunStatus::Succeeded => assert!(received),
                _ => assert!(!received && end.end_reason != Some(RunEndReason::Completed), "{:?} {:?}", end.end_reason, end.error),
            }
        }
        for id in &host.runs {
            assert_eq!(bench.told(id, "stdin").is_some(), runs.now(id).status == RunStatus::Succeeded);
        }
    }
}

#[test]
fn a_lock_written_by_the_old_program_holds_until_its_process_is_gone() {
    let bench = Bench::new();
    fs::create_dir_all(bench.root.join(".sakuban")).unwrap();
    let mut owner = std::process::Command::new("sleep").arg("60").spawn().unwrap();
    let write = |started: Option<String>| {
        let lock =
            json!({ "pid": owner.id(), "startTime": started, "instance": "1f0c7e5a-0000-4000-8000-000000000000", "startedAt": "2026-12-25T15:17:17.471Z" });
        fs::write(lock_file(&bench), lock.to_string()).unwrap();
    };
    for started in [start_time(owner.id(), true), start_time(owner.id(), false), None] {
        write(started);
        assert!(matches!(claim(&lock_file(&bench), "me").unwrap(), Claim::HeldBy(holder) if holder.pid == owner.id()));
        assert!(!bench.engine().is_owner());
    }
    write(Some("Thu Jan  1 00:00:00 1970".into()));
    assert_eq!(claim(&lock_file(&bench), "me").unwrap(), Claim::Taken);
    release(&lock_file(&bench), "someone else");
    assert!(lock_file(&bench).exists());
    release(&lock_file(&bench), "me");
    assert!(!lock_file(&bench).exists());
    write(start_time(owner.id(), true));
    owner.kill().unwrap();
    owner.wait().unwrap();
    assert!(bench.engine().is_owner());
}

#[test]
fn the_workspace_is_let_go_only_once_a_running_check_is_gone() {
    let bench = Bench::scripts(json!({ "check": shell(STUBBORN) }));
    let first = bench.engine();
    let run = first.whole("ok");
    let pid = checking(&bench, &run.id, &first);
    let second = bench.engine();
    thread::scope(|scope| {
        let closing = scope.spawn(|| first.close());
        while group_alive(pid) {
            let held = lock_file(&bench).exists() && !second.available(Asking::Actively);
            assert!(held || !group_alive(pid));
        }
        closing.join().unwrap();
    });
    assert!(second.available(Asking::Actively));
    let end = second.now(&run.id);
    let check = end.check.unwrap();
    assert_eq!((end.status, check.passed, check.error.as_deref()), (RunStatus::Succeeded, false, Some("Sakuban stopped while it was running")));
    assert_eq!(git(Path::new(end.worktree_path.as_ref().unwrap()), &["status", "--porcelain"]), "");
    assert_eq!(second.script(&run.id), None);
}

#[test]
fn the_workspace_is_let_go_only_once_what_a_check_changed_is_undone() {
    let bench = Bench::scripts(json!({ "check": shell("echo x > junk.txt; touch ../../../log/checked; while [ ! -e ../../../log/go ]; do sleep 0.01; done") }));
    let first = bench.engine();
    let run = first.whole("ok");
    wait_until("the check to run", || bench.log.join("checked").exists());
    let second = bench.engine();
    let repo = repository_paths(&bench.root).unwrap().unwrap();
    thread::scope(|scope| {
        let closing = with_repo_lock(&repo.common_dir, || {
            bench.allow("go");
            wait_until("the check to end", || first.script(&run.id).is_none());
            let closing = scope.spawn(|| first.close());
            for _ in 0..20 {
                assert!(!second.available(Asking::Actively) && lock_file(&bench).exists() && !closing.is_finished());
            }
            closing
        });
        closing.join().unwrap();
    });
    assert!(second.available(Asking::Actively));
    let end = second.now(&run.id);
    assert!(end.check.unwrap().passed);
    assert_eq!(git(Path::new(end.worktree_path.as_ref().unwrap()), &["status", "--porcelain"]), "");
}

#[test]
fn what_a_killed_program_left_of_its_check_is_stopped_before_the_worktree_is_tidied() {
    let orphaned = format!("sh -c \"{STUBBORN}\" & while [ ! -s late.txt ]; do sleep 0.01; done; exit 0");
    for script in [STUBBORN, &orphaned] {
        let bench = Bench::scripts(json!({ "check": shell(script) }));
        let mut host = Host::start(&bench, 1, "ok");
        let standby = bench.engine();
        let id = host.runs[0].clone();
        wait_until("the check to begin", || standby.now(&id).check.is_some());
        let pid = checking(&bench, &id, &standby);
        if script != STUBBORN {
            wait_until("the leader to exit", || !exists(pid));
        }
        host.kill();
        assert!(group_alive(pid));
        assert!(standby.available(Asking::Actively));
        assert!(!group_alive(pid));
        let end = standby.now(&id);
        assert_eq!(end.check.unwrap().error.as_deref(), Some("Sakuban stopped while it was running"));
        assert_eq!(git(Path::new(end.worktree_path.as_ref().unwrap()), &["status", "--porcelain"]), "");
    }
}
