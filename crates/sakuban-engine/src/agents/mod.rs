use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use sakuban_core::{AgentInfo, IsolationMode};

use crate::Fallible;
use crate::context::{AgentConfig, Context, ParserKind, PromptMode};
use crate::parsers::AgentParser;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AgentCapabilities {
    pub resume_session: bool,
    pub preset_session_id: bool,
    pub reports_usage: bool,
    pub read_back: bool,
    pub isolation: &'static [IsolationMode],
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LaunchIsolation {
    Off { session_dir: Option<PathBuf> },
    Container { extension_file: PathBuf, session_dir: PathBuf },
    Sandbox,
}

#[derive(Clone)]
pub struct AgentSpec {
    pub id: String,
    pub label: String,
    pub program: String,
    pub adapter: &'static dyn AgentAdapter,
    pub prompt: PromptMode,
    pub static_models: Vec<String>,
    pub efforts: Vec<String>,
    pub config: AgentConfig,
    pub isolation: IsolationMode,
}

#[derive(Clone, Debug)]
pub struct LaunchInput {
    pub model: Option<String>,
    pub effort: Option<String>,
    pub session_id: Option<String>,
    pub resume: bool,
    pub prompt_file: PathBuf,
    pub prompt: String,
    pub isolation: LaunchIsolation,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LaunchPlan {
    pub argv: Vec<String>,
    pub display: Vec<String>,
    pub stdin: bool,
}

pub type RunExecutable<'a> = &'a dyn Fn(&[&str], Duration) -> Option<String>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReadBackOutcome {
    Read,
    Unreadable,
    Unparsable,
    Skipped,
}

pub struct ReadBackInput<'a> {
    pub executable: &'a Path,
    pub cwd: &'a Path,
    pub env: &'a BTreeMap<String, String>,
    pub session_id: Option<&'a str>,
    pub since_ms: Option<i64>,
    pub parser: &'a mut dyn AgentParser,
}

pub trait AgentAdapter: Send + Sync {
    fn parser(&self) -> ParserKind;
    fn capabilities(&self) -> AgentCapabilities;
    fn default_isolation(&self) -> IsolationMode;
    fn build_launch(&self, spec: &AgentSpec, input: &LaunchInput) -> Fallible<LaunchPlan>;
    fn default_model(&self, spec: &AgentSpec) -> Option<String>;
    fn not_found(&self, program: &str) -> String;

    fn env(&self) -> &'static [(&'static str, &'static str)] {
        &[]
    }

    fn billing_note(&self, _run: RunExecutable<'_>) -> Option<String> {
        None
    }

    fn version(&self, _run: RunExecutable<'_>) -> Option<String> {
        None
    }

    fn list_models(&self, _executable: &Path, _run: RunExecutable<'_>) -> Option<Vec<String>> {
        None
    }

    fn read_back(&self, _input: ReadBackInput<'_>) -> ReadBackOutcome {
        ReadBackOutcome::Skipped
    }
}

#[derive(Clone)]
pub struct Detected {
    pub spec: AgentSpec,
    pub info: AgentInfo,
    pub executable: Option<PathBuf>,
}

pub fn agent_specs(_ctx: &Context) -> Vec<AgentSpec> {
    todo!()
}

pub fn list_agents(_ctx: &Context) -> Vec<AgentInfo> {
    todo!()
}

pub fn get_agent(_ctx: &Context, _id: &str) -> Fallible<Detected> {
    todo!()
}

pub fn validate_model(_model: Option<&str>) -> Fallible<Option<String>> {
    todo!()
}

pub fn validate_effort(_spec: &AgentSpec, _effort: Option<&str>) -> Fallible<Option<String>> {
    todo!()
}

pub fn find_executable(_program: &str, _path: Option<&str>) -> Option<PathBuf> {
    todo!()
}

pub fn agent_env(_run_id: &str, _cwd: &Path) -> BTreeMap<String, String> {
    todo!()
}
