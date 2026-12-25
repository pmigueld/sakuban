use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use sakuban_core::{ApiError, IsolationMode, ServerEvent, hash_text};
use serde::de::{DeserializeOwned, Deserializer, MapAccess, Visitor};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::workspace::SpecMemory;
use crate::{EventSink, Fallible};

pub const DEFAULT_CONTAINER_IMAGE: &str = "node:24-bookworm";

const WORKSPACE_CONFIG: &str = "sakuban.config.json";
const DEFAULT_SPEC_DIR: &str = "spec";
const DEFAULT_PARALLEL_RUNS: usize = 3;
const DEFAULT_RUN_MINUTES: f64 = 90.0;
const MAX_SCRIPT_MINUTES: f64 = 35_791.0;
const LISTED_WHEN_LOOKING_FOR_MARKDOWN: usize = 500;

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
    pub(crate) memory: Arc<SpecMemory>,
}

impl Context {
    pub fn open(root: &Path, home: Option<&Path>, events: EventSink) -> Fallible<Self> {
        let root = absolute(root);
        if !root.exists() {
            return Err(ApiError::Failed(format!("Workspace folder does not exist: {}", root.display())));
        }
        let home = home.map_or_else(sakuban_home, absolute);
        let config = load_workspace_config(&root)?;
        let user = load_user_config(&home)?;
        let slug = workspace_slug(&root);
        Ok(Self {
            name: name_of(&root),
            spec_dir: config.spec_dir.clone(),
            spec_path: normal(&root.join(&config.spec_dir)),
            data_dir: root.join(".sakuban"),
            worktree_dir: user.worktree_root.clone().unwrap_or_else(|| home.join("worktrees")).join(&slug),
            state_dir: home.join("state").join(&slug),
            scripts: scripts_for(&user, &root),
            memory: Arc::default(),
            root,
            home,
            config,
            user,
            events,
        })
    }

    pub fn publish(&self, event: ServerEvent) {
        (self.events)(event);
    }

    pub fn ensure_data_dir(&self) -> Fallible<()> {
        fs::create_dir_all(&self.data_dir).map_err(at(&self.data_dir))?;
        let ignore = self.data_dir.join(".gitignore");
        if !ignore.exists() {
            fs::write(&ignore, "*\n").map_err(at(&ignore))?;
        }
        Ok(())
    }
}

pub fn sakuban_home() -> PathBuf {
    match std::env::var_os("SAKUBAN_HOME").filter(|home| !home.is_empty()) {
        Some(home) => absolute(Path::new(&home)),
        None => absolute(&author_home().join(".sakuban")),
    }
}

fn author_home() -> PathBuf {
    std::env::home_dir().unwrap_or_else(|| PathBuf::from("/"))
}

fn name_of(root: &Path) -> String {
    root.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default()
}

pub fn workspace_slug(root: &Path) -> String {
    let mut slug = String::new();
    let mut replaced = false;
    for c in name_of(root).chars() {
        let kept = c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-');
        if kept {
            slug.push(c);
        } else if !replaced {
            slug.push('-');
        }
        replaced = !kept;
    }
    let slug = if slug.is_empty() { "workspace" } else { &slug };
    format!("{slug}-{}", &hash_text(&root.to_string_lossy())[..8])
}

pub(crate) fn normal(path: &Path) -> PathBuf {
    let mut kept = PathBuf::new();
    for part in path.components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => {
                kept.pop();
            }
            _ => kept.push(part),
        }
    }
    kept
}

pub(crate) fn absolute(path: &Path) -> PathBuf {
    if path.is_absolute() { normal(path) } else { normal(&std::env::current_dir().unwrap_or_else(|_| PathBuf::from("/")).join(path)) }
}

pub(crate) fn at(path: &Path) -> impl Fn(io::Error) -> ApiError + '_ {
    move |error| ApiError::Failed(format!("{}: {error}", path.display()))
}

fn is_js_space(c: char) -> bool {
    c != '\u{85}' && (c.is_whitespace() || c == '\u{feff}')
}

pub(crate) fn js_trim(text: &str) -> &str {
    text.trim_matches(is_js_space)
}

pub(crate) fn js_length(text: &str) -> usize {
    text.encode_utf16().count()
}

pub(crate) fn has_drive(path: &str) -> bool {
    matches!(path.as_bytes(), [letter, b':', ..] if letter.is_ascii_alphabetic())
}

pub(crate) fn since_epoch() -> Duration {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default()
}

pub fn iso_time(since_epoch: Duration) -> String {
    let (seconds, millis) = (since_epoch.as_secs(), since_epoch.subsec_millis());
    let (days, rest) = (seconds / 86_400, seconds % 86_400);
    let shifted = days + 719_468;
    let era = shifted / 146_097;
    let day_of_era = shifted % 146_097;
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    let year = year_of_era + era * 400 + u64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{millis:03}Z", rest / 3_600, rest / 60 % 60, rest % 60)
}

pub fn iso_now() -> String {
    iso_time(since_epoch())
}

struct Fields(Vec<(String, Node)>);

#[derive(Deserialize)]
#[serde(untagged)]
enum Node {
    Object(Fields),
    Plain(Value),
}

impl<'de> Deserialize<'de> for Fields {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct InOrder;

        impl<'de> Visitor<'de> for InOrder {
            type Value = Fields;

            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("an object")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Fields, A::Error> {
                let mut fields: Vec<(String, Node)> = Vec::new();
                while let Some((key, value)) = map.next_entry()? {
                    put(&mut fields, key, value);
                }
                Ok(Fields(fields))
            }
        }

        deserializer.deserialize_map(InOrder)
    }
}

fn put<K: PartialEq, T>(entries: &mut Vec<(K, T)>, key: K, value: T) {
    match entries.iter_mut().find(|(known, _)| *known == key) {
        Some((_, old)) => *old = value,
        None => entries.push((key, value)),
    }
}

impl Fields {
    fn get(&self, key: &str) -> Option<&Node> {
        self.0.iter().find(|(name, _)| name == key).map(|(_, value)| value)
    }

    fn object(&self, key: &str) -> Option<&Fields> {
        self.get(key).and_then(Node::object)
    }

    fn text(&self, key: &str) -> Option<&str> {
        self.get(key).and_then(Node::plain).and_then(Value::as_str)
    }

    fn number(&self, key: &str) -> Option<f64> {
        self.get(key).and_then(Node::plain).and_then(Value::as_f64)
    }

    fn truth(&self, key: &str) -> Option<bool> {
        self.get(key).and_then(Node::plain).and_then(Value::as_bool)
    }

    fn texts(&self, key: &str) -> Option<Vec<String>> {
        let list = self.get(key)?.plain()?.as_array()?;
        Some(list.iter().filter_map(Value::as_str).map(str::to_owned).collect())
    }

    fn known<T: DeserializeOwned>(&self, key: &str) -> Option<T> {
        self.get(key).and_then(Node::plain).and_then(|value| serde_json::from_value(value.clone()).ok())
    }

    fn absolute_path(&self, key: &str) -> Option<String> {
        self.text(key).filter(|path| Path::new(path).is_absolute()).map(str::to_owned)
    }
}

impl Node {
    fn object(&self) -> Option<&Fields> {
        match self {
            Self::Object(fields) => Some(fields),
            Self::Plain(_) => None,
        }
    }

    fn plain(&self) -> Option<&Value> {
        match self {
            Self::Plain(value) => Some(value),
            Self::Object(_) => None,
        }
    }

    fn is_null(&self) -> bool {
        matches!(self, Self::Plain(Value::Null))
    }
}

fn read_settings(file: &Path) -> Fallible<Option<String>> {
    match fs::read(file) {
        Ok(bytes) => Ok(Some(String::from_utf8_lossy(&bytes).into_owned())),
        Err(error) if matches!(error.kind(), io::ErrorKind::NotFound | io::ErrorKind::NotADirectory) => Ok(None),
        Err(error) => Err(ApiError::Failed(format!("{} is not valid JSON: {error}", file.display()))),
    }
}

fn parse_settings(text: &str, name: &str) -> Fallible<Option<Fields>> {
    match serde_json::from_str::<Node>(text) {
        Ok(Node::Object(fields)) => Ok(Some(fields)),
        Ok(Node::Plain(_)) => Ok(None),
        Err(error) => Err(ApiError::Failed(format!("{name} is not valid JSON: {error}"))),
    }
}

pub fn load_workspace_config(root: &Path) -> Fallible<WorkspaceConfig> {
    parse_workspace_config(read_settings(&root.join(WORKSPACE_CONFIG))?.as_deref().unwrap_or("{}"))
}

pub fn parse_workspace_config(text: &str) -> Fallible<WorkspaceConfig> {
    let input = parse_settings(text, WORKSPACE_CONFIG)?.unwrap_or(Fields(Vec::new()));
    let spec_dir = match input.text("specDir").map(js_trim).filter(|dir| !dir.is_empty()) {
        Some(dir) => {
            let dir = dir.replace('\\', "/");
            dir.strip_prefix("./").unwrap_or(&dir).trim_end_matches('/').to_owned()
        }
        None => DEFAULT_SPEC_DIR.to_owned(),
    };
    if spec_dir.starts_with('/') || has_drive(&spec_dir) || spec_dir.split('/').any(|part| part.is_empty() || part == "..") {
        return Err(ApiError::Failed("sakuban.config.json: specDir must be a folder inside the workspace".into()));
    }
    let max_parallel_runs = input.number("maxParallelRuns").filter(|runs| *runs >= 1.0).map_or(DEFAULT_PARALLEL_RUNS, |runs| runs as usize);
    Ok(WorkspaceConfig { spec_dir, max_parallel_runs })
}

pub fn load_user_config(home: &Path) -> Fallible<UserConfig> {
    let file = home.join("config.json");
    let text = read_settings(&file)?;
    let (user, warnings) = parse_user_config(text.as_deref().unwrap_or("{}"), &file.to_string_lossy(), &author_home())?;
    for warning in warnings {
        eprintln!("[sakuban] config.json: {warning}");
    }
    Ok(user)
}

pub fn parse_user_config(text: &str, name: &str, author_home: &Path) -> Fallible<(UserConfig, Vec<String>)> {
    let nothing = Fields(Vec::new());
    let input = parse_settings(text, name)?.unwrap_or(Fields(Vec::new()));
    let mut warnings = Vec::new();
    let written = input.object("agents").unwrap_or(&nothing);
    let mut agents = BTreeMap::new();
    let mut agent_order = Vec::new();
    for (id, settings) in &written.0 {
        if let Some(settings) = settings.object() {
            agents.insert(id.clone(), agent_config(settings));
            agent_order.push(id.clone());
        }
    }
    let user = UserConfig {
        agents,
        agent_order,
        worktree_root: input.absolute_path("worktreeRoot").map(PathBuf::from),
        run_timeout_minutes: input.number("runTimeoutMinutes").filter(|minutes| *minutes > 0.0).unwrap_or(DEFAULT_RUN_MINUTES),
        workspaces: workspace_scripts(input.object("workspaces").unwrap_or(&nothing), author_home, &mut warnings),
        container: container_config(input.object("container").unwrap_or(&nothing)),
        sandbox: sandbox_config(input.object("sandbox").unwrap_or(&nothing)),
    };
    Ok((user, warnings))
}

fn agent_config(settings: &Fields) -> AgentConfig {
    let text = |key| settings.text(key).map(str::to_owned);
    AgentConfig {
        label: text("label"),
        permission_mode: text("permissionMode"),
        allowed_tools: settings.texts("allowedTools"),
        disallowed_tools: settings.texts("disallowedTools"),
        auto_approve: settings.truth("autoApprove"),
        extra_args: settings.texts("extraArgs"),
        command: settings.texts("command"),
        prompt: settings.known("prompt"),
        sandbox: text("sandbox"),
        parser: settings.known("parser"),
        models: settings.texts("models"),
        isolation: settings.known("isolation"),
    }
}

fn container_config(settings: &Fields) -> ContainerConfig {
    let usable = |image: &&str| !image.is_empty() && !image.starts_with('-') && !image.contains(|c| c == '\0' || is_js_space(c));
    ContainerConfig { image: settings.text("image").filter(usable).unwrap_or(DEFAULT_CONTAINER_IMAGE).to_owned(), docker: settings.absolute_path("docker") }
}

fn sandbox_config(settings: &Fields) -> SandboxConfig {
    let size = |memory: &&str| {
        let digits = memory.trim_end_matches(['m', 'g', 'M', 'G']);
        memory.len() == digits.len() + 1 && !digits.is_empty() && digits.bytes().all(|digit| digit.is_ascii_digit())
    };
    SandboxConfig {
        memory: settings.text("memory").filter(size).map(str::to_ascii_lowercase),
        cpus: settings.number("cpus").filter(|cpus| cpus.fract() == 0.0 && (1.0..=64.0).contains(cpus)),
        sbx: settings.absolute_path("sbx"),
    }
}

fn workspace_scripts(written: &Fields, author_home: &Path, warnings: &mut Vec<String>) -> Vec<(PathBuf, WorkspaceScripts)> {
    let mut workspaces = Vec::new();
    for (key, settings) in &written.0 {
        let place = Value::from(key.as_str()).to_string();
        let folder = match key.strip_prefix("~/") {
            Some(below) => normal(&author_home.join(below.trim_start_matches('/'))),
            None if Path::new(key).is_absolute() => normal(Path::new(key)),
            None => {
                warnings.push(format!("{place} is not a workspace folder: write an absolute path or one starting with ~/, so the entry was left out."));
                continue;
            }
        };
        let Some(settings) = settings.object() else {
            warnings.push(format!("{place} must hold setup and check commands, so the entry was left out."));
            continue;
        };
        let mut script = |kind: &str, minutes: f64| {
            let written = settings.get(kind).filter(|written| !written.is_null())?;
            script_config(written, minutes).map_err(|problem| warnings.push(format!("{place}: {kind} {problem}, so it was left out."))).ok()
        };
        let scripts = WorkspaceScripts { setup: script("setup", 15.0), check: script("check", 30.0) };
        if scripts.setup.is_some() || scripts.check.is_some() {
            put(&mut workspaces, folder, scripts);
        }
    }
    workspaces
}

fn script_config(written: &Node, default_minutes: f64) -> Result<ScriptConfig, String> {
    let (command, minutes) = match written {
        Node::Object(settings) => (settings.get("command"), settings.get("timeoutMinutes")),
        plain @ Node::Plain(_) => (Some(plain), None),
    };
    let command = script_command(command.and_then(Node::plain))?;
    let timeout_minutes = match minutes {
        None => Some(default_minutes),
        Some(minutes) => minutes.plain().and_then(Value::as_f64).filter(|minutes| *minutes > 0.0 && *minutes <= MAX_SCRIPT_MINUTES),
    };
    match timeout_minutes {
        Some(timeout_minutes) => Ok(ScriptConfig { command, timeout_minutes }),
        None => Err(format!("timeoutMinutes must be a number of minutes greater than 0 and at most {MAX_SCRIPT_MINUTES}")),
    }
}

fn script_command(written: Option<&Value>) -> Result<Vec<String>, &'static str> {
    let parts = written.and_then(Value::as_array).filter(|parts| !parts.is_empty()).ok_or("must be a non-empty list of strings")?;
    let command: Vec<String> = parts
        .iter()
        .map(|part| part.as_str().filter(|part| !part.is_empty()).map(str::to_owned))
        .collect::<Option<_>>()
        .ok_or("must be a list of non-empty strings")?;
    if command.iter().any(|part| part.contains(['\0', '\r', '\n'])) {
        return Err("must not contain a NUL or a line break");
    }
    if command[0].starts_with('-') {
        return Err("must start with the program, not with an option");
    }
    Ok(command)
}

pub fn scripts_for(user: &UserConfig, root: &Path) -> WorkspaceScripts {
    let here = physical(root);
    user.workspaces.iter().find(|(folder, _)| physical(folder) == here).map(|(_, scripts)| scripts.clone()).unwrap_or_default()
}

pub(crate) fn physical(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn holds_markdown(folder: &Path, deeper: bool) -> bool {
    let Ok(entries) = fs::read_dir(folder) else { return false };
    let mut visible: Vec<_> = entries.flatten().filter(|entry| !entry.file_name().to_string_lossy().starts_with('.')).collect();
    visible.sort_by_key(fs::DirEntry::file_name);
    visible.truncate(LISTED_WHEN_LOOKING_FOR_MARKDOWN);
    let is = |entry: &fs::DirEntry, wanted: fn(&fs::FileType) -> bool| entry.file_type().is_ok_and(|kind| wanted(&kind));
    visible.iter().any(|entry| is(entry, fs::FileType::is_file) && entry.file_name().to_string_lossy().to_lowercase().ends_with(".md"))
        || deeper && visible.iter().any(|entry| is(entry, fs::FileType::is_dir) && holds_markdown(&entry.path(), false))
}

fn up_to_repository(folder: &Path) -> Option<Vec<&Path>> {
    let mut above = Vec::new();
    for current in folder.ancestors().skip(1) {
        above.push(current);
        if current.join(".git").exists() {
            return Some(above);
        }
    }
    None
}

pub fn workspace_for(folder: &Path) -> PathBuf {
    let folder = absolute(folder);
    let Ok(own) = load_workspace_config(&folder) else { return folder };
    if folder.join(own.spec_dir).exists() || folder.join(".git").exists() || !holds_markdown(&folder, true) {
        return folder;
    }
    let target = physical(&folder);
    let names = |above: &Path| load_workspace_config(above).is_ok_and(|config| physical(&normal(&above.join(config.spec_dir))) == target);
    let Some(parent) = target.parent() else { return folder };
    let candidates = up_to_repository(&target).unwrap_or_else(|| vec![parent]);
    match candidates.into_iter().find(|above| above.join(WORKSPACE_CONFIG).exists() && names(above)) {
        Some(above) => above.to_path_buf(),
        None if names(parent) => parent.to_path_buf(),
        None => folder,
    }
}
