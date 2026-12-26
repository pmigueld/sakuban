use std::collections::BTreeMap;
use std::sync::Arc;

use serde::{Deserialize, Deserializer, Serialize};

use crate::by_name::ByName;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SectionStatus {
    Draft,
    Ready,
    InProgress,
    Done,
    Blocked,
}

impl SectionStatus {
    pub const ALL: [Self; 5] = [Self::Draft, Self::Ready, Self::InProgress, Self::Done, Self::Blocked];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Ready => "ready",
            Self::InProgress => "in-progress",
            Self::Done => "done",
            Self::Blocked => "blocked",
        }
    }

    pub fn parse(text: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|status| status.as_str() == text)
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecFile {
    pub path: String,
    pub content: Arc<str>,
    pub hash: String,
    pub mtime_ms: f64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectionMarker {
    pub prefix: String,
    pub id: String,
    pub status: Option<SectionStatus>,
    pub extra: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    pub chapter: Option<String>,
    pub section_id: Option<String>,
    pub label: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Section {
    pub id: String,
    #[serde(rename = "ref")]
    pub reference: String,
    pub chapter_key: String,
    pub level: u8,
    pub title: String,
    pub status: Option<SectionStatus>,
    pub has_marker: bool,
    pub marker: Option<SectionMarker>,
    pub parent_id: Option<String>,
    pub child_ids: Vec<String>,
    pub depth: usize,
    pub heading_line: usize,
    pub own_end_line: usize,
    pub subtree_end_line: usize,
    pub body: String,
    pub links: Vec<LinkTarget>,
    pub pinned: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Eol {
    #[serde(rename = "\n")]
    Lf,
    #[serde(rename = "\r\n")]
    CrLf,
}

impl Eol {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::CrLf => "\r\n",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub key: String,
    pub path: String,
    pub title: String,
    pub hash: String,
    pub content: Arc<str>,
    pub lines: Vec<String>,
    pub eol: Eol,
    pub frontmatter: BTreeMap<String, String>,
    pub frontmatter_end_line: usize,
    pub preamble: String,
    pub sections: Vec<Section>,
    pub preamble_links: Vec<LinkTarget>,
    pub pinned: bool,
    pub parent: Option<LinkTarget>,
    pub bom_length: usize,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum ResolvedLink {
    Section {
        #[serde(rename = "ref")]
        reference: String,
        chapter_key: String,
        section_id: String,
    },
    Chapter {
        chapter_key: String,
    },
    Ambiguous {
        candidates: Vec<String>,
    },
    Broken,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunScope {
    #[default]
    Slice,
    Chain,
}

impl RunScope {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Slice => "slice",
            Self::Chain => "chain",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ContextRole {
    Pinned,
    Preamble,
    Lineage,
    Reference,
    Target,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContextPart {
    pub role: ContextRole,
    #[serde(rename = "ref")]
    pub reference: String,
    pub title: String,
    pub chars: usize,
    pub hash: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompiledContext {
    pub target_ref: String,
    pub scope: RunScope,
    pub revision: String,
    pub text: String,
    pub chars: usize,
    pub tokens_estimate: usize,
    pub parts: Vec<ContextPart>,
    pub included_refs: Vec<String>,
    pub covered_refs: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitState {
    pub branch: Option<String>,
    pub head: Option<String>,
    pub dirty_spec_files: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    pub sha: String,
    pub short_sha: String,
    pub author: String,
    pub date: String,
    pub subject: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SectionVersion {
    pub commit: Option<Commit>,
    pub title: String,
    pub source: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunsBlocker {
    ReadOnly,
    OtherServer,
    NoRepository,
    NoCommits,
    Operation,
    Unsupported,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunsAvailability {
    pub available: bool,
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub blocker: Option<RunsBlocker>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunMode {
    Execute,
    #[default]
    ReadOnly,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub name: String,
    pub root: String,
    pub spec_dir: String,
    pub git: Option<GitState>,
    pub files: Vec<SpecFile>,
    pub runs: RunsAvailability,
    pub run_mode: RunMode,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepositoryState {
    pub git: Option<GitState>,
    pub runs: RunsAvailability,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentModel {
    pub id: String,
    pub label: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum IsolationMode {
    #[default]
    Off,
    Container,
    Sandbox,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    pub id: String,
    pub label: String,
    pub available: bool,
    pub version: Option<String>,
    pub reason: Option<String>,
    pub models: Vec<AgentModel>,
    pub efforts: Vec<String>,
    pub default_model: Option<String>,
    pub isolation: IsolationMode,
    pub isolation_modes: Vec<IsolationMode>,
    pub billing_note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "kebab-case")]
pub enum RunIsolation {
    Container { volume: String, image: String },
    Sandbox { sandbox: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TokenCounts {
    #[serde(deserialize_with = "count")]
    pub input_tokens: Option<u64>,
    #[serde(deserialize_with = "count")]
    pub output_tokens: Option<u64>,
    #[serde(deserialize_with = "count")]
    pub cache_read_tokens: Option<u64>,
    #[serde(deserialize_with = "count")]
    pub cache_write_tokens: Option<u64>,
    #[serde(deserialize_with = "count")]
    pub reasoning_tokens: Option<u64>,
    pub cost_usd: Option<f64>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct RunUsage {
    #[serde(flatten)]
    pub counts: TokenCounts,
    #[serde(deserialize_with = "count")]
    pub turns: Option<u64>,
    pub by_model: ByName<TokenCounts>,
    pub complete: bool,
    pub cost_is_estimate: bool,
}

pub fn whole_count(value: f64) -> Option<u64> {
    (0.0..u64::MAX as f64).contains(&value).then(|| value.round() as u64)
}

fn count<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<u64>, D::Error> {
    let written = Option::<serde_json::Number>::deserialize(deserializer)?;
    Ok(written.and_then(|number| number.as_u64().or_else(|| number.as_f64().and_then(whole_count))))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum FileChangeStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
    pub status: FileChangeStatus,
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RunCommit {
    pub sha: String,
    pub subject: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOutcome {
    pub summary: Option<String>,
    pub commits: Vec<RunCommit>,
    pub files: Vec<FileChange>,
    pub spec_files: Vec<FileChange>,
    pub added: u64,
    pub removed: u64,
    pub head_commit: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Leftovers {
    Uncommitted { why: String, files: Vec<String>, more: usize },
    Committed { commit: String },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunEndReason {
    Completed,
    AgentError,
    UsageLimit,
    SignIn,
    ProviderError,
    SetupFailed,
    Cancelled,
    Timeout,
    Interrupted,
    SpawnFailed,
    BringOutFailed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEnding {
    pub status: RunStatus,
    pub end_reason: Option<RunEndReason>,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptResult {
    pub command: Vec<String>,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub exit_code: Option<i32>,
    pub signal: Option<String>,
    pub passed: bool,
    pub error: Option<String>,
    pub output_tail: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunVerdict {
    Adopted,
    Rejected,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Continuation {
    Changes,
    Resume,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProposalDecision {
    Accepted,
    Declined,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub id: String,
    pub section_ref: String,
    pub section_title: String,
    pub scope: RunScope,
    pub covered_refs: Vec<String>,
    pub agent_id: String,
    pub agent_label: String,
    pub agent_version: Option<String>,
    pub model: Option<String>,
    pub resolved_model: Option<String>,
    pub effort: Option<String>,
    pub command: Vec<String>,
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_saved: Option<bool>,
    #[serde(deserialize_with = "present")]
    pub parent_run_id: Option<String>,
    #[serde(default)]
    pub continuation: Option<Continuation>,
    pub revision: String,
    pub context_chars: usize,
    pub context_tokens_estimate: usize,
    pub context_parts: Vec<ContextPart>,
    pub status: RunStatus,
    pub end_reason: Option<RunEndReason>,
    #[serde(default)]
    pub agent_ending: Option<RunEnding>,
    pub created_at: String,
    pub started_at: Option<String>,
    #[serde(default)]
    pub agent_exited_at: Option<String>,
    pub finished_at: Option<String>,
    #[serde(default)]
    pub resets_at: Option<String>,
    #[serde(default)]
    pub setup: Option<ScriptResult>,
    #[serde(default)]
    pub check: Option<ScriptResult>,
    #[serde(deserialize_with = "present")]
    pub start_commit: Option<String>,
    pub start_branch: Option<String>,
    #[serde(deserialize_with = "present")]
    pub base_commit: Option<String>,
    #[serde(deserialize_with = "present")]
    pub branch: Option<String>,
    #[serde(deserialize_with = "present")]
    pub worktree_path: Option<String>,
    pub worktree_removed: bool,
    pub usage: RunUsage,
    pub outcome: Option<RunOutcome>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leftovers: Option<Leftovers>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undone: Option<String>,
    pub verdict: Option<RunVerdict>,
    #[serde(default)]
    pub applied_at: Option<String>,
    #[serde(default)]
    pub proposal_decisions: BTreeMap<String, ProposalDecision>,
    #[serde(default)]
    pub isolation: Option<RunIsolation>,
    pub error: Option<String>,
    pub exit_code: Option<i32>,
}

fn present<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<String>, D::Error> {
    Option::deserialize(value)
}

impl Run {
    pub fn is_active(&self) -> bool {
        matches!(self.status, RunStatus::Queued | RunStatus::Running)
    }
}

pub const INCOMING_BEYOND: &str = "beyond";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct IncomingEntry {
    pub id: String,
    pub path: String,
    pub base: Option<String>,
    pub proposed: Option<String>,
    pub who: String,
    pub when: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IncomingListing {
    pub entries: Vec<IncomingEntry>,
    pub decisions: BTreeMap<String, BTreeMap<String, ProposalDecision>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RunEventKind {
    Status,
    Text,
    Thinking,
    Tool,
    ToolResult,
    Stderr,
    Error,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunEvent {
    pub seq: u64,
    pub at: String,
    pub kind: RunEventKind,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub is_error: Option<bool>,
}
