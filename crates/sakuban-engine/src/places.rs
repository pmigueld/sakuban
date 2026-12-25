use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use sakuban_core::{IsolationMode, Run, RunIsolation};

use crate::agents::LaunchIsolation;
use crate::context::Context;
use crate::git::RepoPaths;
use crate::{Fallible, failed};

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

pub trait Places: Send + Sync {
    fn make(&self, ctx: &Context, repo: &RepoPaths, run: &Run, mode: IsolationMode, agent_program: &str, say: &dyn Fn(&str)) -> Fallible<RunIsolation>;
    fn prepare(&self, ctx: &Context, repo: &RepoPaths, run: &Run, isolation: &RunIsolation, executable: &Path, prefix: &str) -> Fallible<PlaceLaunch>;
    fn collect(&self, ctx: &Context, repo: &RepoPaths, run: &Run, isolation: &RunIsolation) -> Fallible<PlaceCollected>;
    fn exists(&self, ctx: &Context, isolation: &RunIsolation) -> bool;
    fn remove(&self, ctx: &Context, isolation: &RunIsolation) -> Fallible<()>;
    fn stop(&self, ctx: &Context, isolation: &RunIsolation) -> Fallible<()>;
}

pub struct RealPlaces;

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

pub fn leftovers_message(_run: &Run) -> String {
    todo!()
}
