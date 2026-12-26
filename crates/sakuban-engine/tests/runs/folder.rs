use std::fs;
use std::os::unix::fs::symlink;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use sakuban_core::RunStatus;
use sakuban_engine::runs::processes::exists;

use super::bench::{Bench, paths_of, wait_until};
use crate::files::support::queue;

const ELSEWHERE: &str = "20260101-000000000-aaaaaa";

fn in_time<T: Send + 'static>(what: &str, task: impl FnOnce() -> T + Send + 'static) -> T {
    let (done, end) = mpsc::channel();
    thread::spawn(move || done.send(task()));
    end.recv_timeout(Duration::from_secs(20)).unwrap_or_else(|_| panic!("{what} hangs"))
}

#[test]
fn an_exit_written_in_the_workspace_ends_no_agent() {
    for restarted in [false, true] {
        let bench = Bench::new();
        let mut runs = bench.engine();
        let run = runs.one("hold");
        bench.wait_told(&run.id, "ready");
        let agent = bench.wait_pid(&run.id, "pid");
        fs::write(bench.root.join(".sakuban/runs").join(format!("{}.exit.json", run.id)), r#"{"code":0,"signal":null}"#).unwrap();
        if restarted {
            runs.close();
            runs = bench.engine();
        }
        thread::sleep(Duration::from_millis(700));
        assert!(runs.now(&run.id).status == RunStatus::Running && exists(agent));
        fs::write(bench.root.join(".sakuban/runs").join(format!("{}.exit.json", run.id)), r#"{"code":7,"signal":null}"#).unwrap();
        bench.allow("go");
        let end = runs.done(&run.id);
        assert_eq!((end.status, end.exit_code), (RunStatus::Succeeded, Some(0)));
        assert_eq!(paths_of(&end.outcome.unwrap().files), ["notes.txt", "src/feature.txt"]);
    }
}

#[test]
fn a_log_that_became_a_link_is_not_written_through() {
    for hard in [false, true] {
        let bench = Bench::new();
        let first = bench.engine();
        let run = first.one("talk");
        bench.allow("say-0");
        wait_until("the first line", || first.says(&run.id, "line 0"));
        first.close();
        let (log, other) = (first.run_file(&run.id, "events.jsonl"), bench.home.join("other.txt"));
        fs::write(&other, "mine\n").unwrap();
        fs::remove_file(&log).unwrap();
        if hard {
            fs::hard_link(&other, &log).unwrap()
        } else {
            symlink(&other, &log).unwrap()
        }
        let second = bench.engine();
        assert_eq!(second.now(&run.id).status, RunStatus::Running);
        bench.allow("say-1");
        bench.wait_told(&run.id, "said-1");
        bench.allow("stop-talking");
        bench.allow("say-2");
        assert_eq!(second.done(&run.id).status, RunStatus::Succeeded);
        assert_eq!(fs::read_to_string(&other).unwrap(), "mine\n");
    }
}

#[test]
fn nothing_is_written_or_read_through_a_folder_that_became_a_link() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = first.whole("ok");
    first.close();
    let (own, other) = (bench.root.join(".sakuban/runs"), bench.home.join("runs"));
    fs::rename(&own, &other).unwrap();
    symlink(&other, &own).unwrap();
    let before = fs::read_dir(&other).unwrap().count();
    if let Ok(engine) = sakuban_engine::runs::engine::RunEngine::open(bench.context().0, Bench::options()) {
        assert!(engine.list().unwrap().is_empty());
        assert!(engine.start(super::bench::GOALS, sakuban_core::RunScope::Slice, &super::bench::fakes(&["ok"]), None).is_err());
    }
    assert_eq!(fs::read_dir(&other).unwrap().count(), before);
    assert!(other.join(format!("{}.json", run.id)).exists());
}

#[test]
fn files_in_the_workspace_that_never_answer_do_not_hold_up_the_program() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = first.whole("ok");
    first.close();
    let runs = bench.root.join(".sakuban/runs");
    for name in [format!("{ELSEWHERE}.json"), format!("{}.context.txt", run.id), format!("{}.events.jsonl", run.id)] {
        let _ = fs::remove_file(runs.join(&name));
        queue(&runs.join(name));
    }
    queue(&bench.root.join(".sakuban/server.lock"));
    let (ctx, id) = (bench.context().0, run.id.clone());
    let listed = in_time("opening", move || {
        let engine = sakuban_engine::runs::engine::RunEngine::open(ctx, Bench::options()).unwrap();
        assert!(engine.is_owner());
        engine.context(&id).unwrap();
        engine.events(&id).unwrap();
        engine.set_verdict(&id, None).unwrap();
        engine.list().unwrap()
    });
    assert_eq!(listed.iter().map(|run| &run.id).collect::<Vec<_>>(), [&run.id]);

    let own = bench.record(&run.id);
    fs::remove_file(&own).unwrap();
    queue(&own);
    let ctx = bench.context().0;
    let listed = in_time("opening", move || sakuban_engine::runs::engine::RunEngine::open(ctx, Bench::options()).unwrap().list().unwrap());
    assert!(listed.is_empty());
}

#[test]
fn how_an_agent_of_an_earlier_version_ended_is_read_where_that_version_left_it() {
    for earlier in [true, false] {
        let bench = Bench::new();
        let first = bench.engine();
        let run = first.one("hold");
        bench.wait_told(&run.id, "ready");
        first.close();
        bench.allow("go");
        wait_until("the wrapper to record the exit", || first.exit_file(&run.id).exists());
        fs::rename(first.exit_file(&run.id), first.run_file(&run.id, "exit.json")).unwrap();
        if earlier {
            bench.as_an_earlier_version_left(&first, &run.id);
        }
        let end = bench.engine().done(&run.id);
        assert_eq!((end.status == RunStatus::Succeeded, end.exit_code), (earlier, earlier.then_some(0)));
        assert_eq!(paths_of(&end.outcome.unwrap().files), ["notes.txt", "src/feature.txt"]);
    }
}

#[test]
fn a_linked_data_folder_is_refused_in_words_that_say_what_to_do() {
    let bench = Bench::new();
    let elsewhere = bench.home.join("data");
    fs::create_dir_all(&elsewhere).unwrap();
    let data = bench.root.join(".sakuban");
    symlink(&elsewhere, &data).unwrap();
    let open = || sakuban_engine::runs::engine::RunEngine::open(bench.context().0, Bench::options()).map(drop).map_err(|error| error.to_string());
    let why = open().unwrap_err();
    for said in [data.to_str().unwrap(), "is a link to", elsewhere.to_str().unwrap(), "real folder"] {
        assert!(why.contains(said), "{why}");
    }
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
    fs::remove_file(&data).unwrap();
    fs::write(&data, "a file").unwrap();
    assert!(open().unwrap_err().contains("is not a folder"));
    fs::remove_file(&data).unwrap();
    assert_eq!(open(), Ok(()));
    fs::remove_dir_all(data.join("runs")).unwrap();
    symlink(&elsewhere, data.join("runs")).unwrap();
    let why = open().unwrap_err();
    assert!(why.contains("runs") && why.contains("link"), "{why}");
}
