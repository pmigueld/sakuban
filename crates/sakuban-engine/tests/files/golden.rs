use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use sakuban_core::{ApiError, IsolationMode};
use sakuban_engine::context::{ParserKind, PromptMode, ScriptConfig, UserConfig, WorkspaceScripts, parse_user_config, parse_workspace_config, workspace_slug};
use sakuban_engine::git::parse_commit_line;
use sakuban_engine::workspace::safe_spec_path;
use serde_json::{Map, Value, json};

static GOLDEN: LazyLock<Value> = LazyLock::new(|| {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/golden/files.json");
    serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
});

pub fn rows(name: &str) -> &'static [Value] {
    let rows = GOLDEN[name].as_array().unwrap();
    assert!(!rows.is_empty());
    rows
}

pub fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap()
}

pub fn status(error: &ApiError) -> Value {
    match error {
        ApiError::Invalid(_) => json!(400),
        ApiError::NotFound(_) => json!(404),
        ApiError::Refused(_) | ApiError::Conflict { .. } | ApiError::Outdated { .. } => json!(409),
        ApiError::Unsupported(_) | ApiError::Failed(_) => Value::Null,
    }
}

pub fn outcome<T>(result: Result<T, ApiError>, shape: impl FnOnce(T) -> Value) -> Value {
    match result {
        Ok(value) => json!({ "ok": shape(value) }),
        Err(error) => {
            let message = error.to_string();
            let message = message.split_once(" is not valid JSON: ").map_or(message.clone(), |(name, _)| format!("{name} is not valid JSON"));
            json!({ "status": status(&error), "error": message })
        }
    }
}

pub fn answer(row: &Value) -> Value {
    let kept = ["ok", "status", "error"].iter().filter_map(|key| row.get(*key).map(|value| ((*key).to_owned(), value.clone())));
    Value::Object(kept.collect::<Map<_, _>>())
}

#[test]
fn chapter_paths_are_taken_and_refused_as_before() {
    for row in rows("paths") {
        assert_eq!(outcome(safe_spec_path(text(row, "input")), Value::from), answer(row), "{}", row["input"]);
    }
}

#[test]
fn workspace_settings_read_as_before() {
    for row in rows("workspaceConfigs") {
        let shape = |config: sakuban_engine::context::WorkspaceConfig| json!({ "specDir": config.spec_dir, "maxParallelRuns": config.max_parallel_runs });
        assert_eq!(outcome(parse_workspace_config(text(row, "text")), shape), answer(row), "{}", row["text"]);
    }
}

fn script(script: Option<&ScriptConfig>) -> Value {
    script.map_or(Value::Null, |script| json!({ "command": script.command, "timeoutMinutes": script.timeout_minutes }))
}

fn scripts((folder, scripts): &(PathBuf, WorkspaceScripts)) -> Value {
    json!([folder, { "setup": script(scripts.setup.as_ref()), "check": script(scripts.check.as_ref()) }])
}

fn settings(user: &UserConfig) -> Value {
    json!({
        "worktreeRoot": user.worktree_root,
        "runTimeoutMinutes": user.run_timeout_minutes,
        "workspaces": user.workspaces.iter().map(scripts).collect::<Vec<_>>(),
        "container": { "image": user.container.image, "docker": user.container.docker },
        "sandbox": { "memory": user.sandbox.memory, "cpus": user.sandbox.cpus, "sbx": user.sandbox.sbx },
        "agents": user.agent_order,
    })
}

fn with_decimals(value: &Value) -> Value {
    match value {
        Value::Number(number) => json!(number.as_f64()),
        Value::Array(items) => items.iter().map(with_decimals).collect(),
        Value::Object(fields) => Value::Object(fields.iter().map(|(key, value)| (key.clone(), with_decimals(value))).collect()),
        other => other.clone(),
    }
}

#[test]
fn author_settings_and_their_warnings_read_as_before() {
    for row in rows("userConfigs") {
        let result = parse_user_config(text(row, "text"), "<base>/home/config.json", Path::new("/home/author"));
        let warnings = result.as_ref().map(|(_, warnings)| json!(warnings)).unwrap_or(json!([]));
        assert_eq!(warnings, row["warnings"], "{}", row["text"]);
        let mut expected = answer(row);
        if let Some(agents) = expected.pointer_mut("/ok/agents") {
            *agents = agents.as_array().unwrap().iter().map(|agent| agent[0].clone()).collect();
        }
        assert_eq!(outcome(result, |(user, _)| with_decimals(&settings(&user))), with_decimals(&expected), "{}", row["text"]);
    }
}

#[test]
fn agent_settings_keep_what_has_the_right_shape_and_drop_the_rest() {
    let row = rows("userConfigs").iter().find(|row| text(row, "text").contains("zeta")).unwrap();
    let (user, _) = parse_user_config(text(row, "text"), "config.json", Path::new("/")).unwrap();
    assert_eq!(user.agent_order, ["zeta", "claude", "opencode", "codex", "alpha"]);
    let zeta = &user.agents["zeta"];
    assert_eq!(zeta.command.as_deref(), Some(["zeta", "--model", "{model}"].map(String::from).as_slice()));
    assert_eq!((zeta.prompt, zeta.parser, zeta.isolation), (Some(PromptMode::Arg), Some(ParserKind::Codex), Some(IsolationMode::Container)));
    let claude = &user.agents["claude"];
    assert_eq!(
        (claude.permission_mode.as_deref(), claude.disallowed_tools.as_deref(), claude.isolation),
        (Some("auto"), Some([].as_slice()), Some(IsolationMode::Sandbox))
    );
    assert_eq!((user.agents["opencode"].auto_approve, user.agents["codex"].sandbox.as_deref()), (Some(false), Some("read-only")));
    let alpha = &user.agents["alpha"];
    assert_eq!(alpha.command.as_deref(), Some(["alpha", "x"].map(String::from).as_slice()));
    assert_eq!((&alpha.label, alpha.prompt, alpha.parser, alpha.isolation, &alpha.models, alpha.auto_approve), (&None, None, None, None, &None, None));
}

#[test]
fn a_workspace_keeps_its_folder_name_in_the_author_s_state() {
    for row in rows("slugs") {
        assert_eq!(workspace_slug(Path::new(text(row, "root"))), text(row, "slug"));
    }
}

#[test]
fn commit_lines_read_as_before() {
    for row in rows("commitLines") {
        assert_eq!(json!(parse_commit_line(text(row, "line"))), row["commit"], "{}", row["line"]);
    }
}
