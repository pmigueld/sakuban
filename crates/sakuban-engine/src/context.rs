use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use sakuban_core::{IsolationMode, ServerEvent};
use serde::{Deserialize, Serialize};

use crate::workspace::SpecMemory;
use crate::{EventSink, Fallible};

pub const DEFAULT_CONTAINER_IMAGE: &str = "node:24-bookworm";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ParserKind {
    #[serde(rename = "claude-stream-json")]
    Claude,
    #[serde(rename = "opencode-json")]
    Opencode,
    #[serde(rename = "codex-json")]
    Codex,
    #[serde(rename = "pi-json")]
    Pi,
    #[serde(rename = "text")]
    Text,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PromptMode {
    Stdin,
    Arg,
    File,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AgentConfig {
    pub label: Option<String>,
    pub permission_mode: Option<String>,
    pub allowed_tools: Option<Vec<String>>,
    pub disallowed_tools: Option<Vec<String>>,
    pub auto_approve: Option<bool>,
    pub extra_args: Option<Vec<String>>,
    pub command: Option<Vec<String>>,
    pub prompt: Option<PromptMode>,
    pub sandbox: Option<String>,
    pub parser: Option<ParserKind>,
    pub models: Option<Vec<String>>,
    pub isolation: Option<IsolationMode>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ContainerConfig {
    pub image: String,
    pub docker: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct SandboxConfig {
    pub memory: Option<String>,
    pub cpus: Option<f64>,
    pub sbx: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceConfig {
    pub spec_dir: String,
    pub max_parallel_runs: usize,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ScriptConfig {
    pub command: Vec<String>,
    pub timeout_minutes: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct WorkspaceScripts {
    pub setup: Option<ScriptConfig>,
    pub check: Option<ScriptConfig>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct UserConfig {
    pub agents: BTreeMap<String, AgentConfig>,
    pub agent_order: Vec<String>,
    pub worktree_root: Option<PathBuf>,
    pub run_timeout_minutes: f64,
    pub workspaces: Vec<(PathBuf, WorkspaceScripts)>,
    pub container: ContainerConfig,
    pub sandbox: SandboxConfig,
}

#[derive(Clone)]
pub struct Context {
    pub root: PathBuf,
    pub name: String,
    pub spec_dir: String,
    pub spec_path: PathBuf,
    pub data_dir: PathBuf,
    pub worktree_dir: PathBuf,
    pub state_dir: PathBuf,
    pub home: PathBuf,
    pub config: WorkspaceConfig,
    pub user: UserConfig,
    pub scripts: WorkspaceScripts,
    pub events: EventSink,
    #[allow(dead_code)]
    pub(crate) memory: Arc<SpecMemory>,
}

impl Context {
    pub fn open(_root: &Path, _home: Option<&Path>, _events: EventSink) -> Fallible<Self> {
        todo!()
    }

    pub fn publish(&self, event: ServerEvent) {
        (self.events)(event);
    }

    pub fn ensure_data_dir(&self) -> Fallible<()> {
        todo!()
    }
}

pub fn load_workspace_config(_root: &Path) -> Fallible<WorkspaceConfig> {
    todo!()
}

pub fn load_user_config(_home: &Path) -> Fallible<UserConfig> {
    todo!()
}

pub fn scripts_for(_user: &UserConfig, _root: &Path) -> WorkspaceScripts {
    todo!()
}

pub fn workspace_for(_folder: &Path) -> PathBuf {
    todo!()
}
