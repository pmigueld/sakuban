use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::sync::{Arc, Mutex, mpsc};
use std::time::Duration;

use sakuban_core::{ApiError, IncomingListing, ProposalDecision, Reply, Request, ServerEvent, hash_text};
use sakuban_engine::incoming::{IncomingDraft, enqueue_incoming, incoming_folder, read_queue};
use sakuban_engine::{Engine, EngineOptions};
use serde_json::json;

use crate::files::support::{INTRO, OTHER, Workspace, permit, queue, wait_for, write};

const CHAPTER: &str = "01-intro.md";
const REMOVAL: IncomingDraft<'_> = IncomingDraft { path: CHAPTER, base: Some(INTRO), proposed: None, who: "agent-x", rescue: false };

type Seen = Arc<Mutex<Vec<ServerEvent>>>;

fn try_to_open(ws: &Workspace) -> Result<(Engine, Seen), ApiError> {
    let seen = Seen::default();
    let sink = seen.clone();
    let options = EngineOptions { root: ws.root.clone(), home: Some(ws.home.clone()), wrapper: vec!["/usr/bin/false".into()] };
    Ok((Engine::open(options, Arc::new(move |event| sink.lock().unwrap().push(event)))?, seen))
}

fn open(ws: &Workspace) -> (Engine, Seen) {
    try_to_open(ws).unwrap()
}

fn save(engine: &Engine, text: &str, base: &str) -> Result<Reply, ApiError> {
    engine.handle(Request::WriteFile { path: CHAPTER.into(), content: text.into(), base_hash: Some(hash_text(base)) })
}

fn incoming(engine: &Engine) -> IncomingListing {
    match engine.handle(Request::Incoming) {
        Ok(Reply::Incoming(listing)) => listing,
        other => panic!("{other:?}"),
    }
}

fn ids(listing: &IncomingListing) -> Vec<&str> {
    listing.entries.iter().map(|entry| entry.id.as_str()).collect()
}

#[test]
fn what_was_done_is_answered_as_done_when_another_chapter_cannot_be_read() {
    let ws = Workspace::new();
    let (engine, seen) = open(&ws);
    engine.handle(Request::Workspace).unwrap();
    ws.write(".git/info/exclude", "03-*\n");
    let other = ws.root.join("spec/03-ignored.md");
    write(&other, "# Ignored\n");
    permit(&other, 0o000);
    let saved = save(&engine, "# Mine\n", INTRO);
    let checkpointed = engine.handle(Request::Checkpoint { message: "Mine".into() });
    let deleted = engine.handle(Request::DeleteFile { path: CHAPTER.into(), base_hash: hash_text("# Mine\n") });
    assert!(engine.handle(Request::Workspace).is_err());
    permit(&other, 0o644);
    assert!(matches!(&saved, Ok(Reply::File(file)) if &*file.content == "# Mine\n"), "{saved:?}");
    let Ok(Reply::Checkpointed { commit, state }) = checkpointed else { panic!("{checkpointed:?}") };
    assert_eq!((commit.subject.as_str(), state.git.unwrap().head), ("Mine", Some(commit.sha)));
    assert!(state.runs.available);
    assert_eq!(deleted, Ok(Reply::Done));
    wait_for("the change to be told", || {
        seen.lock().unwrap().iter().any(|event| matches!(event, ServerEvent::Files { removed, .. } if removed == &[CHAPTER])).then_some(())
    });
}

#[test]
fn a_folder_that_could_not_be_read_opens_as_soon_as_it_can() {
    let ws = Workspace::new();
    let other = ws.root.join("spec/02-other.md");
    permit(&other, 0o000);
    let refusal = try_to_open(&ws).map(drop).unwrap_err();
    assert!(matches!(&refusal, ApiError::Failed(text) if text.contains("02-other.md")), "{refusal}");
    permit(&other, 0o644);
    let (engine, _) = open(&ws);
    for unreadable in [false, true, false] {
        permit(&other, if unreadable { 0o000 } else { 0o644 });
        match engine.handle(Request::Workspace) {
            Ok(Reply::Workspace(workspace)) => assert!(!unreadable && workspace.files.len() == 2 && workspace.runs.available, "{:?}", workspace.runs),
            other => assert!(unreadable && other.is_err()),
        }
    }
}

fn in_place_of_the_chapter(put: impl Fn(&Path)) -> (Workspace, IncomingListing) {
    let ws = Workspace::new();
    enqueue_incoming(&ws.ctx, REMOVAL).unwrap();
    enqueue_incoming(&ws.ctx, IncomingDraft { proposed: Some("# Outside\n"), ..REMOVAL }).unwrap();
    let chapter = ws.root.join("spec/01-intro.md");
    fs::remove_file(&chapter).unwrap();
    put(&chapter);
    let (send, answer) = mpsc::channel();
    let (engine, _) = open(&ws);
    std::thread::spawn(move || send.send(incoming(&engine)));
    let listing = answer.recv_timeout(Duration::from_secs(10)).expect("an answer");
    (ws, listing)
}

#[test]
fn a_queued_change_is_never_compared_with_what_is_not_a_chapter() {
    let (ws, listing) = in_place_of_the_chapter(queue);
    assert_eq!((listing.entries.len(), read_queue(&ws.ctx).len()), (2, 2));
    let (ws, listing) = in_place_of_the_chapter(|chapter| fs::create_dir(chapter).unwrap());
    assert_eq!((listing.entries.len(), read_queue(&ws.ctx).len()), (2, 2));
    let (ws, listing) = in_place_of_the_chapter(|chapter| {
        let outside = chapter.parent().unwrap().with_file_name("outside.md");
        fs::write(&outside, "# Outside\n").unwrap();
        symlink(&outside, chapter).unwrap();
    });
    assert_eq!((listing.entries.len(), read_queue(&ws.ctx).len()), (2, 2));
}

#[test]
fn a_chapter_that_is_not_a_file_is_an_error_and_holds_nobody_up() {
    let ws = Workspace::new();
    let (engine, _) = open(&ws);
    fs::remove_file(ws.root.join("spec/01-intro.md")).unwrap();
    queue(&ws.root.join("spec/01-intro.md"));
    let (send, answer) = mpsc::channel();
    std::thread::spawn(move || {
        let saved = save(&engine, "# Mine\n", INTRO);
        let deleted = engine.handle(Request::DeleteFile { path: CHAPTER.into(), base_hash: hash_text(INTRO) });
        send.send((saved, deleted)).unwrap();
    });
    let (saved, deleted) = answer.recv_timeout(Duration::from_secs(10)).expect("an answer");
    assert!(matches!((&saved, &deleted), (Err(ApiError::Failed(_)), Err(ApiError::Failed(_)))), "{saved:?} {deleted:?}");
}

#[test]
fn a_queued_change_to_a_chapter_that_cannot_be_read_is_kept_and_the_rest_is_still_reviewed() {
    let ws = Workspace::new();
    let (engine, _) = open(&ws);
    let removal = enqueue_incoming(&ws.ctx, REMOVAL).unwrap();
    let other = enqueue_incoming(&ws.ctx, IncomingDraft { path: "02-other.md", base: Some(OTHER), proposed: Some("# Other\n"), ..REMOVAL }).unwrap();
    let gone = enqueue_incoming(&ws.ctx, IncomingDraft { path: "03-gone.md", base: Some("# Gone\n"), ..REMOVAL }).unwrap();
    let chapter = ws.root.join("spec/01-intro.md");
    permit(&chapter, 0o000);
    let listing = engine.handle(Request::Incoming);
    let left = read_queue(&ws.ctx);
    let decided = engine.handle(Request::DecideIncoming { id: other.id.clone(), key: "k".into(), decision: Some(ProposalDecision::Declined) });
    permit(&chapter, 0o644);
    assert!(left.contains(&removal) && left.contains(&other) && !left.contains(&gone), "{left:?}");
    let (Ok(Reply::Incoming(listing)), Ok(Reply::Incoming(decided))) = (listing, decided) else { panic!() };
    let mut listed = ids(&listing);
    listed.sort_unstable();
    let mut expected = [removal.id.as_str(), other.id.as_str()];
    expected.sort_unstable();
    assert_eq!(listed, expected);
    assert_eq!(decided.decisions[&other.id].len(), 1);

    fs::remove_file(&chapter).unwrap();
    assert_eq!(ids(&incoming(&engine)), [other.id.as_str()]);
}

#[test]
fn queued_changes_of_any_iso_time_are_listed_in_the_order_they_were_made_with_their_decisions() {
    let ws = Workspace::new();
    let times = [
        ("a", "2026-12-26T12:00:00+08:00"),
        ("b", "2026-12-26T04:00:00.5Z"),
        ("c", "2026-12-26T04:01Z"),
        ("d", "2026-12-25T23:02:00.000000-0500"),
        ("e", "2026-12-26T04:03:00"),
        ("f", "2026-12-27"),
    ];
    for (id, when) in times {
        let entry = json!({ "path": CHAPTER, "base": INTRO, "proposed": "# New\n", "who": "agent-x", "when": when });
        write(&incoming_folder(&ws.ctx).join(format!("{id}.json")), &entry.to_string());
    }
    let unread = json!({ "path": CHAPTER, "base": INTRO, "proposed": "# New\n", "who": "agent-x", "when": "Sat, 26 Dec" });
    write(&incoming_folder(&ws.ctx).join("unread.json"), &unread.to_string());
    let decisions = ws.ctx.state_dir.join("incoming-decisions.json");
    write(&decisions, &json!({ "a": { "k": "declined" }, "unread": { "k": "declined" }, "gone": { "k": "declined" } }).to_string());
    let (engine, _) = open(&ws);
    let listing = incoming(&engine);
    assert_eq!(ids(&listing), ["a", "b", "c", "d", "e", "f"]);
    assert_eq!(listing.entries[0].when, "2026-12-26T04:00:00.000Z");
    assert_eq!(json!(listing.decisions), json!({ "a": { "k": "declined" } }));
    let kept: serde_json::Value = serde_json::from_str(&fs::read_to_string(&decisions).unwrap()).unwrap();
    assert_eq!(kept, json!({ "a": { "k": "declined" }, "unread": { "k": "declined" } }));
}

#[test]
fn decisions_outlive_a_queue_that_cannot_be_read() {
    let ws = Workspace::new();
    let entry = enqueue_incoming(&ws.ctx, REMOVAL).unwrap();
    let (engine, _) = open(&ws);
    engine.handle(Request::DecideIncoming { id: entry.id.clone(), key: "k".into(), decision: Some(ProposalDecision::Declined) }).unwrap();
    let decisions = ws.ctx.state_dir.join("incoming-decisions.json");
    for (path, mode) in [(incoming_folder(&ws.ctx), 0o700), (decisions, 0o600)] {
        permit(&path, 0o000);
        let listing = engine.handle(Request::Incoming);
        let decided = engine.handle(Request::DecideIncoming { id: entry.id.clone(), key: "other".into(), decision: None });
        permit(&path, mode);
        assert!(listing.is_err() && decided.is_err(), "{listing:?} {decided:?}");
        assert_eq!(incoming(&engine).decisions[&entry.id].len(), 1);
    }
}
