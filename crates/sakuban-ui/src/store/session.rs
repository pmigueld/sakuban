use rune::machine::{Attempt, Effects, Seq};
use sakuban_core::{AgentInfo, Run, ServerEvent, WorkspaceSnapshot};

#[derive(Clone, Debug, PartialEq)]
pub enum Reading {
    Idle,
    Opening { attempt: Attempt, replay: Vec<ServerEvent>, again: bool },
    Failed,
    Syncing { runs: Option<Attempt>, agents: Option<Attempt>, replay: Vec<ServerEvent>, again: bool },
    Settled,
    Refreshing { attempt: Attempt, replay: Vec<ServerEvent>, again: bool },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stream {
    pub up: bool,
    pub missed: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SessionEvent {
    Open,
    Load,
    SyncRuns,
    Connected(bool),
    Server(ServerEvent),
    Snapshot { attempt: Attempt, result: Result<Box<WorkspaceSnapshot>, String> },
    Runs { attempt: Attempt, result: Result<Vec<Run>, String> },
    Agents { attempt: Attempt, result: Result<Vec<AgentInfo>, String> },
}

#[derive(Clone, Debug, PartialEq)]
pub enum SessionEffect {
    ShowConnected(bool),
    ShowOpening,
    ShowFailed(String),
    ReadSnapshot(Attempt),
    ReadRuns(Attempt),
    ReadAgents(Attempt),
    Apply(ServerEvent),
    ApplySnapshot { snapshot: Box<WorkspaceSnapshot>, replay: Vec<ServerEvent>, first: bool },
    ApplyRuns { runs: Vec<Run>, replay: Vec<ServerEvent> },
    RunsUnread(String),
    ApplyAgents(Vec<AgentInfo>),
    AgentsUnread(String),
}

#[derive(Clone, Debug)]
pub struct Session {
    reads_runs: bool,
    stream: Stream,
    reading: Reading,
    seq: Seq,
}

impl Session {
    pub fn new(reads_runs: bool) -> Self {
        Self { reads_runs, stream: Stream::default(), reading: Reading::Idle, seq: Seq::new() }
    }

    pub fn reads_runs(&self) -> bool {
        self.reads_runs
    }

    pub fn stream(&self) -> Stream {
        self.stream
    }

    pub fn reading(&self) -> &Reading {
        &self.reading
    }

    pub fn at_rest(&self) -> bool {
        matches!(self.reading, Reading::Idle | Reading::Failed | Reading::Settled)
    }

    pub fn on(&mut self, event: SessionEvent) -> Effects<SessionEffect> {
        let mut effects = Effects::none();
        match event {
            SessionEvent::Open => self.open(&mut effects),
            SessionEvent::Load => match &mut self.reading {
                Reading::Idle | Reading::Failed => self.open(&mut effects),
                Reading::Settled | Reading::Syncing { .. } => self.refresh(&mut effects),
                Reading::Opening { again, .. } | Reading::Refreshing { again, .. } => *again = true,
            },
            SessionEvent::SyncRuns => match self.reading {
                Reading::Settled if self.reads_runs => self.sync(false, &mut effects),
                Reading::Syncing { again, .. } => self.sync(again, &mut effects),
                _ => {}
            },
            SessionEvent::Connected(up) => self.connected(up, &mut effects),
            SessionEvent::Server(event) => {
                if let (Some(replay), false) = (self.replay(), matches!(event, ServerEvent::RunEvent { .. })) {
                    replay.push(event.clone());
                }
                effects.push(SessionEffect::Apply(event));
            }
            SessionEvent::Snapshot { attempt, result } => self.snapshot(attempt, result, &mut effects),
            SessionEvent::Runs { attempt, result } => {
                if let Reading::Syncing { runs, replay, .. } = &mut self.reading
                    && *runs == Some(attempt)
                {
                    *runs = None;
                    effects.push(match result {
                        Ok(runs) => SessionEffect::ApplyRuns { runs, replay: replay.clone() },
                        Err(reason) => SessionEffect::RunsUnread(reason),
                    });
                    self.settle_when_synced(&mut effects);
                }
            }
            SessionEvent::Agents { attempt, result } => {
                if let Reading::Syncing { agents, .. } = &mut self.reading
                    && *agents == Some(attempt)
                {
                    *agents = None;
                    effects.push(match result {
                        Ok(agents) => SessionEffect::ApplyAgents(agents),
                        Err(reason) => SessionEffect::AgentsUnread(reason),
                    });
                    self.settle_when_synced(&mut effects);
                }
            }
        }
        effects
    }

    fn replay(&mut self) -> Option<&mut Vec<ServerEvent>> {
        match &mut self.reading {
            Reading::Opening { replay, .. } | Reading::Syncing { replay, .. } | Reading::Refreshing { replay, .. } => Some(replay),
            Reading::Idle | Reading::Failed | Reading::Settled => None,
        }
    }

    fn ask(&mut self) -> Attempt {
        if self.stream.up {
            self.stream.missed = false;
        }
        self.seq.next()
    }

    fn open(&mut self, effects: &mut Effects<SessionEffect>) {
        let attempt = self.ask();
        self.reading = Reading::Opening { attempt, replay: Vec::new(), again: false };
        effects.push(SessionEffect::ShowOpening);
        effects.push(SessionEffect::ReadSnapshot(attempt));
    }

    fn refresh(&mut self, effects: &mut Effects<SessionEffect>) {
        let attempt = self.ask();
        self.reading = Reading::Refreshing { attempt, replay: Vec::new(), again: false };
        effects.push(SessionEffect::ReadSnapshot(attempt));
    }

    fn sync(&mut self, again: bool, effects: &mut Effects<SessionEffect>) {
        let (runs, agents) = (self.seq.next(), self.seq.next());
        self.reading = Reading::Syncing { runs: Some(runs), agents: Some(agents), replay: Vec::new(), again };
        effects.push(SessionEffect::ReadRuns(runs));
        effects.push(SessionEffect::ReadAgents(agents));
    }

    fn settle(&mut self, again: bool, effects: &mut Effects<SessionEffect>) {
        self.reading = Reading::Settled;
        if again || (self.stream.missed && self.stream.up) {
            self.refresh(effects);
        }
    }

    fn settle_when_synced(&mut self, effects: &mut Effects<SessionEffect>) {
        if let Reading::Syncing { runs: None, agents: None, again, .. } = self.reading {
            self.settle(again, effects);
        }
    }

    fn connected(&mut self, up: bool, effects: &mut Effects<SessionEffect>) {
        if self.stream.up == up {
            return;
        }
        self.stream.up = up;
        effects.push(SessionEffect::ShowConnected(up));
        if !up {
            self.stream.missed = true;
        } else if self.reading == Reading::Failed {
            self.open(effects);
        } else if self.reading == Reading::Settled {
            self.settle(false, effects);
        }
    }

    fn snapshot(&mut self, answered: Attempt, result: Result<Box<WorkspaceSnapshot>, String>, effects: &mut Effects<SessionEffect>) {
        let (replay, again, first) = match &mut self.reading {
            Reading::Opening { attempt, replay, again } if *attempt == answered => (std::mem::take(replay), *again, true),
            Reading::Refreshing { attempt, replay, again } if *attempt == answered => (std::mem::take(replay), *again, false),
            _ => return,
        };
        match result {
            Ok(snapshot) => {
                effects.push(SessionEffect::ApplySnapshot { snapshot, replay, first });
                if self.reads_runs {
                    self.sync(again, effects);
                } else {
                    self.settle(again, effects);
                }
            }
            Err(reason) if first => {
                self.reading = Reading::Failed;
                effects.push(SessionEffect::ShowFailed(reason));
            }
            Err(_) => self.settle(again, effects),
        }
    }
}
