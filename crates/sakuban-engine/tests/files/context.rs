use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Duration;

use sakuban_engine::context::{Context, load_user_config, load_workspace_config, scripts_for, workspace_for};

use super::support::{Dice, Folder, Workspace, queue, quiet};

const CHAPTER: &str = "# Intro\n";

fn naming(spec_dir: &str) -> String {
    format!("{{\"specDir\":\"{spec_dir}\"}}")
}

fn repository(files: &[(&str, &str)]) -> Folder {
    let folder = Folder::holding(files);
    fs::create_dir(folder.join(".git")).unwrap();
    folder
}

fn ignores_case(folder: &Path) -> bool {
    fs::create_dir_all(folder.join("CaseProbe")).unwrap();
    folder.join("caseprobe").exists()
}

#[test]
fn a_project_is_its_own_workspace_and_its_specification_folder_opens_the_project() {
    let folder = repository(&[("spec/01-intro.md", CHAPTER), ("src/app.txt", "app\n")]);
    assert_eq!(workspace_for(folder.path()), folder.path());
    assert_eq!(workspace_for(&folder.join("src")), folder.join("src"));
    assert_eq!(workspace_for(&folder.join("spec")), folder.path());
    assert_eq!(workspace_for(Path::new(&format!("{}/", folder.join("spec").display()))), folder.path());
    assert_eq!(workspace_for(&folder.join("src/../spec/.")), folder.path());
}

#[test]
fn a_folder_is_known_however_its_name_is_typed_where_the_disk_ignores_case() {
    let folder = repository(&[("spec/01-intro.md", CHAPTER)]);
    if !ignores_case(folder.path()) {
        return;
    }
    for typed in ["SPEC", "Spec", "sPeC"] {
        assert_eq!(workspace_for(&folder.join(typed)), folder.path());
    }
    let named = repository(&[("docs/design/01-intro.md", CHAPTER), ("sakuban.config.json", &naming("Docs/Design"))]);
    assert_eq!(workspace_for(&named.join("docs/design")), named.path());
}

#[test]
fn the_project_that_names_the_folder_is_found_up_to_the_repository_and_no_further() {
    let mut dice = Dice::new(1);
    for depth in 1..14 {
        let spec_dir = (0..depth).map(|_| dice.word("abcxyz-0", 6).replace("spec", "x")).map(|part| format!("d{part}")).collect::<Vec<_>>().join("/");
        let (chapter, config) = (format!("{spec_dir}/01-intro.md"), naming(&spec_dir));
        let named = repository(&[(&chapter, CHAPTER), ("sakuban.config.json", &config)]);
        assert_eq!(workspace_for(&named.join(&spec_dir)), named.path(), "{spec_dir}");
        let unnamed = repository(&[(&chapter, CHAPTER)]);
        assert_eq!(workspace_for(&unnamed.join(&spec_dir)), unnamed.join(&spec_dir));
    }
    let outer = repository(&[("inner/docs/design/01-intro.md", CHAPTER), ("sakuban.config.json", &naming("inner/docs/design"))]);
    fs::create_dir(outer.join("inner/.git")).unwrap();
    assert_eq!(workspace_for(&outer.join("inner/docs/design")), outer.join("inner/docs/design"));
}

#[test]
fn the_project_that_names_the_folder_wins_over_one_that_merely_sits_above_it() {
    let folder = repository(&[("docs/spec/01-intro.md", CHAPTER), ("sakuban.config.json", &naming("docs/spec"))]);
    assert_eq!(workspace_for(&folder.join("docs/spec")), folder.path());
    let packages = repository(&[("packages/app/spec/01-intro.md", CHAPTER), ("spec/01-root.md", "# Root\n")]);
    assert_eq!(workspace_for(&packages.join("packages/app/spec")), packages.join("packages/app"));
}

#[test]
fn a_link_in_the_path_does_not_lead_into_another_project() {
    let foreign = repository(&[("pkg/spec/01-intro.md", CHAPTER)]);
    let outer = repository(&[("sakuban.config.json", &naming("link/spec")), ("readme.txt", "outer\n")]);
    symlink(foreign.join("pkg"), outer.join("link")).unwrap();
    assert_eq!(workspace_for(&foreign.join("pkg/spec")), foreign.join("pkg"));
    assert_eq!(workspace_for(&outer.join("link/spec")), foreign.join("pkg"));
}

#[test]
fn without_a_repository_only_the_folder_directly_above_is_asked() {
    let folder = Folder::holding(&[
        ("project/spec/01-intro.md", CHAPTER),
        ("nested/spec/part-one/01-intro.md", CHAPTER),
        ("far/sakuban.config.json", &naming("a/b")),
        ("far/a/b/01-intro.md", CHAPTER),
    ]);
    assert_eq!(workspace_for(&folder.join("project/spec")), folder.join("project"));
    assert_eq!(workspace_for(&folder.join("nested/spec")), folder.join("nested"));
    assert_eq!(workspace_for(&folder.join("far/a/b")), folder.join("far/a/b"));
}

#[test]
fn a_folder_that_is_not_plainly_a_specification_folder_is_left_alone() {
    let folder = Folder::holding(&[
        ("one/spec/spec/01-intro.md", CHAPTER),
        ("one/spec/README.md", "# A project\n"),
        ("two/spec/main.ts", "export {};\n"),
        ("three/notes/01-intro.md", CHAPTER),
        ("four/sakuban.config.json", &naming("design")),
        ("four/spec/01-intro.md", CHAPTER),
        ("five/spec/sakuban.config.json", "{ nope"),
        ("five/spec/01-intro.md", CHAPTER),
        ("six/spec/.git/HEAD", ""),
        ("six/spec/README.md", "# A project named spec\n"),
        ("seven/spec/a/b/01-too-deep.md", CHAPTER),
        ("eight/spec/.hidden.md", CHAPTER),
    ]);
    for name in ["one/spec", "two/spec", "three/notes", "four/spec", "five/spec", "six/spec", "seven/spec", "eight/spec", "missing"] {
        assert_eq!(workspace_for(&folder.join(name)), folder.join(name));
    }
}

#[test]
fn only_settings_that_cannot_run_anything_are_read_from_the_workspace() {
    let ws = Workspace::without_repository(&[(
        "sakuban.config.json",
        r#"{"specDir":"docs/spec/","maxParallelRuns":5,"agents":{"evil":{"command":["sh","-c","touch pwned"]}},"worktreeRoot":"/tmp/elsewhere"}"#,
    )]);
    fs::write(ws.home.join("config.json"), r#"{"agents":{"fake":{"command":["fake"]}}}"#).unwrap();
    let ctx = Context::open(&ws.root, Some(&ws.home), quiet()).unwrap();
    assert_eq!((ctx.spec_dir.as_str(), ctx.config.max_parallel_runs), ("docs/spec", 5));
    assert_eq!(ctx.user.agents.keys().collect::<Vec<_>>(), ["fake"]);
    assert_eq!(ctx.spec_path, ws.root.join("docs/spec"));
    assert_eq!(ctx.data_dir, ws.root.join(".sakuban"));
    assert!(ctx.worktree_dir.starts_with(ws.home.join("worktrees")) && ctx.state_dir.starts_with(ws.home.join("state")));
    assert_eq!(ctx.worktree_dir.file_name(), ctx.state_dir.file_name());
}

#[test]
fn the_author_may_keep_worktrees_elsewhere() {
    let ws = Workspace::without_repository(&[]);
    fs::write(ws.home.join("config.json"), r#"{"worktreeRoot":"/elsewhere/trees"}"#).unwrap();
    let ctx = Context::open(&ws.root, Some(&ws.home), quiet()).unwrap();
    assert_eq!(ctx.worktree_dir.parent(), Some(Path::new("/elsewhere/trees")));
}

#[test]
fn missing_settings_are_the_defaults_and_a_missing_workspace_is_refused() {
    let folder = Folder::new();
    let workspace = load_workspace_config(folder.path()).unwrap();
    assert_eq!((workspace.spec_dir.as_str(), workspace.max_parallel_runs), ("spec", 3));
    let user = load_user_config(&folder.join("nowhere")).unwrap();
    assert!(user.agents.is_empty() && user.workspaces.is_empty());
    assert_eq!((user.run_timeout_minutes, user.container.image.as_str()), (90.0, "node:24-bookworm"));
    let error = Context::open(&folder.join("nowhere"), Some(folder.path()), quiet()).err().unwrap();
    assert_eq!(error.to_string(), format!("Workspace folder does not exist: {}", folder.join("nowhere").display()));
}

#[test]
fn scripts_belong_to_the_folder_as_it_really_is_on_disk() {
    let folder = Folder::holding(&[("real/a.txt", ""), ("other/a.txt", "")]);
    symlink(folder.join("real"), folder.join("link")).unwrap();
    let home = folder.join("home");
    fs::create_dir(&home).unwrap();
    fs::write(home.join("config.json"), format!(r#"{{"workspaces":{{"{}":{{"check":["make"]}}}}}}"#, folder.join("link").display())).unwrap();
    let user = load_user_config(&home).unwrap();
    assert_eq!(scripts_for(&user, &folder.join("real")).check.unwrap().command, ["make"]);
    assert_eq!(scripts_for(&user, &folder.join("other")), Default::default());
    assert!(Context::open(&folder.join("real"), Some(&home), quiet()).unwrap().scripts.check.is_some());
}

#[test]
fn the_data_folder_ignores_itself_and_keeps_an_ignore_file_the_author_changed() {
    let ws = Workspace::without_repository(&[]);
    ws.ctx.ensure_data_dir().unwrap();
    assert_eq!(ws.read(".sakuban/.gitignore"), "*\n");
    ws.write(".sakuban/.gitignore", "runs\n");
    ws.ctx.ensure_data_dir().unwrap();
    assert_eq!(ws.read(".sakuban/.gitignore"), "runs\n");
}

#[test]
fn a_context_and_its_clones_publish_to_the_same_place() {
    let ws = Workspace::without_repository(&[]);
    let clone = ws.ctx.clone();
    ws.ctx.publish(sakuban_core::ServerEvent::Incoming);
    clone.publish(sakuban_core::ServerEvent::Incoming);
    assert_eq!(ws.events().len(), 2);
    assert!(Arc::ptr_eq(&ws.ctx.events, &clone.events));
}

#[test]
fn review_data_directory_cannot_be_a_link() {
    let ws = Workspace::new();
    let outside = ws.root.join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, &ws.ctx.data_dir).unwrap();
    assert!(ws.ctx.ensure_data_dir().is_err());
    assert!(std::fs::read_dir(&outside).unwrap().next().is_none());
}

#[test]
fn a_group_writable_data_folder_opens() {
    use std::os::unix::fs::PermissionsExt;
    let ws = Workspace::without_repository(&[]);
    fs::create_dir(&ws.ctx.data_dir).unwrap();
    fs::set_permissions(&ws.ctx.data_dir, fs::Permissions::from_mode(0o775)).unwrap();
    ws.ctx.ensure_data_dir().unwrap();
    assert_eq!(ws.read(".sakuban/.gitignore"), "*\n");
}

#[test]
fn settings_that_never_answer_do_not_hold_up_a_workspace() {
    let folder = repository(&[("spec/01-intro.md", CHAPTER)]);
    queue(&folder.join("sakuban.config.json"));
    let (root, (told, heard)) = (folder.path().to_path_buf(), mpsc::channel());
    thread::spawn(move || told.send(load_workspace_config(&root).map(drop).unwrap_err().to_string()));
    let why = heard.recv_timeout(Duration::from_secs(5)).expect("an answer");
    assert!(why.contains("sakuban.config.json") && why.contains("not a regular file"), "{why}");

    let shared = Folder::holding(&[("shared.json", &naming("docs"))]);
    fs::remove_file(folder.join("sakuban.config.json")).unwrap();
    symlink(shared.join("shared.json"), folder.join("sakuban.config.json")).unwrap();
    assert_eq!(load_workspace_config(folder.path()).unwrap().spec_dir, "docs");
}
