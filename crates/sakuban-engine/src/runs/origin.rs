use sakuban_core::{Run, RunIsolation};
use serde::{Deserialize, Serialize};

use super::store::run_of_branch;
use crate::places::place_name;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Proof {
    Marker,
    RecordOnly,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Stage {
    Waiting,
    Begun,
    Checking { from: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Origin {
    pub owner: String,
    pub proof: Proof,
    pub parent: Option<String>,
    pub repository: String,
    pub branch: String,
    pub worktree: String,
    pub base: String,
    pub place: Option<RunIsolation>,
    pub seen: Vec<String>,
    pub result: Option<String>,
    pub stage: Stage,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Marked {
    Kept(Box<Origin>),
    Earlier,
}

impl Origin {
    pub fn new(run: &Run, owner: &str, proof: Proof, repository: &str) -> Option<Self> {
        Some(Self {
            owner: owner.to_owned(),
            proof,
            parent: run.parent_run_id.clone(),
            repository: repository.to_owned(),
            branch: run.branch.clone()?,
            worktree: run.worktree_path.clone()?,
            base: run.base_commit.clone()?,
            place: run.isolation.clone(),
            seen: Vec::new(),
            result: None,
            stage: Stage::Waiting,
        })
    }

    pub fn continued_by(self, run: &Run) -> Self {
        let mut next = Self { parent: run.parent_run_id.clone(), result: None, stage: Stage::Waiting, ..self.clone() };
        self.known().for_each(|commit| next.see(commit));
        next
    }

    pub fn see(&mut self, commit: &str) {
        if !self.known().any(|known| known == commit) {
            self.seen.push(commit.to_owned());
        }
    }

    pub fn known(&self) -> impl Iterator<Item = &str> {
        self.result.iter().chain(self.seen.iter().rev()).chain([&self.base]).map(String::as_str)
    }

    fn problem(&self, run: &Run) -> Option<&'static str> {
        [
            (run.parent_run_id == self.parent, "parentRunId"),
            (run.branch.as_ref() == Some(&self.branch), "branch"),
            (run.worktree_path.as_ref() == Some(&self.worktree), "worktreePath"),
            (run.base_commit.as_ref() == Some(&self.base), "commit"),
        ]
        .into_iter()
        .find_map(|(agrees, field)| (!agrees).then_some(field))
    }
}

impl Marked {
    pub fn read(text: &str) -> Option<Self> {
        if text.trim().is_empty() { Some(Self::Earlier) } else { serde_json::from_str(text).ok().map(Self::Kept) }
    }

    pub fn settle(&self, mut run: Run) -> Result<Run, &'static str> {
        let Self::Kept(origin) = self else { return Ok(run) };
        if let Some(problem) = origin.problem(&run) {
            return Err(problem);
        }
        run.isolation.clone_from(&origin.place);
        if let Some(outcome) = &mut run.outcome {
            outcome.head_commit.clone_from(&origin.result);
        }
        Ok(run)
    }

    pub fn origin(&self, run: &Run, repository: Option<&str>) -> Option<Origin> {
        if let Self::Kept(origin) = self {
            return Some(origin.as_ref().clone());
        }
        let proof = if names_only(run, &run.id) { Proof::Marker } else { Proof::RecordOnly };
        let origin = Origin::new(run, made_for(run), proof, repository?)?;
        let result = run.outcome.as_ref().and_then(|outcome| outcome.head_commit.clone());
        Some(Origin { result, stage: Stage::Begun, ..origin })
    }
}

fn names_only(run: &Run, id: &str) -> bool {
    let branch = run.branch.as_deref().is_none_or(|branch| run_of_branch(branch) == Some(id));
    let folder = run.worktree_path.as_deref().is_none_or(|path| path.rsplit('/').next() == Some(id));
    let place = run.isolation.as_ref().is_none_or(|isolation| place_name(id).is_ok_and(|own| own == name_of(isolation)));
    branch && folder && place
}

pub fn made_for(run: &Run) -> &str {
    run.branch.as_deref().and_then(run_of_branch).unwrap_or(&run.id)
}

pub fn name_of(isolation: &RunIsolation) -> &str {
    match isolation {
        RunIsolation::Container { volume, .. } => volume,
        RunIsolation::Sandbox { sandbox } => sandbox,
    }
}
