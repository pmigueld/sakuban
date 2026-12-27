use rune::machine::Attempt;
use sakuban_core::{RunMode, RunsAvailability, ServerEvent, WorkspaceSnapshot};
use sakuban_ui::store::session::{Reading, Session, SessionEffect, SessionEvent};

use crate::support::{Walk, agent, file, run};

fn snapshot() -> Box<WorkspaceSnapshot> {
    Box::new(WorkspaceSnapshot {
        files: Vec::new(),
        name: "sakuban".into(),
        root: "/work".into(),
        spec_dir: "spec".into(),
        git: None,
        runs: RunsAvailability { available: true, reason: None, blocker: None },
        run_mode: RunMode::Execute,
    })
}

fn server_events() -> [ServerEvent; 3] {
    [
        ServerEvent::Run(Box::new(run("r"))),
        ServerEvent::RunRemoved { id: "r".into() },
        ServerEvent::Files { changed: vec![file("a.md", "# A")], removed: Vec::new(), git: None, runs: None },
    ]
}

fn send(session: &mut Session, event: SessionEvent) -> Vec<SessionEffect> {
    session.on(event).into_iter().collect()
}

fn snapshot_asked(session: &Session) -> Option<Attempt> {
    match session.reading() {
        Reading::Opening { attempt, .. } | Reading::Refreshing { attempt, .. } => Some(*attempt),
        _ => None,
    }
}

fn replay(session: &Session) -> Option<&Vec<ServerEvent>> {
    match session.reading() {
        Reading::Opening { replay, .. } | Reading::Refreshing { replay, .. } | Reading::Syncing { replay, .. } => Some(replay),
        _ => None,
    }
}

fn again(session: &Session) -> bool {
    matches!(session.reading(), Reading::Opening { again: true, .. } | Reading::Refreshing { again: true, .. } | Reading::Syncing { again: true, .. })
}

fn phase(session: &Session) -> &'static str {
    match session.reading() {
        Reading::Idle => "idle",
        Reading::Opening { .. } => "opening",
        Reading::Failed => "failed",
        Reading::Syncing { .. } => "syncing",
        Reading::Settled => "settled",
        Reading::Refreshing { .. } => "refreshing",
    }
}

fn possible(session: &Session) -> Vec<SessionEvent> {
    let mut events = vec![SessionEvent::Open, SessionEvent::Load, SessionEvent::SyncRuns, SessionEvent::Connected(true), SessionEvent::Connected(false)];
    events.extend(server_events().map(SessionEvent::Server));
    if let Some(attempt) = snapshot_asked(session) {
        events.push(SessionEvent::Snapshot { attempt, result: Ok(snapshot()) });
        events.push(SessionEvent::Snapshot { attempt, result: Err("The server is down".into()) });
    }
    if let Reading::Syncing { runs, agents, .. } = session.reading() {
        if let Some(attempt) = *runs {
            events.push(SessionEvent::Runs { attempt, result: Ok(vec![run("r")]) });
            events.push(SessionEvent::Runs { attempt, result: Err("The runs could not be read".into()) });
        }
        if let Some(attempt) = *agents {
            events.push(SessionEvent::Agents { attempt, result: Ok(vec![agent("claude", "Claude Code")]) });
            events.push(SessionEvent::Agents { attempt, result: Err("The agents could not be read".into()) });
        }
    }
    events
}

fn name(session: &Session) -> String {
    let waiting = match session.reading() {
        Reading::Syncing { runs, agents, .. } => (runs.is_some(), agents.is_some()),
        _ => (false, false),
    };
    let first = replay(session).map(|replay| (replay.iter().take(2).map(std::mem::discriminant).collect::<Vec<_>>(), replay.len() > 2));
    format!("{} {waiting:?} {:?} {} {first:?}", phase(session), session.stream(), again(session))
}

#[test]
fn no_order_of_answers_drops_and_events_leaves_the_workspace_stale_or_waiting() {
    for reads_runs in [true, false] {
        let walk = Walk::from(Session::new(reads_runs), possible, send, name);
        assert!(walk.always_reaches(Session::at_rest));
        for session in &walk.states {
            assert_eq!(session.at_rest(), replay(session).is_none());
            assert!(!(phase(session) == "settled" && session.stream().up && session.stream().missed), "settled without what was missed");
            assert!(reads_runs || phase(session) != "syncing");
        }
        walk.each(|from, event, effects, to| {
            let asks = effects.iter().any(|effect| matches!(effect, SessionEffect::ReadSnapshot(_)));
            if asks {
                assert_eq!((replay(to), again(to)), (Some(&Vec::new()), false));
            }
            if from.stream().missed && !to.stream().missed {
                assert!(asks && to.stream().up);
            }
            if from.stream().up && !to.stream().up {
                assert!(to.stream().missed);
            }
            match event {
                SessionEvent::Load if matches!(phase(from), "opening" | "refreshing") => assert!(again(to)),
                SessionEvent::Load => assert!(asks),
                SessionEvent::Server(event) => {
                    assert_eq!(effects, [SessionEffect::Apply(event.clone())]);
                    assert_eq!(phase(from), phase(to));
                    if let (Some(before), Some(after)) = (replay(from), replay(to))
                        && before.len() < 2
                    {
                        assert_eq!((&after[..before.len()], &after[before.len()..]), (&before[..], &[event.clone()][..]));
                    }
                }
                SessionEvent::Connected(up) => {
                    assert_eq!(effects.contains(&SessionEffect::ShowConnected(*up)), from.stream().up != *up);
                    let moved = asks && (phase(from) == "failed" || (phase(from) == "settled" && from.stream().missed));
                    assert!(moved || phase(from) == phase(to));
                }
                SessionEvent::Snapshot { result: Err(_), .. } if phase(from) == "opening" => assert_eq!(phase(to), "failed"),
                _ => assert_eq!(from.stream().up, to.stream().up),
            }
            if effects.iter().any(|effect| matches!(effect, SessionEffect::ReadRuns(_))) {
                assert!(matches!(event, SessionEvent::SyncRuns | SessionEvent::Snapshot { result: Ok(_), .. }));
            }
        });
    }
}

#[test]
fn lines_of_a_run_are_shown_and_never_replayed() {
    let mut session = Session::new(true);
    send(&mut session, SessionEvent::Open);
    let line = ServerEvent::RunEvent { run_id: "r".into(), event: crate::support::run_event(1, "line") };
    assert_eq!(send(&mut session, SessionEvent::Server(line.clone())), [SessionEffect::Apply(line)]);
    assert_eq!(replay(&session), Some(&Vec::new()));
}

#[test]
fn an_answer_for_the_folder_that_was_left_is_dropped() {
    let mut session = Session::new(true);
    send(&mut session, SessionEvent::Open);
    let attempt = snapshot_asked(&session).unwrap();
    send(&mut session, SessionEvent::Open);
    assert_eq!(send(&mut session, SessionEvent::Snapshot { attempt, result: Ok(snapshot()) }), []);
    assert_eq!(phase(&session), "opening");
}
