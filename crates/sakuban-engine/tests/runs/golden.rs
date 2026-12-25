use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use sakuban_core::{Run, RunEndReason, RunStatus};
use sakuban_engine::runs::branches::branch_name_for;
use sakuban_engine::runs::continuation::{ContinuationInput, ResumeInput, build_continuation_note, build_resume_note, context_blocks, unfinished_reason};
use sakuban_engine::runs::diffs::parse_diff_bundle;
use sakuban_engine::runs::store::{Reading, RunStore, RunText, read_record};

use crate::files::support::{Folder, write};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

static GOLDEN: LazyLock<Value> = LazyLock::new(|| {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/golden/runs.json");
    serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
});

fn rows(name: &str) -> &'static [Value] {
    let rows = GOLDEN[name].as_array().unwrap();
    assert!(!rows.is_empty());
    rows
}

fn text<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap()
}

fn known<T: DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap()
}

pub fn home() -> &'static Path {
    Path::new(GOLDEN["home"].as_str().unwrap())
}

pub fn stored() -> &'static [Value] {
    rows("stored")
}

#[test]
fn branches_are_named_as_before() {
    let run = text(&GOLDEN["good"], "id");
    for row in rows("branchNames") {
        assert_eq!(branch_name_for(text(row, "namespace"), text(row, "section"), run), text(row, "name"), "{}", row["section"]);
    }
}

#[test]
fn records_are_trusted_and_refused_as_before() {
    let whole = &stored()[0];
    for row in rows("records") {
        let mut record = whole.clone();
        for from in [&GOLDEN["good"], &row["change"]] {
            for (key, value) in from.as_object().unwrap() {
                record[key] = value.clone();
            }
        }
        for key in row["dropped"].as_array().unwrap() {
            record.as_object_mut().unwrap().remove(key.as_str().unwrap());
        }
        let problem = match read_record(&record.to_string(), text(&GOLDEN["good"], "id"), home()) {
            Reading::Good(_) => Value::Null,
            Reading::Foreign(problem) => json!(problem),
            Reading::NotThisRecord => panic!("{row}"),
        };
        let same = problem == row["problem"] || (problem == "shape" && !row["problem"].is_null());
        assert!(same, "{} is {problem}, and was {}", row["change"], row["problem"]);
    }
}

#[test]
fn a_record_named_after_another_run_or_cut_short_is_not_a_record() {
    let text = stored()[0].to_string();
    for (text, id) in [(text.as_str(), "20261225-151717471-1zzzzz"), (&text[..200], super::golden::text(&stored()[0], "id")), ("[]", "x"), ("", "x")] {
        assert_eq!(read_record(text, id, home()), Reading::NotThisRecord);
    }
}

#[test]
fn records_of_the_old_program_come_back_whole() {
    for row in stored() {
        let Reading::Good(run) = read_record(&row.to_string(), text(row, "id"), home()) else { panic!("{row}") };
        let written = serde_json::to_value(&run).unwrap();
        for (key, value) in row.as_object().unwrap() {
            assert_eq!(&written[key], value, "{key}");
        }
        let added = written.as_object().unwrap().iter().filter(|(key, _)| row.get(key).is_none());
        for (key, value) in added {
            assert!(value.is_null() || *value == json!({}), "{key} became {value}");
        }
        assert_eq!(known::<Run>(&written), *run);
    }
}

#[test]
fn the_reason_a_run_stopped_reads_as_before() {
    for row in rows("unfinished") {
        let reason = unfinished_reason(known::<RunStatus>(&row["status"]), known::<Option<RunEndReason>>(&row["endReason"]), row["error"].as_str());
        assert_eq!(reason.as_deref(), row["reason"].as_str(), "{row}");
    }
}

#[test]
fn contexts_are_taken_apart_as_before() {
    for row in rows("blocks") {
        let blocks = context_blocks(text(row, "source"));
        let blocks = blocks.iter().map(|block| json!({ "role": block.role, "ref": block.reference, "title": block.title, "text": block.text }));
        assert_eq!(Value::Array(blocks.collect()), row["blocks"], "{}", row["source"]);
    }
}

#[test]
fn continuation_notes_read_as_before() {
    let run = text(&GOLDEN["good"], "id");
    for row in rows("notes") {
        let drift = sakuban_core::ContextDrift { target: row["drift"]["target"] == true, context: known(&row["drift"]["context"]) };
        let now = known(&row["now"]);
        let input = ContinuationInput { parent_run_id: run, before: text(row, "before"), now: &now, drift: &drift, unfinished: row["unfinished"].as_str() };
        assert_eq!(build_continuation_note(input), text(row, "note"));
    }
}

#[test]
fn resume_notes_read_as_before() {
    for row in rows("resumes") {
        let input = ResumeInput {
            parent_run_id: text(row, "parentRunId"),
            target_ref: text(row, "targetRef"),
            scope: text(row, "scope"),
            revision: text(row, "revision"),
            unfinished: text(row, "unfinished"),
        };
        assert_eq!(build_resume_note(input), text(row, "note"));
    }
}

#[test]
fn diffs_are_taken_apart_as_before() {
    for row in rows("bundles") {
        let bundle = parse_diff_bundle(text(row, "output"));
        assert_eq!(json!({ "diff": bundle.diff, "files": bundle.files }), row["bundle"], "{}", row["output"]);
    }
}

#[test]
fn text_cut_in_the_middle_of_a_letter_costs_neither_the_record_nor_the_line() {
    for row in rows("cut") {
        let id = text(&stored()[stored().len() - 1], "id");
        match read_record(text(row, "text"), id, home()) {
            Reading::Good(run) => {
                assert!(row["problem"].is_null());
                let summary = run.outcome.and_then(|outcome| outcome.summary);
                let shown = run.error.or(summary).unwrap();
                assert!(shown.contains('\u{fffd}') && !shown.contains("aaa\\ud83d"), "{shown}");
                if shown.contains("stays") {
                    assert!(shown.ends_with("\u{fffd} and \\ud83d stays, \u{1f600} too, \u{fffd}"), "{shown}");
                }
            }
            Reading::Foreign(problem) => assert_eq!(problem, text(row, "problem")),
            Reading::NotThisRecord => panic!("a record was lost"),
        }
    }
    let folder = Folder::new();
    let mut store = RunStore::new(folder.join("runs"), folder.join("state"), home().to_path_buf());
    let id = text(&stored()[0], "id");
    let lines = rows("cutEvents").iter().map(|line| format!("{}\n", line.as_str().unwrap()));
    write(&store.paths(id).unwrap().events, &lines.clone().collect::<String>());
    let read = store.read_events(id).into_iter().map(|event| event.text).collect::<Vec<_>>();
    assert_eq!(read, [format!("{}\u{fffd}", "a".repeat(39)), "\\ud83d".into(), "\u{1f600}".into()]);
    write(&store.paths(id).unwrap().events, &lines.take(1).collect::<String>());
    assert_eq!(store.next_seq(id).unwrap(), 2);
}

#[test]
fn a_configured_folder_for_worktrees_is_written_as_the_old_program_wrote_it() {
    let folder = Folder::new();
    let home = folder.join("home");
    write(&home.join("config.json"), &json!({ "worktreeRoot": format!("{}/cache/../trees/", folder.path().display()) }).to_string());
    std::fs::create_dir_all(folder.join("workspace")).unwrap();
    let ctx = sakuban_engine::Context::open(&folder.join("workspace"), Some(&home), crate::files::support::quiet()).unwrap();
    assert_eq!(ctx.worktree_dir.parent(), Some(folder.join("trees").as_path()));
    assert!(!ctx.worktree_dir.to_string_lossy().contains(".."));
}

#[test]
fn records_saved_at_once_are_never_seen_half_written() {
    let folder = Folder::new();
    let id = text(&stored()[0], "id");
    let store = RunStore::new(folder.join("runs"), folder.join("state"), home().to_path_buf());
    let texts = (0..6).map(|at| char::from(b'a' + at).to_string().repeat(200_000 + usize::from(at) * 40_000)).collect::<Vec<_>>();
    std::thread::scope(|scope| {
        let writers = texts.iter().map(|text| scope.spawn(|| (0..30).try_for_each(|_| store.write_text(id, RunText::Context, text)))).collect::<Vec<_>>();
        while !writers.iter().all(|writer| writer.is_finished()) {
            if let Some(read) = store.read_text(id, RunText::Context) {
                assert!(texts.contains(&read), "{} letters", read.len());
            }
        }
        for writer in writers {
            writer.join().unwrap().unwrap();
        }
    });
    assert_eq!(crate::files::support::names_in(&folder.join("runs")), [format!("{id}.context.txt")]);
}
