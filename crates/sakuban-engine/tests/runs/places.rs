use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;

use sakuban_core::{ApiError, IsolationMode, Run, RunEndReason, RunIsolation, RunStatus};
use sakuban_engine::Fallible;
use sakuban_engine::agents::LaunchIsolation;
use sakuban_engine::context::Context;
use sakuban_engine::git::RepoPaths;
use sakuban_engine::places::{PlaceCollected, PlaceLaunch, PlaceWrap, Places, Presence, place_name};
use sakuban_engine::watch::Asking;
use serde_json::{Value, json};

use super::bench::{Bench, Runs, paths_of, read_json, refusal, shell, target, wait, wait_until};
use crate::files::support::{attempt_git, commit_all, git, permit, write};

#[derive(Default)]
struct Inside {
    calls: Vec<(&'static str, String)>,
    held: BTreeSet<&'static str>,
    failing: BTreeMap<&'static str, &'static str>,
    gone: bool,
}

#[derive(Default)]
pub struct StandIn {
    inside: Mutex<Inside>,
    changed: Condvar,
}

impl StandIn {
    fn set(&self, change: impl FnOnce(&mut Inside)) {
        change(&mut self.inside.lock().unwrap());
        self.changed.notify_all();
    }

    pub fn hold(&self, what: &'static str) {
        self.set(|inside| {
            inside.held.insert(what);
        });
    }

    pub fn release(&self, what: &'static str) {
        self.set(|inside| {
            inside.held.remove(what);
        });
    }

    pub fn fail(&self, what: &'static str, why: &'static str) {
        self.set(|inside| {
            inside.failing.insert(what, why);
        });
    }

    pub fn mend(&self, what: &'static str) {
        self.set(|inside| {
            inside.failing.remove(what);
        });
    }

    pub fn lose(&self) {
        self.set(|inside| inside.gone = true);
    }

    pub fn calls(&self, what: &str) -> Vec<String> {
        self.inside.lock().unwrap().calls.iter().filter(|(call, _)| *call == what).map(|(_, of)| of.clone()).collect()
    }

    pub fn wait_called(&self, what: &str, times: usize) {
        wait_until(what, || self.calls(what).len() >= times);
    }

    fn pass(&self, what: &'static str, of: &str) -> Fallible<()> {
        let mut inside = self.inside.lock().unwrap();
        inside.calls.push((what, of.to_owned()));
        while inside.held.contains(what) {
            inside = self.changed.wait(inside).unwrap();
        }
        inside.failing.get(what).map_or(Ok(()), |why| Err(ApiError::Failed((*why).to_owned())))
    }
}

fn name_of(isolation: &RunIsolation) -> &str {
    match isolation {
        RunIsolation::Container { volume, .. } => volume,
        RunIsolation::Sandbox { sandbox } => sandbox,
    }
}

impl Places for StandIn {
    fn make(&self, _: &Context, _: &RepoPaths, run: &Run, _: IsolationMode, _: &str, _: &dyn Fn(&str)) -> Fallible<RunIsolation> {
        self.pass("make", &run.id)?;
        Ok(RunIsolation::Sandbox { sandbox: place_name(&run.id)? })
    }

    fn prepare(&self, _: &Context, _: &RepoPaths, run: &Run, _: &RunIsolation, _: &Path, _: &str) -> Fallible<PlaceLaunch> {
        self.pass("prepare", &run.id)?;
        Ok(PlaceLaunch {
            isolation: LaunchIsolation::Sandbox,
            cwd: run.worktree_path.as_ref().unwrap().into(),
            env: BTreeMap::new(),
            wrap: PlaceWrap::Sandbox { before: Vec::new() },
            place: "in a stand-in sandbox".into(),
        })
    }

    fn collect(&self, _: &Context, _: &RepoPaths, run: &Run, _: &RunIsolation, landed: Option<&str>) -> Fallible<PlaceCollected> {
        self.pass("collect", &run.id)?;
        self.pass("landed", landed.unwrap_or_default())?;
        let worktree = Path::new(run.worktree_path.as_ref().unwrap());
        git(worktree, &["add", "-A"]);
        let committed = attempt_git(worktree, &["diff", "--cached", "--quiet"]).is_none();
        if committed {
            commit_all(worktree, "Sakuban: work left uncommitted, in the sandbox");
        }
        Ok(PlaceCollected { head: git(worktree, &["rev-parse", "HEAD"]), committed, warning: None })
    }

    fn presence(&self, _: &Context, isolation: &RunIsolation) -> Presence {
        match self.pass("presence", name_of(isolation)) {
            Err(why) => Presence::Unanswered(why.to_string()),
            Ok(()) if self.inside.lock().unwrap().gone => Presence::Gone,
            Ok(()) => Presence::There,
        }
    }

    fn remove(&self, _: &Context, isolation: &RunIsolation) -> Fallible<()> {
        self.pass("remove", name_of(isolation))
    }

    fn stop(&self, _: &Context, isolation: &RunIsolation) -> Fallible<()> {
        self.pass("stop", name_of(isolation))
    }
}

pub fn bench(scripts: Value) -> (Bench, Arc<StandIn>) {
    let bench =
        Bench::with(json!({ "agents": { "claude": { "isolation": "sandbox" } }, "scripts": scripts, "sandbox": { "sbx": "/usr/bin/true" } }), json!({}));
    let sbx = bench.home.join("sbx");
    write(&sbx, "#!/bin/sh\nif [ \"$1\" = ls ]; then echo '[]'; fi\nexit 0\n");
    fs::set_permissions(&sbx, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    configure(&bench, |config| config["sandbox"]["sbx"] = json!(sbx));
    (bench, Arc::default())
}

fn configure(bench: &Bench, change: impl FnOnce(&mut Value)) {
    let file = bench.home.join("config.json");
    let mut config = read_json(&file).unwrap();
    change(&mut config);
    fs::write(file, config.to_string()).unwrap();
}

pub fn plain() -> (Bench, Arc<StandIn>, Runs) {
    let (bench, places) = bench(json!({}));
    let runs = bench.engine_in(places.clone());
    (bench, places, runs)
}

pub fn start(runs: &Runs) -> Run {
    runs.many(&[target("claude", Some("ok"))]).remove(0)
}

pub fn place_of(run: &Run) -> String {
    place_name(&run.id).unwrap()
}

#[test]
fn an_isolated_run_is_answered_at_once_and_starts_in_its_place_once_that_is_ready() {
    let (bench, places, runs) = plain();
    places.hold("make");
    let run = start(&runs);
    assert_eq!((run.status, run.isolation.as_ref().map(name_of)), (RunStatus::Queued, Some(place_of(&run).as_str())));
    places.wait_called("make", 1);
    assert_eq!(bench.told(&run.id, "args"), None);
    places.release("make");
    let end = runs.done(&run.id);
    assert_eq!((end.status, end.error.as_deref()), (RunStatus::Succeeded, None));
    assert_eq!(paths_of(&end.outcome.as_ref().unwrap().files), ["work.txt"]);
    assert_eq!((places.calls("prepare"), places.calls("collect")), (vec![run.id.clone()], vec![run.id.clone()]));
    for text in
        ["in a stand-in sandbox", "Brought the work out of its sandbox: sakuban/goals-", "Committed the changes the agent left uncommitted, in its sandbox"]
    {
        assert!(runs.says(&run.id, text), "{text}");
    }
}

#[test]
fn the_commands_of_the_workspace_are_not_run_for_an_isolated_run() {
    let (bench, places) = bench(json!({ "setup": shell("exit 1"), "check": shell("exit 1") }));
    let runs = bench.engine_in(places);
    let end = runs.done(&start(&runs).id);
    assert_eq!((end.status, end.setup, end.check), (RunStatus::Succeeded, None, None));
    assert!(runs.says(&end.id, "setup and check commands are not run for an isolated run"));
}

#[test]
fn a_run_is_not_continued_once_its_place_is_gone_or_its_agent_runs_elsewhere() {
    let (bench, places, runs) = plain();
    let run = runs.done(&start(&runs).id);
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    places.set(|inside| inside.gone = true);
    assert!(refusal(runs.continue_run(&run.id)).contains("sandbox has been removed"));
    places.set(|inside| inside.gone = false);
    places.fail("presence", "the daemon is silent");
    let why = refusal(runs.continue_run(&run.id));
    assert!(why.contains("the daemon is silent") && !why.contains("has been removed"), "{why}");
    places.mend("presence");
    runs.close();
    configure(&bench, |config| config["agents"]["claude"] = json!({ "isolation": "off" }));
    let fresh = bench.engine_in(places);
    let why = refusal(fresh.continue_run(&run.id));
    assert!(why.contains("ran in a sandbox, and Claude Code is now set to run on your machine"), "{why}");
}

#[test]
fn a_place_goes_with_its_worktree_or_its_run() {
    let (_bench, places, runs) = plain();
    let (one, two) = (runs.done(&start(&runs).id), runs.done(&start(&runs).id));
    assert_eq!(runs.remove_worktree(&one.id).unwrap().isolation, None);
    assert_eq!(places.calls("remove"), [place_of(&one)]);
    runs.delete_run(&two.id).unwrap();
    assert_eq!(places.calls("remove"), [place_of(&one), place_of(&two)]);
}

#[test]
fn a_place_that_could_not_be_made_is_removed_and_nothing_starts() {
    let (bench, places, runs) = plain();
    places.fail("make", "the sandbox tool said no");
    let end = runs.done(&start(&runs).id);
    assert_eq!((end.status, end.isolation.as_ref()), (RunStatus::Failed, None));
    assert_eq!(end.error.as_deref(), Some("The run’s sandbox could not be made: the sandbox tool said no"));
    assert_eq!(places.calls("remove"), [place_of(&end)]);
    assert_eq!(bench.told(&end.id, "args"), None);
    places.fail("remove", "it is stuck");
    let stuck = runs.done(&start(&runs).id);
    assert_eq!(stuck.isolation.as_ref().map(name_of), Some(place_of(&stuck).as_str()));
}

#[test]
fn closing_waits_for_a_place_still_being_made_and_the_next_program_removes_it() {
    let (bench, places, runs) = plain();
    places.hold("make");
    let run = start(&runs);
    places.wait_called("make", 1);
    let standby = bench.engine_in(places.clone());
    thread::scope(|scope| {
        let closing = scope.spawn(|| runs.close());
        for _ in 0..10 {
            assert!(!standby.available(Asking::Actively));
        }
        assert!(!closing.is_finished());
        places.release("make");
    });
    assert_eq!(places.calls("prepare"), Vec::<String>::new());
    assert_eq!(standby.now(&run.id).status, RunStatus::Queued);
    assert!(standby.available(Asking::Actively));
    let end = standby.done(&run.id);
    assert_eq!((end.status, end.end_reason), (RunStatus::Failed, Some(RunEndReason::Interrupted)));
    assert!(end.error.unwrap().contains("Sakuban stopped before this run started"));
    assert_eq!(places.calls("remove"), [place_of(&run)]);
}

#[test]
fn the_place_of_a_continuation_that_never_started_is_left_to_its_parent() {
    let (bench, places, runs) = plain();
    let parent = runs.done(&start(&runs).id);
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    places.hold("prepare");
    let child = runs.continue_run(&parent.id).unwrap();
    places.wait_called("prepare", 2);
    thread::scope(|scope| {
        let closing = scope.spawn(|| runs.close());
        wait_until("the close to begin", || !runs.log(&child.id).is_empty() || closing.is_finished());
        places.release("prepare");
    });
    let fresh = bench.engine_in(places.clone());
    assert_eq!(fresh.done(&child.id).end_reason, Some(RunEndReason::Interrupted));
    assert!(places.calls("remove").is_empty());
}

#[test]
fn an_agent_is_not_started_in_a_place_that_was_ready_only_after_closing_began() {
    let (bench, places, runs) = plain();
    places.hold("prepare");
    let run = start(&runs);
    places.wait_called("prepare", 1);
    thread::scope(|scope| {
        let closing = scope.spawn(|| runs.close());
        wait_until("the program to stop answering for its runs", || has_begun_to_close(&runs, &run.id));
        assert!(!closing.is_finished());
        places.release("prepare");
    });
    assert_eq!(bench.told(&run.id, "args"), None);
    assert_eq!(places.calls("stop"), [place_of(&run)]);
    assert_eq!(read_json(&bench.record(&run.id)).unwrap()["status"], "queued");
}

fn has_begun_to_close(runs: &Runs, id: &str) -> bool {
    runs.bring_out_again(id).is_err_and(|error| ["is stopping", "has closed"].iter().any(|said| error.to_string().contains(said)))
}

#[test]
fn closing_waits_for_work_being_brought_out() {
    let (bench, places, runs) = plain();
    places.hold("collect");
    let run = start(&runs);
    places.wait_called("collect", 1);
    thread::scope(|scope| {
        let closing = scope.spawn(|| runs.close());
        wait_until("the program to stop answering for its runs", || has_begun_to_close(&runs, &run.id));
        assert!(!closing.is_finished() && runs.ctx.data_dir.join("server.lock").exists());
        places.release("collect");
    });
    assert!(!runs.ctx.data_dir.join("server.lock").exists());
    assert_eq!(read_json(&bench.record(&run.id)).unwrap()["status"], "succeeded");
}

#[test]
fn work_that_cannot_come_out_fails_the_run_and_comes_out_when_asked_again() {
    let (_bench, places, runs) = plain();
    places.fail("collect", "the daemon said no");
    let failed = runs.done(&start(&runs).id);
    assert_eq!((failed.status, failed.end_reason, failed.outcome.as_ref()), (RunStatus::Failed, Some(RunEndReason::BringOutFailed), None));
    let why =
        "The work could not be brought out of its sandbox: the daemon said no. It is kept there; continuing the run, or bringing it out again, tries again.";
    assert_eq!(failed.error.as_deref(), Some(why));
    let own = failed.agent_ending.clone().unwrap();
    assert_eq!((own.status, own.end_reason, own.error), (RunStatus::Succeeded, Some(RunEndReason::Completed), None));
    assert!(places.calls("remove").is_empty());

    assert_eq!(runs.bring_out_again(&failed.id).unwrap().end_reason, Some(RunEndReason::BringOutFailed));
    places.mend("collect");
    places.hold("collect");
    let restored = thread::scope(|scope| {
        let bringing = scope.spawn(|| runs.bring_out_again(&failed.id).unwrap());
        places.wait_called("collect", 3);
        for answer in [runs.delete_run(&failed.id).err(), runs.remove_worktree(&failed.id).err(), runs.bring_out_again(&failed.id).err()] {
            assert!(answer.unwrap().to_string().contains("being brought out"));
        }
        places.release("collect");
        bringing.join().unwrap()
    });
    assert_eq!((restored.status, restored.end_reason, restored.error), (RunStatus::Succeeded, Some(RunEndReason::Completed), None));
    assert_eq!(restored.agent_ending, None);
    assert_eq!(paths_of(&restored.outcome.unwrap().files), ["work.txt"]);
    assert!(runs.says(&failed.id, "Brought the work out of its sandbox again") && runs.says(&failed.id, "The run’s own ending is back"));
    assert!(refusal(runs.bring_out_again(&failed.id)).contains("not waiting to be brought out"));
}

#[test]
fn a_stranded_run_gets_its_ending_back_when_its_continuation_brings_the_work_out() {
    let (bench, places, runs) = plain();
    places.fail("collect", "the daemon said no");
    let parent = runs.done(&start(&runs).id);
    places.mend("collect");
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    let child = runs.continue_run(&parent.id).unwrap();
    assert_eq!(runs.done(&child.id).status, RunStatus::Succeeded);
    let settled = runs.now(&parent.id);
    assert_eq!((settled.status, settled.end_reason, settled.agent_ending), (RunStatus::Succeeded, Some(RunEndReason::Completed), None));
    assert_eq!(paths_of(&settled.outcome.unwrap().files), ["work.txt"]);
    assert!(runs.says(&parent.id, &format!("Run {} brought out", child.id)));
    assert!(bench.told(&child.id, "stdin").unwrap().contains("Sakuban could not bring your work out"));
}

#[test]
fn work_that_comes_out_settles_every_run_that_left_some_in_the_same_place() {
    for goes_on in [false, true] {
        let (bench, places, runs) = plain();
        places.fail("collect", "the daemon said no");
        let first = runs.done(&start(&runs).id);
        bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
        let second = runs.done(&runs.continue_run(&first.id).unwrap().id);
        assert_eq!([&first, &second].map(|run| run.end_reason), [Some(RunEndReason::BringOutFailed); 2]);
        assert!(refusal(runs.remove_worktree(&first.id)).contains("nowhere else"));
        places.mend("collect");
        let last = if goes_on {
            bench.edit("spec/01-intro.md", "changed", "changed twice");
            runs.done(&runs.continue_run(&second.id).unwrap().id)
        } else {
            runs.bring_out_again(&second.id).unwrap()
        };
        assert_eq!(last.status, RunStatus::Succeeded);
        for run in [&first, &second] {
            let settled = runs.now(&run.id);
            assert_eq!((settled.status, settled.end_reason, settled.agent_ending), (RunStatus::Succeeded, Some(RunEndReason::Completed), None), "{goes_on}");
            assert_eq!(paths_of(&settled.outcome.unwrap().files), ["work.txt"]);
            assert_eq!(runs.says(&run.id, &format!("Run {} brought out", last.id)), run.id != last.id);
        }
        assert!(runs.remove_worktree(&first.id).unwrap().worktree_removed);
        assert_eq!(places.calls("remove"), [place_of(&first)]);
    }
}

#[test]
fn work_is_not_brought_out_from_under_a_later_run_even_if_the_one_between_was_deleted() {
    let (bench, places, runs) = plain();
    places.fail("collect", "the daemon said no");
    let run = runs.many(&[target("claude", Some("wait"))]).remove(0);
    bench.allow("go");
    let first = runs.done(&run.id);
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    let second = runs.done(&runs.continue_run(&first.id).unwrap().id);
    fs::remove_file(bench.log.join("go")).unwrap();
    bench.edit("spec/01-intro.md", "changed", "changed twice");
    let third = runs.continue_run(&second.id).unwrap();
    bench.wait_told(&third.id, "ready");
    runs.delete_run(&second.id).unwrap();
    let asked = places.calls("collect").len();
    assert!(refusal(runs.bring_out_again(&first.id)).contains("the continuation holds its place"));
    assert_eq!(places.calls("collect").len(), asked);
    bench.allow("go");
    runs.done(&third.id);
}

#[test]
fn a_run_and_its_worktree_stay_when_the_place_cannot_be_removed() {
    let (_bench, places, runs) = plain();
    let run = runs.done(&start(&runs).id);
    places.fail("remove", "the sandbox is still there");
    for error in [runs.delete_run(&run.id).unwrap_err(), runs.remove_worktree(&run.id).unwrap_err()] {
        assert!(error.to_string().contains("the sandbox is still there"));
    }
    let kept = runs.now(&run.id);
    assert!(!kept.worktree_removed && Path::new(kept.worktree_path.as_ref().unwrap()).exists());
    assert!(kept.isolation.is_some());
}

#[test]
fn a_place_is_followed_again_and_kept_when_its_agent_outlived_the_program() {
    let (bench, places, runs) = plain();
    let run = runs.many(&[target("claude", Some("wait"))]).remove(0);
    bench.wait_told(&run.id, "ready");
    runs.close();
    assert!(places.calls("collect").is_empty());
    let fresh = bench.engine_in(places.clone());
    assert_eq!(fresh.now(&run.id).status, RunStatus::Running);
    bench.allow("go");
    assert_eq!(fresh.done(&run.id).status, RunStatus::Succeeded);
    assert_eq!((places.calls("collect"), places.calls("remove")), (vec![run.id.clone()], vec![]));
    wait("its process to be forgotten", || fresh.proc(&run.id).is_none().then_some(()));
}

#[test]
fn the_work_of_a_run_that_could_not_be_picked_up_stays_in_its_place_until_it_is_brought_out() {
    let (bench, places, runs) = plain();
    let run = runs.many(&[target("claude", Some("wait"))]).remove(0);
    bench.wait_told(&run.id, "ready");
    runs.close();
    bench.allow("go");
    wait("the agent to end", || run.worktree_path.as_ref().filter(|tree| Path::new(tree).join("work.txt").exists()));
    bench.rewrite(&run.id, json!({ "status": "queued" }));
    let records = bench.root.join(".sakuban/runs");
    permit(&records, 0o500);
    let fresh = bench.engine_in(places.clone());
    let lost = fresh.now(&run.id);
    permit(&records, 0o700);
    assert_eq!((lost.status, lost.end_reason), (RunStatus::Failed, Some(RunEndReason::BringOutFailed)));
    let why = lost.error.unwrap();
    assert!(why.contains("could not be picked up") && why.contains("still be in its sandbox"), "{why}");
    assert!(refusal(fresh.remove_worktree(&run.id)).contains("could not be brought out"));
    assert!(places.calls("remove").is_empty());
    let restored = fresh.bring_out_again(&run.id).unwrap();
    assert_eq!((restored.status, restored.end_reason), (RunStatus::Failed, Some(RunEndReason::Interrupted)));
    assert!(fresh.remove_worktree(&run.id).unwrap().worktree_removed);
}

#[test]
fn the_work_of_a_continuation_goes_on_from_what_its_parent_brought_out() {
    let (bench, places, runs) = plain();
    let parent = runs.done(&start(&runs).id);
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    let child = runs.done(&runs.continue_run(&parent.id).unwrap().id);
    assert_eq!((child.status, child.error.as_deref()), (RunStatus::Succeeded, None));
    let landed = [String::new(), parent.outcome.unwrap().head_commit.unwrap(), child.outcome.unwrap().head_commit.unwrap()];
    assert_eq!(places.calls("landed"), landed[..2]);

    places.fail("collect", "the daemon said no");
    bench.edit("spec/01-intro.md", "changed", "changed twice");
    let stranded = runs.done(&runs.continue_run(&child.id).unwrap().id);
    assert_eq!(stranded.end_reason, Some(RunEndReason::BringOutFailed));
    places.mend("collect");
    bench.edit("spec/01-intro.md", "twice", "thrice");
    let last = runs.done(&runs.continue_run(&stranded.id).unwrap().id);
    assert_eq!((last.status, places.calls("landed").pop()), (RunStatus::Succeeded, landed.last().cloned()));
}

#[test]
fn a_record_that_names_the_place_of_another_run_is_not_acted_on() {
    let (bench, places, runs) = plain();
    let (one, two) = (runs.done(&start(&runs).id), runs.done(&start(&runs).id));
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    let child = runs.done(&runs.continue_run(&two.id).unwrap().id);
    runs.close();
    let mut record = read_json(&bench.record(&one.id)).unwrap();
    record["isolation"]["sandbox"] = json!(place_of(&two));
    fs::write(bench.record(&one.id), record.to_string()).unwrap();
    let fresh = bench.engine_in(places.clone());
    assert!(fresh.get(&one.id).is_err() && fresh.remove_worktree(&one.id).is_err() && fresh.delete_run(&one.id).is_err());
    assert_eq!(places.calls("remove"), Vec::<String>::new());
    assert_eq!(fresh.now(&child.id).isolation.as_ref().map(name_of), Some(place_of(&two).as_str()));
    assert_eq!(fresh.now(&two.id).isolation.as_ref().map(name_of), Some(place_of(&two).as_str()));
}
