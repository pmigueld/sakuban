use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use sakuban_core::{
    ApiError, CompileOptions, CompiledContext, ContextDrift, Continuation, DiffScope, IsolationMode, Leftovers, ProposalDecision, ProposalFile, Run,
    RunEndReason, RunIsolation, RunOutcome, RunScope, RunStatus, RunTarget, RunUsage, RunVerdict, RunsAvailability, RunsBlocker, ServerEvent, SpecWorkspace,
    chapter_key_of, compile_context, context_drift, text,
};

use super::branches::{branch_name_for, branch_namespace};
use super::checkout::{Checkout, Loss, repository_of};
use super::continuation::{ContinuationInput, ResumeInput, build_continuation_note, build_resume_note, unfinished_reason_of};
use super::desk::{self, Cancelling, Flight, Landing, Link, Ownership, Shared, on_a_thread, turn};
use super::diffs::{DIFF_FLAGS, DiffBundle, diff_files, diff_with_patch, validate_repo_path};
use super::follow::{self, Recovered, Try, mode_of, reason_name, status_name};
use super::guarded::Git;
use super::lifecycle::{Begin, Event, Unstarted};
use super::lock::{self, Claim, LockFile};
use super::origin::{Origin, Proof, made_for};
use super::output::replay_lines;
use super::processes::{self, Process};
use super::store::{ProcInfo, RunText, ScriptKind, new_run_id};
use super::undone;
use super::unsaved::Kept;
use super::work::{self, Checked, TempDir, Uncommitted};
use super::{clock, scripts};
use crate::agents::{Detected, get_agent, validate_effort, validate_model};
use crate::context::Context;
use crate::git::{RepoInfo, RepoPaths, git_is_missing, read_blobs, repo_info, repository_paths, spec_repo_path, with_repo_lock};
use crate::moves::Folder;
use crate::parsers::create_parser;
use crate::places::{Places, Presence, RealPlaces, leftovers_message, place_name};
use crate::watch::Asking;
use crate::workspace::workspace_of;
use crate::{Fallible, failed};

const LOCK_NAME: &str = "server.lock";
const MOST_TARGETS: usize = 12;
const MOST_DECISIONS: usize = 5000;
const LONGEST_REF: usize = 1000;
const PATIENCE: Duration = Duration::from_secs(2);
const LEFT_BEHIND_WAIT: Duration = Duration::from_secs(2);
const LEFT_BEHIND_POLL: Duration = Duration::from_millis(50);
const NEVER_BEGUN: &str = "Sakuban stopped before this run started. Start it again.";

#[doc(hidden)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunStep {
    FollowAgain,
}

#[doc(hidden)]
pub type RunObserver = Arc<dyn Fn(RunStep) + Send + Sync>;

pub struct RunOptions {
    pub wrapper: Vec<String>,
    pub grace: Duration,
    pub places: Arc<dyn Places>,
    #[doc(hidden)]
    pub step: RunObserver,
}

impl RunOptions {
    pub fn new(wrapper: Vec<String>) -> Self {
        Self { wrapper, grace: Duration::from_secs(5), places: Arc::new(RealPlaces), step: Arc::new(|_| {}) }
    }
}

pub struct RunEngine {
    link: Link,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Applied {
    pub run: Run,
    pub files: usize,
    pub branch: Option<String>,
}

struct Target {
    agent: Detected,
    model: Option<String>,
    effort: Option<String>,
}

struct Compiled {
    context: CompiledContext,
    section_id: String,
    section_title: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Next {
    Continue,
    Resume,
}

impl Next {
    const fn verb(self) -> &'static str {
        match self {
            Self::Continue => "continue",
            Self::Resume => "resume",
        }
    }

    const fn done(self) -> &'static str {
        match self {
            Self::Continue => "continued",
            Self::Resume => "resumed",
        }
    }
}

pub fn is_managed(data_dir: &Path) -> bool {
    let text = Folder::open(data_dir.to_path_buf()).and_then(|folder| folder.read(LOCK_NAME.as_ref())).ok();
    let held = text.and_then(|text| serde_json::from_str::<LockFile>(&text).ok());
    held.is_some_and(|held| processes::alive(held.pid, held.start_time.as_deref()))
}

fn refused<T>(text: impl Into<String>) -> Fallible<T> {
    Err(ApiError::Refused(text.into()))
}

fn invalid<T>(text: impl Into<String>) -> Fallible<T> {
    Err(ApiError::Invalid(text.into()))
}

fn is_session_id(id: &str) -> bool {
    let word = |letter: char| letter.is_ascii_alphanumeric() || letter == '_';
    id.len() <= 200 && id.starts_with(word) && id.chars().all(|letter| word(letter) || matches!(letter, '.' | ':' | '-'))
}

fn repo_problem(repo: Option<&RepoInfo>) -> Option<(RunsBlocker, String)> {
    let Some(repo) = repo else {
        let reason = "This folder is not a git repository, so runs cannot start. Run `git init` here and make a first commit.";
        return Some((RunsBlocker::NoRepository, reason.into()));
    };
    if repo.head.is_none() {
        return Some((RunsBlocker::NoCommits, "This repository has no commits yet. Make a first commit, then runs can start.".into()));
    }
    let operation = repo.operation?.as_str();
    let reason =
        format!("A {operation} is in progress in this repository. Finish it or abort it (`git {operation} --continue` or `--abort`), then runs can start.");
    Some((RunsBlocker::Operation, reason))
}

const fn mode(isolation: Option<&RunIsolation>) -> IsolationMode {
    match isolation {
        None => IsolationMode::Off,
        Some(RunIsolation::Container { .. }) => IsolationMode::Container,
        Some(RunIsolation::Sandbox { .. }) => IsolationMode::Sandbox,
    }
}

const fn mode_words(mode: IsolationMode) -> &'static str {
    match mode {
        IsolationMode::Off => "on your machine",
        IsolationMode::Container => "with its tools in a container",
        IsolationMode::Sandbox => "in a sandbox",
    }
}

fn place_for(ctx: &Context, id: &str, mode: IsolationMode) -> Fallible<Option<RunIsolation>> {
    Ok(match mode {
        IsolationMode::Off => None,
        IsolationMode::Container => Some(RunIsolation::Container { volume: place_name(id)?, image: ctx.user.container.image.clone() }),
        IsolationMode::Sandbox => Some(RunIsolation::Sandbox { sandbox: place_name(id)? }),
    })
}

impl RunEngine {
    pub fn open(ctx: Context, options: RunOptions) -> Fallible<Self> {
        ctx.ensure_data_dir()?;
        let shared = Shared {
            lock_file: ctx.data_dir.join(LOCK_NAME),
            ctx,
            places: options.places,
            wrapper: options.wrapper,
            grace: options.grace,
            step: options.step,
            instance: clock::uuid(),
            takeover: Mutex::new(()),
        };
        let engine = Self { link: desk::open(shared)? };
        let (ignored, dir) = engine.link.ask(|desk| {
            desk.store.ensure_dir()?;
            desk.store.load(false);
            Ok((desk.store.ignored(), desk.store.dir().display().to_string()))
        })?;
        if ignored > 0 {
            eprintln!("[sakuban] {ignored} run record(s) in {dir} were not made by Sakuban on this machine and are ignored.");
        }
        engine.own()?;
        Ok(engine)
    }

    pub fn close(&self) {
        if let Ok(closed) = self.link.look(desk::Desk::close) {
            let _ = closed.recv();
        }
    }

    pub fn is_owner(&self) -> bool {
        self.link.look(|desk| desk.is_owner()).unwrap_or(false)
    }

    fn ctx(&self) -> &Context {
        self.link.ctx()
    }

    fn own(&self) -> Fallible<bool> {
        if self.link.look(|desk| matches!(desk.ownership, Ownership::Owner))? {
            return Ok(true);
        }
        let _turn = turn(&self.link.shared.takeover);
        let (owns, open) = self.link.look(|desk| (desk.is_owner(), desk.is_open()))?;
        if owns || !open {
            return Ok(owns);
        }
        match lock::claim(&self.link.shared.lock_file, &self.link.shared.instance)? {
            Claim::Taken => {}
            Claim::HeldBy(holder) => return self.link.look(move |desk| desk.ownership = Ownership::Standing(Some(holder))).map(|()| false),
            Claim::Contended => return Ok(false),
        }
        let recovering = self.link.look(|desk| {
            desk.ownership = Ownership::Recovering;
            desk.take_off(Flight::Recovering, "")
        })?;
        self.recover();
        self.link.look(|desk| desk.ownership = Ownership::Owner)?;
        drop(recovering);
        Ok(true)
    }

    fn require_owner(&self) -> Fallible<()> {
        if self.own()? { Ok(()) } else { refused(self.link.look(|desk| desk.not_owner_reason())?) }
    }

    pub fn availability(&self, repo: Option<&RepoInfo>, asking: Asking) -> Fallible<RunsAvailability> {
        let standing_by = asking == Asking::Passively && !self.link.look(|desk| desk.is_owner())?;
        if standing_by || !self.own()? {
            return self.link.look(|desk| desk.standing_by());
        }
        Ok(match repo_problem(repo) {
            Some((blocker, reason)) => RunsAvailability { available: false, reason: Some(reason), blocker: Some(blocker) },
            None => RunsAvailability { available: true, reason: None, blocker: None },
        })
    }

    fn require_repo(&self) -> Fallible<RepoInfo> {
        self.require_owner()?;
        let repo = repo_info(&self.ctx().root)?;
        if let Some((_, reason)) = repo_problem(repo.as_ref()) {
            return refused(reason);
        }
        let Some(repo) = repo else { return refused("The repository is missing.") };
        let paths = repo.paths.clone();
        self.link.look(move |desk| desk.work_in(&paths))?;
        Ok(repo)
    }

    pub fn list(&self) -> Fallible<Vec<Run>> {
        self.link.look(|desk| {
            desk.reread();
            desk.store.list()
        })
    }

    pub fn get(&self, id: &str) -> Fallible<Run> {
        let id = id.to_owned();
        self.link.ask(move |desk| {
            desk.reread();
            desk.store.require(&id).cloned()
        })
    }

    fn require(&self, id: &str) -> Fallible<Run> {
        let id = id.to_owned();
        self.link.ask(move |desk| desk.store.require(&id).cloned())
    }

    pub fn context(&self, id: &str) -> Fallible<String> {
        let run = self.get(id)?;
        self.link.look(move |desk| desk.store.read_text(&run.id, RunText::Context).unwrap_or_default())
    }

    pub fn events(&self, id: &str) -> Fallible<Vec<sakuban_core::RunEvent>> {
        let run = self.get(id)?;
        self.link.look(move |desk| desk.store.read_events(&run.id))
    }

    pub fn start(&self, section_ref: &str, scope: RunScope, targets: &[RunTarget], expected_revision: Option<&str>) -> Fallible<Vec<Run>> {
        if text::is_blank(section_ref) || text::utf16_len(section_ref) > LONGEST_REF {
            return invalid("sectionRef is required");
        }
        if targets.is_empty() {
            return invalid("Choose at least one agent and model");
        }
        if targets.len() > MOST_TARGETS {
            return invalid("At most 12 runs can be started at once");
        }
        let repo = self.require_repo()?;
        let targets = targets.iter().map(|target| self.target(target)).collect::<Fallible<Vec<_>>>()?;

        let snapshot = work::snapshot(&self.link, &repo.paths, Uncommitted::Commit)?;
        let workspace = workspace_of(self.ctx(), &snapshot.files);
        let Some(compiled) = self.compile(&workspace, section_ref, scope) else {
            return Err(ApiError::NotFound(format!("There is no section {section_ref} in the specification")));
        };
        if expected_revision.is_some_and(|expected| !expected.is_empty() && expected != compiled.context.revision) {
            return Err(ApiError::Outdated { revision: compiled.context.revision });
        }
        let namespace = branch_namespace(&repo.paths.toplevel)?;
        let runs = targets.iter().map(|target| self.create_run(&repo, &snapshot, &compiled, scope, target, namespace)).collect();
        self.link.look(desk::Desk::pump)?;
        runs
    }

    fn target(&self, target: &RunTarget) -> Fallible<Target> {
        let agent = get_agent(self.ctx(), &target.agent_id)?;
        if !agent.info.available {
            return refused(format!("{} is not available: {}", agent.info.label, agent.info.reason.as_deref().unwrap_or("unknown reason")));
        }
        Ok(Target { model: validate_model(target.model.as_deref())?, effort: validate_effort(&agent.spec, target.effort.as_deref())?, agent })
    }

    fn compile(&self, workspace: &SpecWorkspace, section_ref: &str, scope: RunScope) -> Option<Compiled> {
        let context = compile_context(workspace, section_ref, scope, &CompileOptions { spec_dir: Some(self.ctx().spec_dir.clone()) })?;
        let section = workspace.section(&context.target_ref)?;
        Some(Compiled { section_id: section.id.clone(), section_title: section.title.clone(), context })
    }

    fn create_run(&self, repo: &RepoInfo, snapshot: &work::Snapshot, compiled: &Compiled, scope: RunScope, target: &Target, namespace: &str) -> Fallible<Run> {
        let ctx = self.ctx();
        let id = new_run_id();
        let context = &compiled.context;
        let isolation = target.agent.spec.isolation;
        let run = Run {
            id: id.clone(),
            section_ref: context.target_ref.clone(),
            section_title: compiled.section_title.clone(),
            scope,
            covered_refs: context.covered_refs.clone(),
            agent_id: target.agent.spec.id.clone(),
            agent_label: target.agent.info.label.clone(),
            agent_version: target.agent.info.version.clone(),
            model: target.model.clone(),
            resolved_model: None,
            effort: target.effort.clone(),
            command: Vec::new(),
            session_id: target.agent.spec.adapter.capabilities().preset_session_id.then(clock::uuid),
            session_saved: None,
            parent_run_id: None,
            continuation: None,
            revision: context.revision.clone(),
            context_chars: context.chars,
            context_tokens_estimate: context.tokens_estimate,
            context_parts: context.parts.clone(),
            status: RunStatus::Queued,
            end_reason: None,
            agent_ending: None,
            created_at: clock::now(),
            started_at: None,
            agent_exited_at: None,
            finished_at: None,
            resets_at: None,
            setup: None,
            check: None,
            start_commit: Some(snapshot.start_commit.clone()),
            start_branch: snapshot.start_branch.clone(),
            base_commit: Some(snapshot.base_commit.clone()),
            branch: Some(branch_name_for(namespace, &compiled.section_id, &id)),
            worktree_path: Some(ctx.worktree_dir.join(&id).to_string_lossy().into_owned()),
            worktree_removed: false,
            usage: RunUsage::default(),
            outcome: None,
            leftovers: None,
            undone: None,
            verdict: None,
            applied_at: None,
            proposal_decisions: Default::default(),
            isolation: None,
            error: None,
            exit_code: None,
        };
        let setup = ctx.scripts.setup.is_some() && isolation == IsolationMode::Off;
        let (kept, text) = (run.clone(), context.text.clone());
        let origin = Origin::new(&run, &id, Proof::Marker, &repository_of(&repo.paths)).ok_or_else(|| failed("The run has no branch or folder of its own."))?;
        let (ended, making) = self.link.ask(move |desk| {
            let id = kept.id.clone();
            if !desk.is_open() {
                return refused("Sakuban is closing this workspace.");
            }
            desk.store.write_text(&id, RunText::Context, &text)?;
            desk.store.add(kept, origin)?;
            let making = desk.take_off(Flight::Making, &id);
            desk.publish(&id);
            Ok((desk.begin(&id, Begin::Preparing, setup), making))
        })?;
        let made = work::create_worktree(&self.link, repo, &run);
        let run_id = id.clone();
        let is_awaited = self.link.look(move |desk| desk.has_life(&run_id))?;
        if let Err(error) = made {
            self.link.change(&id, |run| run.worktree_removed = true)?;
            let how = Unstarted::failed(format!("The worktree could not be created: {error}"));
            if is_awaited {
                self.link.tell(&id, Event::Failed(how));
                let _ = ended.recv();
            } else {
                follow::record_unstarted(&self.link, &id, &how)?;
            }
        } else if !is_awaited {
            let how = Unstarted::failed("Sakuban stopped before this run started.");
            follow::record_unstarted(&self.link, &id, &how)?;
        } else if let Some(place) = place_for(ctx, &id, isolation)? {
            self.make_place(repo, &id, place, isolation, &target.agent.spec.program, making)?;
        } else {
            self.link.tell(&id, Event::Ready);
            self.link.look(move |desk| {
                desk.land(making);
                desk.pump();
            })?;
        }
        Ok(self.link.run(&id)?.unwrap_or(run))
    }

    fn make_place(&self, repo: &RepoInfo, id: &str, place: RunIsolation, mode: IsolationMode, program: &str, making: Landing) -> Fallible<()> {
        let scripts = &self.ctx().scripts;
        if scripts.setup.is_some() || scripts.check.is_some() {
            self.link.say(id, "The workspace’s setup and check commands are not run for an isolated run: they would run its code on your machine");
        }
        settle_place(&self.link, id, Some(place.clone()))?;
        let (link, repo, id, program) = (self.link.clone(), repo.paths.clone(), id.to_owned(), program.to_owned());
        on_a_thread("sakuban-place", move || {
            let event = match make_isolated(&link, &repo, &id, place, mode, &program) {
                Ok(()) => Event::Ready,
                Err(error) => Event::Failed(Unstarted::failed(error.to_string())),
            };
            drop(making);
            link.tell(&id, event);
            let _ = link.look(desk::Desk::pump);
        })
    }

    pub fn cancel(&self, id: &str) -> Fallible<Run> {
        self.require_owner()?;
        let run_id = id.to_owned();
        match self.link.ask(move |desk| desk.cancel(&run_id))? {
            Cancelling::Over(run) => Ok(*run),
            Cancelling::Waiting(ended) => {
                let _ = ended.recv_timeout(self.link.shared.grace + PATIENCE);
                self.require(id)
            }
        }
    }

    pub fn bring_out_again(&self, id: &str) -> Fallible<Run> {
        self.require_owner()?;
        let run_id = id.to_owned();
        let (run, place, landing) = self.link.ask(move |desk| {
            if !desk.is_open() {
                return refused("Sakuban is stopping, so the work cannot be brought out now.");
            }
            let run = desk.store.require(&run_id)?.clone();
            if run.is_active() {
                return refused("The run is still in progress.");
            }
            let Some(isolation) = run.isolation.clone() else { return refused("This run did not run in a container or sandbox.") };
            if run.end_reason != Some(RunEndReason::BringOutFailed) || run.agent_ending.is_none() {
                return refused("This run’s work is not waiting to be brought out.");
            }
            let holds = |other: &Run| other.parent_run_id.as_ref() == Some(&run.id) && (other.is_active() || other.started_at.is_some());
            if desk.store.all().any(holds) {
                return refused("This run was continued, and the continuation holds its place; bring its work out instead.");
            }
            Ok((run, isolation, desk.reserve(Flight::Collecting, &run_id)?))
        })?;
        match self.link.shared.places.presence(self.ctx(), &place) {
            Presence::There => {}
            Presence::Gone => return refused(format!("This run’s {} is not there any more, so its work cannot be brought out.", mode_of(&place))),
            Presence::Unanswered(why) => return refused(format!("This run’s {} could not be asked, so its work was not brought out: {why}", mode_of(&place))),
        }
        self.collect_again(&run, &place, landing)?;
        self.require(id)
    }

    fn collect_again(&self, run: &Run, place: &RunIsolation, landing: Landing) -> Fallible<()> {
        let id = run.id.clone();
        if let Some(why) = follow::bring_out_work(&self.link, run, place, Try::Again) {
            let message = format!("{why}. It is kept there; bringing it out again may work.");
            return self.link.ask(move |desk| {
                if let Some(run) = desk.store.get_mut(&id) {
                    run.status = RunStatus::Failed;
                    run.end_reason = Some(RunEndReason::BringOutFailed);
                    run.error = Some(message.clone());
                }
                desk.store.save(&id)?;
                desk.status(&id, message, true);
                desk.publish(&id);
                desk.land(landing);
                Ok(())
            });
        }
        let Some(ending) = run.agent_ending.clone() else { return Ok(()) };
        let reason = ending.end_reason.map(|reason| format!(" ({})", reason_name(reason))).unwrap_or_default();
        let told = format!("The run’s own ending is back: {}{reason}", status_name(ending.status));
        follow::restore_ending(&self.link, run, ending)?;
        self.link.look(move |desk| {
            desk.status(&id, told, false);
            desk.publish(&id);
            desk.land(landing);
        })
    }

    fn recover(&self) {
        let runs = self.link.look(|desk| {
            desk.store.load(false);
            desk.store.list()
        });
        let Ok(mut runs) = runs else { return };
        runs.reverse();
        if !runs.is_empty()
            && let Ok(Some(repo)) = repository_paths(&self.ctx().root)
        {
            let _ = self.link.look(move |desk| desk.work_in(&repo));
        }
        for run in runs {
            let id = run.id.clone();
            if let Err(error) = self.recover_run(run) {
                let _ = self.link.look(move |desk| desk.give_up(&id, format!("This run could not be picked up after Sakuban restarted: {error}")));
            }
        }
        let _ = self.link.look(desk::Desk::pump);
    }

    fn recover_run(&self, run: Run) -> Fallible<()> {
        self.settle_scripts(&run)?;
        let id = run.id.clone();
        let proc = self.link.look(move |desk| desk.store.read_proc(&id))?;
        let process = proc.as_ref().and_then(|proc| Process::started_as(proc.pid, proc.start_time.as_deref()));
        if let (Some(proc), None) = (&proc, &process) {
            self.stop_left_behind(proc.pid, proc.start_time.as_deref());
        }
        if !run.is_active() && process.is_none() {
            return if proc.is_some() { self.link.ask(move |desk| desk.store.remove_proc(&run.id)) } else { Ok(()) };
        }
        if run.status == RunStatus::Queued && proc.is_none() {
            return follow::record_unstarted(&self.link, &run.id, &Unstarted::interrupted(NEVER_BEGUN));
        }
        self.follow_again(&run.id, proc, process)
    }

    fn follow_again(&self, id: &str, proc: Option<ProcInfo>, process: Option<Process>) -> Fallible<()> {
        let (run_id, spawned_at) = (id.to_owned(), proc.as_ref().map(|proc| proc.spawned_at.clone()));
        let (run, paths) = self.link.ask(move |desk| {
            if let Some(run) = desk.store.get_mut(&run_id).filter(|run| run.status != RunStatus::Running) {
                run.status = RunStatus::Running;
                run.started_at = run.started_at.take().or(spawned_at);
                (run.end_reason, run.error, run.finished_at) = (None, None, None);
                desk.keep(&run_id)?;
            }
            Ok((desk.store.require(&run_id)?.clone(), desk.store.paths(&run_id)?))
        })?;
        let mut parser = create_parser(follow::parser_kind(self.ctx(), &run.agent_id));
        let seen = replay_lines(&paths.stdout, proc.as_ref().map(|proc| proc.stdout_offset), |line| drop(parser.feed(line)));
        let offsets = match &proc {
            Some(proc) => (proc.stdout_offset, proc.stderr_offset),
            None => (seen, std::fs::symlink_metadata(&paths.stderr).map_or(0, |info| info.len())),
        };
        let collected = follow::follow_again(&self.link, Recovered { run, proc, process, parser, paths, offsets })?;
        if let Some(collected) = collected {
            let _ = collected.recv();
        }
        Ok(())
    }

    fn settle_scripts(&self, run: &Run) -> Fallible<()> {
        let id = run.id.clone();
        let (proc, is_earlier) = self.link.look(move |desk| (desk.store.read_script_proc(&id), desk.store.is_earlier(&id)))?;
        let mut checked = Checked::AsNoted;
        if let Some(proc) = proc {
            self.stop_left_behind(proc.pid, proc.start_time.as_deref());
            if is_earlier && proc.kind == ScriptKind::Check {
                checked = Checked::ByAnEarlierVersion;
            }
            let id = run.id.clone();
            self.link.ask(move |desk| desk.store.remove_script_proc(&id))?;
        }
        let mut left = work::undo_check(&self.link, run, checked);
        for (kind, script) in [(ScriptKind::Setup, &run.setup), (ScriptKind::Check, &run.check)] {
            let Some(script) = script.as_ref().filter(|script| script.finished_at.is_none()) else { continue };
            let error = scripts::shutdown_error();
            let result = sakuban_core::ScriptResult { finished_at: Some(clock::now()), passed: false, error: Some(error), ..script.clone() };
            let left = if kind == ScriptKind::Check { left.take() } else { None };
            let (id, result) = (run.id.clone(), work::with_what_is_left(result, left));
            self.link.look(move |desk| desk.record_script(&id, kind, result))?;
        }
        Ok(())
    }

    fn stop_left_behind(&self, pid: u32, started: Option<&str>) {
        let leader = processes::exists(pid);
        if (leader && !processes::alive(pid, started)) || (!leader && !processes::group_alive(pid)) {
            return;
        }
        let wait = |longest: Duration| {
            let end = std::time::Instant::now() + longest;
            while std::time::Instant::now() < end && processes::group_alive(pid) {
                thread::sleep(LEFT_BEHIND_POLL);
            }
        };
        processes::ask_group(pid, processes::Ask::Stop);
        wait(self.link.shared.grace);
        if processes::group_alive(pid) {
            processes::ask_group(pid, processes::Ask::Kill);
            wait(LEFT_BEHIND_WAIT);
        }
    }

    pub fn continue_run(&self, id: &str) -> Fallible<Run> {
        self.next_from(id, Next::Continue)
    }

    pub fn resume(&self, id: &str) -> Fallible<Run> {
        self.next_from(id, Next::Resume)
    }

    fn next_from(&self, id: &str, next: Next) -> Fallible<Run> {
        let repo = self.require_repo()?;
        let run_id = id.to_owned();
        let (from, landing) = self.link.ask(move |desk| {
            let run = desk.store.require(&run_id)?.clone();
            let landing = desk.reserve(Flight::Continuing, &run_id)?;
            let child = desk.store.continued_by(&run_id).map(|run| run.id.clone());
            let beside = desk.store.others_beside(&run_id).find(|other| desk.in_use(other)).map(|run| run.id.clone());
            Ok((Parent { in_use: desk.in_use(&run), child, beside, origin: desk.store.origin(&run_id), run }, landing))
        })?;
        match next {
            Next::Continue => self.continue_from(&repo, &from, landing),
            Next::Resume => self.resume_from(&repo, &from, landing),
        }
    }

    fn require_own_worktree(&self, repo: &RepoInfo, parent: &Parent, next: Next) -> Fallible<()> {
        let Some(origin) = &parent.origin else { return refused(format!("It is not known where this run worked, so it cannot be {}.", next.done())) };
        Checkout::of(origin, Some(&repo.paths)).on_branch(|_| Ok(())).map_err(|error| because(&format!("The run cannot be {}", next.done()), error))
    }

    fn continue_from(&self, repo: &RepoInfo, from: &Parent, landing: Landing) -> Fallible<Run> {
        let parent = &from.run;
        if parent.is_active() {
            return refused("This run is still in progress. Let it finish, or cancel it, before continuing it.");
        }
        if from.in_use {
            return refused("This run’s check is still running in its worktree. Let it finish, or stop it, first.");
        }
        from.require_nobody_beside("Continue")?;
        if work::worktree_at(parent).is_none() {
            return refused("This run’s worktree has been removed, so there is nothing to continue.");
        }
        if never_started(parent) {
            return refused("This run’s agent never started, so there is no session to continue. Start a new run instead.");
        }
        let agent = self.resumable(parent, Next::Continue)?;
        self.require_own_worktree(repo, from, Next::Continue)?;
        let compiled = self.recompiled(repo, parent)?;
        let drift = context_drift(&parent.context_parts, &compiled.context.parts).filter(|_| compiled.context.revision != parent.revision);
        let Some(drift) = drift else {
            return refused("Nothing in the specification this run was given has changed, so there is nothing to continue with. Edit the specification first.");
        };
        let id = parent.id.clone();
        let before = self.link.look(move |desk| desk.store.compiled_context(&id))?.unwrap_or_default();
        let note = build_continuation_note(ContinuationInput {
            parent_run_id: &parent.id,
            before: &before,
            now: &compiled.context,
            drift: &drift,
            unfinished: unfinished_reason_of(parent).as_deref(),
        });
        let said = format!("Continuing run {} because {} changed", parent.id, what_changed(&drift));
        let mut run = next_run(parent, &agent, Continuation::Changes, &note)?;
        run.section_ref.clone_from(&compiled.context.target_ref);
        run.section_title = compiled.section_title;
        run.covered_refs = compiled.context.covered_refs;
        run.revision = compiled.context.revision;
        run.context_parts = compiled.context.parts;
        self.start_next(run, from, landing, note, compiled.context.text, said)
    }

    fn resume_from(&self, repo: &RepoInfo, from: &Parent, landing: Landing) -> Fallible<Run> {
        let parent = &from.run;
        if parent.is_active() {
            return refused("This run is still in progress.");
        }
        if from.in_use {
            return refused("This run’s check is still running in its worktree. Let it finish, or stop it, first.");
        }
        let Some(unfinished) = unfinished_reason_of(parent) else {
            return refused("This run finished, so there is nothing to resume. Change the specification to continue it.");
        };
        if never_started(parent) {
            return refused("This run’s agent never started, so there is no session to resume. Start a new run instead.");
        }
        from.require_nobody_beside("Resume or continue")?;
        if work::worktree_at(parent).is_none() {
            return refused("This run’s worktree has been removed, so there is nothing to resume.");
        }
        let agent = self.resumable(parent, Next::Resume)?;
        self.require_own_worktree(repo, from, Next::Resume)?;
        let compiled = self.recompiled(repo, parent)?.context;
        if compiled.revision != parent.revision && context_drift(&parent.context_parts, &compiled.parts).is_some() {
            return refused("The specification has changed since this run started. Continue it instead, so the agent is given the change.");
        }
        let note = build_resume_note(ResumeInput {
            parent_run_id: &parent.id,
            target_ref: &compiled.target_ref,
            scope: parent.scope.as_str(),
            revision: &parent.revision,
            unfinished: &unfinished,
        });
        let id = parent.id.clone();
        let before = self.link.look(move |desk| desk.store.compiled_context(&id))?;
        let run = next_run(parent, &agent, Continuation::Resume, &note)?;
        let said = format!("Resuming run {}, which did not finish: {unfinished}", parent.id);
        self.start_next(run, from, landing, note, before.unwrap_or(compiled.text), said)
    }

    fn resumable(&self, parent: &Run, next: Next) -> Fallible<Detected> {
        let done = next.done();
        let Some(session) = parent.session_id.clone().filter(|session| !session.is_empty()) else {
            return refused(format!("The agent did not report a session for this run, so it cannot be {done}."));
        };
        if parent.session_saved == Some(false) {
            return refused(format!("The agent never saved a session for this run, so it cannot be {done}."));
        }
        if !is_session_id(&session) {
            return refused("The session this run reported cannot be resumed.");
        }
        let Ok(agent) = get_agent(self.ctx(), &parent.agent_id) else {
            return refused(format!("{} is no longer configured.", parent.agent_label));
        };
        let label = &agent.info.label;
        if !agent.spec.adapter.capabilities().resume_session {
            return refused(format!("{label} cannot resume a session, so its runs cannot be {done}."));
        }
        if !agent.info.available {
            return refused(format!("{label} is not available: {}", agent.info.reason.as_deref().unwrap_or_default()).trim());
        }
        if self.link.look(move |desk| desk.store.all().any(|run| run.is_active() && run.session_id.as_ref() == Some(&session)))? {
            return refused("Another run is using this agent session.");
        }
        self.require_same_place(parent, agent.spec.isolation, label, next)?;
        Ok(agent)
    }

    fn require_same_place(&self, parent: &Run, now: IsolationMode, label: &str, next: Next) -> Fallible<()> {
        let (ran, verb) = (mode(parent.isolation.as_ref()), next.verb());
        if ran != now {
            return refused(format!(
                "This run ran {}, and {label} is now set to run {}, so it cannot {verb} this run. Start a new run instead.",
                mode_words(ran),
                mode_words(now)
            ));
        }
        let Some(isolation) = &parent.isolation else { return Ok(()) };
        let place = mode_of(isolation);
        match self.link.shared.places.presence(self.ctx(), isolation) {
            Presence::There => Ok(()),
            Presence::Gone => refused(format!("This run’s {place} has been removed, so there is nothing to {verb}.")),
            Presence::Unanswered(why) => refused(format!("This run’s {place} could not be asked, so the run cannot be {}: {why}", next.done())),
        }
    }

    fn recompiled(&self, repo: &RepoInfo, parent: &Run) -> Fallible<Compiled> {
        let snapshot = work::snapshot(&self.link, &repo.paths, Uncommitted::OnlyRead)?;
        let workspace = workspace_of(self.ctx(), &snapshot.files);
        let section = workspace.resolve_stored_ref(&parent.section_ref).map(|section| section.reference.clone());
        match section.and_then(|section| self.compile(&workspace, &section, parent.scope)) {
            Some(compiled) => Ok(compiled),
            None => refused("The section this run implemented is no longer in the specification."),
        }
    }

    fn start_next(&self, run: Run, from: &Parent, landing: Landing, note: String, compiled: String, said: String) -> Fallible<Run> {
        let origin = from.origin.clone().ok_or_else(|| failed("It is not known where the run worked."))?.continued_by(&run);
        self.link.ask(move |desk| {
            let id = run.id.clone();
            desk.store.write_text(&id, RunText::Context, &note)?;
            desk.store.write_text(&id, RunText::Compiled, &compiled)?;
            desk.store.add(run, origin)?;
            desk.land(landing);
            desk.status(&id, said, false);
            desk.publish(&id);
            drop(desk.begin(&id, Begin::Waiting, false));
            desk.pump();
            desk.store.require(&id).cloned()
        })
    }

    fn result_of(&self, repo: &RepoPaths, run: &Run) -> Fallible<String> {
        let (id, paths) = (run.id.clone(), repo.clone());
        let (origin, is_earlier) = self.link.look(move |desk| {
            desk.work_in(&paths);
            (desk.store.origin(&id), desk.store.is_earlier(&id))
        })?;
        let Some((origin, result)) = origin.and_then(|origin| origin.result.clone().map(|result| (origin, result))) else {
            let branch = run.branch.as_deref().unwrap_or_default();
            return refused(format!(
                "Sakuban has no note of the commit this run ended with, so its changes can be neither shown nor applied. Compare or merge its branch {branch} with git instead."
            ));
        };
        if is_earlier {
            let on_its_branch = Checkout::of(&origin, Some(repo)).require_on_the_way(&result);
            on_its_branch.map_err(|error| because("The run’s changes can be neither shown nor applied", error))?;
        }
        Ok(result)
    }

    pub fn apply_code(&self, id: &str) -> Fallible<Applied> {
        let repo = self.require_repo()?;
        let run = self.require(id)?;
        if run.is_active() {
            return refused("This run is still in progress.");
        }
        let Some(base) = &run.base_commit else { return refused("This run has no commits to apply.") };
        let head = self.result_of(&repo.paths, &run)?;
        let git = Git::of_the_author(&repo.paths.toplevel);
        let outside_spec = format!(":(top,exclude,literal){}", spec_repo_path(self.ctx(), &repo.paths));
        let files = diff_files(&git, base, Some(&head), &[&outside_spec])?.len();
        if files == 0 {
            return refused("This run changed nothing outside the specification.");
        }
        let dir = TempDir::new("apply")?;
        let patch = dir.file("run.patch");
        with_repo_lock(&repo.paths.common_dir, || {
            let output = format!("--output={patch}");
            let args = [["diff"].as_slice(), &DIFF_FLAGS, &["--binary", "--full-index", &output, base, &head, "--", &outside_spec]].concat();
            git.ok(&args)?;
            let applied = git.run(&["apply", "--index", "--whitespace=nowarn", &patch])?;
            if applied.success() { Ok(()) } else { refused(not_applied(&applied.stderr, run.branch.as_deref())) }
        })?;
        drop(dir);

        let branch = repo.branch;
        let (run_id, onto) = (id.to_owned(), branch.clone().unwrap_or_else(|| "your checkout".into()));
        let run = self.link.ask(move |desk| {
            if let Some(run) = desk.store.get_mut(&run_id) {
                run.applied_at = Some(clock::now());
                run.verdict = Some(RunVerdict::Adopted);
            }
            desk.store.save(&run_id)?;
            let plural = if files == 1 { "" } else { "s" };
            desk.status(&run_id, format!("Applied {files} changed file{plural} to {onto}, staged for review"), false);
            desk.publish(&run_id);
            desk.store.require(&run_id).cloned()
        })?;
        Ok(Applied { run, files, branch })
    }

    pub fn proposals(&self, id: &str) -> Fallible<Vec<ProposalFile>> {
        let run = self.get(id)?;
        let changed = run.outcome.as_ref().map(|outcome: &RunOutcome| outcome.spec_files.as_slice()).unwrap_or_default();
        let Some(repo) = repository_paths(&self.ctx().root)?.filter(|_| !changed.is_empty()) else { return Ok(Vec::new()) };
        let Some(base) = &run.base_commit else { return Ok(Vec::new()) };
        let head = self.result_of(&repo, &run)?;
        let within = format!("{}/", spec_repo_path(self.ctx(), &repo));
        let chapter = |path: &str| path.strip_prefix(&within).filter(|path| work::is_chapter(path) && !path.contains(['\n', '\0'])).map(str::to_owned);
        let before = |path: &str| Some(format!("{base}:{path}"));
        let after = |path: &str| Some(format!("{head}:{path}"));

        let mut wanted = Vec::new();
        let mut want = |path: &str, base: Option<String>, proposed: Option<String>| wanted.extend(chapter(path).map(|path| (path, base, proposed)));
        for file in changed.iter().filter(|file| !file.binary) {
            match (file.status, &file.old_path) {
                (sakuban_core::FileChangeStatus::Renamed, Some(old)) => {
                    want(old, before(old), None);
                    want(&file.path, None, after(&file.path));
                }
                (sakuban_core::FileChangeStatus::Added, _) => want(&file.path, None, after(&file.path)),
                (sakuban_core::FileChangeStatus::Deleted, _) => want(&file.path, before(&file.path), None),
                _ => want(&file.path, before(&file.path), after(&file.path)),
            }
        }
        let names = wanted.iter().flat_map(|(_, base, proposed)| [base, proposed]).flatten().cloned().collect::<Vec<_>>();
        let mut texts = read_blobs(&repo.toplevel, &names)?.into_iter();
        let mut text = |name: Option<String>| name.and_then(|_| texts.next().flatten());
        Ok(wanted.into_iter().map(|(path, base, proposed)| ProposalFile { path, base: text(base), proposed: text(proposed) }).collect())
    }

    pub fn decide_proposal(&self, id: &str, key: &str, decision: Option<ProposalDecision>) -> Fallible<Run> {
        self.require_owner()?;
        let (id, key) = (id.to_owned(), key.to_owned());
        self.link.ask(move |desk| {
            let run = desk.store.require(&id)?;
            if key.is_empty() || text::utf16_len(&key) > LONGEST_REF {
                return invalid("key must name a proposal");
            }
            let others = run.proposal_decisions.len() - usize::from(run.proposal_decisions.contains_key(&key));
            if others + usize::from(decision.is_some()) > MOST_DECISIONS {
                return invalid("Too many decisions are recorded for this run");
            }
            if let Some(run) = desk.store.get_mut(&id) {
                match decision {
                    Some(decision) => run.proposal_decisions.insert(key, decision),
                    None => run.proposal_decisions.remove(&key),
                };
            }
            desk.keep(&id)?;
            desk.store.require(&id).cloned()
        })
    }

    pub fn set_verdict(&self, id: &str, verdict: Option<RunVerdict>) -> Fallible<Run> {
        self.require_owner()?;
        self.require(id)?;
        self.link.change(id, move |run| run.verdict = verdict)?;
        self.require(id)
    }

    fn reserve_at_rest(&self, flight: Flight, id: &str, active: &'static str, checking: &'static str) -> Fallible<Held> {
        self.require_owner()?;
        let repo = repository_paths(&self.ctx().root)?;
        let (id, paths) = (id.to_owned(), repo.clone());
        let (run, runs, sharing, origin, landing) = self.link.ask(move |desk| {
            if let Some(repo) = &paths {
                desk.work_in(repo);
            }
            let run = desk.store.require(&id)?.clone();
            if run.is_active() {
                return refused(active);
            }
            if desk.has_life(&id) {
                return refused(checking);
            }
            let sharing = desk.store.sharing(&id);
            if flight == Flight::Removing && sharing.iter().any(|other| desk.store.get(other).is_some_and(|run| desk.in_use(run))) {
                return refused("A continuation of this run is still using the worktree.");
            }
            let landing = desk.reserve(flight, &id)?;
            let runs = sharing.iter().filter_map(|other| desk.store.get(other)).cloned().collect();
            Ok((run, runs, sharing, desk.store.origin(&id), landing))
        })?;
        Ok(Held { run, runs, sharing, origin, repo, landing })
    }

    fn remove_place(&self, held: &Held, isolation: &RunIsolation) -> Fallible<()> {
        self.link.shared.places.remove(self.ctx(), isolation)?;
        let sharing = held.sharing.clone();
        self.link.ask(move |desk| {
            for id in sharing {
                desk.settle_place(&id, None)?;
                desk.keep(&id)?;
            }
            Ok(())
        })
    }

    fn is_all_gone(&self, held: &Held) -> Fallible<bool> {
        let has_folder = held.run.worktree_path.as_ref().is_some_and(|path| Path::new(path).symlink_metadata().is_ok());
        let has_place = held.run.isolation.as_ref().is_some_and(|isolation| self.link.shared.places.presence(self.ctx(), isolation) != Presence::Gone);
        let has_branch = match (&held.repo, &held.run.branch) {
            (Some(repo), Some(branch)) => Git::of_the_author(&repo.toplevel).commit(&format!("refs/heads/{branch}"))?.is_some(),
            _ => false,
        };
        Ok(!has_folder && !has_place && !has_branch)
    }

    fn by_hand<T>(&self, held: &Held) -> Fallible<T> {
        let maker = made_for(&held.run).to_owned();
        let known = self.link.look({
            let maker = maker.clone();
            move |desk| desk.store.get(&maker).is_some()
        })?;
        let unknown = "This run was recorded by an earlier version of Sakuban, which did not note whose worktree it works in";
        if known {
            return refused(format!("{unknown}, so nothing was removed. Remove run {maker} instead, which the worktree and branch are named after."));
        }
        let folder = held.run.worktree_path.as_ref().map(|path| format!("`git worktree remove {}`", quoted(path)));
        let branch = held.run.branch.as_ref().map(|branch| format!("`git branch -D {branch}`"));
        let place = held.run.isolation.as_ref().map(|isolation| match isolation {
            RunIsolation::Container { volume, .. } => format!("`docker volume rm {volume}`"),
            RunIsolation::Sandbox { sandbox } => format!("`sbx rm {sandbox}`"),
        });
        let steps = place.into_iter().chain(folder).chain(branch).collect::<Vec<_>>().join(", then ");
        refused(format!("{unknown}, so nothing was removed. If you no longer need its work, run {steps} yourself, and delete the run here afterwards."))
    }

    pub fn remove_worktree(&self, id: &str) -> Fallible<Run> {
        let held = self.reserve_at_rest(
            Flight::Removing,
            id,
            "The run is still in progress. Cancel it first.",
            "The run’s check is still running in the worktree. Stop it first.",
        )?;
        if !held.run.worktree_removed || held.run.isolation.is_some() {
            self.remove_what_it_works_in(&held)?;
        }
        let (id, sharing, landing) = (id.to_owned(), held.sharing, held.landing);
        self.link.ask(move |desk| {
            for other in sharing {
                if let Some(run) = desk.store.get_mut(&other).filter(|run| run.worktree_path.is_some()) {
                    run.worktree_removed = true;
                }
                desk.keep(&other)?;
            }
            desk.land(landing);
            desk.store.require(&id).cloned()
        })
    }

    fn remove_what_it_works_in(&self, held: &Held) -> Fallible<()> {
        let Some(origin) = held.origin.as_ref().filter(|origin| origin.proof == Proof::Marker) else {
            let has_folder = held.run.worktree_path.as_ref().is_some_and(|path| Path::new(path).symlink_metadata().is_ok());
            return if has_folder || held.run.isolation.is_some() { self.by_hand(held) } else { Ok(()) };
        };
        let checkout = Checkout::of(origin, held.repo.as_ref());
        let not_removed = |error| because("The worktree was not removed", error);
        let place = self.place_without_work(held).map_err(not_removed)?;
        if !held.run.worktree_removed {
            checkout.require_worktree_removable().and_then(|()| self.save_what_is_uncommitted(held, &checkout)).map_err(not_removed)?;
        }
        if let Some(isolation) = place {
            self.remove_place(held, isolation)?;
        }
        if held.run.worktree_removed { Ok(()) } else { checkout.remove_worktree(Loss::Refused).map_err(not_removed) }
    }

    fn place_without_work<'a>(&self, held: &'a Held) -> Fallible<Option<&'a RunIsolation>> {
        let Some(isolation) = &held.run.isolation else { return Ok(None) };
        if !held.runs.iter().any(|run| run.end_reason == Some(RunEndReason::BringOutFailed)) {
            return Ok(Some(isolation));
        }
        let place = mode_of(isolation);
        match self.link.shared.places.presence(self.ctx(), isolation) {
            Presence::There => refused(format!(
                "the run’s work could not be brought out of its {place} and is nowhere else. Bring it out again first, or delete the run if you do not need its work"
            )),
            Presence::Unanswered(why) => {
                refused(format!("the run’s work could not be brought out of its {place}, and the {place} could not be asked whether it is still there: {why}"))
            }
            Presence::Gone => {
                let (RunIsolation::Container { volume: name, .. } | RunIsolation::Sandbox { sandbox: name }) = isolation;
                self.link
                    .say(&held.run.id, format!("The {place} {name} is not there any more, so it was left out of the removal, and the run keeps naming it"));
                Ok(None)
            }
        }
    }

    fn save_what_is_uncommitted(&self, held: &Held, checkout: &Checkout<'_>) -> Fallible<()> {
        let is_the_agents = |run: &&Run| matches!(run.leftovers, Some(Leftovers::Uncommitted { .. }));
        let message = match held.runs.iter().find(is_the_agents) {
            Some(run) => leftovers_message(run),
            None => format!("Sakuban: what was uncommitted in the worktree of run {} when it was removed\n", held.run.id),
        };
        let Kept { commit, left, .. } = checkout.save(&message)?;
        let (id, sharing) = (held.run.id.clone(), held.sharing.clone());
        let note = match (&left, &commit) {
            (Some(left), _) => Some(left.note()),
            (None, Some(commit)) => Some(Leftovers::Committed { commit: commit.clone() }),
            (None, None) => None,
        };
        self.link.ask(move |desk| {
            for other in &sharing {
                if let Some(run) = desk.store.get_mut(other).filter(|run| note.is_some() || !matches!(run.leftovers, Some(Leftovers::Committed { .. }))) {
                    run.leftovers.clone_from(&note);
                }
            }
            if let Some(commit) = commit {
                desk.saw(&id, std::slice::from_ref(&commit));
                let short = commit.get(..8).unwrap_or(&commit);
                desk.status(&id, format!("Committed what was uncommitted in the worktree, as {short} on its branch"), false);
            }
            sharing.iter().try_for_each(|other| desk.keep(other))
        })?;
        let Some(left) = left else { return Ok(()) };
        let these = if left.files.len() == 1 { "it" } else { "them" };
        refused(format!("{} would be lost, because no commit has {these}: {}. Commit, move or delete {these} yourself, then try again", left.named(), left.why))
    }

    pub fn delete_run(&self, id: &str) -> Fallible<()> {
        let held = self.reserve_at_rest(
            Flight::Deleting,
            id,
            "The run is still in progress. Cancel it before deleting it.",
            "The run’s check is still running in the worktree. Stop it before deleting the run.",
        )?;
        if held.sharing.len() < 2 {
            self.remove_what_a_run_made(&held)?;
        }
        if let Some(repo) = &held.repo {
            let forgotten = with_repo_lock(&repo.common_dir, || undone::forget(&Git::of_the_author(&repo.toplevel), id));
            forgotten.map_err(|error| failed(format!("The run was not deleted, because what was kept from its check could not be: {error}")))?;
        }
        let known = held.origin.iter().filter(|_| held.sharing.len() > 1).flat_map(Origin::known).map(str::to_owned).collect::<Vec<_>>();
        let (id, landing) = (held.run.id, held.landing);
        self.link.ask(move |desk| {
            if !known.is_empty() {
                desk.saw(&id, &known);
            }
            desk.store.remove(&id)?;
            desk.land(landing);
            desk.announce(ServerEvent::RunRemoved { id });
            Ok(())
        })
    }

    fn remove_what_a_run_made(&self, held: &Held) -> Fallible<()> {
        let Some(origin) = held.origin.as_ref().filter(|origin| origin.proof == Proof::Marker) else {
            return if self.is_all_gone(held)? { Ok(()) } else { self.by_hand(held) };
        };
        let not_deleted = |error| because("The run was not deleted", error);
        let mut checkout = Checkout::of(origin, held.repo.as_ref());
        match checkout.require_deletable() {
            Err(error) if git_is_missing(&error) => {
                checkout = Checkout::of(origin, None);
                checkout.require_deletable()
            }
            checked => checked,
        }
        .map_err(not_deleted)?;
        if let Some(isolation) = &held.run.isolation {
            self.remove_place(held, isolation)?;
        }
        checkout.remove_worktree(Loss::Accepted).and_then(|()| checkout.delete_branch()).map_err(not_deleted)
    }

    pub fn rename_chapter(&self, from: &str, to: &str) -> Fallible<()> {
        let (from, to) = (chapter_key_of(from), chapter_key_of(to));
        self.link.ask(move |desk| {
            if !desk.is_owner() {
                return Ok(());
            }
            let renamed = |reference: &str| match reference.strip_prefix(&from) {
                Some(rest) if rest.is_empty() || rest.starts_with('#') => Some(format!("{to}{rest}")),
                _ => None,
            };
            let ids = desk.store.all().map(|run| run.id.clone()).collect::<Vec<_>>();
            for id in ids {
                let touched = desk.store.get(&id).is_some_and(|run| {
                    let refs = std::iter::once(&run.section_ref).chain(&run.covered_refs).chain(run.context_parts.iter().map(|part| &part.reference));
                    refs.into_iter().any(|reference| renamed(reference).is_some_and(|new| new != *reference))
                });
                let Some(run) = desk.store.get_mut(&id).filter(|_| touched) else { continue };
                let refs = std::iter::once(&mut run.section_ref).chain(&mut run.covered_refs);
                for reference in refs.chain(run.context_parts.iter_mut().map(|part| &mut part.reference)) {
                    if let Some(new) = renamed(reference) {
                        *reference = new;
                    }
                }
                desk.keep(&id)?;
            }
            Ok(())
        })
    }

    fn in_the_worktree(&self, repo: &RepoPaths, run: &Run) -> Fallible<Git> {
        Checkout::of(&work::own(&self.link, run)?, Some(repo)).inside().map_err(|error| because("The run’s changes cannot be shown", error))
    }

    pub fn diff(&self, id: &str, path: Option<&str>, scope: DiffScope, against: Option<&str>) -> Fallible<DiffBundle> {
        let run = self.get(id)?;
        let against = against.map(|other| self.get(other)).transpose()?;
        if against.as_ref().is_some_and(|other| run.is_active() || other.is_active()) {
            return refused("A run still in progress cannot be compared with another directly.");
        }
        let path = validate_repo_path(path)?;
        let nothing = || match against {
            Some(_) => refused("One of these runs has no result to compare."),
            None => Ok(DiffBundle::default()),
        };
        let Some(repo) = repository_paths(&self.ctx().root)? else { return nothing() };
        let base = match &against {
            Some(other) => Some(self.result_of(&repo, other)?),
            None => run.base_commit.clone(),
        };
        let Some(base) = base else { return nothing() };
        let worktree = work::worktree_at(&run).filter(|_| against.is_none() && run.is_active());
        let head = match worktree {
            Some(_) => None,
            None if run.is_active() => work::tip_of(&repo, &run)?,
            None => Some(self.result_of(&repo, &run)?),
        };
        if worktree.is_none() && head.is_none() {
            return nothing();
        }
        let spec = spec_repo_path(self.ctx(), &repo);
        let within = match (&path, scope) {
            (Some(path), scope) => {
                let in_spec = path.starts_with(&format!("{spec}/"));
                if (scope == DiffScope::Code && in_spec) || (scope == DiffScope::Spec && !in_spec) {
                    return Ok(DiffBundle::default());
                }
                Some(format!(":(top,literal){path}"))
            }
            (None, DiffScope::Code) => Some(format!(":(top,exclude,literal){spec}")),
            (None, DiffScope::Spec) => Some(format!(":(top,literal){spec}")),
            (None, DiffScope::All) => None,
        };
        let pathspecs = within.as_deref().into_iter().collect::<Vec<_>>();
        let git = if worktree.is_some() { self.in_the_worktree(&repo, &run)? } else { Git::of_the_author(&repo.toplevel) };
        diff_with_patch(&git, &base, head.as_deref(), &pathspecs)
    }
}

impl Drop for RunEngine {
    fn drop(&mut self) {
        self.close();
    }
}

struct Parent {
    run: Run,
    in_use: bool,
    child: Option<String>,
    beside: Option<String>,
    origin: Option<Origin>,
}

impl Parent {
    fn require_nobody_beside(&self, instead: &str) -> Fallible<()> {
        match (&self.child, &self.beside) {
            (Some(child), _) => refused(format!("This run was already continued by run {child}. {instead} that one instead.")),
            (None, Some(other)) => refused(format!("The run {other} is still working in this run’s worktree. Let it finish, or stop it, first.")),
            (None, None) => Ok(()),
        }
    }
}

struct Held {
    run: Run,
    runs: Vec<Run>,
    sharing: Vec<String>,
    origin: Option<Origin>,
    repo: Option<RepoPaths>,
    landing: Landing,
}

fn because(what: &str, error: ApiError) -> ApiError {
    match error {
        ApiError::Refused(why) => ApiError::Refused(format!("{what}: {why}.")),
        error => error,
    }
}

fn quoted(text: &str) -> String {
    let plain = |letter: char| letter.is_alphanumeric() || "/._-+=:@%,".contains(letter);
    if text.chars().all(plain) { text.to_owned() } else { format!("'{}'", text.replace('\'', r"'\''")) }
}

fn never_started(run: &Run) -> bool {
    run.started_at.is_none() || matches!(run.end_reason, Some(RunEndReason::SetupFailed | RunEndReason::SpawnFailed))
}

fn what_changed(drift: &ContextDrift) -> String {
    let target = drift.target.then(|| "the target".to_owned());
    let context = (!drift.context.is_empty()).then(|| format!("context ({})", drift.context.join(", ")));
    target.into_iter().chain(context).collect::<Vec<_>>().join(" and ")
}

fn next_run(parent: &Run, agent: &Detected, continuation: Continuation, note: &str) -> Fallible<Run> {
    let chars = text::utf16_len(note);
    Ok(Run {
        id: new_run_id(),
        parent_run_id: Some(parent.id.clone()),
        continuation: Some(continuation),
        agent_label: agent.info.label.clone(),
        agent_version: agent.info.version.clone(),
        model: validate_model(parent.model.as_deref())?,
        effort: validate_effort(&agent.spec, parent.effort.as_deref())?,
        context_chars: chars,
        context_tokens_estimate: chars.div_ceil(4),
        resolved_model: None,
        command: Vec::new(),
        status: RunStatus::Queued,
        end_reason: None,
        agent_ending: None,
        created_at: clock::now(),
        started_at: None,
        agent_exited_at: None,
        finished_at: None,
        resets_at: None,
        setup: None,
        check: None,
        worktree_removed: false,
        usage: RunUsage::default(),
        outcome: None,
        leftovers: None,
        undone: None,
        verdict: None,
        applied_at: None,
        error: None,
        exit_code: None,
        ..parent.clone()
    })
}

fn not_applied(stderr: &str, branch: Option<&str>) -> String {
    let why = stderr.lines().map(|line| line.strip_prefix("error: ").unwrap_or(line).trim()).filter(|line| !line.is_empty()).take(3).collect::<Vec<_>>();
    let why = if why.is_empty() { "git gave no reason".to_owned() } else { why.join("; ") };
    let branch = branch.unwrap_or_default();
    format!(
        "The run’s changes do not apply to your checkout as it stands, so nothing was changed ({why}). Commit or set aside your own changes to those files, or merge the branch {branch} with git."
    )
}

fn settle_place(link: &Link, id: &str, place: Option<RunIsolation>) -> Fallible<()> {
    let id = id.to_owned();
    link.ask(move |desk| {
        desk.settle_place(&id, place)?;
        desk.keep(&id)
    })
}

fn make_isolated(link: &Link, repo: &RepoPaths, id: &str, planned: RunIsolation, mode: IsolationMode, program: &str) -> Fallible<()> {
    let run = link.run(id)?.ok_or_else(|| failed("The run’s record is gone."))?;
    let places = &link.shared.places;
    let error = match places.make(link.ctx(), repo, &run, mode, program, &|text| link.say(id, text)) {
        Ok(made) => return settle_place(link, id, Some(made)),
        Err(error) => error,
    };
    match places.remove(link.ctx(), &planned) {
        Ok(()) => settle_place(link, id, None)?,
        Err(removal) => {
            link.say_error(id, format!("What was made of the run’s {} could not be removed: {removal}. Removing the run tries again.", mode_of(&planned)))
        }
    }
    Err(failed(format!("The run’s {} could not be made: {error}", mode_of(&planned))))
}
