use sakuban_core::{ApiError, ApiResult, Reply, hash_text};
use sakuban_web::desk::PutBack;
use sakuban_web::leaving::{Leftover, Unfinished, from_store, to_store};
use sakuban_web::storage::StorageError;
use sakuban_web::texts;

use super::{Bench, INTRO, wait};

fn typed(content: &str) -> Leftover {
    Leftover { document: "browser".into(), path: "01-intro.md".into(), content: content.into(), base_hash: Some(hash_text(INTRO)) }
}

#[test]
fn what_was_typed_when_the_page_closed_is_saved_on_return() {
    let mut bench = Bench::usual();
    let kept = to_store(&[typed("Typed.\n")]);
    let (done, _) = wait(bench.desk.put_back(from_store(&kept)));
    assert_eq!(done.outcomes, [PutBack::Saved("01-intro.md".into())]);
    assert_eq!(bench.storage.get("01-intro.md").as_deref(), Some("Typed.\n"));

    let (again, event) = wait(bench.desk.put_back(from_store(&kept)));
    assert_eq!((again.outcomes, event.is_none()), (Vec::new(), true));
}

#[test]
fn typed_text_never_replaces_a_chapter_that_changed_since() {
    let mut bench = Bench::usual();
    bench.storage.put("01-intro.md", "Newer.\n");
    let (done, _) = wait(bench.desk.put_back(vec![typed("Typed.\n")]));
    assert_eq!(done.outcomes, [PutBack::KeptAs { path: "01-intro.md".into(), copy: "01-intro-unsaved.md".into() }]);
    assert_eq!(bench.storage.get("01-intro.md").as_deref(), Some("Newer.\n"));
    assert_eq!(bench.storage.get("01-intro-unsaved.md").as_deref(), Some("Typed.\n"));
    assert!(texts::put_back(&done).0.unwrap().contains("01-intro-unsaved.md"));
}

#[test]
fn typed_text_waits_while_the_folder_cannot_be_written() {
    let mut bench = Bench::usual();
    bench.storage.fail_with(Some(StorageError::Denied));
    let (done, _) = wait(bench.desk.put_back(vec![typed("Typed.\n")]));
    assert_eq!(done.waiting, [typed("Typed.\n")]);
    assert!(texts::put_back(&done).1.unwrap().contains("could not be saved yet"));
}

#[test]
fn a_damaged_note_is_ignored() {
    assert_eq!(from_store("{ not json"), Vec::new());
}

fn on(path: &str, content: &str) -> Leftover {
    Leftover { path: path.into(), ..typed(content) }
}

fn broken() -> ApiResult {
    Err(ApiError::Failed("The I/O read operation failed.".into()))
}

#[test]
fn a_conflict_the_author_was_told_about_is_not_unfinished() {
    let mut unfinished = Unfinished::default();
    unfinished.begin(1, on("a.md", "one"));
    unfinished.begin(2, on("b.md", "two"));
    unfinished.answered(1, &Err(ApiError::Conflict { file: None }), false, 1000.0);
    unfinished.answered(2, &Err(ApiError::Conflict { file: None }), true, 1000.0);
    assert_eq!(unfinished.at(1000.0), [on("b.md", "two")]);
}

#[test]
fn a_save_is_unfinished_until_it_has_landed() {
    let mut unfinished = Unfinished::default();
    unfinished.begin(1, on("a.md", "one"));
    unfinished.begin(2, on("b.md", "two"));
    assert_eq!(unfinished.at(0.0), [on("a.md", "one"), on("b.md", "two")]);
    unfinished.answered(1, &Ok(Reply::Done), false, 0.0);
    assert_eq!(unfinished.at(0.0), [on("b.md", "two")]);
}

#[test]
fn a_save_that_the_leaving_page_broke_is_still_unfinished() {
    let mut unfinished = Unfinished::default();
    unfinished.begin(1, on("a.md", "one"));
    unfinished.answered(1, &broken(), false, 1000.0);
    assert_eq!(unfinished.at(1500.0), [on("a.md", "one")]);
}

#[test]
fn a_save_that_failed_long_before_is_the_authors_to_repeat() {
    let mut unfinished = Unfinished::default();
    unfinished.begin(1, on("a.md", "one"));
    unfinished.answered(1, &broken(), false, 1000.0);
    assert_eq!(unfinished.at(60_000.0), Vec::new());
}

#[test]
fn a_newer_save_of_the_same_chapter_replaces_the_one_that_failed() {
    let mut unfinished = Unfinished::default();
    unfinished.begin(1, on("a.md", "one"));
    unfinished.begin(2, on("b.md", "two"));
    unfinished.answered(1, &broken(), false, 1000.0);
    unfinished.begin(3, on("a.md", "three"));
    assert_eq!(unfinished.at(1000.0), [on("b.md", "two"), on("a.md", "three")]);
}

#[test]
fn failed_saves_after_pagehide_survive_later_answers() {
    let mut unfinished = Unfinished::default();
    unfinished.begin(1, on("a.md", "one"));
    unfinished.begin(2, on("b.md", "two"));
    unfinished.answered(1, &broken(), true, 1000.0);
    unfinished.answered(2, &Err(ApiError::Conflict { file: None }), true, 1000.0);
    assert_eq!(unfinished.at(60_000.0), [on("a.md", "one"), on("b.md", "two")]);
}

#[test]
fn saves_that_failed_go_when_their_editor_closes_and_no_other_save_does() {
    let mut unfinished = Unfinished::default();
    for (ticket, path) in [(1, "a.md"), (2, "b.md"), (3, "a.md")] {
        unfinished.begin(ticket, on(path, "typed"));
    }
    unfinished.begin(4, Leftover { document: "other".into(), ..on("a.md", "typed") });
    unfinished.answered(1, &broken(), false, 1000.0);
    unfinished.answered(2, &broken(), false, 1000.0);
    unfinished.answered(4, &broken(), true, 1000.0);
    unfinished.discard("browser", "a.md");
    assert_eq!(unfinished.at(1000.0), [on("b.md", "typed"), on("a.md", "typed"), Leftover { document: "other".into(), ..on("a.md", "typed") }]);
    unfinished.answered(3, &broken(), true, 1000.0);
    unfinished.discard("browser", "a.md");
    assert_eq!(unfinished.at(1000.0).len(), 2);
}
