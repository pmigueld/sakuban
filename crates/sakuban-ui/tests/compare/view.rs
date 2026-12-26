use rune::Key;
use sakuban_core::{ApiError, FileChange, FileChangeStatus, Reply, Request, Run, RunEndReason, RunOutcome, RunStatus, RunUsage, RunVerdict, TokenCounts};
use sakuban_ui::state::{Layout, View};
use sakuban_ui::store;

use crate::support::{Fake, Window, finished_run, script};

const FILES: &[(&str, &str)] = &[("01-engine.md", "# Engine\n\n## Runs\n\nA run uses a worktree per model.\n\n## Agents\n\nWho.\n")];
const SAME: &str = "These two runs left this file the same.";
const APART: &str = "These runs started from different commits";

fn outcome(paths: &[&str], head: char) -> Option<RunOutcome> {
    let file = |path: &&str| FileChange { path: (*path).into(), old_path: None, status: FileChangeStatus::Modified, added: 3, removed: 1, binary: false };
    Some(RunOutcome {
        summary: Some(format!("Summary {head}.")),
        commits: Vec::new(),
        files: paths.iter().map(file).collect(),
        spec_files: Vec::new(),
        added: 5,
        removed: 2,
        head_commit: Some(head.to_string().repeat(40)),
    })
}

fn made(id: &str, model: &str, counts: [u64; 4], paths: &[&str]) -> Run {
    let [input, output, read, write] = counts.map(Some);
    let counts = TokenCounts { input_tokens: input, output_tokens: output, cache_read_tokens: read, cache_write_tokens: write, ..TokenCounts::default() };
    Run {
        model: Some(model.into()),
        base_commit: Some("a".repeat(40)),
        usage: RunUsage { counts, turns: Some(4), ..RunUsage::default() },
        outcome: outcome(paths, 'b'),
        ..finished_run(id)
    }
}

fn fable() -> Run {
    made("r1", "fable", [1000, 200, 50000, 3000], &["src/engine.ts", "src/runs.ts"])
}

fn opus() -> Run {
    made("r2", "opus", [2000, 900, 20000, 1000], &["src/engine.ts"])
}

fn third() -> Run {
    Run { base_commit: Some("d".repeat(40)), outcome: None, ..made("r3", "third", [1, 1, 1, 1], &[]) }
}

fn comparing(runs: Vec<Run>) -> Window {
    let ids: Vec<String> = runs.iter().map(|run| run.id.clone()).collect();
    let mut window = Window::over(Fake::desktop(FILES).with_runs(runs), (2000.0, 1000.0));
    window.act(|state, tx| {
        store::select(state, tx, Some("01-engine#runs"), false);
        for id in &ids {
            store::toggle_compare(state, tx, id);
        }
        store::set_view(state, tx, View::Compare);
    });
    window
}

fn asked(window: &Window, run: &str, other: Option<&str>, file: &str) -> usize {
    window.fake.count(
        |request| matches!(request, Request::RunDiff { id, path, against, .. } if id == run && against.as_deref() == other && path.as_deref() == Some(file)),
    )
}

fn change_runs(window: &mut Window, runs: Vec<Run>) {
    window.act(|state, _| state.runs = runs.into_iter().map(Into::into).collect());
}

#[test]
fn each_run_has_a_column_beside_the_text_of_the_section() {
    let window = comparing(vec![fable(), opus()]);
    for words in ["Comparing 2 runs", "Claude Code · fable", "Claude Code · opus", "A run uses a worktree per model.", "What it says it did"] {
        assert!(window.said(words), "{words}");
    }
    let [left, right] = ["compare-run-r1", "compare-run-r2"].map(|key| window.place(key));
    assert!(left[0] < right[0] && (left[1] - right[1]).abs() < 0.5 && (left[2] - right[2]).abs() < 1.0);
}

#[test]
fn a_meter_is_drawn_for_every_figure_against_the_largest() {
    let window = comparing(vec![fable(), opus()]);
    let meters = window.names("meter");
    assert_eq!(meters.len(), 8);
    assert_eq!(meters.iter().filter(|name| *name == "Cache read tokens").count(), 2);
}

#[test]
fn a_chosen_file_is_marked_and_only_asked_of_the_runs_that_changed_it() {
    let mut window = comparing(vec![fable(), opus()]);
    assert_eq!([asked(&window, "r1", None, "src/engine.ts"), asked(&window, "r2", None, "src/engine.ts")], [1, 1]);
    window.click("compare-file-src%2Fruns.ts");
    assert_eq!([asked(&window, "r1", None, "src/runs.ts"), asked(&window, "r2", None, "src/runs.ts")], [1, 0]);
    assert!(window.said("This run did not change the file."));
    assert!(window.see("compare-file-src%2Fruns.ts").name.starts_with("src/runs.ts") && window.said("1/2"));
}

#[test]
fn two_results_are_compared_and_are_never_the_same_run() {
    let mut window = comparing(vec![fable(), opus(), third()]);
    window.click("compare-mode-1");
    assert_eq!(asked(&window, "r2", Some("r1"), "src/engine.ts"), 1);
    assert!(window.said(SAME) && !window.said(APART));
    window.act(|state, _| state.compare_ui.pick_to("r3"));
    assert_eq!(asked(&window, "r3", Some("r1"), "src/engine.ts"), 1);
    assert!(window.said(APART));
    window.act(|state, _| state.compare_ui.pick_to("r1"));
    let pair = |window: &Window| window.app.state.compare_ui.pair().clone();
    assert_eq!(pair(&window), ["r1", "r3"].map(str::to_owned));
    window.click("compare-remove-r3");
    assert_eq!(pair(&window), ["r1", "r2"].map(str::to_owned));
    window.act(|state, tx| store::toggle_compare(state, tx, "r3"));
    assert_eq!(pair(&window), ["r1", "r2"].map(str::to_owned));
    window.click("compare-mode-0");
    assert!(!window.shows("compare-from"));
}

#[test]
fn the_other_run_is_not_offered_and_equal_names_are_numbered() {
    let mut window = comparing(vec![fable(), Run { model: Some("fable".into()), ..opus() }, third()]);
    window.click("compare-mode-1");
    window.act(|state, _| state.open_popup("compare-from"));
    let offered: Vec<String> = window
        .all()
        .into_iter()
        .filter(|seen| seen.under.iter().any(|key| key.contains("compare-from")))
        .map(|seen| format!("{} {}", seen.role, seen.name))
        .collect();
    assert!(offered.iter().any(|name| name.contains("1 · Claude Code · fable")), "{offered:?}");
    assert!(offered.iter().any(|name| name.contains("third")) && offered.iter().all(|name| !name.contains("2 · ")), "{offered:?}");
    window.press(Key::Escape);
    assert_eq!((window.app.state.view, window.app.state.any_popup_open()), (View::Compare, false));
}

#[test]
fn without_files_there_is_nothing_to_pick_or_to_ask_for() {
    let mut window = comparing(vec![Run { outcome: None, ..fable() }, third()]);
    window.click("compare-mode-1");
    assert!(window.said("No files to show.") && window.said("Changes not measured yet") && !window.said(APART));
    assert!(!window.shows("compare-from"));
    assert_eq!(window.fake.count(|request| matches!(request, Request::RunDiff { .. })), 0);
}

#[test]
fn a_missing_result_is_reported_and_read_again_when_it_arrives() {
    let mut window = comparing(vec![Run { outcome: None, base_commit: None, ..fable() }, opus()]);
    let message = "One of these runs has no result to compare.";
    window.fake.plan(|request| matches!(request, Request::RunDiff { against: Some(_), .. }), Err(ApiError::Refused(message.into())));
    window.click("compare-mode-1");
    assert!(window.said(message) && !window.said(APART));
    change_runs(&mut window, vec![fable(), opus()]);
    assert!(window.said(SAME));
}

#[test]
fn a_run_that_is_still_working_is_not_compared_with_another() {
    let mut window = comparing(vec![fable(), Run { status: RunStatus::Running, ..opus() }]);
    window.click("compare-mode-1");
    assert!(window.said("Available once both runs have ended."));
    assert_eq!(window.fake.count(|request| matches!(request, Request::RunDiff { against: Some(_), .. })), 0);
}

#[test]
fn an_answer_for_a_file_no_longer_chosen_is_not_shown() {
    let mut window = comparing(vec![fable(), opus()]);
    window.fake.hold(|request| matches!(request, Request::RunDiff { .. }));
    window.click("compare-file-src%2Fruns.ts");
    window.click("compare-file-src%2Fengine.ts");
    let late = window.fake.held().iter().position(|request| matches!(request, Request::RunDiff { path: Some(path), .. } if path == "src/runs.ts"));
    let diff = "diff --git a/x b/x\n@@ -1 +1 @@\n+late words".to_owned();
    window.fake.release_with(late.unwrap(), Ok(Reply::Diff { diff, files: Vec::new() }));
    window.settle();
    assert!(!window.said("late words"));
}

#[test]
fn endings_checks_and_different_revisions_are_said() {
    let failed =
        Run { status: RunStatus::Failed, end_reason: Some(RunEndReason::UsageLimit), check: Some(script(Some("2026-11-14T01:06:00.000Z"), false)), ..opus() };
    let window = comparing(vec![Run { check: Some(script(Some("2026-11-14T01:06:00.000Z"), true)), revision: "other".into(), ..fable() }, failed]);
    for words in ["· Usage limit", "Check passed", "Check failed", "a different revision", "spec changed since"] {
        assert!(window.said(words), "{words}");
    }
}

#[test]
fn a_verdict_is_given_taken_back_and_only_a_word_while_reading() {
    let mut window = comparing(vec![fable(), opus()]);
    window.click("compare-adopt-r1");
    let verdict = |window: &Window| window.app.state.runs.iter().find(|run| run.id == "r1").and_then(|run| run.verdict);
    assert_eq!(verdict(&window), Some(RunVerdict::Adopted));
    window.act(|state, _| state.read_only = true);
    assert!(!window.shows("compare-adopt-r1") && window.said("Adopted"));
    window.act(|state, _| state.read_only = false);
    window.click("compare-adopt-r1");
    assert_eq!(verdict(&window), None);
}

#[test]
fn escape_and_the_button_go_back_to_the_layout_it_was_opened_over() {
    for layout in [Layout::Columns, Layout::Page] {
        for by_key in [true, false] {
            let mut window = comparing(vec![fable(), opus()]);
            window.act(|state, _| state.layout = layout);
            if by_key {
                window.press(Key::Escape)
            } else {
                window.click("compare-back")
            }
            let state = &window.app.state;
            assert_eq!((state.view, state.layout, state.selected.as_deref()), (View::Document, layout, Some("01-engine#runs")));
            assert_eq!(state.compare_ids.len(), 2);
        }
    }
}

#[test]
fn opening_a_run_leaves_for_its_details() {
    let mut window = comparing(vec![fable(), opus()]);
    window.click("compare-open-r2");
    assert_eq!((window.app.state.view, window.app.state.open_run.as_deref()), (View::Document, Some("r2")));
}

#[test]
fn fewer_than_two_runs_say_how_to_choose_them() {
    let mut window = comparing(vec![fable(), opus()]);
    window.click("compare-remove-r1");
    assert!(window.said("Tick two or more runs"));
    window.click("compare-back");
    assert_eq!(window.app.state.view, View::Document);
}

#[test]
fn a_long_line_scrolls_in_its_own_diff_and_leaves_the_columns_alone() {
    let mut window = comparing(vec![fable(), opus()]);
    let before = ["compare-run-r1", "compare-run-r2"].map(|key| window.place(key)[2]);
    let diff = format!("diff --git a/x b/x\n@@ -1 +1 @@\n+{}", "long ".repeat(400));
    window.fake.plan(|request| matches!(request, Request::RunDiff { .. }), Ok(Reply::Diff { diff, files: Vec::new() }));
    window.click("compare-file-src%2Fruns.ts");
    window.wait(0.5);
    assert!(window.said("long long"));
    assert_eq!(["compare-run-r1", "compare-run-r2"].map(|key| window.place(key)[2]), before);
}
