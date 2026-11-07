//! Sakuban desktop shell.
//!
//! The spec Markdown file on disk is the source of truth. The web UI reads and writes it
//! through these commands; agents edit the same file through the `sakuban` CLI / MCP server.
//! Both sides use the same protocol:
//!   * an exclusive `<file>.lock` held only around read-modify-write (stale after 15 s);
//!   * atomic writes (temp file in the same directory, then rename).

mod process;

use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, State};

const LOCK_STALE_AFTER: Duration = Duration::from_secs(15);
const LOCK_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Default)]
struct WatchState(Mutex<Option<RecommendedWatcher>>);

/// Watcher for the open workspace folder (separate from the open spec file's watcher).
#[derive(Default)]
struct WorkspaceWatchState(Mutex<Option<RecommendedWatcher>>);

fn lock_path(path: &Path) -> PathBuf {
  let mut name = path.file_name().unwrap_or_default().to_os_string();
  name.push(".lock");
  path.with_file_name(name)
}

#[tauri::command]
fn read_spec(path: String) -> Result<Option<String>, String> {
  match fs::read_to_string(&path) {
    Ok(text) => Ok(Some(text)),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
    Err(e) => Err(format!("Could not read {path}: {e}")),
  }
}

#[tauri::command]
fn write_spec(path: String, text: String) -> Result<(), String> {
  let target = PathBuf::from(&path);
  let dir = target.parent().ok_or("Spec path has no parent directory")?;
  let name = target.file_name().ok_or("Spec path has no file name")?.to_string_lossy();
  let tmp = dir.join(format!(".{name}.{}.tmp", std::process::id()));
  let result = (|| {
    let mut file = fs::File::create(&tmp)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()?;
    fs::rename(&tmp, &target)
  })();
  result.map_err(|e| {
    let _ = fs::remove_file(&tmp);
    format!("Could not write {path}: {e}")
  })
}

#[tauri::command]
fn lock_spec(path: String) -> Result<(), String> {
  let lock = lock_path(Path::new(&path));
  let started = Instant::now();
  loop {
    match OpenOptions::new().write(true).create_new(true).open(&lock) {
      Ok(mut file) => {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis();
        let _ = write!(file, "{{\"pid\":{},\"at\":{now},\"by\":\"sakuban-desktop\"}}", std::process::id());
        return Ok(());
      }
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
        let stale = fs::metadata(&lock)
          .and_then(|m| m.modified())
          .map(|t| t.elapsed().unwrap_or_default() > LOCK_STALE_AFTER)
          .unwrap_or(false);
        if stale {
          let _ = fs::remove_file(&lock);
          continue;
        }
        if started.elapsed() > LOCK_TIMEOUT {
          return Err(format!("{path} is locked by another writer"));
        }
        thread::sleep(Duration::from_millis(25));
      }
      Err(e) => return Err(format!("Could not lock {path}: {e}")),
    }
  }
}

#[tauri::command]
fn unlock_spec(path: String) -> Result<(), String> {
  match fs::remove_file(lock_path(Path::new(&path))) {
    Ok(()) => Ok(()),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
    Err(e) => Err(format!("Could not unlock {path}: {e}")),
  }
}

/// Spec file requested at launch: the first `.md` argument, or $SAKUBAN_SPEC.
#[tauri::command]
fn initial_spec_path() -> Option<String> {
  let from_args = std::env::args()
    .skip(1)
    .find(|a| a.to_ascii_lowercase().ends_with(".md") || a.to_ascii_lowercase().ends_with(".markdown"));
  from_args
    .or_else(|| std::env::var("SAKUBAN_SPEC").ok().filter(|p| !p.is_empty()))
    .map(|p| std::fs::canonicalize(&p).map(|c| c.to_string_lossy().into_owned()).unwrap_or(p))
}

/// Watches the spec's directory (atomic renames replace the file) and emits `spec-changed`.
#[tauri::command]
fn watch_spec(app: AppHandle, state: State<'_, WatchState>, path: String) -> Result<(), String> {
  let target = PathBuf::from(&path);
  let dir = target.parent().ok_or("Spec path has no parent directory")?.to_path_buf();
  let file_name = target.file_name().map(|n| n.to_os_string());
  let emit_path = path.clone();
  let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
    if let Ok(event) = res {
      if event.paths.iter().any(|p| p.file_name().map(|n| n.to_os_string()) == file_name) {
        let _ = app.emit("spec-changed", &emit_path);
      }
    }
  })
  .map_err(|e| format!("Could not watch {path}: {e}"))?;
  watcher
    .watch(&dir, RecursiveMode::NonRecursive)
    .map_err(|e| format!("Could not watch {path}: {e}"))?;
  *state.0.lock().map_err(|e| e.to_string())? = Some(watcher);
  Ok(())
}

#[tauri::command]
fn unwatch_spec(state: State<'_, WatchState>) -> Result<(), String> {
  *state.0.lock().map_err(|e| e.to_string())? = None;
  Ok(())
}

// ---------------------------------------------------------------------------
// Workspace folders: browse, create, rename, trash and reveal spec files.
// ---------------------------------------------------------------------------

const SKIPPED_DIRS: &[&str] = &["node_modules", "target", "dist", "dist-cli", "build", "out", "vendor"];
const MAX_DEPTH: usize = 12;
const MAX_ENTRIES: usize = 5000;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceEntry {
  path: String,
  name: String,
  is_dir: bool,
  children: Vec<WorkspaceEntry>,
}

fn is_spec_file(path: &Path) -> bool {
  matches!(
    path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref(),
    Some("md") | Some("markdown")
  )
}

fn scan_dir(dir: &Path, depth: usize, budget: &mut usize) -> Vec<WorkspaceEntry> {
  let Ok(read) = fs::read_dir(dir) else { return Vec::new() };
  let mut entries: Vec<_> = read.filter_map(Result::ok).collect();
  entries.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
  let mut out = Vec::new();
  for entry in entries {
    if *budget == 0 {
      break;
    }
    let name = entry.file_name().to_string_lossy().into_owned();
    if name.starts_with('.') {
      continue;
    }
    let path = entry.path();
    let Ok(file_type) = entry.file_type() else { continue };
    if file_type.is_dir() {
      if depth >= MAX_DEPTH || SKIPPED_DIRS.contains(&name.as_str()) {
        continue;
      }
      let children = scan_dir(&path, depth + 1, budget);
      // Only show folders that lead to spec files, so code folders don't clutter the tree.
      if !children.is_empty() {
        *budget = budget.saturating_sub(1);
        out.push(WorkspaceEntry { path: path.to_string_lossy().into_owned(), name, is_dir: true, children });
      }
    } else if is_spec_file(&path) {
      *budget = budget.saturating_sub(1);
      out.push(WorkspaceEntry { path: path.to_string_lossy().into_owned(), name, is_dir: false, children: vec![] });
    }
  }
  // Folders first, then files, each alphabetically.
  out.sort_by(|a, b| b.is_dir.cmp(&a.is_dir).then(a.name.to_lowercase().cmp(&b.name.to_lowercase())));
  out
}

/// Errors unless `path` is inside `root` (both resolved), so UI actions can't escape the workspace.
fn ensure_within(root: &str, path: &Path) -> Result<(), String> {
  let root = fs::canonicalize(root).map_err(|e| format!("Workspace folder unavailable: {e}"))?;
  // The target may not exist yet: resolve its parent instead.
  let probe = if path.exists() { path.to_path_buf() } else { path.parent().ok_or("Invalid path")?.to_path_buf() };
  let resolved = fs::canonicalize(&probe).map_err(|e| format!("Invalid path {}: {e}", probe.display()))?;
  if resolved.starts_with(&root) {
    Ok(())
  } else {
    Err(format!("{} is outside the workspace folder", path.display()))
  }
}

#[tauri::command]
fn list_workspace(root: String) -> Result<Vec<WorkspaceEntry>, String> {
  let dir = PathBuf::from(&root);
  if !dir.is_dir() {
    return Err(format!("{root} is not a folder"));
  }
  let mut budget = MAX_ENTRIES;
  Ok(scan_dir(&dir, 0, &mut budget))
}

#[tauri::command]
fn create_spec_file(root: String, path: String, text: String) -> Result<(), String> {
  let target = PathBuf::from(&path);
  ensure_within(&root, &target)?;
  if !is_spec_file(&target) {
    return Err("Spec files must end in .md".into());
  }
  let mut file = OpenOptions::new()
    .write(true)
    .create_new(true)
    .open(&target)
    .map_err(|e| if e.kind() == std::io::ErrorKind::AlreadyExists { format!("{path} already exists") } else { format!("Could not create {path}: {e}") })?;
  file.write_all(text.as_bytes()).map_err(|e| format!("Could not write {path}: {e}"))
}

#[tauri::command]
fn create_folder(root: String, path: String) -> Result<(), String> {
  let target = PathBuf::from(&path);
  ensure_within(&root, &target)?;
  if target.exists() {
    return Err(format!("{path} already exists"));
  }
  fs::create_dir(&target).map_err(|e| format!("Could not create {path}: {e}"))
}

#[tauri::command]
fn rename_path(root: String, from: String, to: String) -> Result<(), String> {
  let (from_path, to_path) = (PathBuf::from(&from), PathBuf::from(&to));
  ensure_within(&root, &from_path)?;
  ensure_within(&root, &to_path)?;
  if to_path.exists() {
    return Err(format!("{to} already exists"));
  }
  fs::rename(&from_path, &to_path).map_err(|e| format!("Could not rename {from}: {e}"))
}

/// Moves a file or folder to the system Trash / Recycle Bin (recoverable).
#[tauri::command]
fn trash_path(root: String, path: String) -> Result<(), String> {
  let target = PathBuf::from(&path);
  ensure_within(&root, &target)?;
  if fs::canonicalize(&target).ok() == fs::canonicalize(&root).ok() {
    return Err("The workspace folder itself can't be moved to the Trash from here".into());
  }
  trash::delete(&target).map_err(|e| format!("Could not move {path} to the Trash: {e}"))
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
  let target = PathBuf::from(&path);
  #[cfg(target_os = "macos")]
  let status = std::process::Command::new("open").arg("-R").arg(&target).status();
  #[cfg(target_os = "windows")]
  let status = std::process::Command::new("explorer").arg(format!("/select,{}", target.display())).status();
  #[cfg(all(unix, not(target_os = "macos")))]
  let status = std::process::Command::new("xdg-open")
    .arg(target.parent().unwrap_or(&target))
    .status();
  status.map(|_| ()).map_err(|e| format!("Could not reveal {path}: {e}"))
}

/// Watches the workspace folder recursively and emits `workspace-changed` for spec files/folders.
#[tauri::command]
fn watch_workspace(app: AppHandle, state: State<'_, WorkspaceWatchState>, root: String) -> Result<(), String> {
  let emit_root = root.clone();
  let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
    if let Ok(event) = res {
      let relevant = event.paths.iter().any(|p| {
        let hidden_or_skipped = p.components().any(|c| {
          let s = c.as_os_str().to_string_lossy();
          s.starts_with('.') || SKIPPED_DIRS.contains(&s.as_ref())
        });
        !hidden_or_skipped && (is_spec_file(p) || p.extension().is_none())
      });
      if relevant {
        let _ = app.emit("workspace-changed", &emit_root);
      }
    }
  })
  .map_err(|e| format!("Could not watch {root}: {e}"))?;
  watcher
    .watch(Path::new(&root), RecursiveMode::Recursive)
    .map_err(|e| format!("Could not watch {root}: {e}"))?;
  *state.0.lock().map_err(|e| e.to_string())? = Some(watcher);
  Ok(())
}

#[tauri::command]
fn unwatch_workspace(state: State<'_, WorkspaceWatchState>) -> Result<(), String> {
  *state.0.lock().map_err(|e| e.to_string())? = None;
  Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .manage(WatchState::default())
    .manage(WorkspaceWatchState::default())
    .manage(process::ProcessState::default())
    .invoke_handler(tauri::generate_handler![
      initial_spec_path,
      read_spec,
      write_spec,
      lock_spec,
      unlock_spec,
      watch_spec,
      unwatch_spec,
      list_workspace,
      create_spec_file,
      create_folder,
      rename_path,
      trash_path,
      reveal_path,
      watch_workspace,
      unwatch_workspace,
      process::run_process,
      process::spawn_process,
      process::kill_process,
      process::read_text_file,
      process::write_text_file
    ])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::time::SystemTime;

  fn temp_spec(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("sakuban-test-{name}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir.join("SPEC.md")
  }

  fn s(path: &Path) -> String {
    path.to_string_lossy().into_owned()
  }

  #[test]
  fn reads_missing_file_as_none_and_writes_atomically() {
    let spec = temp_spec("rw");
    assert_eq!(read_spec(s(&spec)).unwrap(), None);
    write_spec(s(&spec), "# One\n".into()).unwrap();
    write_spec(s(&spec), "# Two\n".into()).unwrap();
    assert_eq!(read_spec(s(&spec)).unwrap().as_deref(), Some("# Two\n"));
    let leftovers: Vec<_> = fs::read_dir(spec.parent().unwrap()).unwrap().collect();
    assert_eq!(leftovers.len(), 1, "temp files must not be left behind");
  }

  #[test]
  fn lock_is_exclusive_until_released() {
    let spec = temp_spec("lock");
    lock_spec(s(&spec)).unwrap();
    assert!(lock_path(&spec).exists());
    let started = Instant::now();
    let second = lock_spec(s(&spec));
    assert!(second.is_err(), "a held lock must not be acquired twice");
    assert!(started.elapsed() >= LOCK_TIMEOUT);
    unlock_spec(s(&spec)).unwrap();
    lock_spec(s(&spec)).unwrap();
    unlock_spec(s(&spec)).unwrap();
    unlock_spec(s(&spec)).unwrap(); // idempotent
  }

  #[test]
  fn lists_only_folders_that_contain_specs() {
    let spec = temp_spec("tree");
    let root = spec.parent().unwrap();
    fs::write(&spec, "# A\n").unwrap();
    fs::create_dir_all(root.join("docs/deep")).unwrap();
    fs::write(root.join("docs/deep/Plan.markdown"), "# B\n").unwrap();
    fs::create_dir_all(root.join("src")).unwrap();
    fs::write(root.join("src/main.rs"), "").unwrap();
    fs::create_dir_all(root.join("node_modules/pkg")).unwrap();
    fs::write(root.join("node_modules/pkg/README.md"), "").unwrap();
    fs::write(root.join(".hidden.md"), "").unwrap();
    let tree = list_workspace(s(root)).unwrap();
    let names: Vec<_> = tree.iter().map(|e| (e.name.as_str(), e.is_dir)).collect();
    assert_eq!(names, vec![("docs", true), ("SPEC.md", false)]);
    assert_eq!(tree[0].children[0].children[0].name, "Plan.markdown");
  }

  #[test]
  fn file_operations_stay_inside_the_workspace() {
    let spec = temp_spec("ops");
    let root = s(spec.parent().unwrap());
    create_spec_file(root.clone(), s(&spec), "# New\n".into()).unwrap();
    assert!(create_spec_file(root.clone(), s(&spec), "x".into()).unwrap_err().contains("already exists"));
    let outside = std::env::temp_dir().join(format!("sakuban-outside-{}.md", std::process::id()));
    assert!(create_spec_file(root.clone(), s(&outside), "x".into()).unwrap_err().contains("outside"));
    let folder = spec.parent().unwrap().join("notes");
    create_folder(root.clone(), s(&folder)).unwrap();
    let moved = folder.join("Renamed.md");
    rename_path(root.clone(), s(&spec), s(&moved)).unwrap();
    assert!(moved.exists() && !spec.exists());
    assert!(trash_path(root.clone(), root.clone()).is_err());
  }

  #[test]
  fn breaks_a_stale_lock_left_by_another_process() {
    let spec = temp_spec("stale");
    // Same format the CLI writes; backdate it past the stale threshold.
    fs::write(lock_path(&spec), "{\"pid\":1,\"by\":\"sakuban-cli\"}").unwrap();
    let old = SystemTime::now() - Duration::from_secs(60);
    fs::File::options()
      .write(true)
      .open(lock_path(&spec))
      .unwrap()
      .set_modified(old)
      .unwrap();
    lock_spec(s(&spec)).unwrap();
    unlock_spec(s(&spec)).unwrap();
  }
}
