use std::cell::RefCell;
use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use sakuban_core::ApiError;
use sakuban_engine::Fallible;
use sakuban_engine::agents::{
    AgentSpec, LaunchInput, LaunchIsolation, LaunchPlan, ReadBackInput, ReadBackOutcome, agent_specs, validate_effort, validate_model, without_credentials,
};
use sakuban_engine::context::{Context, ParserKind, PromptMode};
use sakuban_engine::parsers::create_parser;
use serde_json::{Value, json};

use super::golden::{as_kept, list, packed, read, state};
use crate::files::support::Folder;

pub fn place(folder: &Path, files: &Value) {
    for (path, content) in files.as_object().unwrap() {
        let (path, content) = (folder.join(path), content.as_str().unwrap());
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, content).unwrap();
        if content.starts_with("#!") {
            fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
}

pub fn context_for(folder: &Path, config: &str) -> Context {
    place(folder, &json!({ "home/config.json": config, "workspace/spec/01.md": "# One\n" }));
    Context::open(&folder.join("workspace"), Some(&folder.join("home")), Arc::new(|_| {})).unwrap()
}

pub fn answer<T>(result: Fallible<T>, shown: impl FnOnce(T) -> Value) -> Value {
    match result {
        Ok(value) => json!({ "value": shown(value) }),
        Err(ApiError::Invalid(message)) => json!({ "error": message, "status": 400 }),
        Err(ApiError::Failed(message)) => json!({ "error": message, "status": 500 }),
        Err(other) => panic!("{other:?}"),
    }
}

fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value[key].as_str()
}

fn shown(spec: &AgentSpec) -> Value {
    let can = spec.adapter.capabilities();
    json!({
        "id": spec.id,
        "label": spec.label,
        "program": spec.program,
        "prompt": spec.prompt,
        "staticModels": spec.static_models,
        "efforts": spec.efforts,
        "isolation": spec.isolation,
        "parser": spec.adapter.parser(),
        "capabilities": {
            "resumeSession": can.resume_session,
            "presetSessionId": can.preset_session_id,
            "reportsUsage": can.reports_usage,
            "readBack": can.read_back,
            "isolation": can.isolation,
        },
        "defaultIsolation": spec.adapter.default_isolation(),
        "defaultModel": spec.adapter.default_model(spec),
        "env": spec.adapter.env().iter().copied().collect::<BTreeMap<_, _>>(),
        "notFound": spec.adapter.not_found(&spec.program),
        "readsBack": can.read_back,
    })
}

fn launch_input(old: &Value) -> LaunchInput {
    let (isolation, owned) = (&old["isolation"], |key| text(old, key).map(str::to_owned));
    let folder = |key| text(isolation, key).map(PathBuf::from);
    let texts = ["", "The whole specification."];
    let length = usize::try_from(old["prompt"].as_u64().unwrap()).unwrap();
    LaunchInput {
        model: owned("model"),
        effort: owned("effort"),
        session_id: owned("sessionId"),
        resume: old["resume"].as_bool().unwrap(),
        prompt_file: PathBuf::from(text(old, "promptFile").unwrap()),
        prompt: texts.iter().find(|text| text.len() == length).map_or_else(|| "long ".repeat(length / 5), ToString::to_string),
        isolation: match text(isolation, "mode").unwrap() {
            "off" => LaunchIsolation::Off { session_dir: folder("sessionDir") },
            "container" => LaunchIsolation::Container { extension_file: folder("extensionFile").unwrap(), session_dir: folder("sessionDir").unwrap() },
            "sandbox" => LaunchIsolation::Sandbox,
            other => panic!("{other}"),
        },
    }
}

fn plan(plan: LaunchPlan) -> Value {
    let line = |parts: Vec<String>| parts.iter().map(|part| packed(part)).collect::<Vec<_>>();
    json!({ "argv": line(plan.argv), "display": line(plan.display), "stdin": plan.stdin })
}

pub fn compare(what: &str, wrong: &mut Vec<String>, new: &Value, old: &Value) {
    if new != old {
        wrong.push(format!("{what}\n  new {new}\n  old {old}"));
    }
}

pub fn none_wrong(wrong: &[String], count: usize) {
    assert!(wrong.is_empty(), "{} of {count} differ:\n{}", wrong.len(), wrong.iter().take(6).cloned().collect::<Vec<_>>().join("\n"));
}

fn prompt_last(spec: &AgentSpec, mut plan: Value) -> Value {
    if spec.prompt == PromptMode::Arg && !["claude", "pi", "opencode", "codex"].contains(&spec.id.as_str()) {
        let at = spec.config.command.as_ref().map_or(1, Vec::len);
        for line in ["argv", "display"] {
            if let Some(line) = plan.get_mut("value").and_then(|value| value[line].as_array_mut()) {
                let prompt = line.remove(at);
                line.push(prompt);
            }
        }
    }
    plan
}

fn golden() -> Value {
    read("agents-adapters.json")
}

#[test]
fn settings_name_the_same_agents_and_every_launch_has_the_same_command_line() {
    let (golden, folder) = (golden(), Folder::new());
    let (mut wrong, mut count) = (Vec::new(), 0);
    for case in list(&golden["launches"]) {
        let config = text(case, "config").unwrap();
        let specs = agent_specs(&context_for(folder.path(), config));
        compare(config, &mut wrong, &specs.iter().map(shown).collect(), &case["specs"]);
        for launch in list(&case["launches"]) {
            count += 1;
            let spec = specs.iter().find(|spec| spec.id == launch["agent"]).unwrap();
            let new = answer(spec.adapter.build_launch(spec, &launch_input(&launch["input"])), plan);
            if let Ok(plan) = spec.adapter.build_launch(spec, &launch_input(&launch["input"])) {
                assert_eq!(without_credentials(&plan.display), plan.display);
            }
            compare(&format!("{config}\n  {} {}", spec.id, launch["input"]), &mut wrong, &new, &prompt_last(spec, launch["plan"].clone()));
        }
    }
    none_wrong(&wrong, count);
    assert!(count > 500, "{count}");
}

#[test]
fn models_and_efforts_are_taken_and_refused_as_before() {
    let (golden, folder, mut wrong) = (golden(), Folder::new(), Vec::new());
    for case in list(&golden["models"]) {
        compare("model", &mut wrong, &answer(validate_model(case[0].as_str()), |model| json!(model)), &case[1]);
    }
    let specs = agent_specs(&context_for(folder.path(), r#"{"agents":{"mine":{"label":"Mine","command":["mine"]}}}"#));
    for case in list(&golden["efforts"]) {
        let spec = specs.iter().find(|spec| spec.id == case[0]).unwrap();
        compare(&spec.id, &mut wrong, &answer(validate_effort(spec, case[1].as_str()), |effort| json!(effort)), &case[2]);
    }
    none_wrong(&wrong, list(&golden["models"]).len() + list(&golden["efforts"]).len());
}

#[test]
fn probes_ask_the_same_with_the_same_timeouts_and_understand_the_same_answers() {
    let (golden, folder, mut wrong) = (golden(), Folder::new(), Vec::new());
    let specs = agent_specs(&context_for(folder.path(), r#"{"agents":{"mine":{"label":"Mine","command":["mine"]}}}"#));
    for case in list(&golden["probes"]) {
        let adapter = specs.iter().find(|spec| spec.id == case["agent"]).unwrap().adapter;
        let asked = RefCell::new(Vec::new());
        let run = |args: &[&str], timeout: Duration| {
            asked.borrow_mut().push(json!([args, u64::try_from(timeout.as_millis()).unwrap()]));
            text(case, "output").map(str::to_owned)
        };
        let ask = |run: &dyn Fn(&[&str], Duration) -> Option<String>| match text(case, "probe").unwrap() {
            "version" => json!(adapter.version(run)),
            "models" => json!(adapter.list_models(Path::new(text(case, "executable").unwrap()), run)),
            _ => json!(adapter.billing_note(run)),
        };
        let value = ask(&run);
        let again = ask(&|_, _| text(case, "later").map(str::to_owned));
        let old = json!({ "value": case["value"], "again": case["again"], "asked": case["asked"] });
        compare(&case.to_string(), &mut wrong, &json!({ "value": value, "again": again, "asked": asked.into_inner() }), &old);
    }
    none_wrong(&wrong, list(&golden["probes"]).len());
}

fn outcome(outcome: ReadBackOutcome) -> &'static str {
    match outcome {
        ReadBackOutcome::Read => "read",
        ReadBackOutcome::Unreadable => "unreadable",
        ReadBackOutcome::Unparsable => "unparsable",
        ReadBackOutcome::Skipped => "skipped",
    }
}

struct Reading<'a> {
    case: &'a Value,
    fed: &'a [Value],
    executable: &'a Path,
    env: BTreeMap<String, String>,
}

impl Reading<'_> {
    fn compare(&self, spec: &AgentSpec, cwd: &Path, wrong: &mut Vec<String>) {
        let case = self.case;
        let kind: ParserKind = serde_json::from_value(case["kind"].clone()).unwrap();
        let mut parser = create_parser(kind);
        for line in self.fed {
            parser.feed(line.as_str().unwrap());
        }
        let (session_id, since_ms) = (text(case, "session"), case["since"].as_i64());
        let input = ReadBackInput { executable: self.executable, cwd, env: &self.env, session_id, since_ms, parser: parser.as_mut() };
        let new = outcome(spec.adapter.read_back(input));
        compare(&format!("{} outcome of {case}", spec.id), wrong, &json!(new), &case["outcome"]);
        for (key, value) in state(parser.as_ref()) {
            compare(&format!("{} {key} of {case}", spec.id), wrong, &value, &as_kept(&key, &case["state"][&key]));
        }
    }
}

#[test]
fn a_codex_session_record_is_found_and_read_as_before() {
    let (golden, settings, mut wrong) = (golden(), Folder::new(), Vec::new());
    let specs = agent_specs(&context_for(settings.path(), "{}"));
    let codex = specs.iter().find(|spec| spec.id == "codex").unwrap();
    for case in list(&golden["codexSessions"]) {
        let home = Folder::new();
        place(home.path(), &case["files"]);
        let env = BTreeMap::from([("CODEX_HOME".to_owned(), home.path().to_string_lossy().into_owned())]);
        let fed = list(&golden["fed"][text(case, "fed").unwrap()]);
        Reading { case, fed, executable: Path::new("codex"), env }.compare(codex, home.path(), &mut wrong);
    }
    none_wrong(&wrong, list(&golden["codexSessions"]).len());
}

#[test]
fn an_opencode_session_is_exported_with_the_same_command_and_read_as_before() {
    let (golden, settings, mut wrong) = (golden(), Folder::new(), Vec::new());
    let specs = agent_specs(&context_for(settings.path(), "{}"));
    let opencode = specs.iter().find(|spec| spec.id == "opencode").unwrap();
    for case in list(&golden["opencodeExports"]) {
        let folder = Folder::new();
        place(folder.path(), &json!({ "export.json": golden["export"] }));
        if let Some(script) = text(case, "script") {
            place(folder.path(), &json!({ "opencode": script }));
        }
        let env = [("PATH", "/usr/bin:/bin"), ("MARK", "kept"), ("OPENCODE_DISABLE_PROJECT_CONFIG", "0")];
        let env = env.map(|(key, value)| (key.to_owned(), value.to_owned())).into();
        Reading { case, fed: &[], executable: &folder.join("opencode"), env }.compare(opencode, folder.path(), &mut wrong);
        let asked = fs::read_to_string(folder.join("asked")).ok().map(|asked| asked.replace(&*folder.path().to_string_lossy(), "<here>"));
        compare(&format!("asked in {case}"), &mut wrong, &json!(asked), &case["asked"]);
    }
    none_wrong(&wrong, list(&golden["opencodeExports"]).len());
}

#[test]
fn the_prompt_is_the_last_argument_of_an_agent_that_takes_it_there() {
    let folder = Folder::new();
    let config = json!({ "agents": { "mine": { "command": ["mine", "ask"], "prompt": "arg", "extraArgs": ["--quiet"] } } });
    let specs = agent_specs(&context_for(folder.path(), &config.to_string()));
    let spec = specs.iter().find(|spec| spec.id == "mine").unwrap();
    let input = LaunchInput {
        model: None,
        effort: None,
        session_id: None,
        resume: false,
        prompt_file: "/tmp/prompt".into(),
        prompt: "Build it.".into(),
        isolation: LaunchIsolation::Off { session_dir: None },
    };
    let plan = spec.adapter.build_launch(spec, &input).unwrap();
    assert_eq!(plan.argv, ["mine", "ask", "--quiet", "Build it."]);
    assert_eq!(plan.display, ["mine", "ask", "--quiet", "<context>"]);
}
