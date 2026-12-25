use std::path::Path;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use sakuban_core::{
    ApiError, CompileOptions, CompiledContext, ContextDrift, Continuation, DiffScope, IsolationMode, ProposalDecision, ProposalFile, Run, RunEndReason,
    RunIsolation, RunOutcome, RunScope, RunStatus, RunTarget, RunUsage, RunVerdict, RunsAvailability, RunsBlocker, ServerEvent, SpecWorkspace, chapter_key_of,
    compile_context, context_drift, text,
};

use super::branches::{branch_name_for, branch_namespace};
use super::continuation::{ContinuationInput, ResumeInput, build_continuation_note, build_resume_note, unfinished_reason_of};
use super::desk::{self, Cancelling, Flight, Link, Ownership, Shared, on_a_thread, turn};
use super::diffs::{DIFF_FLAGS, DiffBundle, diff_files, diff_with_patch, resolve_commit, validate_repo_path};
use super::follow::{self, Recovered, Try, mode_of, reason_name, status_name};
use super::lifecycle::{Begin, Event, Unstarted};
use super::lock::{self, Claim};
use super::output::replay_lines;
use super::processes::{self, Process};
use super::store::{RunText, ScriptKind, new_run_id};
use super::work::{self, TempDir, Uncommitted};
use super::{clock, scripts};
use crate::agents::{Detected, get_agent, validate_effort, validate_model};
use crate::context::Context;
use crate::git::{
    GitOptions, RepoInfo, RepoPaths, git, git_is_missing, git_ok, git_retry, read_blobs, repo_info, repository_paths, spec_repo_path, with_repo_lock,
};
use crate::parsers::create_parser;
use crate::places::{Places, place_name};
use crate::watch::Asking;
use crate::workspace::workspace_of;
use crate::{Fallible, failed};

const MOST_TARGETS: usize = 12;
const MOST_DECISIONS: usize = 5000;
const LONGEST_REF: usize = 1000;
const PATIENCE: Duration = Duration::from_secs(2);
const LEFT_BEHIND_WAIT: Duration = Duration::from_secs(2);
const LEFT_BEHIND_POLL: Duration = Duration::from_millis(50);
const NEVER_BEGUN: &str = "Sakuban stopped before this run started. Start it again.";

pub struct RunOptions {
    pub wrapper: Vec<String>,
    pub grace: Duration,
    pub places: Arc<dyn Places>,
}

impl RunOptions {
    pub fn new(wrapper: Vec<String>) -> Self {
        Self { wrapper, grace: Duration::from_secs(5), places: Arc::new(unbuilt::NoPlaces) }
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

struct Continuing<'a> {
    link: &'a Link,
    id: String,
}

impl Drop for Continuing<'_> {
    fn drop(&mut self) {
        let id = std::mem::take(&mut self.id);
        let _ = self.link.look(move |desk| desk.continuing.remove(&id));
    }
}

impl RunEngine {
    pub fn open(ctx: Context, options: RunOptions) -> Fallible<Self> {
        ctx.ensure_data_dir()?;
        let shared = Shared {
            lock_file: ctx.data_dir.join("server.lock"),
            ctx,
            places: options.places,
            wrapper: options.wrapper,
            grace: options.grace,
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
        let prefix = repo.paths.prefix.clone();
        self.link.look(move |desk| desk.prefix = prefix)?;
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
            return refused(
                "The specification changed after the context was shown, so the runs were not started. Review the context again and start them once more.",
            );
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
            verdict: None,
            applied_at: None,
            proposal_decisions: Default::default(),
            isolation: None,
            error: None,
            exit_code: None,
        };
        let setup = ctx.scripts.setup.is_some() && isolation == IsolationMode::Off;
        let (kept, text) = (run.clone(), context.text.clone());
        let ended = self.link.ask(move |desk| {
            let id = kept.id.clone();
            desk.store.write_text(&id, RunText::Context, &text)?;
            desk.store.add(kept)?;
            desk.publish(&id);
            Ok(desk.begin(&id, Begin::Preparing, setup))
        })?;
        let made = work::create_worktree(&self.link, repo, &run);
        if let Err(error) = made {
            self.link.change(&id, |run| run.worktree_removed = true)?;
            self.link.tell(&id, Event::Failed(Unstarted::failed(format!("The worktree could not be created: {error}"))));
            let _ = ended.recv();
        } else if !self.link.look(|desk| desk.is_open() && desk.is_owner())? {
            let how = Unstarted::failed("Sakuban stopped before this run started.");
            follow::record_unstarted(&self.link, &id, &how)?;
        } else if let Some(place) = place_for(ctx, &id, isolation)? {
            self.make_place(repo, &id, place, isolation, &target.agent.spec.program)?;
        } else {
            self.link.tell(&id, Event::Ready);
            self.link.look(desk::Desk::pump)?;
        }
        Ok(self.link.run(&id)?.unwrap_or(run))
    }

    fn make_place(&self, repo: &RepoInfo, id: &str, place: RunIsolation, mode: IsolationMode, program: &str) -> Fallible<()> {
        let scripts = &self.ctx().scripts;
        if scripts.setup.is_some() || scripts.check.is_some() {
            self.link.say(id, "The workspace’s setup and check commands are not run for an isolated run: they would run its code on your machine");
        }
        let planned = place.clone();
        self.link.change(id, move |run| run.isolation = Some(planned))?;
        let (link, repo, id, program) = (self.link.clone(), repo.paths.clone(), id.to_owned(), program.to_owned());
        let run = id.clone();
        let landing = self.link.look(move |desk| desk.take_off(Flight::Making, &run))?;
        on_a_thread("sakuban-place", move || {
            let event = match make_isolated(&link, &repo, &id, place, mode, &program) {
                Ok(()) => Event::Ready,
                Err(error) => Event::Failed(Unstarted::failed(error.to_string())),
            };
            drop(landing);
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
        let place = self.link.ask(move |desk| {
            if !desk.is_open() {
                return refused("Sakuban is stopping, so the work cannot be brought out now.");
            }
            let run = desk.store.require(&run_id)?;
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
            if desk.continuing.contains(&run.id) {
                return refused("This run is already being continued or resumed.");
            }
            Ok(isolation)
        })?;
        if !self.link.shared.places.exists(self.ctx(), &place) {
            return refused("This run’s place is not available now, so its work cannot be brought out.");
        }
        let run_id = id.to_owned();
        let (run, landing) = self.link.ask(move |desk| {
            if desk.is_under_way(Flight::Collecting, &run_id) {
                return refused("This run’s work is already being brought out.");
            }
            let run = desk.store.require(&run_id)?.clone();
            Ok((run, desk.take_off(Flight::Collecting, &run_id)))
        })?;
        let again = self.collect_again(&run, &place);
        drop(landing);
        again?;
        self.require(id)
    }

    fn collect_again(&self, run: &Run, place: &RunIsolation) -> Fallible<()> {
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
            let _ = self.link.look(move |desk| desk.prefix = repo.prefix);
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
        if !run.is_active() {
            return Ok(());
        }
        let id = run.id.clone();
        let proc = self.link.look(move |desk| desk.store.read_proc(&id))?;
        if run.status == RunStatus::Queued && proc.is_none() {
            return follow::record_unstarted(&self.link, &run.id, &Unstarted::interrupted(NEVER_BEGUN));
        }
        self.follow_again(&run.id, proc)
    }

    fn follow_again(&self, id: &str, proc: Option<super::store::ProcInfo>) -> Fallible<()> {
        let (run_id, spawned_at) = (id.to_owned(), proc.as_ref().map(|proc| proc.spawned_at.clone()));
        let (run, paths) = self.link.ask(move |desk| {
            if let Some(run) = desk.store.get_mut(&run_id).filter(|run| run.status == RunStatus::Queued) {
                run.status = RunStatus::Running;
                run.started_at = run.started_at.take().or(spawned_at);
                desk.keep(&run_id)?;
            }
            Ok((desk.store.require(&run_id)?.clone(), desk.store.paths(&run_id)?))
        })?;
        let mut parser = create_parser(follow::parser_kind(self.ctx(), &run.agent_id));
        let seen = replay_lines(&paths.stdout, proc.as_ref().map(|proc| proc.stdout_offset), |line| drop(parser.feed(line)));
        let offsets = match &proc {
            Some(proc) => (proc.stdout_offset, proc.stderr_offset),
            None => (seen, std::fs::metadata(&paths.stderr).map_or(0, |info| info.len())),
        };
        let process = proc.as_ref().and_then(|proc| Process::started_as(proc.pid, proc.start_time.as_deref()));
        let still_running = process.is_some();
        follow::follow_again(&self.link, Recovered { run, proc, process, parser, paths, offsets })?;
        let run_id = id.to_owned();
        if still_running {
            return self.link.look(move |desk| {
                desk.status(&run_id, "Sakuban restarted; following this run again", false);
                drop(desk.begin(&run_id, Begin::Running, false));
            });
        }
        let collected = self.link.look(move |desk| {
            drop(desk.begin(&run_id, Begin::Exited, false));
            desk.landing_of(Flight::Collecting, &run_id)
        })?;
        if let Some(collected) = collected {
            let _ = collected.recv();
        }
        Ok(())
    }

    fn settle_scripts(&self, run: &Run) -> Fallible<()> {
        let id = run.id.clone();
        if let Some(proc) = self.link.look(move |desk| desk.store.read_script_proc(&id))? {
            self.stop_left_behind(proc.pid, proc.start_time.as_deref());
            let id = run.id.clone();
            self.link.ask(move |desk| desk.store.remove_script_proc(&id))?;
        }
        for (kind, script) in [(ScriptKind::Setup, &run.setup), (ScriptKind::Check, &run.check)] {
            let Some(script) = script.as_ref().filter(|script| script.finished_at.is_none()) else { continue };
            let error = scripts::shutdown_error();
            let mut result = sakuban_core::ScriptResult { finished_at: Some(clock::now()), passed: false, error: Some(error), ..script.clone() };
            if kind == ScriptKind::Check {
                result = work::undo_check(&self.link, run, result);
            }
            let id = run.id.clone();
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
        self.link.ask(move |desk| {
            desk.store.require(&run_id)?;
            if desk.continuing.insert(run_id) { Ok(()) } else { refused("This run is already being continued.") }
        })?;
        let _continuing = Continuing { link: &self.link, id: id.to_owned() };
        let run_id = id.to_owned();
        let (parent, in_use, child) = self.link.ask(move |desk| {
            let parent = desk.store.require(&run_id)?.clone();
            let child = desk.store.all().find(|run| run.parent_run_id.as_ref() == Some(&run_id)).map(|run| run.id.clone());
            Ok((parent.clone(), desk.in_use(&parent), child))
        })?;
        match next {
            Next::Continue => self.continue_from(&repo, &parent, in_use, child),
            Next::Resume => self.resume_from(&repo, &parent, in_use, child),
        }
    }

    fn continue_from(&self, repo: &RepoInfo, parent: &Run, in_use: bool, child: Option<String>) -> Fallible<Run> {
        if parent.is_active() {
            return refused("This run is still in progress. Let it finish, or cancel it, before continuing it.");
        }
        if in_use {
            return refused("This run’s check is still running in its worktree. Let it finish, or stop it, first.");
        }
        if let Some(child) = child {
            return refused(format!("This run was already continued by run {child}. Continue that one instead."));
        }
        if work::worktree_at(parent).is_none() {
            return refused("This run’s worktree has been removed, so there is nothing to continue.");
        }
        if never_started(parent) {
            return refused("This run’s agent never started, so there is no session to continue. Start a new run instead.");
        }
        let agent = self.resumable(parent, Next::Continue)?;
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
        self.start_next(run, note, compiled.context.text, said)
    }

    fn resume_from(&self, repo: &RepoInfo, parent: &Run, in_use: bool, child: Option<String>) -> Fallible<Run> {
        if parent.is_active() {
            return refused("This run is still in progress.");
        }
        if in_use {
            return refused("This run’s check is still running in its worktree. Let it finish, or stop it, first.");
        }
        let Some(unfinished) = unfinished_reason_of(parent) else {
            return refused("This run finished, so there is nothing to resume. Change the specification to continue it.");
        };
        if never_started(parent) {
            return refused("This run’s agent never started, so there is no session to resume. Start a new run instead.");
        }
        if let Some(child) = child {
            return refused(format!("This run was already continued by run {child}. Resume or continue that one instead."));
        }
        if work::worktree_at(parent).is_none() {
            return refused("This run’s worktree has been removed, so there is nothing to resume.");
        }
        let agent = self.resumable(parent, Next::Resume)?;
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
        self.start_next(run, note, before.unwrap_or(compiled.text), format!("Resuming run {}, which did not finish: {unfinished}", parent.id))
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
        match &parent.isolation {
            Some(isolation) if !self.link.shared.places.exists(self.ctx(), isolation) => {
                refused(format!("This run’s {} has been removed, so there is nothing to {verb}.", mode_of(isolation)))
            }
            _ => Ok(()),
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

    fn start_next(&self, run: Run, note: String, compiled: String, said: String) -> Fallible<Run> {
        self.link.ask(move |desk| {
            let id = run.id.clone();
            desk.store.write_text(&id, RunText::Context, &note)?;
            desk.store.write_text(&id, RunText::Compiled, &compiled)?;
            desk.store.add(run)?;
            desk.status(&id, said, false);
            desk.publish(&id);
            drop(desk.begin(&id, Begin::Waiting, false));
            desk.pump();
            desk.store.require(&id).cloned()
        })
    }

    pub fn apply_code(&self, id: &str) -> Fallible<Applied> {
        let repo = self.require_repo()?;
        let run = self.require(id)?;
        if run.is_active() {
            return refused("This run is still in progress.");
        }
        let head = work::head_of(&repo.paths, &run)?;
        let (Some(base), Some(head)) = (&run.base_commit, head) else { return refused("This run has no commits to apply.") };
        let top = &repo.paths.toplevel;
        let outside_spec = format!(":(top,exclude,literal){}", spec_repo_path(self.ctx(), &repo.paths));
        let files = diff_files(top, base, Some(&head), &[&outside_spec])?.len();
        if files == 0 {
            return refused("This run changed nothing outside the specification.");
        }
        let dir = TempDir::new("apply")?;
        let patch = dir.file("run.patch");
        with_repo_lock(&repo.paths.common_dir, || {
            let output = format!("--output={patch}");
            let args = [["diff"].as_slice(), &DIFF_FLAGS, &["--binary", "--full-index", &output, base, &head, "--", &outside_spec]].concat();
            git_ok(top, &args)?;
            let applied = git(top, &["apply", "--index", "--whitespace=nowarn", &patch], &GitOptions::default())?;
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
        let (Some(base), Some(head)) = (&run.base_commit, work::head_of(&repo, &run)?) else { return Ok(Vec::new()) };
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

    fn require_at_rest(&self, id: &str, active: &'static str, checking: &'static str) -> Fallible<Run> {
        self.require_owner()?;
        let id = id.to_owned();
        self.link.ask(move |desk| {
            let run = desk.store.require(&id)?;
            if run.is_active() {
                return refused(active);
            }
            if desk.in_use(run) {
                return refused(checking);
            }
            if desk.is_under_way(Flight::Collecting, &id) {
                return refused("The run’s work is being brought out. Wait for that to finish.");
            }
            Ok(run.clone())
        })
    }

    pub fn remove_worktree(&self, id: &str) -> Fallible<Run> {
        let run =
            self.require_at_rest(id, "The run is still in progress. Cancel it first.", "The run’s check is still running in the worktree. Stop it first.")?;
        let places = &self.link.shared.places;
        let Some(path) = run.worktree_path.clone().filter(|_| !run.worktree_removed) else {
            if let Some(isolation) = &run.isolation {
                places.remove(self.ctx(), isolation)?;
                self.link.change(id, |run| run.isolation = None)?;
            }
            return self.require(id);
        };
        let shared_path = path.clone();
        let sharing = self.link.ask(move |desk| {
            let sharing = desk.store.all().filter(|run| run.worktree_path.as_ref() == Some(&shared_path)).collect::<Vec<_>>();
            if sharing.iter().any(|run| desk.in_use(run)) {
                return refused("A continuation of this run is still using the worktree.");
            }
            Ok(sharing.into_iter().map(|run| run.id.clone()).collect::<Vec<_>>())
        })?;
        if let Some(isolation) = &run.isolation {
            places.remove(self.ctx(), isolation)?;
            let sharing = sharing.clone();
            self.link.look(move |desk| {
                for id in sharing {
                    if let Some(run) = desk.store.get_mut(&id) {
                        run.isolation = None;
                    }
                }
            })?;
        }
        work::drop_worktree(repository_paths(&self.ctx().root)?.as_ref(), Path::new(&path))?;
        for id in &sharing {
            self.link.change(id, |run| run.worktree_removed = true)?;
        }
        self.require(id)
    }

    pub fn delete_run(&self, id: &str) -> Fallible<()> {
        let run = self.require_at_rest(
            id,
            "The run is still in progress. Cancel it before deleting it.",
            "The run’s check is still running in the worktree. Stop it before deleting the run.",
        )?;
        let (own, branch) = (run.id.clone(), run.branch.clone());
        let is_shared = self.link.look(move |desk| branch.is_some() && desk.store.all().any(|other| other.id != own && other.branch == branch))?;
        if !is_shared {
            self.remove_what_a_run_made(&run)?;
        }
        let id = run.id;
        self.link.ask(move |desk| {
            desk.store.remove(&id)?;
            desk.announce(ServerEvent::RunRemoved { id });
            Ok(())
        })
    }

    fn remove_what_a_run_made(&self, run: &Run) -> Fallible<()> {
        let mut repo = repository_paths(&self.ctx().root)?;
        let mut has_git = true;
        if let (Some(found), Some(branch)) = (&repo, &run.branch) {
            match work::checked_out_at(found, branch) {
                Ok(places) => {
                    let own = run.worktree_path.as_ref().map(|path| work::real(Path::new(path)));
                    if let Some(elsewhere) = places.iter().find(|path| Some(work::real(path)) != own) {
                        return refused(format!(
                            "The branch {branch} is checked out in {}. Switch that checkout to another branch first.",
                            elsewhere.display()
                        ));
                    }
                }
                Err(error) if git_is_missing(&error) => {
                    has_git = false;
                    repo = None;
                }
                Err(error) => return Err(error),
            }
        }
        if let Some(isolation) = &run.isolation {
            self.link.shared.places.remove(self.ctx(), isolation)?;
            if has_git {
                repo = repository_paths(&self.ctx().root)?;
            }
        }
        if let Some(path) = run.worktree_path.as_ref().filter(|_| !run.worktree_removed) {
            work::drop_worktree(repo.as_ref(), Path::new(path))?;
        }
        if let (Some(repo), Some(branch)) = (&repo, &run.branch)
            && resolve_commit(&repo.toplevel, &format!("refs/heads/{branch}"))?.is_some()
        {
            with_repo_lock(&repo.common_dir, || git_retry(&repo.toplevel, &["branch", "-D", branch], &GitOptions::default()))?;
        }
        Ok(())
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
            Some(other) => work::head_of(&repo, other)?,
            None => run.base_commit.clone(),
        };
        let Some(base) = base else { return nothing() };
        let worktree = work::worktree_at(&run).filter(|_| against.is_none() && run.is_active());
        let head = if worktree.is_some() { None } else { work::head_of(&repo, &run)? };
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
        diff_with_patch(worktree.unwrap_or(&repo.toplevel), &base, head.as_deref(), &pathspecs)
    }
}

impl Drop for RunEngine {
    fn drop(&mut self) {
        self.close();
    }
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

fn make_isolated(link: &Link, repo: &RepoPaths, id: &str, planned: RunIsolation, mode: IsolationMode, program: &str) -> Fallible<()> {
    let run = link.run(id)?.ok_or_else(|| failed("The run’s record is gone."))?;
    let places = &link.shared.places;
    let error = match places.make(link.ctx(), repo, &run, mode, program, &|text| link.say(id, text)) {
        Ok(made) => return link.change(id, move |run| run.isolation = Some(made)),
        Err(error) => error,
    };
    match places.remove(link.ctx(), &planned) {
        Ok(()) => link.change(id, |run| run.isolation = None)?,
        Err(removal) => {
            link.say_error(id, format!("What was made of the run’s {} could not be removed: {removal}. Removing the run tries again.", mode_of(&planned)))
        }
    }
    Err(failed(format!("The run’s {} could not be made: {error}", mode_of(&planned))))
}

mod unbuilt {
    use std::path::Path;

    use sakuban_core::{ApiError, IsolationMode, Run, RunIsolation};

    use crate::Fallible;
    use crate::context::Context;
    use crate::git::RepoPaths;
    use crate::places::{PlaceCollected, PlaceLaunch, Places};

    pub struct NoPlaces;

    fn not_yet<T>() -> Fallible<T> {
        Err(ApiError::Unsupported("Isolated runs are not built yet.".into()))
    }

    impl Places for NoPlaces {
        fn make(&self, _: &Context, _: &RepoPaths, _: &Run, _: IsolationMode, _: &str, _: &dyn Fn(&str)) -> Fallible<RunIsolation> {
            not_yet()
        }
        fn prepare(&self, _: &Context, _: &RepoPaths, _: &Run, _: &RunIsolation, _: &Path, _: &str) -> Fallible<PlaceLaunch> {
            not_yet()
        }
        fn collect(&self, _: &Context, _: &RepoPaths, _: &Run, _: &RunIsolation) -> Fallible<PlaceCollected> {
            not_yet()
        }
        fn exists(&self, _: &Context, _: &RunIsolation) -> bool {
            false
        }
        fn remove(&self, _: &Context, _: &RunIsolation) -> Fallible<()> {
            not_yet()
        }
        fn stop(&self, _: &Context, _: &RunIsolation) -> Fallible<()> {
            not_yet()
        }
    }
}
