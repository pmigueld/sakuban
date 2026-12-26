use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use sakuban_engine::agents::{agent_env, find_executable, get_agent, list_agents};
use sakuban_engine::context::Context;
use sakuban_engine::isolation::forget_isolation_readiness;
use serde_json::{Value, json};

use super::adapters::{answer, compare, context_for, none_wrong, place};
use super::golden::{list, read};
use crate::files::support::Folder;

const CHILD: &str = "SAKUBAN_TEST_SCENARIO";

pub fn replaced(value: &Value, from: &str, to: &str) -> Value {
    serde_json::from_str(&value.to_string().replace(from, to)).unwrap()
}

pub fn in_a_process_of_its_own(name: &str, folder: &Path, scenario: &Value, env: &BTreeMap<String, String>) -> Value {
    fs::write(folder.join("scenario.json"), scenario.to_string()).unwrap();
    let mut child = Command::new(std::env::current_exe().unwrap());
    child.args([&format!("agents::{name}"), "--exact", "--include-ignored"]).env_clear().envs(env).env(CHILD, folder).stdin(Stdio::null());
    let done = child.output().unwrap();
    assert!(done.status.success(), "{}", String::from_utf8_lossy(&done.stdout));
    serde_json::from_str(&fs::read_to_string(folder.join("answer.json")).unwrap()).unwrap()
}

pub fn as_the_child(work: impl FnOnce(&Path, &Value) -> Value) {
    let Some(folder) = std::env::var_os(CHILD).map(PathBuf::from) else { return };
    let scenario = serde_json::from_str(&fs::read_to_string(folder.join("scenario.json")).unwrap()).unwrap();
    fs::write(folder.join("answer.json"), work(&folder, &scenario).to_string()).unwrap();
}

#[test]
#[ignore = "runs in the process another test starts"]
fn a_scenario() {
    as_the_child(|here, scenario| {
        let mut ctx = context_for(here, scenario["config"].as_str().unwrap());
        let mut answers = Vec::new();
        for step in list(&scenario["steps"]) {
            match step.as_str().unwrap() {
                "list" => answers.push(answer(list_agents(&ctx), |agents| json!(agents))),
                "forget" => forget_isolation_readiness(),
                "new context" => ctx = Context::open(&ctx.root, Some(&ctx.home), Arc::new(|_| {})).unwrap(),
                step => answers.push(answer(
                    get_agent(&ctx, step.strip_prefix("get ").unwrap()),
                    |found| json!({ "info": found.info, "executable": found.executable, "id": found.spec.id }),
                )),
            }
        }
        json!({ "answers": answers, "state": ctx.state_dir })
    });
}

#[test]
#[ignore = "runs in the process another test starts"]
fn an_inherited_environment() {
    as_the_child(|_, given| json!(agent_env(given["runId"].as_str().unwrap(), Path::new(given["cwd"].as_str().unwrap()))));
}

fn prepared(here: &Path, scenario: &Value) {
    if scenario["files"].is_object() {
        place(here, &scenario["files"]);
    }
    for path in list(&scenario["plain"]) {
        place(here, &json!({ path.as_str().unwrap(): "x" }));
    }
    for (path, target) in scenario["links"].as_object().into_iter().flatten() {
        symlink(here.join(target.as_str().unwrap()), here.join(path)).unwrap();
    }
}

fn calls(here: &Path) -> Vec<String> {
    let named = |entry: &fs::DirEntry| entry.file_name().to_string_lossy().starts_with("calls.");
    let mut logs: Vec<PathBuf> = fs::read_dir(here).unwrap().flatten().filter(named).map(|entry| entry.path()).collect();
    logs.sort();
    logs.iter().flat_map(|log| fs::read_to_string(log).unwrap().trim().lines().map(str::to_owned).collect::<Vec<_>>()).collect()
}

fn strings(value: &Value) -> BTreeMap<String, String> {
    value.as_object().into_iter().flatten().map(|(key, value)| (key.clone(), value.as_str().unwrap().to_owned())).collect()
}

fn as_told_now(old: &Value) -> Value {
    let mut told = vec![
        ("(ENOENT: no such file or directory, posix_spawn '<here>/tools/none')", "(<here>/tools/none: No such file or directory (os error 2))"),
        ("(EACCES: permission denied, posix_spawn '<here>/tools/docker')", "(<here>/tools/docker: Permission denied (os error 13))"),
    ];
    if cfg!(target_os = "linux") {
        told.push(("Install Docker Desktop", "Install Docker Engine"));
        told.push(("Start Docker Desktop.", "Start the Docker service (e.g. `sudo systemctl start docker`)."));
    }
    told.into_iter().fold(old.clone(), |old, (before, now)| replaced(&old, before, now))
}

#[test]
fn agents_are_detected_with_the_same_calls_answers_and_refusals() {
    let golden = read("agents-detection.json");
    let (scenarios, mut wrong) = (list(&golden["scenarios"]), Vec::new());
    for scenario in scenarios {
        let folder = Folder::new();
        let here = folder.path().to_string_lossy().into_owned();
        prepared(folder.path(), scenario);
        let mut env = strings(&scenario["env"]);
        if scenario["path"] != "none" {
            env.insert("PATH".into(), scenario["path"].as_str().unwrap_or("<here>/bin").replace("<here>", &here));
        }
        let said = in_a_process_of_its_own("detection::a_scenario", folder.path(), &replaced(scenario, "<here>", &here), &env);
        let state = PathBuf::from(said["state"].as_str().unwrap());
        let mode = fs::metadata(&state).ok().map(|found| found.permissions().mode() & 0o777);
        let new = json!({ "answers": said["answers"], "calls": calls(folder.path()), "stateMode": mode });
        let new = replaced(&replaced(&new, &state.to_string_lossy(), "<state>"), &here, "<here>");
        let old = as_told_now(&scenario["said"]);
        let ours = std::env::current_dir().unwrap();
        for part in ["answers", "calls", "stateMode"] {
            let new = replaced(&new[part], &format!(" in {} ", ours.display()), " in <started> ");
            compare(&format!("{} {part}", scenario["name"]), &mut wrong, &new, &old[part]);
        }
    }
    none_wrong(&wrong, scenarios.len());
}

#[test]
fn a_program_is_looked_for_on_the_path_it_is_given() {
    let golden = read("agents-detection.json");
    let (found, folder, mut wrong) = (&golden["found"], Folder::new(), Vec::new());
    let here = folder.path().to_string_lossy().into_owned();
    prepared(folder.path(), found);
    for case in list(&found["cases"]) {
        let [program, path] = [0, 1].map(|at| case[at].as_str().unwrap().replace("<here>", &here));
        let file = find_executable(&program, Some(&path)).map(|file| file.to_string_lossy().replace(&here, "<here>"));
        compare(&case.to_string(), &mut wrong, &json!(file), &case[2]);
    }
    none_wrong(&wrong, list(&found["cases"]).len());
}

#[test]
fn an_agent_inherits_everything_but_the_marks_of_a_parent_agent() {
    let golden = read("agents-detection.json");
    let (inherited, folder) = (&golden["inherited"], Folder::new());
    let mut env = strings(&in_a_process_of_its_own("detection::an_inherited_environment", folder.path(), inherited, &strings(&inherited["given"])));
    env.retain(|key, _| inherited["given"].get(key).is_some());
    assert_eq!(json!(env), inherited["env"]);
}

#[test]
fn a_program_found_through_a_relative_folder_is_named_by_its_whole_path() {
    let folder = Folder::new();
    let here = std::fs::canonicalize(folder.path()).unwrap();
    place(&here, &json!({ "bin/tool": "#!/bin/sh\n" }));
    let up = "../".repeat(std::env::current_dir().unwrap().components().count());
    let relative = format!("{up}{}/none/../bin", here.to_string_lossy().trim_start_matches('/'));
    assert_eq!(find_executable("tool", Some(&relative)), Some(here.join("bin/tool")));
    assert_eq!(find_executable("Cargo.toml", Some(".")), None);
}
