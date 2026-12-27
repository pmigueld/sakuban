mod detail;
mod log;
mod machines;
mod proposals;
mod runs;
mod tabs;

use std::sync::Arc;

use rune::rune_json::Value;
use sakuban_core::{FileChange, FileChangeStatus, Run, RunMode, RunOutcome, RunScope, RunUsage, compile_context};
use sakuban_ui::{AppState, store};

use crate::support::{Fake, Window, finished_run, run};

const PATH: &str = "01-shelf.md";
const SHELF: &str = "01-shelf#shelf";
const LOANS: &str = "01-shelf#loans";
const TEXT: &str = "# Shelf\n\nSee [[#loans]] and [[#nowhere]].\n\n## Loans\n\nBooks go out for a week.\n";
const FILES: &[(&str, &str)] = &[(PATH, TEXT)];

struct Seen {
    key: String,
    role: String,
    name: String,
    value: String,
    description: String,
    states: Vec<String>,
}

fn walk(node: &Value, seen: &mut Vec<Seen>) {
    let field = |name: &str| node.get(name).and_then(Value::as_str).unwrap_or_default().to_owned();
    let states = node.get("states").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
    seen.push(Seen { key: field("key"), role: field("role"), name: field("name"), value: field("value"), description: field("description"), states });
    for child in node.get("children").and_then(Value::as_array).into_iter().flatten() {
        walk(child, seen);
    }
}

fn seen(w: &Window) -> Vec<Seen> {
    let mut seen = Vec::new();
    walk(&w.app.accessibility_json(), &mut seen);
    seen
}

fn says(w: &Window, words: &str) -> bool {
    seen(w).iter().any(|seen| seen.name.contains(words) || seen.value.contains(words))
}

fn is(w: &Window, key: &str, state: &str) -> bool {
    let all = seen(w);
    let found = all.iter().find(|seen| seen.key == key).unwrap_or_else(|| panic!("nothing announced has the key {key}"));
    found.states.iter().any(|seen| seen == state)
}

fn shows(w: &Window, key: &str) -> bool {
    w.app.elements().iter().any(|element| !element.exiting && element.key.as_deref() == Some(key))
}

fn press(w: &mut Window, key: &str) {
    w.act(|_, t| t.scroll_into_view(key.to_owned()));
    w.wait(1.);
    w.click(key);
}

fn top(w: &Window, key: &str) -> f32 {
    w.app.elements().into_iter().find(|element| element.key.as_deref() == Some(key)).unwrap_or_else(|| panic!("{key} is not built")).rect[1]
}

fn opened(fake: Fake) -> Window {
    let mut w = Window::over(fake, (1440., 900.));
    w.act(|s, t| {
        store::select(s, t, Some(SHELF), true);
        store::open_margin(s, t, None);
    });
    w
}

fn change(path: &str) -> FileChange {
    FileChange { path: path.into(), old_path: None, status: FileChangeStatus::Modified, added: 3, removed: 1, binary: false }
}

fn outcome() -> RunOutcome {
    RunOutcome {
        summary: Some("Put the shelf up.".into()),
        commits: Vec::new(),
        files: vec![change("lib/main.rs"), change("lib/100%.rs")],
        spec_files: vec![change(PATH)],
        added: 6,
        removed: 2,
        head_commit: Some("abc".into()),
    }
}

fn revision(w: &Window) -> String {
    compile_context(&w.app.state.spec, SHELF, RunScope::Slice, &Default::default()).unwrap().revision
}

fn on_shelf(run: Run) -> Run {
    Run {
        section_ref: SHELF.into(),
        section_title: "Shelf".into(),
        covered_refs: vec![SHELF.into()],
        started_at: Some("2026-11-15T00:00:00.000Z".into()),
        ..run
    }
}

fn going(id: &str) -> Run {
    on_shelf(run(id))
}

fn ended(id: &str) -> Run {
    Run {
        finished_at: Some("2026-11-15T00:01:00.000Z".into()),
        branch: Some(format!("sakuban/{id}")),
        worktree_path: Some(format!("/work/{id}")),
        base_commit: Some("0193f0b8b8bf".into()),
        outcome: Some(outcome()),
        usage: RunUsage { complete: true, ..RunUsage::default() },
        ..on_shelf(finished_run(id))
    }
}

fn holding(runs: Vec<Run>) -> Window {
    let mut w = opened(Fake::desktop(FILES).with_runs(runs));
    w.act(|s, _| s.run_mode = RunMode::Execute);
    w
}

fn showing(run: Run) -> Window {
    let id = run.id.clone();
    let mut w = holding(vec![run]);
    w.act(|s, t| store::open_run(s, t, Some(&id)));
    w
}

fn edit(w: &mut Window, id: &str, change: impl FnOnce(&mut Run)) {
    w.act(|s: &mut AppState, _| change(Arc::make_mut(s.runs.iter_mut().find(|run| run.id == id).unwrap())));
}
