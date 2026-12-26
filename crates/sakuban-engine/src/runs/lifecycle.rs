use sakuban_core::{RunEndReason, RunStatus};

use super::store::ScriptKind;

pub const SETUP_FAILED: &str = "The setup command failed";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum StopReason {
    Cancelled,
    Timeout,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Unstarted {
    Cancelled,
    Failed { cause: Cause, error: Option<String> },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Cause {
    SpawnFailed,
    SetupFailed,
    Interrupted,
}

impl Unstarted {
    pub fn failed(error: impl Into<String>) -> Self {
        Self::Failed { cause: Cause::SpawnFailed, error: Some(error.into()) }
    }

    pub fn interrupted(error: impl Into<String>) -> Self {
        Self::Failed { cause: Cause::Interrupted, error: Some(error.into()) }
    }

    pub const fn unexplained() -> Self {
        Self::Failed { cause: Cause::Interrupted, error: None }
    }

    pub const fn status(&self) -> RunStatus {
        match self {
            Self::Cancelled => RunStatus::Cancelled,
            Self::Failed { .. } => RunStatus::Failed,
        }
    }

    pub const fn end_reason(&self) -> RunEndReason {
        match self {
            Self::Cancelled => RunEndReason::Cancelled,
            Self::Failed { cause: Cause::SpawnFailed, .. } => RunEndReason::SpawnFailed,
            Self::Failed { cause: Cause::SetupFailed, .. } => RunEndReason::SetupFailed,
            Self::Failed { cause: Cause::Interrupted, .. } => RunEndReason::Interrupted,
        }
    }

    pub fn error(&self) -> Option<&str> {
        match self {
            Self::Cancelled => None,
            Self::Failed { error, .. } => error.as_deref(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Ending {
    NeverStarted(Unstarted),
    AgentEnded(Option<StopReason>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Work {
    Going,
    Cancelling,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Stopping {
    Asked,
    Killed,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Phase {
    Preparing(Work),
    Waiting,
    SettingUp(Work),
    Starting(Work),
    Running,
    Stopping(StopReason, Stopping),
    Finishing(Ending),
    Checking(Work),
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Begin {
    Preparing,
    Waiting,
    Running,
    Exited,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Event {
    Ready,
    Launch,
    Started,
    Failed(Unstarted),
    Cancel,
    Timeout,
    GraceOver,
    Exited,
    Finished { check: bool },
    ScriptDone { passed: bool, error: Option<String> },
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Effect {
    Launch,
    AnnounceStop(StopReason),
    AskToStop,
    Kill,
    RunScript(ScriptKind),
    StopScript,
    Finish(Ending),
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Lifecycle {
    phase: Phase,
    setup: bool,
}

impl Lifecycle {
    pub fn start(from: Begin, setup: bool) -> (Self, Vec<Effect>) {
        let (phase, effects) = match from {
            Begin::Preparing => (Phase::Preparing(Work::Going), vec![]),
            Begin::Waiting => (Phase::Waiting, vec![]),
            Begin::Running => (Phase::Running, vec![]),
            Begin::Exited => finish(Ending::AgentEnded(None)),
        };
        (Self { phase, setup }, effects)
    }

    pub const fn phase(&self) -> &Phase {
        &self.phase
    }

    pub fn is_waiting(&self) -> bool {
        self.phase == Phase::Waiting
    }

    pub fn has_ended(&self) -> bool {
        self.phase == Phase::Ended
    }

    pub const fn is_followed(&self) -> bool {
        matches!(self.phase, Phase::Running | Phase::Stopping(..))
    }

    pub const fn is_stopping(&self) -> bool {
        matches!(self.phase, Phase::Stopping(..) | Phase::Starting(Work::Cancelling))
    }

    pub const fn was_killed(&self) -> bool {
        matches!(self.phase, Phase::Stopping(_, Stopping::Killed))
    }

    pub const fn holds_slot(&self) -> bool {
        self.is_followed() || matches!(self.phase, Phase::SettingUp(_) | Phase::Starting(_) | Phase::Finishing(Ending::AgentEnded(_)) | Phase::Checking(_))
    }

    pub fn on(&mut self, event: Event) -> Vec<Effect> {
        let Some((phase, effects)) = next(&self.phase, self.setup, event) else { return Vec::new() };
        self.phase = phase;
        effects
    }
}

fn finish(ending: Ending) -> (Phase, Vec<Effect>) {
    (Phase::Finishing(ending.clone()), vec![Effect::Finish(ending)])
}

fn never_started(how: Unstarted) -> (Phase, Vec<Effect>) {
    finish(Ending::NeverStarted(how))
}

fn stop(reason: StopReason) -> (Phase, Vec<Effect>) {
    (Phase::Stopping(reason, Stopping::Asked), vec![Effect::AnnounceStop(reason), Effect::AskToStop])
}

fn launch() -> (Phase, Vec<Effect>) {
    (Phase::Starting(Work::Going), vec![Effect::Launch])
}

fn next(phase: &Phase, setup: bool, event: Event) -> Option<(Phase, Vec<Effect>)> {
    Some(match (phase, event) {
        (Phase::Preparing(Work::Going), Event::Ready) => (Phase::Waiting, vec![]),
        (Phase::Preparing(Work::Going), Event::Cancel) => (Phase::Preparing(Work::Cancelling), vec![]),
        (Phase::Preparing(Work::Cancelling), Event::Ready) => never_started(Unstarted::Cancelled),
        (Phase::Preparing(_) | Phase::Waiting | Phase::Starting(_), Event::Failed(how)) => never_started(how),

        (Phase::Waiting, Event::Launch) if setup => (Phase::SettingUp(Work::Going), vec![Effect::RunScript(ScriptKind::Setup)]),
        (Phase::Waiting, Event::Launch) => launch(),
        (Phase::Waiting, Event::Cancel) => never_started(Unstarted::Cancelled),

        (Phase::SettingUp(Work::Going), Event::Cancel) => (Phase::SettingUp(Work::Cancelling), vec![Effect::StopScript]),
        (Phase::SettingUp(Work::Going), Event::ScriptDone { passed: true, .. }) => launch(),
        (Phase::SettingUp(Work::Going), Event::ScriptDone { error, .. }) => {
            never_started(Unstarted::Failed { cause: Cause::SetupFailed, error: Some(error.unwrap_or_else(|| SETUP_FAILED.into())) })
        }
        (Phase::SettingUp(Work::Cancelling), Event::ScriptDone { .. }) => never_started(Unstarted::Cancelled),

        (Phase::Starting(Work::Going), Event::Started) => (Phase::Running, vec![]),
        (Phase::Starting(Work::Going), Event::Cancel) => (Phase::Starting(Work::Cancelling), vec![]),
        (Phase::Starting(Work::Cancelling), Event::Started) => stop(StopReason::Cancelled),

        (Phase::Running, Event::Cancel) => stop(StopReason::Cancelled),
        (Phase::Running, Event::Timeout) => stop(StopReason::Timeout),
        (Phase::Running, Event::Exited) => finish(Ending::AgentEnded(None)),

        (Phase::Stopping(reason, Stopping::Asked), Event::GraceOver) => (Phase::Stopping(*reason, Stopping::Killed), vec![Effect::Kill]),
        (Phase::Stopping(reason, _), Event::Exited) => finish(Ending::AgentEnded(Some(*reason))),

        (Phase::Finishing(_), Event::Finished { check: true }) => (Phase::Checking(Work::Going), vec![Effect::RunScript(ScriptKind::Check)]),
        (Phase::Finishing(_), Event::Finished { check: false }) => (Phase::Ended, vec![]),

        (Phase::Checking(Work::Going), Event::Cancel) => (Phase::Checking(Work::Cancelling), vec![Effect::StopScript]),
        (Phase::Checking(_), Event::ScriptDone { .. }) => (Phase::Ended, vec![]),

        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use std::collections::{HashMap, HashSet, VecDeque};

    use super::*;

    const STARTS: [(Begin, bool); 6] =
        [(Begin::Preparing, false), (Begin::Preparing, true), (Begin::Waiting, false), (Begin::Waiting, true), (Begin::Running, false), (Begin::Exited, false)];

    fn events() -> Vec<Event> {
        vec![
            Event::Ready,
            Event::Launch,
            Event::Started,
            Event::Failed(Unstarted::failed("no")),
            Event::Cancel,
            Event::Timeout,
            Event::GraceOver,
            Event::Exited,
            Event::Finished { check: false },
            Event::Finished { check: true },
            Event::ScriptDone { passed: true, error: None },
            Event::ScriptDone { passed: false, error: None },
            Event::ScriptDone { passed: false, error: Some("exit 3".into()) },
        ]
    }

    struct Edge {
        from: Lifecycle,
        event: Event,
        to: Lifecycle,
        effects: Vec<Effect>,
    }

    struct Walk {
        start: Lifecycle,
        entry: Vec<Effect>,
        seen: HashSet<Lifecycle>,
        edges: Vec<Edge>,
    }

    fn walk(from: Begin, setup: bool) -> Walk {
        let (start, entry) = Lifecycle::start(from, setup);
        let mut walk = Walk { start: start.clone(), entry, seen: HashSet::from([start.clone()]), edges: Vec::new() };
        let mut queue = VecDeque::from([start]);
        while let Some(at) = queue.pop_front() {
            for event in events() {
                let mut to = at.clone();
                let effects = to.on(event.clone());
                if to == at {
                    assert!(effects.is_empty(), "{at:?} ignores {event:?} but acts on it");
                    continue;
                }
                if walk.seen.insert(to.clone()) {
                    queue.push_back(to.clone());
                }
                walk.edges.push(Edge { from: at.clone(), event, to, effects });
            }
        }
        walk
    }

    fn after(from: Begin, setup: bool, events: &[Event]) -> (Lifecycle, Vec<Effect>) {
        let (mut life, mut effects) = Lifecycle::start(from, setup);
        for event in events {
            effects.extend(life.on(event.clone()));
        }
        (life, effects)
    }

    #[test]
    fn a_plain_run_passes_through_every_phase() {
        let (life, effects) = after(Begin::Preparing, false, &[Event::Ready, Event::Launch, Event::Started, Event::Exited, Event::Finished { check: false }]);
        assert!(life.has_ended());
        assert_eq!(effects, [Effect::Launch, Effect::Finish(Ending::AgentEnded(None))]);
    }

    #[test]
    fn a_setup_command_runs_before_the_agent_and_a_check_after_it() {
        let passed = Event::ScriptDone { passed: true, error: None };
        let (life, effects) = after(
            Begin::Preparing,
            true,
            &[Event::Ready, Event::Launch, passed.clone(), Event::Started, Event::Exited, Event::Finished { check: true }, passed],
        );
        assert!(life.has_ended());
        assert_eq!(
            effects,
            [Effect::RunScript(ScriptKind::Setup), Effect::Launch, Effect::Finish(Ending::AgentEnded(None)), Effect::RunScript(ScriptKind::Check)]
        );
    }

    #[test]
    fn a_failed_setup_ends_the_run_before_the_agent_starts() {
        for (error, told) in [(None, SETUP_FAILED), (Some("exit 3".to_owned()), "exit 3")] {
            let (_, effects) = after(Begin::Waiting, true, &[Event::Launch, Event::ScriptDone { passed: false, error }]);
            let how = Unstarted::Failed { cause: Cause::SetupFailed, error: Some(told.into()) };
            assert_eq!(effects, [Effect::RunScript(ScriptKind::Setup), Effect::Finish(Ending::NeverStarted(how))]);
        }
    }

    #[test]
    fn cancelling_before_the_agent_exists_waits_for_what_is_under_way() {
        let cancelled = Effect::Finish(Ending::NeverStarted(Unstarted::Cancelled));
        let (life, effects) = after(Begin::Preparing, false, &[Event::Cancel]);
        assert_eq!((life.phase(), effects), (&Phase::Preparing(Work::Cancelling), vec![]));
        assert_eq!(after(Begin::Preparing, false, &[Event::Cancel, Event::Ready]).1, std::slice::from_ref(&cancelled));
        assert_eq!(after(Begin::Waiting, false, &[Event::Cancel]).1, std::slice::from_ref(&cancelled));
        let done = Event::ScriptDone { passed: true, error: None };
        assert_eq!(
            after(Begin::Waiting, true, &[Event::Launch, Event::Cancel, Event::Cancel, done]).1,
            [Effect::RunScript(ScriptKind::Setup), Effect::StopScript, cancelled]
        );
    }

    #[test]
    fn cancelling_while_the_agent_starts_stops_it_once_it_runs() {
        let (life, effects) = after(Begin::Waiting, false, &[Event::Launch, Event::Cancel, Event::Started]);
        assert_eq!(life.phase(), &Phase::Stopping(StopReason::Cancelled, Stopping::Asked));
        assert_eq!(effects, [Effect::Launch, Effect::AnnounceStop(StopReason::Cancelled), Effect::AskToStop]);
        let (_, effects) = after(Begin::Waiting, false, &[Event::Launch, Event::Cancel, Event::Failed(Unstarted::failed("gone"))]);
        assert_eq!(effects.last(), Some(&Effect::Finish(Ending::NeverStarted(Unstarted::failed("gone")))));
    }

    #[test]
    fn a_stubborn_agent_is_killed_once_and_the_first_reason_stands() {
        let (life, effects) =
            after(Begin::Running, false, &[Event::Timeout, Event::Cancel, Event::Timeout, Event::GraceOver, Event::GraceOver, Event::Exited, Event::Exited]);
        assert_eq!(life.phase(), &Phase::Finishing(Ending::AgentEnded(Some(StopReason::Timeout))));
        assert_eq!(
            effects,
            [Effect::AnnounceStop(StopReason::Timeout), Effect::AskToStop, Effect::Kill, Effect::Finish(Ending::AgentEnded(Some(StopReason::Timeout)))]
        );
    }

    #[test]
    fn every_reachable_phase_can_still_end() {
        for (from, setup) in STARTS {
            let walk = walk(from, setup);
            let mut back: HashMap<&Lifecycle, Vec<&Lifecycle>> = HashMap::new();
            for edge in &walk.edges {
                back.entry(&edge.to).or_default().push(&edge.from);
            }
            let mut arriving: HashSet<&Lifecycle> = walk.seen.iter().filter(|life| life.has_ended()).collect();
            assert_eq!(arriving.len(), 1);
            let mut pending = arriving.iter().copied().collect::<Vec<_>>();
            while let Some(at) = pending.pop() {
                for origin in back.get(at).into_iter().flatten() {
                    if arriving.insert(origin) {
                        pending.push(origin);
                    }
                }
            }
            assert_eq!(arriving.len(), walk.seen.len(), "{from:?} {setup}");
        }
    }

    #[test]
    fn no_event_leads_out_of_the_end() {
        for (from, setup) in STARTS {
            assert!(walk(from, setup).edges.iter().all(|edge| !edge.from.has_ended()));
        }
    }

    #[test]
    fn work_starts_only_where_it_belongs() {
        for (from, setup) in STARTS {
            let walk = walk(from, setup);
            for edge in &walk.edges {
                for effect in &edge.effects {
                    let right = match effect {
                        Effect::Launch => edge.to.phase == Phase::Starting(Work::Going) && !matches!(edge.from.phase, Phase::Starting(_)),
                        Effect::RunScript(ScriptKind::Setup) => setup && edge.from.is_waiting(),
                        Effect::RunScript(ScriptKind::Check) => edge.event == Event::Finished { check: true },
                        Effect::StopScript => {
                            edge.event == Event::Cancel && matches!(edge.from.phase, Phase::SettingUp(Work::Going) | Phase::Checking(Work::Going))
                        }
                        Effect::AnnounceStop(_) | Effect::AskToStop => {
                            !matches!(edge.from.phase, Phase::Stopping(..)) && matches!(edge.to.phase, Phase::Stopping(..))
                        }
                        Effect::Kill => edge.event == Event::GraceOver,
                        Effect::Finish(ending) => edge.to.phase == Phase::Finishing(ending.clone()) && !matches!(edge.from.phase, Phase::Finishing(_)),
                    };
                    assert!(right, "{effect:?} on {:?} from {:?}", edge.event, edge.from);
                }
            }
        }
    }

    #[test]
    fn a_run_finishes_exactly_once_on_every_way_to_the_end() {
        for (from, setup) in STARTS {
            let walk = walk(from, setup);
            let mut finished: HashMap<&Lifecycle, bool> = HashMap::from([(&walk.start, walk.entry.iter().any(|effect| matches!(effect, Effect::Finish(_))))]);
            let mut queue = VecDeque::from([&walk.start]);
            while let Some(at) = queue.pop_front() {
                let before = finished[at];
                for edge in walk.edges.iter().filter(|edge| &edge.from == at) {
                    let finishes = edge.effects.iter().filter(|effect| matches!(effect, Effect::Finish(_))).count();
                    assert!(finishes + usize::from(before) <= 1);
                    let after = before || finishes == 1;
                    assert!(after || !edge.to.has_ended());
                    match finished.insert(&edge.to, after) {
                        Some(known) => assert_eq!(known, after, "{:?}", edge.to),
                        None => queue.push_back(&edge.to),
                    }
                }
            }
        }
    }

    #[test]
    fn slots_are_held_from_the_first_command_to_the_last() {
        for (from, setup) in STARTS {
            for life in walk(from, setup).seen {
                let idle = matches!(life.phase, Phase::Preparing(_) | Phase::Waiting | Phase::Finishing(Ending::NeverStarted(_)) | Phase::Ended);
                assert_eq!(life.holds_slot(), !idle, "{life:?}");
                assert!(!life.is_followed() || life.holds_slot());
            }
        }
    }

    #[test]
    fn an_ending_without_an_agent_never_reports_an_agent_that_ran() {
        for (from, setup) in STARTS {
            let walk = walk(from, setup);
            for edge in &walk.edges {
                if let Phase::Finishing(ending) = &edge.to.phase
                    && edge.from.phase != edge.to.phase
                {
                    assert_eq!(matches!(ending, Ending::AgentEnded(_)), edge.from.is_followed(), "{:?} on {:?}", edge.from, edge.event);
                }
            }
        }
    }
}
