use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use sakuban_core::{ApiError, Run, RunStatus, ServerEvent};
use sakuban_engine::context::Context;
use sakuban_engine::runs::engine::{RunEngine, RunOptions};
use serde_json::json;

use super::bench::{Bench, GOALS, shell, target, wait};
use super::places;

const UNTIL_THE_CLICK: Duration = Duration::from_millis(150);

struct Author {
    engine: RunEngine,
    shown: Receiver<Run>,
}

fn author(bench: &Bench, options: RunOptions, awaited: fn(&Run) -> bool) -> Author {
    let (show, shown) = mpsc::channel();
    let show = Mutex::new(show);
    let sink = move |event| {
        if let ServerEvent::Run(run) = event
            && awaited(&run)
            && show.lock().unwrap().send(*run).is_ok()
        {
            std::thread::sleep(UNTIL_THE_CLICK);
        }
    };
    let ctx = Context::open(&bench.root, Some(&bench.home), Arc::new(sink)).unwrap();
    Author { engine: RunEngine::open(ctx, options).unwrap(), shown }
}

impl Author {
    fn start(&self, agent: &str, model: &str) -> Run {
        self.engine.start(GOALS, sakuban_core::RunScope::Slice, &[target(agent, Some(model))], None).unwrap().remove(0)
    }

    fn sees(&self) -> Run {
        self.shown.recv_timeout(Duration::from_secs(30)).unwrap()
    }
}

fn has_ended(run: &Run) -> bool {
    !run.is_active()
}

fn is_checked(run: &Run) -> bool {
    run.check.as_ref().is_some_and(|check| check.finished_at.is_some())
}

#[test]
fn a_run_can_be_deleted_continued_or_resumed_the_moment_it_is_seen_to_have_ended() {
    type Click = fn(&RunEngine, &str) -> Result<(), ApiError>;
    let clicks: [(&str, &str, Click); 4] = [
        ("delete", "ok", |engine, id| engine.delete_run(id)),
        ("remove the worktree", "ok", |engine, id| engine.remove_worktree(id).map(drop)),
        ("continue", "ok", |engine, id| engine.continue_run(id).map(drop)),
        ("resume", "limit", |engine, id| engine.resume(id).map(drop)),
    ];
    for (what, model, click) in clicks {
        let bench = Bench::new();
        let author = author(&bench, Bench::options(), has_ended);
        let run = author.start("claude", model);
        if what == "continue" {
            bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
        }
        assert_eq!(author.sees().id, run.id);
        assert_eq!(click(&author.engine, &run.id), Ok(()), "{what}");
    }
}

#[test]
fn a_run_can_be_deleted_the_moment_its_check_is_seen_to_be_over() {
    let bench = Bench::scripts(json!({ "check": shell("exit 0") }));
    let author = author(&bench, Bench::options(), is_checked);
    let run = author.start("fake", "ok");
    assert!(author.sees().check.unwrap().passed);
    assert_eq!(author.engine.delete_run(&run.id), Ok(()));
}

#[test]
fn a_check_that_does_run_still_holds_the_run_from_the_moment_it_ended() {
    let bench = Bench::scripts(json!({ "check": shell("sleep 30") }));
    let author = author(&bench, Bench::options(), has_ended);
    let run = author.start("fake", "ok");
    author.sees();
    let refused = author.engine.delete_run(&run.id).unwrap_err().to_string();
    assert!(refused.contains("check is still running"), "{refused}");
    author.engine.cancel(&run.id).unwrap();
    assert_eq!(author.engine.delete_run(&run.id), Ok(()));
}

#[test]
fn a_run_that_never_started_can_be_deleted_the_moment_it_is_seen_to_be_over() {
    let bench = Bench::scripts(json!({ "setup": shell("exit 3") }));
    let author = author(&bench, Bench::options(), has_ended);
    let run = author.start("fake", "ok");
    assert_eq!(author.sees().status, RunStatus::Failed);
    assert_eq!(author.engine.delete_run(&run.id), Ok(()));
}

#[test]
fn an_isolated_run_can_be_deleted_the_moment_its_work_is_seen_to_be_out() {
    let (bench, stand_in) = places::bench(json!({}));
    let options = RunOptions { places: stand_in.clone(), ..Bench::options() };
    let author = author(&bench, options, has_ended);
    let run = author.start("claude", "ok");
    author.sees();
    assert_eq!(author.engine.delete_run(&run.id), Ok(()));

    stand_in.fail("collect", "the daemon said no");
    let run = author.start("claude", "ok");
    author.sees();
    stand_in.mend("collect");
    std::thread::scope(|scope| {
        let again = scope.spawn(|| author.engine.bring_out_again(&run.id));
        assert_eq!(author.sees().status, RunStatus::Succeeded);
        assert_eq!(author.engine.delete_run(&run.id), Ok(()));
        let _ = again.join().unwrap();
    });
    wait("the run to be gone", || author.engine.get(&run.id).is_err().then_some(()));
}
