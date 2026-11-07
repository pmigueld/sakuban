//! Processes and files for the agent studio.
//!
//! The studio runs `git` (worktrees, diffs, commits, merges), commands the user approved for
//! the built-in agent, and external agent CLIs (Claude Code, Codex, ...) inside a card's
//! worktree. Files the agent reads and writes are confined to a root folder.

use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State};

/// Output kept from a finished process; longer output is cut in the middle.
const MAX_OUTPUT: usize = 200_000;

#[derive(Default)]
pub struct ProcessState(Mutex<HashMap<String, Arc<Mutex<Child>>>>);

#[derive(Serialize)]
pub struct ProcessOutput {
  code: Option<i32>,
  stdout: String,
  stderr: String,
  #[serde(rename = "timedOut")]
  timed_out: bool,
}

#[derive(Serialize, Clone)]
struct ProcessLine {
  id: String,
  stream: &'static str,
  line: String,
}

#[derive(Serialize, Clone)]
struct ProcessExit {
  id: String,
  code: Option<i32>,
}

/// The PATH of the user's login shell. Apps started from the Finder get a minimal PATH, which
/// would hide tools such as `claude`, `codex` or `bun` installed through Homebrew or npm.
fn login_path() -> &'static str {
  static PATH: OnceLock<String> = OnceLock::new();
  PATH.get_or_init(|| {
    let fallback = std::env::var("PATH").unwrap_or_default();
    if cfg!(windows) {
      return fallback;
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into());
    Command::new(shell)
      .args(["-l", "-c", "printf %s \"$PATH\""])
      .stdin(Stdio::null())
      .stderr(Stdio::null())
      .output()
      .ok()
      .and_then(|o| String::from_utf8(o.stdout).ok())
      .filter(|p| !p.trim().is_empty())
      .unwrap_or(fallback)
  })
}

fn command(program: &str, args: &[String], cwd: &str, env: &HashMap<String, String>) -> Result<Command, String> {
  if !Path::new(cwd).is_dir() {
    return Err(format!("{cwd} is not a folder"));
  }
  let mut cmd = Command::new(program);
  cmd.args(args).current_dir(cwd).env("PATH", login_path());
  // Never let git open an editor or a credential prompt the user can't see.
  cmd.env("GIT_TERMINAL_PROMPT", "0").env("GIT_EDITOR", "true");
  for (k, v) in env {
    cmd.env(k, v);
  }
  Ok(cmd)
}

fn clip(mut text: String) -> String {
  if text.len() > MAX_OUTPUT {
    let head = text.floor_char_boundary(MAX_OUTPUT / 2);
    let tail = text.ceil_char_boundary(text.len() - MAX_OUTPUT / 2);
    text = format!("{}\n…({} bytes omitted)…\n{}", &text[..head], tail - head, &text[tail..]);
  }
  text
}

/// Runs a program to completion and returns its output. `timeout_ms` kills it when exceeded.
#[tauri::command]
pub fn run_process(
  program: String,
  args: Vec<String>,
  cwd: String,
  stdin: Option<String>,
  env: Option<HashMap<String, String>>,
  timeout_ms: Option<u64>,
) -> Result<ProcessOutput, String> {
  let env = env.unwrap_or_default();
  let mut child = command(&program, &args, &cwd, &env)?
    .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|e| format!("Could not run {program}: {e}"))?;

  if let Some(input) = stdin {
    let mut pipe = child.stdin.take().ok_or("stdin unavailable")?;
    thread::spawn(move || {
      let _ = pipe.write_all(input.as_bytes());
    });
  }
  let read_all = |mut r: Box<dyn Read + Send>| {
    thread::spawn(move || {
      let mut buf = Vec::new();
      let _ = r.read_to_end(&mut buf);
      String::from_utf8_lossy(&buf).into_owned()
    })
  };
  let out = read_all(Box::new(child.stdout.take().ok_or("stdout unavailable")?));
  let err = read_all(Box::new(child.stderr.take().ok_or("stderr unavailable")?));

  let deadline = timeout_ms.map(|ms| Instant::now() + Duration::from_millis(ms));
  let mut timed_out = false;
  let status = loop {
    if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
      break Some(status);
    }
    if deadline.is_some_and(|d| Instant::now() > d) {
      let _ = child.kill();
      timed_out = true;
      break child.wait().ok();
    }
    thread::sleep(Duration::from_millis(15));
  };
  Ok(ProcessOutput {
    code: status.and_then(|s| s.code()),
    stdout: clip(out.join().unwrap_or_default()),
    stderr: clip(err.join().unwrap_or_default()),
    timed_out,
  })
}

/// Starts a long-running program (an external agent). Each output line is emitted as a
/// `process-output` event and the exit as `process-exit`, both tagged with `id`.
#[tauri::command]
pub fn spawn_process(
  app: AppHandle,
  state: State<'_, ProcessState>,
  id: String,
  program: String,
  args: Vec<String>,
  cwd: String,
  stdin: Option<String>,
  env: Option<HashMap<String, String>>,
) -> Result<(), String> {
  let env = env.unwrap_or_default();
  let mut child = command(&program, &args, &cwd, &env)?
    .stdin(if stdin.is_some() { Stdio::piped() } else { Stdio::null() })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|e| format!("Could not run {program}: {e}"))?;

  if let Some(input) = stdin {
    let mut pipe = child.stdin.take().ok_or("stdin unavailable")?;
    thread::spawn(move || {
      let _ = pipe.write_all(input.as_bytes());
      // Dropping the pipe closes stdin so programs reading a prompt from it can start.
    });
  }
  let stream = |reader: Box<dyn Read + Send>, name: &'static str| {
    let app = app.clone();
    let id = id.clone();
    thread::spawn(move || {
      for line in BufReader::new(reader).lines().map_while(Result::ok) {
        let _ = app.emit("process-output", ProcessLine { id: id.clone(), stream: name, line });
      }
    })
  };
  let out = stream(Box::new(child.stdout.take().ok_or("stdout unavailable")?), "stdout");
  let err = stream(Box::new(child.stderr.take().ok_or("stderr unavailable")?), "stderr");

  let child = Arc::new(Mutex::new(child));
  state.0.lock().map_err(|e| e.to_string())?.insert(id.clone(), child.clone());
  let processes = app.clone();
  thread::spawn(move || {
    let _ = out.join();
    let _ = err.join();
    let code = loop {
      if let Ok(mut c) = child.lock() {
        if let Ok(Some(status)) = c.try_wait() {
          break status.code();
        }
      }
      thread::sleep(Duration::from_millis(50));
    };
    if let Some(state) = processes.try_state::<ProcessState>() {
      if let Ok(mut map) = state.0.lock() {
        map.remove(&id);
      }
    }
    let _ = processes.emit("process-exit", ProcessExit { id, code });
  });
  Ok(())
}

#[tauri::command]
pub fn kill_process(state: State<'_, ProcessState>, id: String) -> Result<bool, String> {
  let child = state.0.lock().map_err(|e| e.to_string())?.get(&id).cloned();
  match child {
    Some(child) => {
      child.lock().map_err(|e| e.to_string())?.kill().map_err(|e| e.to_string())?;
      Ok(true)
    }
    None => Ok(false),
  }
}

/// Resolves `path` (absolute, or relative to `root`) and errors unless it stays inside `root`,
/// following symlinks of the existing part of the path.
fn confined(root: &str, path: &str) -> Result<PathBuf, String> {
  let root = fs::canonicalize(root).map_err(|e| format!("{root} is unavailable: {e}"))?;
  let joined = if Path::new(path).is_absolute() { PathBuf::from(path) } else { root.join(path) };
  let mut existing = joined.as_path();
  let mut rest = Vec::new();
  while !existing.exists() {
    rest.push(existing.file_name().ok_or("Invalid path")?.to_os_string());
    existing = existing.parent().ok_or("Invalid path")?;
  }
  let mut resolved = fs::canonicalize(existing).map_err(|e| e.to_string())?;
  for part in rest.iter().rev() {
    if part == ".." || part == "." {
      return Err(format!("{path} is not a valid path"));
    }
    resolved.push(part);
  }
  if resolved.starts_with(&root) {
    Ok(resolved)
  } else {
    Err(format!("{path} is outside {}", root.display()))
  }
}

#[tauri::command]
pub fn read_text_file(root: String, path: String) -> Result<Option<String>, String> {
  let file = confined(&root, &path)?;
  if !file.exists() {
    return Ok(None);
  }
  if file.is_dir() {
    return Err(format!("{path} is a folder"));
  }
  let bytes = fs::read(&file).map_err(|e| format!("Could not read {path}: {e}"))?;
  String::from_utf8(bytes).map(Some).map_err(|_| format!("{path} is not a text file"))
}

#[tauri::command]
pub fn write_text_file(root: String, path: String, text: String) -> Result<(), String> {
  let file = confined(&root, &path)?;
  if let Some(dir) = file.parent() {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  }
  fs::write(&file, text).map_err(|e| format!("Could not write {path}: {e}"))
}

#[cfg(test)]
mod tests {
  use super::*;

  fn temp_dir(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sakuban-proc-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
  }

  #[test]
  fn confines_paths_to_the_root() {
    let dir = temp_dir("confine");
    let root = dir.to_string_lossy().to_string();
    assert!(confined(&root, "src/new/file.ts").is_ok());
    assert!(confined(&root, "../escape.txt").is_err());
    assert!(confined(&root, "src/../../escape.txt").is_err());
    assert!(confined(&root, "/etc/passwd").is_err());
    write_text_file(root.clone(), "a/b.txt".into(), "hi".into()).unwrap();
    assert_eq!(read_text_file(root.clone(), "a/b.txt".into()).unwrap().as_deref(), Some("hi"));
    assert_eq!(read_text_file(root, "missing.txt".into()).unwrap(), None);
  }

  #[test]
  fn runs_a_process_with_stdin_and_timeout() {
    let dir = temp_dir("run").to_string_lossy().to_string();
    let out = run_process("cat".into(), vec![], dir.clone(), Some("hello".into()), None, None).unwrap();
    assert_eq!(out.stdout, "hello");
    assert_eq!(out.code, Some(0));
    let slow = run_process("sleep".into(), vec!["5".into()], dir, None, None, Some(100)).unwrap();
    assert!(slow.timed_out);
  }
}
