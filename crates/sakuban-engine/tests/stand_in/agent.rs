use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use serde_json::{Value, json};

const SESSION: &str = "11111111-1111-4111-8111-111111111111";
const DONE: &str = "Built the feature. Checked by reading it back.";

pub struct Desk {
    pub log: PathBuf,
    pub run: String,
}

impl Desk {
    pub fn here() -> Self {
        let cwd = std::env::current_dir().unwrap_or_default();
        let home = cwd.ancestors().find(|folder| folder.ends_with("worktrees")).and_then(Path::parent);
        Self { log: home.map_or_else(|| cwd.clone(), |home| home.join("log")), run: std::env::var("SAKUBAN_RUN_ID").unwrap_or_else(|_| "unknown".into()) }
    }

    pub fn note(&self, name: &str, text: &str) {
        let _ = fs::create_dir_all(&self.log);
        let (temp, file) = (self.log.join(format!("{}.{name}.tmp", self.run)), self.log.join(format!("{}.{name}", self.run)));
        let _ = fs::write(&temp, text).and_then(|()| fs::rename(&temp, &file));
    }

    pub fn wait_for(&self, name: &str) {
        while !self.log.join(name).exists() && !self.log.join(format!("{}.{name}", self.run)).exists() {
            if !self.log.exists() {
                std::process::exit(9);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }
}

pub fn emit(event: Value) {
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{event}").and_then(|()| out.flush());
}

pub fn input() -> String {
    let mut text = String::new();
    let _ = std::io::stdin().read_to_string(&mut text);
    text
}

fn git(args: &[&str]) {
    let _ = Command::new("git").args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

pub fn append(path: &str, text: &str) {
    if let Ok(mut file) = fs::OpenOptions::new().append(true).create(true).open(path) {
        let _ = file.write_all(text.as_bytes());
    }
}

fn usage(input: u32, output: u32, read: u32, write: u32) -> Value {
    json!({ "input_tokens": input, "output_tokens": output, "cache_read_input_tokens": read, "cache_creation_input_tokens": write })
}

fn say(id: &str, content: Value, usage: Value) {
    let message = json!({ "id": id, "model": "fake-model-1", "content": [content], "usage": usage });
    emit(json!({ "type": "assistant", "message": message, "parent_tool_use_id": null, "session_id": SESSION }));
}

fn work(desk: &Desk) {
    let _ = fs::create_dir_all("src");
    let _ = fs::write("src/feature.txt", format!("feature for {}\nline two\n", desk.run));
    git(&["add", "src/feature.txt"]);
    git(&["commit", "-q", "-m", "Add feature"]);
    let _ = fs::write("notes.txt", "left uncommitted\n");
}

fn finish() {
    say("msg_a", json!({ "type": "tool_use", "id": "t1", "name": "Bash", "input": { "command": "git commit -m \"Add feature\"" } }), usage(3, 10, 100, 50));
    let result = json!({ "type": "tool_result", "tool_use_id": "t1", "content": "committed", "is_error": false });
    emit(json!({ "type": "user", "message": { "role": "user", "content": [result] }, "session_id": SESSION }));
    say("msg_b", json!({ "type": "thinking", "thinking": "Done, summarise." }), usage(2, 4, 200, 0));
    say("msg_b", json!({ "type": "text", "text": DONE }), usage(2, 4, 200, 0));
    emit(json!({
        "type": "result", "subtype": "success", "is_error": false, "num_turns": 2, "result": DONE, "total_cost_usd": 0.0125, "usage": usage(5, 14, 300, 50),
        "modelUsage": {
            "fake-model-1": { "inputTokens": 50, "outputTokens": 140, "cacheReadInputTokens": 300, "cacheCreationInputTokens": 50, "costUSD": 0.01, "thinkingTokens": 7 },
            "fake-helper": { "inputTokens": 5, "outputTokens": 1, "cacheReadInputTokens": 0, "cacheCreationInputTokens": 0, "costUSD": 0.0025 },
        },
        "session_id": SESSION,
    }));
}

fn forever(desk: &Desk) -> i32 {
    while desk.log.exists() {
        std::thread::sleep(Duration::from_millis(200));
    }
    0
}

pub fn main(args: &[String]) -> i32 {
    let scenario = args.first().map_or("ok", String::as_str);
    let desk = Desk::here();
    let env = |name: &str| std::env::var(name).unwrap_or_default();
    desk.note("stdin", &input());
    desk.note("cwd", &std::env::current_dir().unwrap_or_default().to_string_lossy());
    desk.note("env", &json!({ "PWD": env("PWD"), "OLDPWD": env("OLDPWD"), "INIT_CWD": env("INIT_CWD") }).to_string());
    desk.note("pid", &std::process::id().to_string());
    emit(json!({
        "type": "system", "subtype": "init", "session_id": SESSION, "model": "fake-model-1", "permissionMode": "auto", "apiKeySource": "none",
        "claude_code_version": "0.0.0",
    }));
    match scenario {
        "fail" => {
            emit(json!({ "type": "result", "subtype": "error_during_execution", "is_error": true, "num_turns": 1, "session_id": SESSION }));
            return 1;
        }
        "sleep" => {
            let _ = fs::write("partial.txt", "half done\n");
            desk.note("ready", "");
            return forever(&desk);
        }
        "stubborn" => {
            unsafe { libc::signal(libc::SIGTERM, libc::SIG_IGN) };
            let _ = fs::write("partial.txt", "half done\n");
            desk.note("ready", "");
            return forever(&desk);
        }
        "die" => {
            let _ = fs::write("partial.txt", "half done\n");
            say("msg_a", json!({ "type": "text", "text": "Working on it." }), usage(3, 10, 0, 0));
            unsafe { libc::kill(libc::getpid(), libc::SIGKILL) };
        }
        "leave-a-child" => {
            let child = Command::new("sleep").arg("300").stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn();
            desk.note("child", &child.map(|child| child.id().to_string()).unwrap_or_default());
        }
        "talk" => {
            for round in 0.. {
                desk.wait_for(&format!("say-{round}"));
                if desk.log.join("stop-talking").exists() {
                    break;
                }
                say(&format!("msg_{round}"), json!({ "type": "text", "text": format!("line {round}") }), usage(1, 1, 0, 0));
                desk.note(&format!("said-{round}"), "");
            }
        }
        "flood" => {
            for round in 0..20_000 {
                say(&format!("msg_{round}"), json!({ "type": "text", "text": format!("line {round}") }), usage(1, 1, 0, 0));
            }
        }
        _ => {}
    }
    if scenario == "hold" {
        desk.note("ready", "");
        desk.wait_for("go");
    }
    work(&desk);
    if scenario == "spec" {
        append("spec/01-intro.md", "\nA proposed clarification.\n");
    }
    finish();
    0
}
