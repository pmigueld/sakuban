use std::sync::{Arc, Mutex};
use std::thread;

use sakuban_core::{ApiError, DiffScope, ProposalDecision, Reply, Request, Run, RunMode, RunScope, RunStatus, RunVerdict, ServerEvent};
use sakuban_engine::{Engine, EngineOptions, run_wrapper};

use super::bench::{Bench, GOALS, fakes, wait, wait_until, wrapper};

type Seen = Arc<Mutex<Vec<ServerEvent>>>;

fn open(bench: &Bench) -> (Engine, Seen) {
    let seen = Seen::default();
    let sink = seen.clone();
    let options = EngineOptions { root: bench.root.clone(), home: Some(bench.home.clone()), wrapper: wrapper() };
    (Engine::open(options, Arc::new(move |event| sink.lock().unwrap().push(event))).unwrap(), seen)
}

fn run_of(reply: Reply) -> Run {
    match reply {
        Reply::Run(run) => *run,
        other => panic!("not a run: {other:?}"),
    }
}

fn runs_of(reply: Reply) -> Vec<Run> {
    match reply {
        Reply::Runs(runs) => runs,
        other => panic!("not runs: {other:?}"),
    }
}

fn start(engine: &Engine, scenario: &str) -> Run {
    let request = Request::StartRuns { section_ref: GOALS.into(), scope: RunScope::Slice, targets: fakes(&[scenario]), expected_revision: None };
    runs_of(engine.handle(request).unwrap()).remove(0)
}

fn done(engine: &Engine, id: &str) -> Run {
    wait("the run to finish", || runs_of(engine.handle(Request::Runs).unwrap()).into_iter().find(|run| run.id == id && !run.is_active()))
}

#[test]
fn the_wrapper_the_app_starts_is_the_one_the_crate_offers() {
    assert_eq!(run_wrapper(Vec::new()), 2);
}

#[test]
fn every_request_is_answered() {
    let bench = Bench::new();
    let (engine, seen) = open(&bench);
    let ask = |request: Request| engine.handle(request);

    let Reply::Workspace(workspace) = ask(Request::Workspace).unwrap() else { panic!() };
    assert_eq!((workspace.name.as_str(), workspace.run_mode, workspace.files.len()), ("workspace", RunMode::Execute, 2));
    assert!(workspace.runs.available && workspace.git.is_some());
    let hash = |path: &str| workspace.files.iter().find(|file| file.path == path).unwrap().hash.clone();

    let run = start(&engine, "spec");
    let id = run.id.clone();
    let end = done(&engine, &id);
    assert_eq!(end.status, RunStatus::Succeeded);
    let Reply::Context(context) = ask(Request::RunContext { id: id.clone() }).unwrap() else { panic!() };
    assert_eq!(Some(context), bench.told(&id, "stdin"));
    let Reply::Events(events) = ask(Request::RunEvents { id: id.clone() }).unwrap() else { panic!() };
    let heard = seen.lock().unwrap().iter().filter(|event| matches!(event, ServerEvent::RunEvent { run_id, .. } if *run_id == id)).count();
    assert_eq!(events.len(), heard);
    let Reply::Diff { files, .. } = ask(Request::RunDiff { id: id.clone(), path: None, scope: DiffScope::default(), against: None }).unwrap() else { panic!() };
    assert_eq!(files.len(), 3);
    let Reply::Proposals(proposals) = ask(Request::RunProposals { id: id.clone() }).unwrap() else { panic!() };
    assert_eq!(proposals.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["01-intro.md"]);
    let decided = ask(Request::DecideProposal { id: id.clone(), key: "a".into(), decision: Some(ProposalDecision::Declined) }).unwrap();
    assert_eq!(run_of(decided).proposal_decisions.len(), 1);
    assert_eq!(run_of(ask(Request::SetVerdict { id: id.clone(), verdict: Some(RunVerdict::Rejected) }).unwrap()).verdict, Some(RunVerdict::Rejected));
    assert_eq!(run_of(ask(Request::CancelRun { id: id.clone() }).unwrap()).status, RunStatus::Succeeded);
    assert!(matches!(ask(Request::ContinueRun { id: id.clone() }), Err(ApiError::Refused(_))));
    assert!(matches!(ask(Request::ResumeRun { id: id.clone() }), Err(ApiError::Refused(_))));
    assert!(matches!(ask(Request::BringOutRun { id: id.clone() }), Err(ApiError::Refused(_))));
    let Reply::Applied { run, files, branch } = ask(Request::ApplyRun { id: id.clone() }).unwrap() else { panic!() };
    assert_eq!((run.verdict, files, branch.as_deref()), (Some(RunVerdict::Adopted), 2, Some("main")));

    let Reply::File(file) = ask(Request::WriteFile { path: "03-new.md".into(), content: "# New\n".into(), base_hash: None }).unwrap() else { panic!() };
    assert_eq!(bench.read("spec/03-new.md"), "# New\n");
    let stale = Request::WriteFile { path: "03-new.md".into(), content: "# Other\n".into(), base_hash: Some("0000000000000000".into()) };
    assert!(matches!(ask(stale), Err(ApiError::Conflict { file: Some(_) })));
    assert!(matches!(ask(Request::DeleteFile { path: "03-new.md".into(), base_hash: file.hash }), Ok(Reply::Done)));
    let renamed = ask(Request::RenameFile { from: "01-intro.md".into(), to: "01-start.md".into() }).unwrap();
    assert!(matches!(renamed, Reply::Renamed { file, .. } if file.path == "01-start.md"));
    let moved = runs_of(ask(Request::Runs).unwrap()).remove(0);
    assert_eq!(moved.section_ref, "01-start#goals");
    assert!(matches!(ask(Request::DeleteFile { path: "02-other.md".into(), base_hash: "0000000000000000".into() }), Err(ApiError::Conflict { .. })));
    assert_eq!(bench.read("spec/02-other.md").len(), workspace.files.iter().find(|file| file.hash == hash("02-other.md")).unwrap().content.len());

    let Reply::Checkpointed { commit, state } = ask(Request::Checkpoint { message: "Renamed".into() }).unwrap() else { panic!() };
    assert_eq!(commit.subject, "Renamed");
    assert!(state.runs.available);
    let Reply::Commits(commits) = ask(Request::History { path: None }).unwrap() else { panic!() };
    assert_eq!(commits.first().map(|commit| commit.subject.as_str()), Some("Renamed"));
    assert!(matches!(ask(Request::SectionHistory { reference: "01-start#goals".into() }), Ok(Reply::Versions(versions)) if !versions.is_empty()));
    assert!(matches!(ask(Request::Incoming), Ok(Reply::Incoming(_))));
    assert!(ask(Request::DecideIncoming { id: "nothing".into(), key: "a".into(), decision: None }).is_err());
    assert!(matches!(ask(Request::Agents), Ok(Reply::Agents(agents)) if agents.iter().any(|agent| agent.id == "fake")));

    assert!(run_of(ask(Request::RemoveWorktree { id: id.clone() }).unwrap()).worktree_removed);
    assert!(matches!(ask(Request::DeleteRun { id: id.clone() }), Ok(Reply::Done)));
    assert!(matches!(ask(Request::RunEvents { id: id.clone() }), Err(ApiError::NotFound(_))));
    assert!(seen.lock().unwrap().contains(&ServerEvent::RunRemoved { id }));
}

#[test]
fn a_slow_request_holds_up_no_other_and_closing_leaves_the_agent_running() {
    let bench = Bench::new();
    let (engine, _) = open(&bench);
    let run = start(&engine, "stubborn");
    let agent = bench.wait_pid(&run.id, "pid");
    bench.wait_told(&run.id, "ready");
    thread::scope(|scope| {
        let cancelling = scope.spawn(|| engine.handle(Request::CancelRun { id: run.id.clone() }));
        wait_until(
            "the cancel to be under way",
            || matches!(engine.handle(Request::RunEvents { id: run.id.clone() }), Ok(Reply::Events(events)) if events.iter().any(|event| event.text == "Cancelling")),
        );
        for _ in 0..20 {
            engine.handle(Request::Runs).unwrap();
            engine.handle(Request::Workspace).unwrap();
        }
        assert!(!cancelling.is_finished());
        assert_eq!(run_of(cancelling.join().unwrap().unwrap()).status, RunStatus::Cancelled);
    });
    assert!(!sakuban_engine::runs::processes::exists(agent));

    let run = start(&engine, "sleep");
    let agent = bench.wait_pid(&run.id, "pid");
    engine.close();
    assert!(sakuban_engine::runs::processes::exists(agent));
    assert!(engine.handle(Request::Runs).is_err());
    assert!(!bench.root.join(".sakuban/server.lock").exists());
}
