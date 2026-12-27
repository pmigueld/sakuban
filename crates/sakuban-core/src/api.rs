use serde::{Deserialize, Serialize};

use crate::types::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunTarget {
    pub agent_id: String,
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum DiffScope {
    Code,
    Spec,
    #[default]
    All,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Request {
    Workspace,
    WriteFile { path: String, content: String, base_hash: Option<String> },
    RenameFile { from: String, to: String },
    DeleteFile { path: String, base_hash: String },
    Incoming,
    DecideIncoming { id: String, key: String, decision: Option<ProposalDecision> },
    History { path: Option<String> },
    SectionHistory { reference: String },
    Checkpoint { message: String },
    Agents,
    Runs,
    StartRuns { section_ref: String, scope: RunScope, targets: Vec<RunTarget>, expected_revision: Option<String> },
    RunContext { id: String },
    RunEvents { id: String },
    RunDiff { id: String, path: Option<String>, scope: DiffScope, against: Option<String> },
    CancelRun { id: String },
    ContinueRun { id: String },
    ResumeRun { id: String },
    BringOutRun { id: String },
    SetVerdict { id: String, verdict: Option<RunVerdict> },
    ApplyRun { id: String },
    RunProposals { id: String },
    DecideProposal { id: String, key: String, decision: Option<ProposalDecision> },
    RemoveWorktree { id: String },
    DeleteRun { id: String },
}

#[derive(Clone, Debug, PartialEq)]
pub enum Reply {
    Done,
    Workspace(Box<WorkspaceSnapshot>),
    File(SpecFile),
    Renamed { file: SpecFile, rewritten: Vec<SpecFile>, skipped: Vec<String> },
    Incoming(IncomingListing),
    Commits(Vec<Commit>),
    Versions(Vec<SectionVersion>),
    Checkpointed { commit: Commit, state: RepositoryState },
    Agents(Vec<AgentInfo>),
    Runs(Vec<Run>),
    Run(Box<Run>),
    Context(String),
    Events(Vec<RunEvent>),
    Diff { diff: String, files: Vec<FileChange> },
    Applied { run: Box<Run>, files: usize, branch: Option<String> },
    Proposals(Vec<ProposalFile>),
}

#[derive(Clone, Debug, PartialEq)]
pub enum ApiError {
    Conflict { file: Option<SpecFile> },
    Outdated { revision: String },
    Refused(String),
    Invalid(String),
    NotFound(String),
    Unsupported(String),
    Failed(String),
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Conflict { .. } => f.write_str("The chapter changed on disk since it was read."),
            Self::Outdated { .. } => f.write_str(
                "The specification changed after the context was shown, so the runs were not started. Review the context again and start them once more.",
            ),
            Self::Refused(text) | Self::Invalid(text) | Self::NotFound(text) | Self::Unsupported(text) | Self::Failed(text) => f.write_str(text),
        }
    }
}

impl std::error::Error for ApiError {}

pub type ApiResult = Result<Reply, ApiError>;

#[derive(Clone, Debug, PartialEq)]
pub enum ServerEvent {
    Files { changed: Vec<SpecFile>, removed: Vec<String>, git: Option<GitState>, runs: Option<RunsAvailability> },
    Git { git: Option<GitState>, runs: Option<RunsAvailability> },
    Run(Box<Run>),
    RunRemoved { id: String },
    RunEvent { run_id: String, event: RunEvent },
    Incoming,
    IncomingLost { path: String, reason: String, rescued_path: Option<String> },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProposalFile {
    pub path: String,
    pub base: Option<String>,
    pub proposed: Option<String>,
}
