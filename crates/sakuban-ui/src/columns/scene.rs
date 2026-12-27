use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use sakuban_core::{CardLight, Column, ContextRole, RunScope, SpecWorkspace, alignment_targets, build_columns, card_lights, with_child_slot};

use super::align::Goal;
use super::rows::Lane;
use crate::state::AppState;

static REVISIONS: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct Tree {
    spec: Arc<SpecWorkspace>,
    read_only: bool,
    revision: u64,
    columns: Vec<Column>,
    lanes: Vec<Rc<Lane>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct Asked {
    revision: u64,
    selected: Option<String>,
    slot: bool,
    highlight: Option<RunScope>,
}

pub type Goals = Rc<[Option<(Goal, f32)>]>;
pub struct Scene {
    pub goals: Goals,
    pub spec: Arc<SpecWorkspace>,
    pub revision: u64,
    pub lanes: Vec<Rc<Lane>>,
    pub selected: Option<String>,
    lights: BTreeMap<String, CardLight>,
    sent: Option<BTreeSet<String>>,
    targets: BTreeMap<usize, Vec<String>>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Work {
    pub trees: usize,
    pub lanes: usize,
    pub cards: usize,
    pub goals: usize,
}

#[derive(Default)]
struct Shelf {
    tree: Tree,
    scene: Option<(Asked, Rc<Scene>)>,
    work: Work,
}

#[derive(Default)]
pub struct Kept(RefCell<Shelf>);

impl Tree {
    fn follow(&mut self, state: &AppState, work: &mut Work) {
        if self.revision != 0 && self.read_only == state.read_only && Arc::ptr_eq(&self.spec, &state.spec) {
            return;
        }
        let columns = build_columns(&state.spec);
        work.trees += 1;
        work.lanes += columns.len();
        *self = Self {
            spec: state.spec.clone(),
            read_only: state.read_only,
            revision: REVISIONS.fetch_add(1, Ordering::Relaxed),
            lanes: columns.iter().map(|column| Rc::new(Lane::new(column, &state.spec, state.read_only))).collect(),
            columns,
        };
    }

    fn lanes_with_slot(&self, parent: Option<&str>, work: &mut Work) -> Vec<Rc<Lane>> {
        let mut lanes = self.lanes.clone();
        let Some(section) = parent.and_then(|parent| self.spec.section(parent)) else { return lanes };
        let depth = section.depth + 1;
        let empty = |depth| Column { depth, groups: Vec::new() };
        let mut around: Vec<Column> = (0..depth).map(empty).collect();
        around.push(self.columns.get(depth).cloned().unwrap_or_else(|| empty(depth)));
        let column = with_child_slot(around, &self.spec, parent).swap_remove(depth);
        if column.groups.is_empty() {
            return lanes;
        }
        work.lanes += 1;
        let lane = Rc::new(Lane::new(&column, &self.spec, self.read_only));
        match lanes.get_mut(depth) {
            Some(kept) => *kept = lane,
            None => lanes.push(lane),
        }
        lanes
    }
}

impl Kept {
    pub fn scene(&self, state: &AppState) -> Rc<Scene> {
        let Shelf { tree, scene: kept, work } = &mut *self.0.borrow_mut();
        tree.follow(state, work);
        let selected = state.selected.as_deref().filter(|reference| state.spec.section(reference).is_some());
        let asked = Asked {
            revision: tree.revision,
            selected: selected.map(Into::into),
            slot: !state.read_only && state.editing_ref().is_none(),
            highlight: state.context_highlight.then_some(state.scope),
        };
        if let Some((known, scene)) = kept
            && *known == asked
        {
            return scene.clone();
        }
        let mut scene = Scene {
            goals: Rc::default(),
            spec: tree.spec.clone(),
            revision: tree.revision,
            lanes: tree.lanes_with_slot(selected.filter(|_| asked.slot), work),
            selected: asked.selected.clone(),
            lights: card_lights(&tree.spec, selected),
            sent: selected.filter(|_| state.context_highlight).and_then(|reference| sent_with(state, reference)),
            targets: alignment_targets(&tree.spec, selected),
        };
        scene.goals = scene
            .lanes
            .iter()
            .map(|lane| {
                work.goals += 1;
                scene.goal(lane)
            })
            .collect();
        let scene = Rc::new(scene);
        *kept = Some((asked, scene.clone()));
        scene
    }

    pub fn built_a_card(&self) {
        self.0.borrow_mut().work.cards += 1;
    }

    pub fn work(&self) -> Work {
        self.0.borrow().work
    }
}

fn sent_with(state: &AppState, reference: &str) -> Option<BTreeSet<String>> {
    let context = state.context_of(reference, state.scope)?;
    let preambles = context.parts.iter().filter(|part| part.role == ContextRole::Preamble).map(|part| part.reference.clone());
    Some(context.included_refs.iter().cloned().chain(preambles).collect())
}

impl Scene {
    pub fn is_selected(&self, reference: &str) -> bool {
        self.selected.as_deref() == Some(reference)
    }

    pub fn light(&self, reference: &str) -> CardLight {
        match (&self.selected, &self.sent) {
            (None, _) => CardLight::Lineage,
            (Some(selected), Some(sent)) if selected != reference => {
                if sent.contains(reference) {
                    CardLight::Within
                } else {
                    CardLight::Far
                }
            }
            _ => self.lights.get(reference).copied().unwrap_or(CardLight::Far),
        }
    }

    pub fn preamble_light(&self, chapter_key: &str) -> CardLight {
        let Some(selected) = &self.selected else { return CardLight::Lineage };
        match &self.sent {
            Some(sent) if sent.contains(chapter_key) => CardLight::Within,
            None if self.spec.section(selected).is_some_and(|section| section.chapter_key == chapter_key) => CardLight::Lineage,
            _ => CardLight::Far,
        }
    }

    pub fn selected_depth(&self) -> Option<usize> {
        self.spec.section(self.selected.as_deref()?).map(|section| section.depth)
    }

    pub fn goal(&self, lane: &Lane) -> Option<(Goal, f32)> {
        let resting = || lane.first_card().filter(|_| self.selected.is_none()).map(|at| (at, at, true));
        let (first, last, top) = match self.targets.get(&lane.depth) {
            Some(references) => {
                let mut places: Vec<usize> = references.iter().filter_map(|reference| lane.card(reference)).collect();
                places.sort_unstable();
                places.first().zip(places.last()).map(|(first, last)| (*first, *last, false)).or_else(resting)
            }
            None => lane.slot().map(|at| (at, at, false)).or_else(resting),
        }?;
        let [from, to] = [first, last].map(|at| lane.rows[at].path());
        let expected = lane.estimates[first..=last].iter().sum::<f32>() - lane.rows[first].gap;
        Some((if top { Goal::Top { row: from } } else { Goal::Centre { first: from, last: to } }, expected))
    }
}
