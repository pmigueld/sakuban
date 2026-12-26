mod claude;
mod codex;
mod credentials;
mod custom;
mod detect;
mod opencode;
mod pi;
mod remembered;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use sakuban_core::text::{trim, utf16_len};
use sakuban_core::{AgentInfo, ApiError, IsolationMode, order_names};

use crate::Fallible;
use crate::context::{AgentConfig, Context, ParserKind, PromptMode};
use crate::parsers::AgentParser;
use crate::parsers::js::is_word;

pub use credentials::without_credentials;
pub(crate) use detect::private_folder;
pub use detect::{find_executable, get_agent, list_agents};
pub(crate) use remembered::Remembered;

const MODELS_LAST: Duration = Duration::from_secs(600);
const MODEL_LIMIT: usize = 200;
const AGENT_ID_LIMIT: usize = 40;

const LEFT_BY_A_PARENT_AGENT: [&str; 17] = [
    "OLDPWD",
    "INIT_CWD",
    "CODEX_THREAD_ID",
    "CODEX_SESSION_ID",
    "CODEX_SANDBOX",
    "CODEX_SANDBOX_NETWORK_DISABLED",
    "CLAUDECODE",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CODE_CHILD_SESSION",
    "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_MESSAGING_SOCKET",
    "CLAUDE_CODE_MESSAGING_TOKEN",
    "CLAUDE_CODE_SSE_PORT",
    "CLAUDE_CODE_EXECPATH",
    "CLAUDE_PID",
    "CLAUDE_EFFORT",
];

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

struct BuiltIn {
    id: &'static str,
    label: &'static str,
    adapter: &'static dyn AgentAdapter,
    prompt: PromptMode,
    models: &'static [&'static str],
    efforts: &'static [&'static str],
}

const BUILT_IN: [BuiltIn; 4] = [
    BuiltIn { id: "claude", label: "Claude Code", adapter: &claude::Claude, prompt: PromptMode::Stdin, models: &claude::MODELS, efforts: &claude::EFFORTS },
    BuiltIn { id: "pi", label: "Pi", adapter: &pi::Pi, prompt: PromptMode::Stdin, models: &[], efforts: &pi::EFFORTS },
    BuiltIn { id: "opencode", label: "opencode", adapter: &opencode::Opencode, prompt: PromptMode::Arg, models: &[], efforts: &[] },
    BuiltIn { id: "codex", label: "Codex", adapter: &codex::Codex, prompt: PromptMode::Stdin, models: &[], efforts: &codex::EFFORTS },
];

impl BuiltIn {
    fn spec(&self, config: AgentConfig) -> AgentSpec {
        let owned = |names: &[&str]| names.iter().map(ToString::to_string).collect();
        AgentSpec {
            id: self.id.into(),
            label: config.label.clone().unwrap_or_else(|| self.label.into()),
            program: self.id.into(),
            adapter: self.adapter,
            prompt: self.prompt,
            static_models: owned(self.models),
            efforts: owned(self.efforts),
            isolation: config.isolation.unwrap_or_else(|| self.adapter.default_isolation()),
            config,
        }
    }
}

fn is_agent_id(id: &str) -> bool {
    id.len() <= AGENT_ID_LIMIT && id.starts_with(|c: char| c.is_ascii_alphanumeric()) && id.chars().all(|c| is_word(c) || c == '-')
}

fn custom_spec(id: &str, config: &AgentConfig) -> Option<AgentSpec> {
    let program = config.command.as_ref()?.first()?.clone();
    if !is_agent_id(id) {
        return None;
    }
    let adapter = custom::adapter(config.parser.unwrap_or(ParserKind::Text));
    let label = config.label.as_deref().map(trim).filter(|label| !label.is_empty()).unwrap_or(id);
    Some(AgentSpec {
        id: id.into(),
        label: label.into(),
        program,
        adapter,
        prompt: config.prompt.unwrap_or(PromptMode::Stdin),
        static_models: config.models.clone().unwrap_or_default(),
        efforts: Vec::new(),
        isolation: config.isolation.unwrap_or_else(|| adapter.default_isolation()),
        config: config.clone(),
    })
}

pub fn agent_specs(ctx: &Context) -> Vec<AgentSpec> {
    let user = &ctx.user;
    let mut specs: Vec<AgentSpec> = BUILT_IN.iter().map(|agent| agent.spec(user.agents.get(agent.id).cloned().unwrap_or_default())).collect();
    let mut written: Vec<(String, ())> = user.agent_order.iter().filter(|id| BUILT_IN.iter().all(|agent| agent.id != *id)).map(|id| (id.clone(), ())).collect();
    order_names(&mut written);
    specs.extend(written.iter().filter_map(|(id, ())| custom_spec(id, user.agents.get(id)?)));
    specs
}

pub fn validate_model(model: Option<&str>) -> Fallible<Option<String>> {
    let Some(model) = model.filter(|model| !model.is_empty()) else { return Ok(None) };
    if utf16_len(model) > MODEL_LIMIT || model.contains(['\0', '\r', '\n']) || trim(model) != model || model.starts_with('-') {
        return Err(ApiError::Invalid("model must be a model id (it may not start with \"-\" or contain line breaks)".into()));
    }
    Ok(Some(model.to_owned()))
}

pub fn validate_effort(spec: &AgentSpec, effort: Option<&str>) -> Fallible<Option<String>> {
    let Some(effort) = effort.filter(|effort| !effort.is_empty()) else { return Ok(None) };
    if spec.efforts.iter().any(|known| known == effort) {
        return Ok(Some(effort.to_owned()));
    }
    let allowed = if spec.efforts.is_empty() { "not supported by this agent".to_owned() } else { format!("one of {}", spec.efforts.join(", ")) };
    Err(ApiError::Invalid(format!("effort for {} is {allowed}", spec.label)))
}

pub fn agent_env(run_id: &str, cwd: &Path) -> BTreeMap<String, String> {
    let text = |value: std::ffi::OsString| value.to_string_lossy().into_owned();
    let mut env: BTreeMap<String, String> = std::env::vars_os().map(|(key, value)| (text(key), text(value))).collect();
    env.retain(|key, _| !LEFT_BY_A_PARENT_AGENT.contains(&key.as_str()));
    env.insert("PWD".into(), cwd.to_string_lossy().into_owned());
    env.insert("SAKUBAN_RUN_ID".into(), run_id.into());
    env
}

impl LaunchPlan {
    fn on_stdin(argv: Vec<String>) -> Self {
        Self { display: argv.clone(), argv, stdin: true }
    }
}

fn push_choice(argv: &mut Vec<String>, flag: &str, choice: Option<&str>) {
    if let Some(choice) = choice.filter(|choice| !choice.is_empty()) {
        argv.extend([flag, choice].map(str::to_owned));
    }
}

fn reported_version(run: RunExecutable<'_>) -> Option<String> {
    version_in(&run(&["--version"], Duration::from_secs(10))?).map(str::to_owned)
}

fn version_in(output: &str) -> Option<&str> {
    let digits = |text: &str| text.bytes().take_while(u8::is_ascii_digit).count();
    let mut from = 0;
    while let Some(start) = output[from..].find(|c: char| c.is_ascii_digit()).map(|at| from + at) {
        let mut end = start + digits(&output[start..]);
        from = end;
        let mut parts = 1;
        while parts < 3 && output[end..].starts_with('.') && digits(&output[end + 1..]) > 0 {
            end += 1 + digits(&output[end + 1..]);
            parts += 1;
        }
        if parts == 3 {
            let rest = &output[end..];
            let tail = rest.find(|c: char| !is_word(c) && !matches!(c, '.' | '+' | '-')).unwrap_or(rest.len());
            return Some(&output[start..end + tail]);
        }
    }
    None
}

fn tool_not_installed(program: &str) -> String {
    format!("`{program}` was not found on PATH. Install it, or start Sakuban from a shell where it is available.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_is_the_first_three_numbers_with_what_follows_them() {
        let found = |output| version_in(output).unwrap_or("none");
        assert_eq!(found("codex-cli 0.95.1\n"), "0.95.1");
        assert_eq!(found("2.1.3-beta.4+build_5 (Claude Code)"), "2.1.3-beta.4+build_5");
        assert_eq!(found("node 24, tool 1.2 then 1.2.3.4."), "1.2.3.4.");
        assert_eq!(found("1.2.x 10.20.30"), "10.20.30");
        assert_eq!(found("1.2"), "none");
        assert_eq!(found("\u{661}.2.3 \u{e9}"), "none");
    }
}
