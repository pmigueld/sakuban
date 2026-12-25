use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;
use std::sync::Arc;

use sakuban_core::{CompileOptions, CompiledContext, Run, RunScope, SpecWorkspace, compile_context};

use super::runs::{ActiveRun, RunBadge, SectionRunDots, Staleness, active_run_menu, run_badges, section_run_dots};
use crate::state::AppState;

const CONTEXTS_KEPT: usize = 4;

type Kept<T> = Option<(Vec<Arc<Run>>, Rc<T>)>;

struct OfRuns<T>(RefCell<Kept<T>>);

impl<T> Default for OfRuns<T> {
    fn default() -> Self {
        Self(RefCell::default())
    }
}

impl<T> OfRuns<T> {
    fn of(&self, runs: &[Arc<Run>], work_out: fn(&[Arc<Run>]) -> T) -> Rc<T> {
        let same = |known: &[Arc<Run>]| known.len() == runs.len() && known.iter().zip(runs).all(|(a, b)| Arc::ptr_eq(a, b));
        let mut kept = self.0.borrow_mut();
        match &*kept {
            Some((known, value)) if same(known) => value.clone(),
            _ => {
                let value = Rc::new(work_out(runs));
                *kept = Some((runs.to_vec(), value.clone()));
                value
            }
        }
    }
}

type Target = (String, RunScope);

#[derive(Default)]
struct OfSpec {
    spec: Arc<SpecWorkspace>,
    spec_dir: Option<String>,
    revisions: HashMap<Target, Option<String>>,
    contexts: Vec<(Target, Rc<CompiledContext>)>,
}

#[derive(Default)]
pub struct Derived {
    dots: OfRuns<BTreeMap<String, SectionRunDots>>,
    badges: OfRuns<BTreeMap<String, RunBadge>>,
    active: OfRuns<Vec<ActiveRun>>,
    contexts: RefCell<OfSpec>,
}

impl OfSpec {
    fn follow(&mut self, state: &AppState) {
        let spec_dir = state.info.as_ref().map(|info| &info.spec_dir);
        if !Arc::ptr_eq(&self.spec, &state.spec) || self.spec_dir.as_ref() != spec_dir {
            *self = Self { spec: state.spec.clone(), spec_dir: spec_dir.cloned(), ..Self::default() };
        }
    }

    fn compile(&mut self, target: &Target) -> Option<CompiledContext> {
        let context = compile_context(&self.spec, &target.0, target.1, &CompileOptions { spec_dir: self.spec_dir.clone() });
        self.revisions.insert(target.clone(), context.as_ref().map(|context| context.revision.clone()));
        context
    }
}

impl AppState {
    pub fn run_dots(&self) -> Rc<BTreeMap<String, SectionRunDots>> {
        self.derived.dots.of(&self.runs, section_run_dots)
    }

    pub fn run_badges(&self) -> Rc<BTreeMap<String, RunBadge>> {
        self.derived.badges.of(&self.runs, run_badges)
    }

    pub fn active_runs(&self) -> Rc<Vec<ActiveRun>> {
        self.derived.active.of(&self.runs, active_run_menu)
    }

    pub fn context_of(&self, reference: &str, scope: RunScope) -> Option<Rc<CompiledContext>> {
        let mut known = self.derived.contexts.borrow_mut();
        known.follow(self);
        let target = (reference.to_owned(), scope);
        if let Some((_, context)) = known.contexts.iter().find(|(kept, _)| *kept == target) {
            return Some(context.clone());
        }
        let context = Rc::new(known.compile(&target)?);
        if known.contexts.len() == CONTEXTS_KEPT {
            known.contexts.remove(0);
        }
        known.contexts.push((target, context.clone()));
        Some(context)
    }

    pub fn current_revision(&self, reference: &str, scope: RunScope) -> Option<String> {
        let mut known = self.derived.contexts.borrow_mut();
        known.follow(self);
        let target = (reference.to_owned(), scope);
        if let Some(revision) = known.revisions.get(&target) {
            return revision.clone();
        }
        known.compile(&target).map(|context| context.revision)
    }

    pub fn staleness(&self, run: &Run) -> Staleness {
        match self.current_revision(&run.section_ref, run.scope) {
            None => Staleness::Orphaned,
            Some(revision) if revision == run.revision => Staleness::Current,
            Some(_) => Staleness::Stale,
        }
    }
}
