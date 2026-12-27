use std::collections::BTreeMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

use sakuban_core::ScriptResult;

use super::clock;
use super::files;
use super::processes::{self, Ask};
use super::store::plain;
use super::wrapper::outcome;
use crate::agents::without_credentials;
use crate::context::ScriptConfig;

const GROUP_POLL: Duration = Duration::from_millis(25);
const LEFTOVER_WAIT: Duration = Duration::from_secs(2);
const LEFTOVER_ERROR: &str = "Some of what it started could not be stopped";
const TAIL_BYTES: u64 = 65_536;
const TAIL_LINES: usize = 40;
const TAIL_UNITS: usize = 4000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Because {
    Cancelled,
    Shutdown,
    TimeUp,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Exit {
    pub code: Option<i32>,
    pub signal: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Force {
    Asked,
    Killed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Leftovers {
    Gone,
    LeftBehind,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Ending {
    CouldNotStart(String),
    Ran { exit: Exit, stopped: Option<Because>, leftovers: Leftovers },
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Phase {
    Starting { stop: Option<Because> },
    Running { pid: u32 },
    Stopping { pid: u32, because: Because, force: Force },
    Reaping { pid: u32, exit: Exit, stopped: Option<Because>, force: Force },
    Ended(Ending),
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Event {
    Started { pid: u32 },
    Failed(String),
    Exited(Exit),
    GroupGone,
    Stop(Because),
    TimeUp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Effect {
    Ask { pid: u32 },
    Kill { pid: u32 },
}

pub fn on(phase: &Phase, event: Event) -> Option<(Phase, Option<Effect>)> {
    let ask = |pid: u32| Some(Effect::Ask { pid });
    let kill = |pid: u32| Some(Effect::Kill { pid });
    let stopping = |pid: u32, because: Because| (Phase::Stopping { pid, because, force: Force::Asked }, ask(pid));
    Some(match (phase, event) {
        (Phase::Starting { stop: None }, Event::Started { pid }) => (Phase::Running { pid }, None),
        (Phase::Starting { stop: Some(because) }, Event::Started { pid }) => stopping(pid, *because),
        (Phase::Starting { .. }, Event::Failed(error)) => (Phase::Ended(Ending::CouldNotStart(error)), None),
        (Phase::Starting { stop: None }, Event::Stop(because)) => (Phase::Starting { stop: Some(because) }, None),

        (Phase::Running { pid }, Event::TimeUp) => stopping(*pid, Because::TimeUp),
        (Phase::Running { pid }, Event::Stop(because)) => stopping(*pid, because),
        (Phase::Running { pid }, Event::Exited(exit)) => (Phase::Reaping { pid: *pid, exit, stopped: None, force: Force::Asked }, ask(*pid)),

        (Phase::Stopping { pid, because, force: Force::Asked }, Event::TimeUp) => {
            (Phase::Stopping { pid: *pid, because: *because, force: Force::Killed }, kill(*pid))
        }
        (Phase::Stopping { pid, because, .. }, Event::Exited(exit)) => {
            (Phase::Reaping { pid: *pid, exit, stopped: Some(*because), force: Force::Asked }, ask(*pid))
        }

        (Phase::Reaping { exit, stopped, .. }, Event::GroupGone) => {
            (Phase::Ended(Ending::Ran { exit: exit.clone(), stopped: *stopped, leftovers: Leftovers::Gone }), None)
        }
        (Phase::Reaping { pid, exit, stopped, force: Force::Asked }, Event::TimeUp) => {
            (Phase::Reaping { pid: *pid, exit: exit.clone(), stopped: *stopped, force: Force::Killed }, kill(*pid))
        }
        (Phase::Reaping { exit, stopped, force: Force::Killed, .. }, Event::TimeUp) => {
            (Phase::Ended(Ending::Ran { exit: exit.clone(), stopped: *stopped, leftovers: Leftovers::LeftBehind }), None)
        }

        _ => return None,
    })
}

#[derive(Clone, Copy, Debug)]
pub struct Limits {
    pub time: Duration,
    pub grace: Duration,
}

impl Limits {
    pub const fn of(self, phase: &Phase) -> Option<Duration> {
        match phase {
            Phase::Running { .. } => Some(self.time),
            Phase::Stopping { force: Force::Asked, .. } | Phase::Reaping { force: Force::Asked, .. } => Some(self.grace),
            Phase::Reaping { force: Force::Killed, .. } => Some(LEFTOVER_WAIT),
            Phase::Starting { .. } | Phase::Stopping { force: Force::Killed, .. } | Phase::Ended(_) => None,
        }
    }
}

pub fn error_of(ending: &Ending, timeout_minutes: f64) -> Option<String> {
    match ending {
        Ending::CouldNotStart(error) => Some(format!("The command could not be started: {error}")),
        Ending::Ran { stopped: Some(Because::TimeUp), .. } => Some(format!("Stopped after {timeout_minutes} minutes")),
        Ending::Ran { stopped: Some(Because::Cancelled), .. } => Some("Stopped".into()),
        Ending::Ran { stopped: Some(Because::Shutdown), .. } => Some(shutdown_error()),
        Ending::Ran { leftovers: Leftovers::LeftBehind, .. } => Some(LEFTOVER_ERROR.into()),
        Ending::Ran { .. } => None,
    }
}

pub fn shutdown_error() -> String {
    "Sakuban stopped while it was running".into()
}

pub fn has_passed(ending: &Ending) -> bool {
    matches!(ending, Ending::Ran { exit: Exit { code: Some(0), .. }, stopped: None, .. })
}

#[derive(Clone, Debug)]
pub struct ScriptOptions {
    pub config: ScriptConfig,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    pub log_file: PathBuf,
    pub grace: Duration,
}

pub struct ScriptHandle {
    pub started: ScriptResult,
    orders: Sender<Event>,
}

impl ScriptHandle {
    pub fn stop(&self, because: Because) {
        let _ = self.orders.send(Event::Stop(because));
    }
}

pub fn start_script(
    options: ScriptOptions,
    on_spawn: impl FnOnce(u32) -> Result<(), String> + Send + 'static,
    on_done: impl FnOnce(ScriptResult) + Send + 'static,
) -> ScriptHandle {
    let started = ScriptResult {
        command: without_credentials(&options.config.command),
        started_at: clock::now(),
        finished_at: None,
        exit_code: None,
        signal: None,
        passed: false,
        error: None,
        output_tail: String::new(),
    };
    let (orders, events) = mpsc::channel();
    let (handle, sender) = (ScriptHandle { started: started.clone(), orders: orders.clone() }, orders);
    thread::spawn(move || {
        let (mut phase, mut offset) = (Phase::Starting { stop: None }, 0);
        let first = match spawn(&options, &mut offset, on_spawn) {
            Ok(mut child) => {
                let pid = child.id();
                thread::spawn(move || {
                    let exit = child.wait().map_or(Exit { code: None, signal: None }, |status| {
                        let (code, signal) = outcome(&status);
                        Exit { code, signal }
                    });
                    let _ = sender.send(Event::Exited(exit));
                });
                Event::Started { pid }
            }
            Err(error) => Event::Failed(error),
        };
        let limits = Limits { time: minutes(options.config.timeout_minutes), grace: options.grace };
        let mut deadline = None;
        let mut arrived = Some(first);
        let ending = loop {
            if let Some((next, effect)) = arrived.take().and_then(|event| on(&phase, event)) {
                match effect {
                    Some(Effect::Ask { pid }) => processes::ask_group(pid, Ask::Stop),
                    Some(Effect::Kill { pid }) => processes::ask_group(pid, Ask::Kill),
                    None => {}
                }
                deadline = limits.of(&next).and_then(|wait| Instant::now().checked_add(wait));
                phase = next;
            }
            if let Phase::Ended(ending) = phase {
                break ending;
            }
            arrived = wait_for(&phase, deadline, &events);
        };
        on_done(ScriptResult {
            finished_at: Some(clock::now()),
            passed: has_passed(&ending),
            error: error_of(&ending, options.config.timeout_minutes),
            output_tail: output_tail(&options.log_file, offset),
            exit_code: match &ending {
                Ending::Ran { exit, .. } => exit.code,
                Ending::CouldNotStart(_) => None,
            },
            signal: match ending {
                Ending::Ran { exit, .. } => exit.signal,
                Ending::CouldNotStart(_) => None,
            },
            ..started
        });
    });
    handle
}

fn wait_for(phase: &Phase, deadline: Option<Instant>, events: &mpsc::Receiver<Event>) -> Option<Event> {
    let reaping = match phase {
        Phase::Reaping { pid, .. } if !processes::group_alive(*pid) => return Some(Event::GroupGone),
        Phase::Reaping { .. } => Some(GROUP_POLL),
        _ => None,
    };
    let left = deadline.map(|at| at.saturating_duration_since(Instant::now()));
    if left == Some(Duration::ZERO) {
        return Some(Event::TimeUp);
    }
    match left.into_iter().chain(reaping).min() {
        Some(patience) => match events.recv_timeout(patience) {
            Ok(event) => Some(event),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) => {
                thread::sleep(patience);
                None
            }
        },
        None => events.recv().ok(),
    }
}

pub fn minutes(minutes: f64) -> Duration {
    Duration::try_from_secs_f64(minutes * 60.0).unwrap_or(Duration::MAX)
}

fn spawn(options: &ScriptOptions, offset: &mut u64, on_spawn: impl FnOnce(u32) -> Result<(), String> + Send) -> Result<Child, String> {
    let told = |error: std::io::Error| plain(&error);
    let mut log = files::append(&options.log_file).map_err(told)?;
    log.write_all(format!("$ {}\n", without_credentials(&options.config.command).join(" ")).as_bytes()).map_err(told)?;
    *offset = log.metadata().map_err(told)?.len();
    let (program, args) = options.config.command.split_first().ok_or("there is no command")?;
    let mut command = Command::new(program);
    command.args(args).current_dir(&options.cwd).env_clear().envs(&options.env);
    command.stdin(Stdio::null()).stdout(log.try_clone().map_err(told)?).stderr(log);
    processes::detach(&mut command);
    let on_record = |pid| on_spawn(pid).map_err(|error| format!("its process could not be put on record: {error}"));
    processes::spawn_once_on_record(&mut command, on_record).map_err(|error| format!("{program}: {error}"))
}

fn output_tail(file: &Path, offset: u64) -> String {
    let read = || -> std::io::Result<Vec<u8>> {
        let mut file = files::open(file)?;
        let end = file.metadata()?.len();
        let start = offset.max(end.saturating_sub(TAIL_BYTES));
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.take(end.saturating_sub(start)).read_to_end(&mut bytes)?;
        Ok(bytes)
    };
    let bytes = read().unwrap_or_default();
    let text = String::from_utf8_lossy(&bytes);
    let mut lines = text.split('\n').collect::<Vec<_>>();
    let last = lines.len() - 1;
    for line in &mut lines[..last] {
        *line = line.strip_suffix('\r').unwrap_or(line);
    }
    if lines.last() == Some(&"") {
        lines.pop();
    }
    let tail = lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n");
    let units = tail.encode_utf16().collect::<Vec<_>>();
    if units.len() > TAIL_UNITS { String::from_utf16_lossy(&units[units.len() - TAIL_UNITS..]) } else { tail }
}

#[cfg(test)]
mod tests {
    use std::collections::{HashSet, VecDeque};

    use super::*;

    const PID: u32 = 4242;

    fn exit(code: i32) -> Exit {
        Exit { code: Some(code), signal: None }
    }

    fn events() -> Vec<Event> {
        vec![
            Event::Started { pid: PID },
            Event::Failed("no such file".into()),
            Event::Exited(exit(0)),
            Event::Exited(Exit { code: None, signal: Some("SIGTERM".into()) }),
            Event::GroupGone,
            Event::Stop(Because::Cancelled),
            Event::Stop(Because::Shutdown),
            Event::TimeUp,
        ]
    }

    type Step = (Phase, Event, Phase, Option<Effect>);

    fn walk() -> (HashSet<Phase>, Vec<Step>) {
        let start = Phase::Starting { stop: None };
        let (mut seen, mut queue, mut edges) = (HashSet::from([start.clone()]), VecDeque::from([start]), Vec::new());
        while let Some(at) = queue.pop_front() {
            for event in events() {
                let Some((to, effect)) = on(&at, event.clone()) else { continue };
                assert_ne!(to, at, "{event:?} leads nowhere");
                if seen.insert(to.clone()) {
                    queue.push_back(to.clone());
                }
                edges.push((at.clone(), event, to, effect));
            }
        }
        (seen, edges)
    }

    fn after(events: &[Event]) -> (Phase, Vec<Effect>) {
        let (mut phase, mut effects) = (Phase::Starting { stop: None }, Vec::new());
        for event in events {
            if let Some((next, effect)) = on(&phase, event.clone()) {
                phase = next;
                effects.extend(effect);
            }
        }
        (phase, effects)
    }

    #[test]
    fn a_command_that_ends_still_has_its_group_stopped() {
        let (phase, effects) = after(&[Event::Started { pid: PID }, Event::Exited(exit(0)), Event::GroupGone]);
        let Phase::Ended(ending) = phase else { panic!("{phase:?}") };
        assert!(has_passed(&ending));
        assert_eq!((error_of(&ending, 5.0), effects), (None, vec![Effect::Ask { pid: PID }]));
    }

    #[test]
    fn a_stop_asked_before_the_command_exists_is_kept_and_the_first_one_counts() {
        let (phase, effects) = after(&[Event::Stop(Because::Cancelled), Event::Stop(Because::Shutdown), Event::Started { pid: PID }]);
        assert_eq!(phase, Phase::Stopping { pid: PID, because: Because::Cancelled, force: Force::Asked });
        assert_eq!(effects, [Effect::Ask { pid: PID }]);
    }

    #[test]
    fn a_command_past_its_time_is_asked_killed_once_and_reported() {
        let (phase, effects) = after(&[
            Event::Started { pid: PID },
            Event::TimeUp,
            Event::TimeUp,
            Event::TimeUp,
            Event::Stop(Because::Cancelled),
            Event::Exited(exit(0)),
            Event::GroupGone,
        ]);
        let Phase::Ended(ending) = phase else { panic!("{phase:?}") };
        assert!(!has_passed(&ending));
        assert_eq!(error_of(&ending, 0.5).as_deref(), Some("Stopped after 0.5 minutes"));
        assert_eq!(effects, [Effect::Ask { pid: PID }, Effect::Kill { pid: PID }, Effect::Ask { pid: PID }]);
    }

    #[test]
    fn what_survives_the_kill_is_reported_even_when_the_command_passed() {
        let (phase, effects) = after(&[Event::Started { pid: PID }, Event::Exited(exit(0)), Event::TimeUp, Event::TimeUp]);
        let Phase::Ended(ending) = phase else { panic!("{phase:?}") };
        assert_eq!((has_passed(&ending), error_of(&ending, 5.0).as_deref()), (true, Some(LEFTOVER_ERROR)));
        assert_eq!(effects, [Effect::Ask { pid: PID }, Effect::Kill { pid: PID }]);
    }

    #[test]
    fn a_command_ends_once_and_only_its_own_group_is_touched() {
        let (seen, edges) = walk();
        assert!(edges.iter().all(|(from, ..)| !matches!(from, Phase::Ended(_))));
        for (from, event, to, effect) in &edges {
            match effect {
                Some(Effect::Ask { pid } | Effect::Kill { pid }) => {
                    assert_eq!(*pid, PID);
                    assert!(matches!(to, Phase::Stopping { .. } | Phase::Reaping { .. }), "{from:?} {event:?}");
                }
                None => assert!(!matches!(to, Phase::Stopping { .. } | Phase::Reaping { .. }), "{from:?} {event:?}"),
            }
        }
        for phase in &seen {
            let waits = Limits { time: Duration::from_secs(60), grace: Duration::from_secs(5) }.of(phase).is_some();
            let bounded = !matches!(phase, Phase::Starting { .. } | Phase::Stopping { force: Force::Killed, .. } | Phase::Ended(_));
            assert_eq!(waits, bounded, "{phase:?}");
        }
    }

    #[test]
    fn every_phase_can_reach_the_end() {
        let (seen, edges) = walk();
        let mut arriving = seen.iter().filter(|phase| matches!(phase, Phase::Ended(_))).collect::<HashSet<_>>();
        loop {
            let more = edges.iter().filter(|(from, _, to, _)| arriving.contains(to) && !arriving.contains(from)).map(|(from, ..)| from).collect::<Vec<_>>();
            if more.is_empty() {
                break;
            }
            arriving.extend(more);
        }
        assert_eq!(arriving.len(), seen.len());
    }

    #[test]
    fn the_tail_keeps_the_last_lines_and_drops_what_came_before_the_command() {
        let file = std::env::temp_dir().join(format!("sakuban-tail-{}", clock::uuid()));
        let old = "from an earlier try\n";
        let lines = (1..=50).map(|n| format!("line {n}\r\n")).collect::<String>();
        std::fs::write(&file, format!("{old}{lines}")).unwrap();
        let tail = output_tail(&file, old.len() as u64);
        std::fs::write(&file, "é".repeat(5000)).unwrap();
        let long = output_tail(&file, 0);
        std::fs::remove_file(&file).unwrap();
        assert_eq!((tail.lines().count(), tail.lines().next(), tail.lines().last()), (40, Some("line 11"), Some("line 50")));
        assert_eq!(long, "é".repeat(4000));
        assert_eq!(output_tail(&file, 0), "");
    }
}
