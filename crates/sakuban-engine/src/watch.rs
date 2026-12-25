use std::sync::Arc;

use sakuban_core::{RepositoryState, RunsAvailability, SpecFile};

use crate::Fallible;
use crate::context::Context;
use crate::git::RepoInfo;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asking {
    Actively,
    Passively,
}

pub type RunsCheck = Arc<dyn Fn(Option<&RepoInfo>, Asking) -> Fallible<RunsAvailability> + Send + Sync>;

#[derive(Clone, Debug, PartialEq)]
pub struct WorkspaceContents {
    pub files: Vec<SpecFile>,
    pub state: RepositoryState,
}

pub struct SpecWatcher;

pub fn watch_spec(_ctx: &Context, _runs: RunsCheck) -> Fallible<SpecWatcher> {
    todo!()
}

impl SpecWatcher {
    pub fn open(&self) -> Fallible<WorkspaceContents> {
        todo!()
    }

    pub fn flush(&self) -> Fallible<WorkspaceContents> {
        todo!()
    }

    pub fn tick(&self) -> Fallible<()> {
        todo!()
    }

    pub fn close(&self) {
        todo!()
    }
}
