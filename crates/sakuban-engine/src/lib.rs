pub mod agents;
pub mod cli;
pub mod context;
pub mod git;
pub mod history;
pub mod incoming;
pub mod isolation;
mod moves;
pub mod parsers;
pub mod places;
pub mod process;
pub mod runs;
pub mod serial;
pub mod watch;
pub mod workspace;

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::Arc;

use sakuban_core::{ApiError, ApiResult, Reply, RepositoryState, Request, RunMode, ServerEvent, WorkspaceSnapshot};

use runs::diffs::DiffBundle;
use runs::engine::{Applied, RunEngine, RunOptions};
use watch::{Asking, RunsCheck, SpecWatcher};

pub use context::Context;
pub use runs::wrapper::main as run_wrapper;

pub type Fallible<T> = Result<T, ApiError>;

pub type EventSink = Arc<dyn Fn(ServerEvent) + Send + Sync>;

#[derive(Clone, Debug)]
pub struct EngineOptions {
    pub root: PathBuf,
    pub home: Option<PathBuf>,
    pub wrapper: Vec<String>,
}

pub struct Engine {
    ctx: Context,
    runs: Arc<RunEngine>,
    watcher: SpecWatcher,
}

const MISTAKE: &str = "Sakuban made a mistake and could not answer.";

fn guarded<T>(task: impl FnOnce() -> Fallible<T>) -> Fallible<T> {
    catch_unwind(AssertUnwindSafe(task)).unwrap_or_else(|_| Err(failed(MISTAKE)))
}

impl Engine {
    pub fn open(options: EngineOptions, events: EventSink) -> Fallible<Self> {
        let ctx = Context::open(&options.root, options.home.as_deref(), events)?;
        let runs = Arc::new(RunEngine::open(ctx.clone(), RunOptions::new(options.wrapper))?);
        let check: RunsCheck = {
            let runs = Arc::clone(&runs);
            Arc::new(move |repo, asking| runs.availability(repo, asking))
        };
        let watcher = watch::watch_spec(&ctx, check)?;
        Ok(Self { ctx, runs, watcher })
    }

    pub fn handle(&self, request: Request) -> ApiResult {
        guarded(|| self.answer(request))
    }

    pub fn close(&self) {
        self.watcher.close();
        self.runs.close();
    }

    fn answer(&self, request: Request) -> ApiResult {
        let ctx = &self.ctx;
        let runs = &self.runs;
        Ok(match request {
            Request::Workspace => Reply::Workspace(Box::new(self.workspace()?)),
            Request::WriteFile { path, content, base_hash } => {
                Reply::File(self.changing(|| {
                    let file = workspace::write_spec_file(ctx, &path, &content, base_hash.as_deref())?;
                    self.watcher.expect_news_of([file.path.as_str()]);
                    Ok(file)
                })?)
            }
            Request::RenameFile { from, to } => {
                let workspace::RenameResult { file, rewritten, skipped } = self.changing(|| {
                    let renamed = workspace::rename_chapter(ctx, &from, &to)?;
                    if let Err(error) = runs.rename_chapter(&from, &renamed.file.path) {
                        eprintln!("[sakuban] {from} is now {to}, but its runs could not be told: {error}");
                    }
                    let written = renamed.rewritten.iter().chain([&renamed.file]).map(|file| file.path.as_str());
                    self.watcher.expect_news_of(written.chain([from.as_str()]));
                    Ok(renamed)
                })?;
                Reply::Renamed { file, rewritten, skipped }
            }
            Request::DeleteFile { path, base_hash } => {
                self.changing(|| {
                    workspace::delete_spec_file(ctx, &path, &base_hash)?;
                    self.watcher.expect_news_of([path.as_str()]);
                    Ok(())
                })?;
                Reply::Done
            }
            Request::Incoming => Reply::Incoming(incoming::list_incoming(ctx)?),
            Request::DecideIncoming { id, key, decision } => Reply::Incoming(incoming::decide_incoming(ctx, &id, &key, decision)?),
            Request::History { path } => Reply::Commits(history::chapter_history(ctx, path.as_deref())?),
            Request::SectionHistory { reference } => Reply::Versions(history::section_history(ctx, &reference)?),
            Request::Checkpoint { message } => {
                let (commit, state) = history::checkpoint(ctx, &message, || Ok(self.refreshed().unwrap_or_else(|| self.repository())))?;
                Reply::Checkpointed { commit, state }
            }
            Request::Agents => Reply::Agents(agents::list_agents(ctx)?),
            Request::Runs => Reply::Runs(runs.list()?),
            Request::StartRuns { section_ref, scope, targets, expected_revision } => {
                Reply::Runs(runs.start(&section_ref, scope, &targets, expected_revision.as_deref())?)
            }
            Request::RunContext { id } => Reply::Context(runs.context(&id)?),
            Request::RunEvents { id } => Reply::Events(runs.events(&id)?),
            Request::RunDiff { id, path, scope, against } => {
                let DiffBundle { diff, files } = runs.diff(&id, path.as_deref(), scope, against.as_deref())?;
                Reply::Diff { diff, files }
            }
            Request::CancelRun { id } => Reply::Run(Box::new(runs.cancel(&id)?)),
            Request::ContinueRun { id } => Reply::Run(Box::new(runs.continue_run(&id)?)),
            Request::ResumeRun { id } => Reply::Run(Box::new(runs.resume(&id)?)),
            Request::BringOutRun { id } => Reply::Run(Box::new(runs.bring_out_again(&id)?)),
            Request::SetVerdict { id, verdict } => Reply::Run(Box::new(runs.set_verdict(&id, verdict)?)),
            Request::ApplyRun { id } => {
                let Applied { run, files, branch } = runs.apply_code(&id)?;
                Reply::Applied { run: Box::new(run), files, branch }
            }
            Request::RunProposals { id } => Reply::Proposals(runs.proposals(&id)?),
            Request::DecideProposal { id, key, decision } => Reply::Run(Box::new(runs.decide_proposal(&id, &key, decision)?)),
            Request::RemoveWorktree { id } => Reply::Run(Box::new(runs.remove_worktree(&id)?)),
            Request::DeleteRun { id } => {
                runs.delete_run(&id)?;
                Reply::Done
            }
        })
    }

    fn workspace(&self) -> Fallible<WorkspaceSnapshot> {
        let watch::WorkspaceContents { files, state } = self.watcher.open()?;
        Ok(WorkspaceSnapshot {
            name: self.ctx.name.clone(),
            root: self.ctx.root.to_string_lossy().into_owned(),
            spec_dir: self.ctx.spec_dir.clone(),
            git: state.git,
            files,
            runs: state.runs,
            run_mode: RunMode::Execute,
        })
    }

    fn changing<T>(&self, change: impl FnOnce() -> Fallible<T>) -> Fallible<T> {
        workspace::spec_change(&self.ctx, || {
            let changed = change()?;
            self.refreshed();
            Ok(changed)
        })
    }

    fn refreshed(&self) -> Option<RepositoryState> {
        guarded(|| self.watcher.flush()).inspect_err(|error| eprintln!("[sakuban] the specification will be read again: {error}")).ok().map(|now| now.state)
    }

    fn repository(&self) -> RepositoryState {
        let (repo, git) = git::observed(git::worktree_status(&self.ctx)).unzip();
        RepositoryState { git, runs: self.runs.availability(repo.as_ref(), Asking::Passively).unwrap_or_default() }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        self.close();
    }
}

pub fn failed(error: impl std::fmt::Display) -> ApiError {
    ApiError::Failed(error.to_string())
}
