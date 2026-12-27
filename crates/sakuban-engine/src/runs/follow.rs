use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{self, PipeWriter, Write};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::thread;
use std::time::{Duration, Instant};

use sakuban_core::{ApiError, Run, RunEndReason, RunEnding, RunEventKind, RunIsolation, RunOutcome, RunStatus};

use super::checkout::{Checkout, folder_in};
use super::desk::{Desk, Flight, Landing, Link, Output, Report, complain, on_a_thread};
use super::ending::{Facts, judge};
use super::engine::RunStep;
use super::lifecycle::{Begin, Event, StopReason, Unstarted};
use super::origin::Stage;
use super::output::{LineReader, last_lines};
use super::processes::{self, Ask, Process};
use super::store::{ExitInfo, ProcInfo, RunPaths, RunText, plain, read_json, remove_quietly};
use super::unsaved::{Kept, changed_in};
use super::{clock, files, scripts, work, wrapper};
use crate::agents::{Detected, LaunchInput, LaunchIsolation, ReadBackInput, ReadBackOutcome, agent_env, agent_specs, get_agent, without_credentials};
use crate::context::{Context, ParserKind};
use crate::git::{RepoPaths, repository_paths};
use crate::parsers::{AgentParser, ParsedEvent, create_parser};
use crate::places::PlaceLaunch;
use crate::{Fallible, failed};

const READ_LIMIT: usize = 4 * 1024 * 1024;
const STDERR_EVENTS: usize = 400;
const QUICK: Duration = Duration::from_millis(40);
const QUIET: Duration = Duration::from_millis(250);
const LINGER: Duration = Duration::from_millis(500);
const SESSION_SLACK_MS: i64 = 250;

pub(crate) enum Order {
    Exited(ExitInfo),
    Finish(Option<StopReason>, Landing),
    Leave,
}

enum Leader {
    Child,
    Adopted(Process),
    Gone,
}

enum Lingering {
    No,
    Since(Instant),
    Asked,
}

enum Watching {
    UntilTheLimit(Option<Instant>),
    PastTheLimit,
    Ended,
}

pub(crate) struct Follow {
    link: Link,
    id: String,
    parser: Box<dyn AgentParser>,
    paths: RunPaths,
    pid: u32,
    process: Option<Process>,
    leader: Leader,
    exited: Option<ExitInfo>,
    lingering: Lingering,
    out: LineReader,
    err: LineReader,
    stderr_events: usize,
    limit: Option<Instant>,
    orders: Receiver<Order>,
}

pub(crate) struct Recovered {
    pub run: Run,
    pub proc: Option<ProcInfo>,
    pub process: Option<Process>,
    pub parser: Box<dyn AgentParser>,
    pub paths: RunPaths,
    pub offsets: (u64, u64),
}

pub(crate) fn parser_kind(ctx: &Context, agent_id: &str) -> ParserKind {
    agent_specs(ctx).iter().find(|spec| spec.id == agent_id).map_or(ParserKind::Text, |spec| spec.adapter.parser())
}

pub(crate) fn start_agent(link: &Link, id: &str, landing: Landing) {
    let (worker, run) = (link.clone(), id.to_owned());
    let started = on_a_thread("sakuban-run", move || {
        let launched = catch_unwind(AssertUnwindSafe(|| launch(&worker, &run))).unwrap_or_else(|_| Err(failed("Sakuban made a mistake")));
        drop(landing);
        match launched {
            Ok(follow) => {
                worker.tell(&run, Event::Started);
                follow.go_carefully();
            }
            Err(ApiError::Refused(why)) => worker.tell(&run, Event::Failed(Unstarted::failed(why))),
            Err(error) => worker.tell(&run, Event::Failed(Unstarted::failed(format!("The agent could not be started: {error}")))),
        }
    });
    if let Err(error) = started {
        link.tell(id, Event::Failed(Unstarted::failed(format!("The agent could not be started: {error}"))));
    }
}

fn refused(text: impl Into<String>) -> ApiError {
    ApiError::Refused(text.into())
}

fn stop_place_quietly(link: &Link, id: &str, isolation: &RunIsolation) {
    if let Err(error) = link.shared.places.stop(link.ctx(), isolation) {
        complain(id, "its place could not be stopped", &error);
    }
}

pub(crate) const fn mode_of(isolation: &RunIsolation) -> &'static str {
    match isolation {
        RunIsolation::Container { .. } => "container",
        RunIsolation::Sandbox { .. } => "sandbox",
    }
}

fn prepare_place(link: &Link, run: &Run, repo: Option<&RepoPaths>, executable: &Path) -> Fallible<Option<PlaceLaunch>> {
    let Some(isolation) = &run.isolation else { return Ok(None) };
    let repo = repo.ok_or_else(|| refused("The repository is missing."))?;
    link.shared.places.prepare(link.ctx(), repo, run, isolation, executable, &repo.prefix).map(Some).map_err(|error| {
        stop_place_quietly(link, &run.id, isolation);
        refused(format!("The run’s {} could not be started: {error}", mode_of(isolation)))
    })
}

fn size_of(file: &Path) -> u64 {
    fs::symlink_metadata(file).map_or(0, |info| info.len())
}

fn own_folder(link: &Link, run: &Run, repo: Option<&RepoPaths>, prefix: &str) -> Fallible<PathBuf> {
    let origin = work::own(link, run)?;
    let folder = Checkout::of(&origin, repo).on_branch(|git| folder_in(git.folder(), prefix));
    folder.map_err(|error| refused(format!("The agent was not started: {error}")))
}

fn launch(link: &Link, id: &str) -> Fallible<Follow> {
    let ctx = link.ctx();
    let not_waiting = || refused("The run is no longer waiting to start.");
    let run = link.run(id)?.filter(|run| run.status == RunStatus::Queued).ok_or_else(not_waiting)?;

    let agent = get_agent(ctx, &run.agent_id).ok();
    let reason = agent.as_ref().and_then(|agent| agent.info.reason.clone()).unwrap_or_else(|| "it is no longer configured".into());
    let unavailable = || refused(format!("{} is not available: {reason}", run.agent_label));
    let Detected { spec, info, executable } = agent.ok_or_else(unavailable)?;
    let executable = executable.filter(|_| info.available).ok_or_else(unavailable)?;

    let repo = repository_paths(&ctx.root)?;
    let prefix = repo.as_ref().map_or("", |repo| repo.prefix.as_str());
    let worktree = work::worktree_at(&run).ok_or_else(|| refused("The run’s worktree is missing."))?;
    let cwd = match &run.isolation {
        Some(_) => crate::context::normal(&worktree.join(prefix)),
        None => own_folder(link, &run, repo.as_ref(), prefix)?,
    };

    if let Some(parent) = run.parent_run_id.clone()
        && let Some(collected) = link.look(move |desk| desk.landing_of(Flight::Collecting, &parent))?
    {
        let _ = collected.recv();
    }
    let place = prepare_place(link, &run, repo.as_ref(), &executable)?;
    if !link.look(|desk| desk.is_open() && desk.is_owner())? {
        if let (Some(_), Some(isolation)) = (&place, &run.isolation) {
            stop_place_quietly(link, id, isolation);
        }
        return Err(refused("Sakuban stopped before the agent could be started."));
    }

    let run_id = id.to_owned();
    let (paths, prompt) = link.ask(move |desk| Ok((desk.store.paths(&run_id)?, desk.store.read_text(&run_id, RunText::Context))))?;
    let session_dir = ctx.state_dir.join("pi-sessions");
    if place.is_none() {
        make_private(&session_dir)?;
    }
    let input = LaunchInput {
        model: run.model.clone(),
        effort: run.effort.clone(),
        session_id: run.session_id.clone(),
        resume: run.parent_run_id.is_some(),
        prompt_file: paths.context.clone(),
        prompt: prompt.unwrap_or_default(),
        isolation: place.as_ref().map_or(LaunchIsolation::Off { session_dir: Some(session_dir) }, |place| place.isolation.clone()),
    };
    let plan = spec.adapter.build_launch(&spec, &input).map_err(|error| refused(error.to_string()))?;
    let program = executable.to_string_lossy().into_owned();
    let wrapped = |argv: &[String]| match &place {
        Some(place) => place.wrap.argv(argv),
        None => std::iter::once(program.clone()).chain(argv.iter().skip(1).cloned()).collect(),
    };
    let (argv, display) = (wrapped(&plan.argv), wrapped(&plan.display));
    let agent_cwd = place.as_ref().map_or(&cwd, |place| &place.cwd);

    let mut env = agent_env(id, agent_cwd);
    env.extend(spec.adapter.env().iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())));
    env.extend(place.iter().flat_map(|place| place.env.clone()));
    let offsets = (size_of(&paths.stdout), size_of(&paths.stderr));
    let child = spawn(link, &paths, &argv, plan.stdin, agent_cwd, &env);
    let (child, mut go) = child.map_err(|error| refused(format!("The agent could not be started: {error}")))?;

    let pid = child.id();
    let start_time = processes::start_time(pid, true);
    let process = Process::started_as(pid, start_time.as_deref());
    let proc = ProcInfo { pid, start_time, spawned_at: clock::now(), stdout_offset: offsets.0, stderr_offset: offsets.1 };
    let (sender, orders) = mpsc::channel();
    reap(child, sender.clone());
    let follow = Follow {
        link: link.clone(),
        id: id.to_owned(),
        parser: create_parser(spec.adapter.parser()),
        out: LineReader::new(paths.stdout.clone(), offsets.0),
        err: LineReader::new(paths.stderr.clone(), offsets.1),
        paths,
        pid,
        process: process.clone(),
        leader: Leader::Child,
        exited: None,
        lingering: Lingering::No,
        stderr_events: 0,
        limit: Instant::now().checked_add(scripts::minutes(ctx.user.run_timeout_minutes)),
        orders,
    };
    let model = run.model.as_ref().map(|model| format!(" ({model})")).unwrap_or_default();
    let place = place.map_or_else(|| format!("in {}", cwd.display()), |place| place.place);
    let told = format!("Started {}{model} {place}", run.agent_label);
    let run_id = id.to_owned();
    link.ask(move |desk| {
        desk.store.write_proc(&run_id, &proc)?;
        desk.store.note(&run_id, |origin| origin.stage = Stage::Begun).inspect_err(|_| drop(desk.store.remove_proc(&run_id)))?;
        desk.track(&run_id, pid, process, Some(proc), sender);
        if let Some(run) = desk.store.get_mut(&run_id) {
            run.status = RunStatus::Running;
            run.started_at = Some(clock::now());
            run.command = without_credentials(&display);
        }
        if let Err(error) = desk.store.save(&run_id) {
            complain(&run_id, "its record could not be saved", &error);
        }
        desk.status(&run_id, told, false);
        desk.publish(&run_id);
        Ok(())
    })?;
    let _ = go.write_all(b"g");
    Ok(follow)
}

fn make_private(dir: &Path) -> Fallible<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir).map_err(|error| failed(format!("{}: {}", dir.display(), plain(&error))))
}

fn output(file: &Path) -> io::Result<File> {
    files::append(file).map_err(|error| io::Error::other(format!("{}: {}", file.display(), plain(&error))))
}

fn spawn(
    link: &Link,
    paths: &RunPaths,
    argv: &[String],
    takes_input: bool,
    cwd: &Path,
    env: &std::collections::BTreeMap<String, String>,
) -> Result<(Child, PipeWriter), String> {
    remove_quietly(&paths.exit).map_err(|error| error.to_string())?;
    let start = || -> io::Result<(Child, PipeWriter)> {
        let (program, before) = link.shared.wrapper.split_first().ok_or_else(|| io::Error::other("there is no wrapper"))?;
        let mut command = Command::new(program);
        command.args(before).arg(&paths.exit).args(argv).current_dir(cwd).env_clear().envs(env);
        command.stdin(if takes_input { Stdio::from(files::open(&paths.context)?) } else { Stdio::null() });
        command.stdout(output(&paths.stdout)?).stderr(output(&paths.stderr)?);
        processes::detach(&mut command);
        let (waits, go) = io::pipe()?;
        let handed = processes::hand_down(&mut command, &waits);
        command.env(wrapper::GO, handed.to_string());
        Ok((command.spawn()?, go))
    };
    start().map_err(|error| plain(&error))
}

fn reap(mut child: Child, orders: Sender<Order>) {
    let waiting = move || {
        let ended = child.wait().map_or_else(
            |error| ExitInfo { error: Some(plain(&error)), ..ExitInfo::default() },
            |status| {
                let (code, signal) = wrapper::outcome(&status);
                ExitInfo { code, signal, ..ExitInfo::default() }
            },
        );
        let _ = orders.send(Order::Exited(ExitInfo { at: Some(clock::now()), ..ended }));
    };
    let _ = thread::Builder::new().name("sakuban-reaper".into()).stack_size(128 * 1024).spawn(waiting);
}

pub(crate) fn follow_again(link: &Link, recovered: Recovered) -> Fallible<Option<Receiver<()>>> {
    let Recovered { run, proc, process, parser, paths, offsets } = recovered;
    let started = run.started_at.as_deref().and_then(clock::parse).unwrap_or_else(clock::now_ms);
    let spent = Duration::from_millis(u64::try_from(clock::now_ms() - started).unwrap_or(0));
    let left = scripts::minutes(link.ctx().user.run_timeout_minutes).saturating_sub(spent);
    let (sender, orders) = mpsc::channel();
    let pid = proc.as_ref().map_or(0, |proc| proc.pid);
    let follow = Follow {
        link: link.clone(),
        id: run.id.clone(),
        parser,
        out: LineReader::new(paths.stdout.clone(), offsets.0),
        err: LineReader::new(paths.stderr.clone(), offsets.1),
        paths,
        pid,
        process: process.clone(),
        leader: process.clone().map_or(Leader::Gone, Leader::Adopted),
        exited: None,
        lingering: Lingering::No,
        stderr_events: 0,
        limit: Instant::now().checked_add(left),
        orders,
    };
    let id = run.id;
    let collected = link.look(move |desk| {
        let from = if process.is_some() { Begin::Running } else { Begin::Exited };
        desk.track(&id, pid, process, proc, sender);
        if from == Begin::Running {
            desk.status(&id, "Sakuban restarted; following this run again", false);
        }
        drop(desk.begin(&id, from, false));
        desk.landing_of(Flight::Collecting, &id)
    })?;
    (link.shared.step)(RunStep::FollowAgain);
    on_a_thread("sakuban-run", move || follow.go_carefully())?;
    Ok(collected)
}

impl Follow {
    fn go_carefully(self) {
        let (link, id) = (self.link.clone(), self.id.clone());
        if catch_unwind(AssertUnwindSafe(|| self.go())).is_err() {
            let _ = link.look(move |desk| desk.give_up(&id, "Sakuban made a mistake while following this run, so it was stopped".into()));
        }
    }

    fn go(mut self) {
        let mut watching = if matches!(self.leader, Leader::Gone) { Watching::Ended } else { Watching::UntilTheLimit(self.limit) };
        let mut pause = QUICK;
        loop {
            if !matches!(watching, Watching::Ended) {
                pause = match self.read_some() {
                    0 => pause.max(QUICK).mul_f32(1.5).min(QUIET),
                    read if read < READ_LIMIT => QUICK,
                    _ => Duration::ZERO,
                };
                if self.has_ended() {
                    self.link.tell(&self.id, Event::Exited);
                    watching = Watching::Ended;
                }
            }
            let left = match watching {
                Watching::UntilTheLimit(Some(limit)) => limit.saturating_duration_since(Instant::now()),
                Watching::UntilTheLimit(None) | Watching::PastTheLimit | Watching::Ended => Duration::MAX,
            };
            if left.is_zero() {
                self.link.tell(&self.id, Event::Timeout);
                watching = Watching::PastTheLimit;
            }
            let order = match watching {
                Watching::Ended => self.orders.recv().map_err(|_| RecvTimeoutError::Disconnected),
                _ => self.orders.recv_timeout(pause.min(left)),
            };
            match order {
                Ok(Order::Exited(exit)) => self.exited = Some(exit),
                Ok(Order::Finish(stop, landing)) => return self.finish(stop, landing),
                Err(RecvTimeoutError::Timeout) => {}
                Ok(Order::Leave) | Err(RecvTimeoutError::Disconnected) => return,
            }
        }
    }

    fn has_ended(&mut self) -> bool {
        let ended = match &self.leader {
            Leader::Child => self.exited.is_some(),
            Leader::Adopted(process) => !process.is_running(),
            Leader::Gone => true,
        };
        if !ended {
            self.see_off_a_wrapper_that_lingers();
        }
        ended
    }

    fn see_off_a_wrapper_that_lingers(&mut self) {
        self.lingering = match self.lingering {
            Lingering::No if self.paths.exit.exists() => Lingering::Since(Instant::now()),
            Lingering::Since(at) if at.elapsed() > LINGER => {
                self.stop_the_rest();
                Lingering::Asked
            }
            _ => return,
        };
    }

    fn recorded_exit(&self) -> Option<ExitInfo> {
        let id = self.id.clone();
        let is_earlier = || self.link.look(move |desk| desk.store.is_earlier(&id)).unwrap_or(false);
        let earlier = || is_earlier().then(|| files::read(&self.paths.earlier_exit).ok()).flatten();
        read_json(&self.paths.exit).or_else(|| serde_json::from_slice(&earlier()?).ok())
    }

    fn read_some(&mut self) -> usize {
        let (mut out, mut err) = (Vec::new(), Vec::new());
        let read = self.out.read(READ_LIMIT, &mut out);
        let read = read + self.err.read(READ_LIMIT - read.min(READ_LIMIT), &mut err);
        self.hand_over(&out, &err, false);
        read
    }

    fn read_the_rest(&mut self) {
        let (mut out_left, mut err_left) = (self.out.unread(), self.err.unread());
        loop {
            let (mut out, mut err) = (Vec::new(), Vec::new());
            let read = [self.out.read(out_left.min(READ_LIMIT), &mut out), self.err.read(err_left.min(READ_LIMIT), &mut err)];
            (out_left, err_left) = (out_left - read[0], err_left - read[1]);
            let is_all = read == [0, 0];
            if is_all {
                out.extend(self.out.finish());
                err.extend(self.err.finish());
            }
            self.hand_over(&out, &err, true);
            if is_all {
                return;
            }
        }
    }

    fn hand_over(&mut self, out: &[String], err: &[String], last: bool) {
        let mut events = out.iter().flat_map(|line| self.parser.feed(line)).collect::<Vec<_>>();
        events.extend(err.iter().filter_map(|line| self.stderr_event(line)));
        if !events.is_empty() || !out.is_empty() {
            let output = Output { events, offsets: (self.out.offset(), self.err.offset()), report: self.report(), last };
            let id = self.id.clone();
            let _ = self.link.look(move |desk| desk.take_output(&id, output));
        }
    }

    fn stderr_event(&mut self, line: &str) -> Option<ParsedEvent> {
        if sakuban_core::text::is_blank(line) {
            return None;
        }
        self.stderr_events += 1;
        let event = |kind, text| Some(ParsedEvent { kind, text, tool: None, detail: None, is_error: None });
        match self.stderr_events.cmp(&(STDERR_EVENTS + 1)) {
            std::cmp::Ordering::Less => event(RunEventKind::Stderr, line.to_owned()),
            std::cmp::Ordering::Equal => event(RunEventKind::Status, format!("Further standard error output is only in {}", self.paths.stderr.display())),
            std::cmp::Ordering::Greater => None,
        }
    }

    fn report(&self) -> Report {
        Report {
            usage: self.parser.usage(),
            session_id: self.parser.session_id().map(str::to_owned),
            session_saved: self.parser.session_saved(),
            resolved_model: self.parser.resolved_model().map(str::to_owned),
        }
    }

    fn finish(mut self, stop: Option<StopReason>, landing: Landing) {
        let found = self.finalize(stop);
        let id = self.id.clone();
        let _ = self.link.look(move |desk| {
            let check = match found {
                Ok(Some(found)) => found.save(desk, &id) && desk.is_open(),
                Ok(None) => false,
                Err(error) => {
                    desk.abandon(&id, format!("This run could not be finalised: {error}"));
                    false
                }
            };
            desk.forget_agent(&id);
            desk.land(landing);
            desk.advance(&id, Event::Finished { check });
        });
    }

    fn finalize(&mut self, stop: Option<StopReason>) -> Fallible<Option<Found>> {
        let link = self.link.clone();
        self.read_the_rest();
        let Some(mut run) = link.run(&self.id)? else { return Ok(None) };
        let exit = self.recorded_exit().or_else(|| self.exited.clone());

        self.read_session_back(&run);
        self.stop_the_rest();

        self.report().adopt_into(&mut run);
        run.exit_code = exit.as_ref().and_then(|exit| exit.code);
        run.agent_exited_at = exit.as_ref().and_then(|exit| exit.at.clone()).or_else(|| self.last_output_at());
        let facts = Facts {
            exit: exit.as_ref(),
            stop,
            expects_terminal: self.parser.expects_terminal(),
            terminal: self.parser.terminal(),
            failure: self.parser.failure(),
            timeout_minutes: link.ctx().user.run_timeout_minutes,
        };
        let mut ending = judge(facts, || last_lines(&self.paths.stderr, 3));
        let summary = self.parser.summary().map(str::to_owned);

        let stranded = match &run.isolation {
            Some(isolation) => bring_out(&link, &run, isolation),
            None => {
                commit_what_is_left(&link, &run);
                None
            }
        };
        if let Some(why) = stranded {
            run.outcome = None;
            run.agent_ending = Some(RunEnding { summary, ..ending });
            ending = RunEnding { status: RunStatus::Failed, end_reason: Some(RunEndReason::BringOutFailed), error: Some(why), resets_at: None, summary: None };
        } else {
            if run.isolation.is_some() {
                settle_the_others(&link, &run);
            }
            match work::measure(&link, &run, summary) {
                Ok(outcome) => run.outcome = outcome,
                Err(error) => link.say_error(&run.id, format!("The changes could not be measured: {error}")),
            }
        }
        let check = ending.status == RunStatus::Succeeded && is_checkable(&link, &run);
        Ok(Some(Found { run, ending, check, report: self.report() }))
    }

    fn stop_the_rest(&self) {
        let is_ours = match &self.leader {
            Leader::Child => true,
            Leader::Adopted(process) => !process.was_replaced(),
            Leader::Gone => false,
        };
        if is_ours {
            processes::ask_group(self.pid, Ask::Stop);
            let (pid, process) = (self.pid, self.process.clone());
            let _ = self.link.look(move |desk| desk.kill_later(pid, process));
        }
    }

    fn last_output_at(&self) -> Option<String> {
        let changed = |file: &Path| fs::symlink_metadata(file).and_then(|info| info.modified()).ok();
        changed(&self.paths.stdout).max(changed(&self.paths.stderr)).map(|at| clock::iso(clock::millis(at)))
    }

    fn read_session_back(&mut self, run: &Run) {
        let ctx = self.link.ctx();
        let reads_back = agent_specs(ctx).iter().any(|spec| spec.id == run.agent_id && spec.adapter.capabilities().read_back);
        if !reads_back {
            return;
        }
        let Some(Detected { spec, executable: Some(executable), .. }) = get_agent(ctx, &run.agent_id).ok() else { return };
        let Some(worktree) = &run.worktree_path else { return };
        let cwd = if Path::new(worktree).exists() { PathBuf::from(worktree) } else { ctx.root.clone() };
        let mut env = agent_env(&run.id, &cwd);
        env.extend(spec.adapter.env().iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())));
        let session = self.parser.session_id().map(str::to_owned).or_else(|| run.session_id.clone());
        let started = run.started_at.as_deref().filter(|_| run.parent_run_id.is_some()).and_then(clock::parse);
        let outcome = spec.adapter.read_back(ReadBackInput {
            executable: &executable,
            cwd: &cwd,
            env: &env,
            session_id: session.as_deref(),
            since_ms: started.map(|ms| ms - SESSION_SLACK_MS),
            parser: self.parser.as_mut(),
        });
        let counts = self.parser.usage().counts;
        let unknown = counts.input_tokens.is_none() && counts.output_tokens.is_none();
        let action = match outcome {
            ReadBackOutcome::Skipped => return,
            ReadBackOutcome::Read if unknown => return self.link.say(&run.id, format!("{}’s token counts are unknown", spec.label)),
            ReadBackOutcome::Read => return,
            ReadBackOutcome::Unreadable => "read",
            ReadBackOutcome::Unparsable => "parsed",
        };
        let counts = if unknown { "unknown" } else { "from its output only" };
        self.link.say(&run.id, format!("{}’s session record could not be {action}; token counts are {counts}", spec.label));
    }
}

struct Found {
    run: Run,
    ending: RunEnding,
    check: bool,
    report: Report,
}

impl Found {
    fn save(self, desk: &mut Desk, id: &str) -> bool {
        let Self { run: found, ending, check, report } = self;
        let Some(run) = desk.store.get_mut(id) else { return false };
        report.adopt_into(run);
        run.exit_code = found.exit_code;
        run.agent_exited_at = found.agent_exited_at;
        run.agent_ending = found.agent_ending;
        run.status = ending.status;
        run.end_reason = ending.end_reason;
        run.error.clone_from(&ending.error);
        run.resets_at = ending.resets_at;
        run.finished_at = Some(clock::now());
        desk.settle_outcome(id, found.outcome);
        if let Err(error) = desk.store.save(id) {
            complain(id, "its record could not be saved", &error);
        }
        let why = ending.error.map(|error| format!(" ({error})")).unwrap_or_default();
        desk.status(id, format!("Finished: {}{why}", status_name(ending.status)), ending.status == RunStatus::Failed);
        desk.publish(id);
        check
    }
}

pub(crate) const fn status_name(status: RunStatus) -> &'static str {
    match status {
        RunStatus::Queued => "queued",
        RunStatus::Running => "running",
        RunStatus::Succeeded => "succeeded",
        RunStatus::Failed => "failed",
        RunStatus::Cancelled => "cancelled",
    }
}

pub(crate) fn reason_name(reason: RunEndReason) -> String {
    serde_json::to_value(reason).ok().and_then(|name| name.as_str().map(str::to_owned)).unwrap_or_default()
}

fn commit_what_is_left(link: &Link, run: &Run) {
    if work::worktree_at(run).is_none() {
        return;
    }
    let result = format!("The run’s result is what is on {}", run.branch.as_deref().unwrap_or_default());
    match work::commit_leftovers(link, run) {
        Ok(Kept { commit, left, elsewhere }) => {
            if commit.is_some() {
                link.say(&run.id, "Committed the changes the agent left uncommitted");
            }
            match (left, elsewhere) {
                (Some(left), _) => link.say_error(&run.id, format!("What the agent left in {} could not be committed: {}. {result}", left.named(), left.why)),
                (None, Some(why)) => link.say_error(&run.id, format!("When the agent ended, {why}. {result}")),
                (None, None) => {}
            }
        }
        Err(ApiError::Refused(why)) => link.say_error(&run.id, format!("What the agent left could not be committed: {why}. {result}")),
        Err(error) => link.say_error(&run.id, format!("Uncommitted changes could not be committed: {error}")),
    }
}

fn is_checkable(link: &Link, run: &Run) -> bool {
    let Some(result) = run.outcome.as_ref().and_then(|outcome| outcome.head_commit.clone()) else { return false };
    if run.isolation.is_some() || link.ctx().scripts.check.is_none() || work::worktree_at(run).is_none() {
        return false;
    }
    let checkable = || {
        let origin = work::own(link, run)?;
        let repo = repository_paths(&link.ctx().root)?;
        folder_in(Path::new(&origin.worktree), repo.as_ref().map_or("", |repo| &repo.prefix))?;
        Checkout::of(&origin, repo.as_ref()).on_branch(|git| {
            let at_the_result = git.commit("HEAD^{commit}")?.as_ref() == Some(&result);
            if at_the_result && changed_in(git)?.is_empty() { Ok(()) } else { Err(refused("the worktree has changes that could not be committed")) }
        })
    };
    match checkable() {
        Ok(()) => true,
        Err(why) => {
            link.say_error(&run.id, format!("The check was not run: {why}"));
            false
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Try {
    First,
    Again,
}

fn brought_out_before(link: &Link, run: &Run) -> Option<String> {
    let (mut seen, mut next) = (HashSet::new(), run.parent_run_id.clone());
    while let Some(id) = next.filter(|id| seen.insert(id.clone())) {
        let parent = link.run(&id).ok().flatten()?;
        if let Some(head) = parent.outcome.and_then(|outcome| outcome.head_commit) {
            return Some(head);
        }
        next = parent.parent_run_id;
    }
    None
}

pub(crate) fn bring_out_work(link: &Link, run: &Run, isolation: &RunIsolation, which: Try) -> Option<String> {
    let place = format!("its {}", mode_of(isolation));
    let collect = || {
        let repo = repository_paths(&link.ctx().root)?.ok_or_else(|| failed("the repository is missing"))?;
        link.shared.places.collect(link.ctx(), &repo, run, isolation, brought_out_before(link, run).as_deref())
    };
    match collect() {
        Ok(collected) => {
            if collected.committed {
                link.say(&run.id, format!("Committed the changes the agent left uncommitted, in {place}"));
            }
            if let Some(warning) = collected.warning {
                link.say(&run.id, warning);
            }
            let again = if which == Try::Again { " again" } else { "" };
            let head = collected.head.get(..8).unwrap_or(&collected.head);
            let branch = run.branch.as_deref().unwrap_or_default();
            link.say(&run.id, format!("Brought the work out of {place}{again}: {branch} is at {head}"));
            None
        }
        Err(error) => Some(format!("The work could not be brought out of {place}: {error}")),
    }
}

fn bring_out(link: &Link, run: &Run, isolation: &RunIsolation) -> Option<String> {
    let why = bring_out_work(link, run, isolation, Try::First)?;
    let message = format!("{why}. It is kept there; continuing the run, or bringing it out again, tries again.");
    link.say_error(&run.id, message.clone());
    Some(message)
}

pub(crate) fn restore_ending(link: &Link, run: &Run, ending: RunEnding) -> Fallible<()> {
    let outcome = work::measure(link, run, ending.summary.clone()).unwrap_or_else(|error| {
        link.say_error(&run.id, format!("The changes could not be measured: {error}"));
        None
    });
    let id = run.id.clone();
    link.ask(move |desk| {
        desk.settle_outcome(&id, outcome);
        let Some(run) = desk.store.get_mut(&id) else { return Ok(()) };
        run.status = ending.status;
        run.end_reason = ending.end_reason;
        run.error = ending.error;
        run.resets_at = ending.resets_at;
        run.agent_ending = None;
        desk.store.save(&id)
    })
}

pub(crate) fn settle_the_others(link: &Link, brought_out: &Run) {
    let id = brought_out.id.clone();
    let others = link.look(move |desk| desk.store.others_beside(&id).cloned().collect::<Vec<_>>()).unwrap_or_default();
    for other in others.into_iter().filter(|other| other.isolation == brought_out.isolation && other.end_reason == Some(RunEndReason::BringOutFailed)) {
        let Some(ending) = other.agent_ending.clone() else { continue };
        if let Err(error) = restore_ending(link, &other, ending) {
            complain(&other.id, "its own ending could not be put back", &error);
            continue;
        }
        link.say(&other.id, format!("Run {} brought out the work kept in its place, so its own ending is back", brought_out.id));
        let _ = link.look(move |desk| desk.publish(&other.id));
    }
}

pub(crate) fn finish_unstarted(link: &Link, id: &str, how: Unstarted, landing: Landing) {
    let (worker, run) = (link.clone(), id.to_owned());
    let started = on_a_thread("sakuban-run", move || {
        let left = clear_up(&worker, &run);
        let _ = worker.look(move |desk| {
            match left {
                Ok(left) => left.save(desk, &run, &how),
                Err(error) => desk.abandon(&run, format!("This run could not be finalised: {error}")),
            }
            desk.land(landing);
            desk.advance(&run, Event::Finished { check: false });
        });
    });
    if started.is_err() {
        link.tell(id, Event::Finished { check: false });
    }
}

pub(crate) fn record_unstarted(link: &Link, id: &str, how: &Unstarted) -> Fallible<()> {
    let left = clear_up(link, id)?;
    let (id, how) = (id.to_owned(), how.clone());
    link.look(move |desk| left.save(desk, &id, &how))
}

struct Left {
    isolation: Option<RunIsolation>,
    outcome: Option<RunOutcome>,
}

fn clear_up(link: &Link, id: &str) -> Fallible<Left> {
    let Some(run) = link.run(id)? else { return Ok(Left { isolation: None, outcome: None }) };
    let mut isolation = run.isolation.clone();
    let origin = work::own(link, &run).ok();
    let is_unused = origin.is_some_and(|origin| origin.owner == run.id && origin.stage == Stage::Waiting);
    if let Some(place) = run.isolation.as_ref().filter(|_| is_unused) {
        match link.shared.places.remove(link.ctx(), place) {
            Ok(()) => isolation = None,
            Err(error) => {
                link.say_error(id, format!("The run’s {} could not be removed: {error}. Removing the run tries again.", mode_of(place)));
            }
        }
    }
    Ok(Left { isolation, outcome: work::measure(link, &run, None).unwrap_or(None) })
}

impl Left {
    fn save(self, desk: &mut Desk, id: &str, how: &Unstarted) {
        if let Err(error) = desk.settle_place(id, self.isolation) {
            complain(id, "that its place was removed could not be noted", &error);
        }
        desk.settle_outcome(id, self.outcome);
        let Some(run) = desk.store.get_mut(id) else { return };
        if let Some(error) = how.error() {
            run.error = Some(error.to_owned());
        }
        run.status = how.status();
        run.end_reason = Some(how.end_reason());
        run.finished_at = Some(clock::now());
        let error = run.error.clone();
        if let Err(error) = desk.store.save(id) {
            complain(id, "its record could not be saved", &error);
        }
        if let Some(error) = error {
            desk.status(id, error, true);
        }
        desk.status(id, if how.status() == RunStatus::Cancelled { "Cancelled before it started" } else { "Did not start" }, false);
        desk.publish(id);
    }
}
