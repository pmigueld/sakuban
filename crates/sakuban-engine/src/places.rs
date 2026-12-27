mod container;
mod hosts;
mod landing;
mod sandbox;
mod tools;

use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use sakuban_core::{IsolationMode, Run, RunIsolation};

use crate::agents::LaunchIsolation;
use crate::context::{Context, at};
use crate::git::RepoPaths;
use crate::isolation::forget_isolation_readiness;
use crate::{Fallible, failed};

pub use hosts::{deny_rules, host_of, remote_hosts};
pub(crate) use landing::{DRIVERS, guards_against};
pub use landing::{Landing, checkout_guards, land_result};

const COMMIT_INSIDE: &str = r#"set -e
G="git -c core.hooksPath=/dev/null -c core.fsmonitor=false -c commit.gpgsign=false"
rm -f "$($G rev-parse --git-path index.lock)"
$G add -A
if ! $G diff --cached --quiet; then $G commit --no-verify -q -F - && echo committed; fi"#;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PlaceWrap {
    Container { executable: String },
    Sandbox { before: Vec<String> },
}

impl PlaceWrap {
    pub fn argv(&self, argv: &[String]) -> Vec<String> {
        match self {
            Self::Container { executable } => std::iter::once(executable.clone()).chain(argv.iter().skip(1).cloned()).collect(),
            Self::Sandbox { before } => before.iter().chain(argv).cloned().collect(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct PlaceLaunch {
    pub isolation: LaunchIsolation,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    pub wrap: PlaceWrap,
    pub place: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlaceCollected {
    pub head: String,
    pub committed: bool,
    pub warning: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Presence {
    There,
    Gone,
    Unanswered(String),
}

pub trait Places: Send + Sync {
    fn make(&self, ctx: &Context, repo: &RepoPaths, run: &Run, mode: IsolationMode, agent_program: &str, say: &dyn Fn(&str)) -> Fallible<RunIsolation>;
    fn prepare(&self, ctx: &Context, repo: &RepoPaths, run: &Run, isolation: &RunIsolation, executable: &Path, prefix: &str) -> Fallible<PlaceLaunch>;
    fn collect(&self, ctx: &Context, repo: &RepoPaths, run: &Run, isolation: &RunIsolation, landed: Option<&str>) -> Fallible<PlaceCollected>;
    fn presence(&self, ctx: &Context, isolation: &RunIsolation) -> Presence;
    fn remove(&self, ctx: &Context, isolation: &RunIsolation) -> Fallible<()>;
    fn stop(&self, ctx: &Context, isolation: &RunIsolation) -> Fallible<()>;
}

pub struct RealPlaces;

impl Places for RealPlaces {
    fn make(&self, ctx: &Context, repo: &RepoPaths, run: &Run, mode: IsolationMode, agent_program: &str, say: &dyn Fn(&str)) -> Fallible<RunIsolation> {
        forget_isolation_readiness();
        match mode {
            IsolationMode::Off => Err(failed("A run on the machine itself has no place of its own")),
            IsolationMode::Container => container::make(ctx, repo, run, say),
            IsolationMode::Sandbox => sandbox::make(ctx, repo, run, agent_program, say),
        }
    }

    fn prepare(&self, ctx: &Context, repo: &RepoPaths, run: &Run, isolation: &RunIsolation, executable: &Path, prefix: &str) -> Fallible<PlaceLaunch> {
        let below = prefix.trim_end_matches('/');
        match Stored::checked(isolation)? {
            Stored::Container { name, image } => container::prepare(ctx, repo, run, [name, image], executable, below),
            Stored::Sandbox { name } => sandbox::prepare(ctx, name, below),
        }
    }

    fn collect(&self, ctx: &Context, repo: &RepoPaths, run: &Run, isolation: &RunIsolation, landed: Option<&str>) -> Fallible<PlaceCollected> {
        match Stored::checked(isolation)? {
            Stored::Container { name, image } => container::collect(ctx, repo, run, [name, image], landed),
            Stored::Sandbox { name } => sandbox::collect(ctx, repo, run, name, landed),
        }
    }

    fn presence(&self, ctx: &Context, isolation: &RunIsolation) -> Presence {
        let asked = match Stored::checked(isolation) {
            Ok(Stored::Container { name, .. }) => container::presence(ctx, name),
            Ok(Stored::Sandbox { name }) => sandbox::presence(ctx, name),
            Err(_) => Ok(Presence::Gone),
        };
        asked.unwrap_or_else(|error| Presence::Unanswered(error.to_string()))
    }

    fn remove(&self, ctx: &Context, isolation: &RunIsolation) -> Fallible<()> {
        match Stored::checked(isolation)? {
            Stored::Container { name, .. } => container::remove(ctx, name),
            Stored::Sandbox { name } => sandbox::remove(ctx, name),
        }
    }

    fn stop(&self, ctx: &Context, isolation: &RunIsolation) -> Fallible<()> {
        match Stored::checked(isolation)? {
            Stored::Container { name, .. } => container::stop(ctx, name),
            Stored::Sandbox { name } => sandbox::stop(ctx, name),
        }
    }
}

enum Stored<'a> {
    Container { name: &'a str, image: &'a str },
    Sandbox { name: &'a str },
}

impl<'a> Stored<'a> {
    fn checked(isolation: &'a RunIsolation) -> Fallible<Self> {
        let (mode, name, stored) = match isolation {
            RunIsolation::Container { volume, image } => ("container", volume, Self::Container { name: volume, image }),
            RunIsolation::Sandbox { sandbox } => ("sandbox", sandbox, Self::Sandbox { name: sandbox }),
        };
        if is_place_name(name) { Ok(stored) } else { Err(failed(format!("The run record names an unexpected {mode}: {name}"))) }
    }
}

pub fn place_name(run_id: &str) -> Fallible<String> {
    let name = format!("sakuban-{run_id}");
    if is_place_name(&name) { Ok(name) } else { Err(failed(format!("Not a run id: {run_id}"))) }
}

fn is_place_name(name: &str) -> bool {
    let Some(parts) = name.strip_prefix("sakuban-").map(|rest| rest.split('-').collect::<Vec<_>>()) else { return false };
    let [day, time, tail] = parts.as_slice() else { return false };
    let digits = |part: &str, length: usize| part.len() == length && part.bytes().all(|byte| byte.is_ascii_digit());
    digits(day, 8) && digits(time, 9) && tail.len() == 6 && tail.bytes().all(|byte| byte.is_ascii_digit() || byte.is_ascii_lowercase())
}

pub fn leftovers_message(run: &Run) -> String {
    let model = run.resolved_model.as_deref().or(run.model.as_deref()).unwrap_or("default");
    format!(
        "Sakuban: work {} left uncommitted\n\nSakuban-Run: {}\nSakuban-Section: {}\nSakuban-Revision: {}\nSakuban-Model: {model}\n",
        run.agent_label, run.id, run.section_ref, run.revision
    )
}

fn branch_of(run: &Run) -> Fallible<&str> {
    run.branch.as_deref().ok_or_else(|| failed("The run has no branch to work on"))
}

fn committed(said: &str) -> bool {
    said.contains("committed")
}

fn remove_folder(folder: &Path) -> Fallible<()> {
    match fs::remove_dir_all(folder) {
        Err(error) if error.kind() != ErrorKind::NotFound => Err(at(folder)(error)),
        _ => Ok(()),
    }
}
