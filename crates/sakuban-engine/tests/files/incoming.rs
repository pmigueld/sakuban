use std::fs;

use sakuban_core::{ApiError, INCOMING_BEYOND, IncomingEntry, ProposalDecision, hash_text};
use sakuban_engine::incoming::{IncomingDraft, decide_incoming, enqueue_incoming, incoming_folder, incoming_mark, list_incoming, read_queue};
use sakuban_engine::workspace::{list_spec_files, write_spec_file};
use serde_json::{Value, json};

use crate::files::golden::{answer, outcome, rows, text};
use crate::files::support::{INTRO, Workspace, names_in, write};

const CHAPTER: &str = "01-intro.md";

fn changed() -> String {
    INTRO.replace("Build a feature.", "Build two features.")
}

fn draft<'a>(base: Option<&'a str>, proposed: Option<&'a str>) -> IncomingDraft<'a> {
    IncomingDraft { path: CHAPTER, base, proposed, who: "agent-x", rescue: false }
}

fn on_disk(ws: &Workspace) -> impl Fn(&str) -> Option<String> {
    let files = list_spec_files(&ws.ctx).unwrap();
    move |path| files.iter().find(|file| file.path == path).map(|file| file.content.to_string())
}

fn ids(entries: &[IncomingEntry]) -> Vec<&str> {
    entries.iter().map(|entry| entry.id.as_str()).collect()
}

#[test]
fn a_change_is_queued_in_the_file_the_old_program_would_write() {
    for row in rows("drafts") {
        let ws = Workspace::without_repository(&[]);
        let side = |key: &str| row["draft"][key].as_str();
        let (path, who) = (text(&row["draft"], "path"), text(&row["draft"], "who"));
        let result = enqueue_incoming(&ws.ctx, IncomingDraft { path, base: side("base"), proposed: side("proposed"), who, rescue: false });
        let written = |entry: IncomingEntry| {
            let file = fs::read_to_string(incoming_folder(&ws.ctx).join(format!("{}.json", entry.id))).unwrap();
            assert_eq!(read_queue(&ws.ctx), std::slice::from_ref(&entry));
            assert!(names_in(&incoming_folder(&ws.ctx)).len() == 1 && entry.when.ends_with('Z'));
            Value::from(file.replace(&entry.id, "<id>").replace(&entry.when, "<when>"))
        };
        let mut expected = answer(row);
        if matches!(expected["status"].as_i64(), Some(413 | 429)) {
            expected["status"] = Value::Null;
        }
        assert_eq!(outcome(result, written), expected, "{}", row["draft"]["path"]);
    }
}

#[test]
fn a_queue_is_read_as_before_and_what_is_malformed_is_passed_over() {
    for row in rows("queue") {
        let ws = Workspace::without_repository(&[]);
        for file in row["files"].as_array().unwrap() {
            write(&incoming_folder(&ws.ctx).join(text(file, "name")), text(file, "text"));
        }
        assert_eq!(json!(read_queue(&ws.ctx)), row["entries"]);
    }
}

#[test]
fn decisions_are_read_and_tidied_as_before() {
    for row in rows("decisions") {
        let ws = Workspace::without_repository(&[]);
        for file in rows("queue")[0]["files"].as_array().unwrap() {
            write(&incoming_folder(&ws.ctx).join(text(file, "name")), text(file, "text"));
        }
        let file = ws.ctx.state_dir.join("incoming-decisions.json");
        write(&file, text(row, "text"));
        let listing = list_incoming(&ws.ctx, &|_| Some("# Something else\n".to_owned())).unwrap();
        assert_eq!(json!(listing.decisions), row["decisions"]);
        let after = fs::read_to_string(&file).unwrap();
        match (serde_json::from_str::<Value>(&after), serde_json::from_str::<Value>(text(row, "after"))) {
            (Ok(after), Ok(expected)) => assert_eq!(after, expected),
            _ => assert_eq!(after, text(row, "after")),
        }
    }
}

#[test]
fn a_full_queue_takes_nothing_more_except_what_sakuban_saved_over() {
    let ws = Workspace::new();
    let when = "2026-01-02T03:04:05.678Z";
    for index in 0..200 {
        let entry = json!({ "path": CHAPTER, "base": INTRO, "proposed": format!("{INTRO}{index}\n"), "who": "agent-x", "when": when });
        write(&incoming_folder(&ws.ctx).join(format!("entry{index}-abcdef123456.json")), &entry.to_string());
    }
    let changed = changed();
    let refusal = enqueue_incoming(&ws.ctx, draft(Some(INTRO), Some(&changed))).unwrap_err();
    assert!(matches!(&refusal, ApiError::Failed(text) if text.contains("queue of outside changes is full (200 entries)")), "{refusal}");
    enqueue_incoming(&ws.ctx, IncomingDraft { rescue: true, ..draft(Some(INTRO), Some(&changed)) }).unwrap();
    assert_eq!(read_queue(&ws.ctx).len(), 201);
}

#[test]
fn each_part_is_decided_once_and_the_change_leaves_the_queue_when_all_are() {
    let ws = Workspace::new();
    let both = changed().replace("The product in one line.", "The product in one sentence.");
    let entry = enqueue_incoming(&ws.ctx, draft(Some(INTRO), Some(&both))).unwrap();
    let listing = list_incoming(&ws.ctx, &on_disk(&ws)).unwrap();
    assert_eq!((ids(&listing.entries), listing.decisions.len()), (vec![entry.id.as_str()], 0));

    let decide = |key: &str, decision| decide_incoming(&ws.ctx, &entry.id, key, decision, &on_disk(&ws)).unwrap();
    let first = decide("01-intro.md#intro", Some(ProposalDecision::Declined));
    assert_eq!(json!(first.decisions), json!({ &entry.id: { "01-intro.md#intro": "declined" } }));
    assert_eq!(ids(&first.entries), [entry.id.as_str()]);
    assert_eq!(decide("01-intro.md#intro", None).decisions.len(), 0);
    decide("01-intro.md#intro", Some(ProposalDecision::Declined));

    let last = decide("01-intro.md#goals", Some(ProposalDecision::Accepted));
    assert_eq!((last.entries.len(), last.decisions.len(), read_queue(&ws.ctx).len()), (0, 0, 0));
    assert_eq!(fs::read_to_string(ws.ctx.state_dir.join("incoming-decisions.json")).unwrap(), "{}\n");
}

#[test]
fn a_part_beyond_the_sections_is_decided_under_its_own_key() {
    let ws = Workspace::new();
    let retitled = INTRO.replace("title: Introduction", "title: Opening");
    let entry = enqueue_incoming(&ws.ctx, draft(Some(INTRO), Some(&retitled))).unwrap();
    assert_eq!(ids(&list_incoming(&ws.ctx, &on_disk(&ws)).unwrap().entries), [entry.id.as_str()]);
    let decided = decide_incoming(&ws.ctx, &entry.id, INCOMING_BEYOND, Some(ProposalDecision::Declined), &on_disk(&ws)).unwrap();
    assert_eq!(decided.entries, []);
}

#[test]
fn a_change_that_no_longer_differs_from_the_chapter_is_dropped() {
    let ws = Workspace::new();
    enqueue_incoming(&ws.ctx, draft(Some(INTRO), Some(&changed()))).unwrap();
    write_spec_file(&ws.ctx, CHAPTER, &changed(), Some(&hash_text(INTRO))).unwrap();
    assert_eq!(list_incoming(&ws.ctx, &on_disk(&ws)).unwrap().entries, []);
    assert_eq!(names_in(&incoming_folder(&ws.ctx)), Vec::<String>::new());
}

#[test]
fn bad_ids_and_keys_are_refused() {
    let ws = Workspace::new();
    let entry = enqueue_incoming(&ws.ctx, draft(Some(INTRO), Some(&changed()))).unwrap();
    let decide = |id: &str, key: &str| decide_incoming(&ws.ctx, id, key, Some(ProposalDecision::Declined), &on_disk(&ws)).unwrap_err();
    for id in ["../../x", "", "a b", &"x".repeat(81)] {
        assert_eq!(decide(id, "k"), ApiError::Invalid("id must name a queued change".into()));
    }
    for key in ["", &"k".repeat(1001)] {
        assert_eq!(decide(&entry.id, key), ApiError::Invalid("key must name a proposal".into()));
    }
    assert_eq!(decide("missing-abcdef123456", "k"), ApiError::NotFound("There is no queued change missing-abcdef123456".into()));
}

#[test]
fn a_decision_that_cannot_be_written_is_an_error_and_leaves_no_temporary_file() {
    let ws = Workspace::new();
    let entry = enqueue_incoming(&ws.ctx, draft(Some(INTRO), Some(&changed()))).unwrap();
    fs::create_dir_all(ws.ctx.state_dir.join("incoming-decisions.json")).unwrap();
    decide_incoming(&ws.ctx, &entry.id, "01-intro.md#goals", Some(ProposalDecision::Declined), &on_disk(&ws)).unwrap_err();
    assert_eq!(names_in(&ws.ctx.state_dir), ["incoming", "incoming-decisions.json"]);
}

#[test]
fn decisions_from_many_threads_are_all_recorded() {
    let ws = Workspace::new();
    let entry = enqueue_incoming(&ws.ctx, draft(Some(INTRO), Some(&changed()))).unwrap();
    std::thread::scope(|scope| {
        for index in 0..12 {
            let (ws, entry) = (&ws, &entry);
            scope.spawn(move || {
                decide_incoming(&ws.ctx, &entry.id, &format!("key-{index}"), Some(ProposalDecision::Declined), &on_disk(ws)).unwrap();
            });
        }
    });
    assert_eq!(list_incoming(&ws.ctx, &on_disk(&ws)).unwrap().decisions[&entry.id].len(), 12);
}

#[test]
fn the_mark_moves_when_the_queue_or_the_decisions_do_and_not_otherwise() {
    let ws = Workspace::new();
    let empty = incoming_mark(&ws.ctx);
    let entry = enqueue_incoming(&ws.ctx, draft(Some(INTRO), Some(&changed()))).unwrap();
    let queued = incoming_mark(&ws.ctx);
    assert_ne!(empty, queued);
    list_incoming(&ws.ctx, &on_disk(&ws)).unwrap();
    write(&incoming_folder(&ws.ctx).join("x.json.1.ab.tmp"), "half");
    assert_eq!(queued, incoming_mark(&ws.ctx));
    decide_incoming(&ws.ctx, &entry.id, "k", Some(ProposalDecision::Declined), &on_disk(&ws)).unwrap();
    assert_ne!(queued, incoming_mark(&ws.ctx));
}
