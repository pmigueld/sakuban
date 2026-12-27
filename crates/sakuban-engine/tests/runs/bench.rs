use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, Once};
use std::time::{Duration, Instant};

use sakuban_core::{ApiError, Run, RunEvent, RunScope, RunTarget, ServerEvent};
use sakuban_engine::Fallible;
use sakuban_engine::context::Context;
use sakuban_engine::places::Places;
use sakuban_engine::runs::engine::{RunEngine, RunOptions};
use sakuban_engine::runs::processes::{Ask, alive, ask_group, exists, group_alive};
use sakuban_engine::watch::Asking;
use serde_json::{Value, json};

use crate::files::support::{Folder, INTRO, OTHER, commit_all, git, start_repository, write};

pub const STAND_IN: &str = env!("CARGO_BIN_EXE_sakuban-stand-in");
pub const GRACE: Duration = Duration::from_millis(800);
pub const GOALS: &str = "01-intro#goals";
const PATIENCE: Duration = Duration::from_secs(30);

pub fn wait<T>(what: &str, mut probe: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + PATIENCE;
    loop {
        if let Some(value) = probe() {
            return value;
        }
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

pub fn wait_until(what: &str, mut probe: impl FnMut() -> bool) {
    wait(what, || probe().then_some(()));
}

pub fn wrapper() -> Vec<String> {
    vec![STAND_IN.into(), "wrapper".into()]
}

pub fn read_json(file: &Path) -> Option<Value> {
    serde_json::from_str(&fs::read_to_string(file).ok()?).ok()
}

pub fn shell(script: &str) -> Value {
    json!(["/bin/sh", "-c", script])
}

fn only_stand_ins_answer() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let bin = Path::new(env!("CARGO_TARGET_TMPDIR")).join("sakuban-runs-bin");
        fs::create_dir_all(&bin).unwrap();
        let launcher = bin.join("claude");
        let temp = bin.join(format!("claude-{}", std::process::id()));
        fs::write(&temp, format!("#!/bin/sh\nexec '{STAND_IN}' claude \"$@\"\n")).unwrap();
        fs::set_permissions(&temp, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
        fs::rename(&temp, &launcher).unwrap();
        let path = std::env::var_os("PATH").unwrap_or_default();
        let folders = std::iter::once(bin).chain(std::env::split_paths(&path));
        unsafe { std::env::set_var("PATH", std::env::join_paths(folders).unwrap()) };
    });
}

pub struct Bench {
    pub root: PathBuf,
    pub home: PathBuf,
    pub log: PathBuf,
    _base: Folder,
}

impl Bench {
    pub fn new() -> Self {
        Self::with(json!({}), json!({}))
    }

    pub fn parallel(most: usize) -> Self {
        Self::with(json!({}), json!({ "maxParallelRuns": most }))
    }

    pub fn scripts(scripts: Value) -> Self {
        Self::with(json!({ "scripts": scripts }), json!({}))
    }

    pub fn with(user: Value, shared: Value) -> Self {
        let bench = Self::uncommitted(user, shared);
        commit_all(&bench.root, "Initial");
        bench
    }

    pub fn uncommitted(mut user: Value, shared: Value) -> Self {
        let base = Folder::new();
        only_stand_ins_answer();
        let (root, home) = (base.join("workspace"), base.join("home"));
        let log = home.join("log");
        fs::create_dir_all(&log).unwrap();
        for (path, content) in [("spec/01-intro.md", INTRO), ("spec/02-other.md", OTHER), ("src/app.txt", "app\n")] {
            write(&root.join(path), content);
        }
        if shared != json!({}) {
            write(&root.join("sakuban.config.json"), &shared.to_string());
        }
        start_repository(&root);
        let user_map = user.as_object_mut().unwrap();
        if let Some(scripts) = user_map.remove("scripts") {
            user_map.insert("workspaces".into(), json!({ root.to_str().unwrap(): scripts }));
        }
        user_map.entry("runTimeoutMinutes").or_insert(json!(5));
        let agents = user_map.entry("agents").or_insert(json!({}));
        if agents.get("fake").is_none() {
            agents["fake"] = json!({ "label": "Fake agent", "command": [STAND_IN, "agent", "{model}"], "prompt": "stdin", "parser": "claude-stream-json", "models": ["ok"] });
        }
        write(&home.join("config.json"), &user.to_string());
        Self { root, home, log, _base: base }
    }

    pub fn context(&self) -> (Context, Arc<Mutex<Vec<ServerEvent>>>) {
        self.context_told(|_| {})
    }

    fn context_told(&self, tell: impl Fn(&ServerEvent) + Send + Sync + 'static) -> (Context, Arc<Mutex<Vec<ServerEvent>>>) {
        let events = Arc::<Mutex<Vec<ServerEvent>>>::default();
        let sink = events.clone();
        let hear = move |event| {
            tell(&event);
            sink.lock().unwrap().push(event);
        };
        (Context::open(&self.root, Some(&self.home), Arc::new(hear)).unwrap(), events)
    }

    pub fn options() -> RunOptions {
        RunOptions { grace: GRACE, ..RunOptions::new(wrapper()) }
    }

    pub fn engine(&self) -> Runs {
        self.engine_with(Self::options())
    }

    pub fn engine_in(&self, places: Arc<dyn Places>) -> Runs {
        self.engine_with(RunOptions { places, ..Self::options() })
    }

    pub fn engine_telling(&self, tell: impl Fn(&ServerEvent) + Send + Sync + 'static) -> Runs {
        let (ctx, events) = self.context_told(tell);
        Runs { engine: RunEngine::open(ctx.clone(), Self::options()).unwrap(), ctx, events }
    }

    pub fn engine_with(&self, options: RunOptions) -> Runs {
        let (ctx, events) = self.context();
        Runs { engine: RunEngine::open(ctx.clone(), options).unwrap(), ctx, events }
    }

    pub fn git(&self, args: &[&str]) -> String {
        git(&self.root, args)
    }

    pub fn write(&self, path: &str, content: &str) {
        write(&self.root.join(path), content);
    }

    pub fn read(&self, path: &str) -> String {
        fs::read_to_string(self.root.join(path)).unwrap()
    }

    pub fn edit(&self, path: &str, from: &str, to: &str) {
        let text = self.read(path);
        assert!(text.contains(from));
        self.write(path, &text.replace(from, to));
    }

    pub fn status(&self) -> String {
        self.git(&["status", "--porcelain", "--untracked-files=all"])
    }

    pub fn record(&self, id: &str) -> PathBuf {
        self.root.join(".sakuban/runs").join(format!("{id}.json"))
    }

    pub fn rewrite(&self, id: &str, fields: Value) {
        let file = self.record(id);
        let mut record = read_json(&file).unwrap();
        for (key, value) in fields.as_object().unwrap() {
            record[key] = value.clone();
        }
        fs::write(file, record.to_string()).unwrap();
    }

    pub fn as_an_earlier_version_left(&self, runs: &Runs, id: &str) {
        fs::write(runs.marker_file(id), "").unwrap();
    }

    pub fn told(&self, id: &str, what: &str) -> Option<String> {
        fs::read_to_string(self.log.join(format!("{id}.{what}"))).ok()
    }

    pub fn wait_told(&self, id: &str, what: &str) -> String {
        wait(&format!("{id} to tell {what}"), || self.told(id, what))
    }

    pub fn wait_pid(&self, id: &str, what: &str) -> u32 {
        wait(&format!("the pid in {what}"), || self.told(id, what)?.trim().parse().ok())
    }

    pub fn allow(&self, what: &str) {
        write(&self.log.join(what), "");
    }
}

fn processes_named_in(folder: &Path) -> Vec<(u32, Option<String>)> {
    let Ok(entries) = fs::read_dir(folder) else { return Vec::new() };
    let mut found = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            found.extend(processes_named_in(&path));
        } else if path.to_string_lossy().ends_with(".proc.json") || path.to_string_lossy().ends_with(".script.json") {
            let named = read_json(&path).and_then(|proc| Some((u32::try_from(proc["pid"].as_u64()?).ok()?, proc["startTime"].as_str().map(str::to_owned))));
            found.extend(named);
        }
    }
    found
}

impl Drop for Bench {
    fn drop(&mut self) {
        let named = processes_named_in(&self.home).into_iter().filter(|(pid, started)| !exists(*pid) || alive(*pid, started.as_deref()));
        let groups = named.map(|(pid, _)| pid).filter(|pid| *pid > 1 && group_alive(*pid)).collect::<Vec<_>>();
        for pid in &groups {
            ask_group(*pid, Ask::Kill);
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        while groups.iter().any(|pid| group_alive(*pid)) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

pub struct Runs {
    pub engine: RunEngine,
    pub ctx: Context,
    pub events: Arc<Mutex<Vec<ServerEvent>>>,
}

impl Deref for Runs {
    type Target = RunEngine;

    fn deref(&self) -> &RunEngine {
        &self.engine
    }
}

pub fn target(agent: &str, model: Option<&str>) -> RunTarget {
    RunTarget { agent_id: agent.into(), model: model.map(str::to_owned), effort: None }
}

pub fn fakes(scenarios: &[&str]) -> Vec<RunTarget> {
    scenarios.iter().map(|scenario| target("fake", Some(scenario))).collect()
}

impl Runs {
    pub fn many(&self, targets: &[RunTarget]) -> Vec<Run> {
        self.engine.start(GOALS, RunScope::Slice, targets, None).unwrap()
    }

    pub fn one(&self, scenario: &str) -> Run {
        self.many(&fakes(&[scenario])).remove(0)
    }

    pub fn now(&self, id: &str) -> Run {
        self.engine.get(id).unwrap()
    }

    pub fn done(&self, id: &str) -> Run {
        wait(&format!("run {id} to finish"), || Some(self.now(id)).filter(|run| !run.is_active()))
    }

    pub fn whole(&self, scenario: &str) -> Run {
        self.done(&self.one(scenario).id)
    }

    pub fn settled(&self, id: &str) -> Run {
        wait(&format!("run {id} to be checked"), || Some(self.now(id)).filter(|run| run.check.as_ref().is_some_and(|check| check.finished_at.is_some())))
    }

    pub fn available(&self, asking: Asking) -> bool {
        let repo = sakuban_engine::git::repo_info(&self.ctx.root).unwrap();
        self.engine.availability(repo.as_ref(), asking).unwrap().available
    }

    pub fn log(&self, id: &str) -> Vec<RunEvent> {
        self.engine.events(id).unwrap()
    }

    pub fn says(&self, id: &str, text: &str) -> bool {
        self.log(id).iter().any(|event| event.text.contains(text))
    }

    pub fn proc_file(&self, id: &str) -> PathBuf {
        self.ctx.state_dir.join(format!("{id}.proc.json"))
    }

    pub fn marker_file(&self, id: &str) -> PathBuf {
        self.ctx.state_dir.join(format!("{id}.run"))
    }

    pub fn exit_file(&self, id: &str) -> PathBuf {
        self.ctx.state_dir.join(format!("{id}.exit.json"))
    }

    pub fn script_file(&self, id: &str) -> PathBuf {
        self.ctx.state_dir.join(format!("{id}.script.json"))
    }

    pub fn proc(&self, id: &str) -> Option<Value> {
        read_json(&self.proc_file(id))
    }

    pub fn pid(&self, id: &str) -> u32 {
        wait("the process of a run", || self.proc(id)?["pid"].as_u64()).try_into().unwrap()
    }

    pub fn script(&self, id: &str) -> Option<Value> {
        read_json(&self.script_file(id))
    }

    pub fn run_file(&self, id: &str, end: &str) -> PathBuf {
        self.ctx.data_dir.join("runs").join(format!("{id}.{end}"))
    }
}

pub fn paths_of(files: &[sakuban_core::FileChange]) -> Vec<&str> {
    let mut paths = files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>();
    paths.sort_unstable();
    paths
}

pub fn refusal<T: std::fmt::Debug>(answer: Fallible<T>) -> String {
    match answer {
        Err(ApiError::Refused(why)) => why,
        other => panic!("not refused: {other:?}"),
    }
}

pub fn ms(at: Option<&String>) -> i64 {
    sakuban_engine::runs::clock::parse(at.unwrap()).unwrap()
}

pub struct Host {
    child: Child,
    lines: BufReader<ChildStdout>,
    pub runs: Vec<String>,
    pub owns: bool,
}

impl Host {
    pub fn start(bench: &Bench, count: usize, scenario: &str) -> Self {
        Self::start_in(Command::new(STAND_IN), bench, count, scenario)
    }

    pub fn finding_programs_in(folder: &Path, bench: &Bench) -> Self {
        let mut command = Command::new(STAND_IN);
        command.env("PATH", folder);
        Self::start_in(command, bench, 0, "ok")
    }

    fn start_in(mut command: Command, bench: &Bench, count: usize, scenario: &str) -> Self {
        command.arg("host").args([&bench.root, &bench.home]).arg(count.to_string()).arg(scenario);
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
        let lines = BufReader::new(child.stdout.take().unwrap());
        let mut host = Self { child, lines, runs: Vec::new(), owns: false };
        loop {
            let line = host.line();
            match line.split_once(' ') {
                Some(("run", id)) => host.runs.push(id.to_owned()),
                Some(("ready", owns)) => {
                    host.owns = owns == "true";
                    return host;
                }
                _ => panic!("the host said {line:?}"),
            }
        }
    }

    fn line(&mut self) -> String {
        let mut line = String::new();
        self.lines.read_line(&mut line).unwrap();
        line.trim_end().to_owned()
    }

    pub fn ask(&mut self, what: &str) -> String {
        writeln!(self.child.stdin.as_mut().unwrap(), "{what}").unwrap();
        self.line()
    }

    pub fn kill(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        self.kill();
    }
}
