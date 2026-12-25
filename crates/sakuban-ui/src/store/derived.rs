use std::collections::BTreeMap;
use std::rc::Rc;

use sakuban_core::{CompiledContext, Run, RunScope};

use super::runs::{ActiveRun, RunBadge, SectionRunDots, Staleness};
use crate::state::AppState;

#[derive(Default)]
pub struct Derived {}

impl AppState {
    pub fn run_dots(&self) -> Rc<BTreeMap<String, SectionRunDots>> {
        todo!()
    }

    pub fn run_badges(&self) -> Rc<BTreeMap<String, RunBadge>> {
        todo!()
    }

    pub fn active_runs(&self) -> Rc<Vec<ActiveRun>> {
        todo!()
    }

    pub fn context_of(&self, _reference: &str, _scope: RunScope) -> Option<Rc<CompiledContext>> {
        todo!()
    }

    pub fn current_revision(&self, _reference: &str, _scope: RunScope) -> Option<String> {
        todo!()
    }

    pub fn staleness(&self, _run: &Run) -> Staleness {
        todo!()
    }
}
