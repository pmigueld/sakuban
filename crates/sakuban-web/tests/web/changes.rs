use sakuban_core::{Request, hash_text};
use sakuban_web::storage::StorageError;

use super::{Bench, INTRO, OTHER, changed, wait, write};

#[test]
fn announces_chapters_changed_by_something_else() {
    let mut bench = Bench::usual();
    bench.open();
    assert_eq!(wait(bench.desk.look()), Ok(None));

    bench.storage.put("04-outside.md", "# Written by an editor\n");
    bench.storage.put("01-intro.md", "# Shorter\n");
    bench.storage.take("02-other.md");
    let event = wait(bench.desk.look()).unwrap();
    assert_eq!(changed(&event), (vec!["01-intro.md".into(), "04-outside.md".into()], vec!["02-other.md".into()]));
    assert_eq!(wait(bench.desk.look()), Ok(None));
}

#[test]
fn a_touch_without_an_edit_is_silent() {
    let mut bench = Bench::usual();
    bench.open();
    bench.storage.wait_ms(5000.0);
    bench.storage.put("01-intro.md", INTRO);
    assert_eq!(wait(bench.desk.look()), Ok(None));
}

#[test]
fn a_change_is_seen_even_when_time_and_size_look_the_same() {
    let mut bench = Bench::new(&[("a.md", "one")]);
    bench.open();
    bench.storage.put("a.md", "two");
    assert_eq!(changed(&wait(bench.desk.look()).unwrap()).0, ["a.md"]);
}

#[test]
fn chapters_that_have_not_moved_are_not_read_again() {
    let mut bench = Bench::usual();
    bench.storage.wait_ms(5000.0);
    bench.open();
    let reads = bench.storage.reads();
    wait(bench.desk.look()).unwrap();
    wait(bench.desk.look()).unwrap();
    assert_eq!(bench.storage.reads(), reads);
}

#[test]
fn every_answer_that_changes_a_chapter_says_which() {
    let mut bench = Bench::usual();
    bench.open();
    let saved = bench.ask(write("03-new.md", "See [[02-other]].\n", None));
    assert_eq!(changed(&saved.event).0, ["03-new.md"]);
    let renamed = bench.ask(Request::RenameFile { from: "02-other.md".into(), to: "02-rest.md".into() });
    assert_eq!(changed(&renamed.event), (vec!["01-intro.md".into(), "02-rest.md".into(), "03-new.md".into()], vec!["02-other.md".into()]));
    let deleted = bench.ask(Request::DeleteFile { path: "02-rest.md".into(), base_hash: hash_text(OTHER) });
    assert_eq!(changed(&deleted.event), (Vec::new(), vec!["02-rest.md".into()]));
}

#[test]
fn a_refused_write_still_brings_the_newer_text() {
    let mut bench = Bench::usual();
    bench.open();
    bench.storage.put("01-intro.md", "Newer.\n");
    let answer = bench.ask(write("01-intro.md", "Mine.\n", Some(&hash_text(INTRO))));
    assert!(answer.result.is_err());
    assert_eq!(changed(&answer.event).0, ["01-intro.md"]);
}

#[test]
fn looking_at_a_folder_that_is_gone_forgets_nothing() {
    let mut bench = Bench::usual();
    bench.open();
    bench.storage.fail_with(Some(StorageError::Gone));
    assert_eq!(wait(bench.desk.look()), Err(StorageError::Gone));
    bench.storage.fail_with(None);
    assert_eq!(wait(bench.desk.look()), Ok(None));
}

#[test]
fn opening_the_same_document_again_tells_what_changed_in_between() {
    let mut bench = Bench::usual();
    bench.open();
    let mut again = Bench::new(&[("01-intro.md", "# Newer\n"), ("03-new.md", "# New\n")]);
    again.desk.carry_on(bench.desk);
    let event = wait(again.desk.look()).unwrap();
    assert_eq!(changed(&event), (vec!["01-intro.md".into(), "03-new.md".into()], vec!["02-other.md".into()]));
}

#[test]
fn rename_keeps_both_versions_when_the_source_changes_during_copy() {
    let mut bench = Bench::new(&[("a.md", "old")]);
    bench.storage.write_in_between("a.md", "new");
    assert!(bench.ask(Request::RenameFile { from: "a.md".into(), to: "b.md".into() }).result.is_err());
    assert_eq!(bench.storage.get("a.md").as_deref(), Some("new"));
    assert_eq!(bench.storage.get("b.md").as_deref(), Some("old"));
}

#[test]
fn delete_checks_again_at_removal() {
    let mut bench = Bench::new(&[("a.md", "old")]);
    bench.storage.write_in_between("a.md", "new");
    assert!(bench.ask(Request::DeleteFile { path: "a.md".into(), base_hash: hash_text("old") }).result.is_err());
    assert_eq!(bench.storage.get("a.md").as_deref(), Some("new"));
}
#[test]
fn an_old_stamp_cannot_hide_replacement_forever() {
    let mut bench = Bench::new(&[("a.md", "old")]);
    bench.storage.wait_ms(5000.0);
    bench.open();
    bench.storage.wait_ms(-5000.0);
    bench.storage.put("a.md", "new");
    bench.storage.wait_ms(65000.0);
    assert_eq!(changed(&wait(bench.desk.look()).unwrap()).0, ["a.md"]);
}

#[test]
fn explicit_file_listing_reads_through_old_stamps() {
    let mut bench = Bench::new(&[("a.md", "old")]);
    bench.storage.wait_ms(5000.0);
    bench.open();
    bench.storage.wait_ms(-5000.0);
    bench.storage.put("a.md", "new");
    bench.storage.wait_ms(5000.0);
    assert_eq!(&*wait(bench.desk.files()).unwrap()[0].content, "new");
}

#[test]
#[ignore = "timing check for large documents"]
fn refresh_scales_better_than_quadratically() {
    fn elapsed(n: usize) -> std::time::Duration {
        let mut bench = Bench::new(&[]);
        for index in 0..n {
            bench.storage.put(&format!("chapter-{index:05}.md"), "text");
        }
        bench.storage.wait_ms(5000.0);
        bench.open();
        (0..3)
            .map(|_| {
                let start = std::time::Instant::now();
                assert_eq!(wait(bench.desk.look()), Ok(None));
                start.elapsed()
            })
            .min()
            .unwrap()
    }
    let small = elapsed(1000);
    let large = elapsed(4000);
    assert!(large < small * 10, "{small:?} to {large:?}");
}

#[test]
fn committed_rename_survives_readback_failure_and_still_updates_links() {
    let mut bench = Bench::new(&[("a.md", "chapter"), ("c.md", "[[a]]")]);
    bench.storage.deny_readback_after_removal();
    let result = bench.ask(Request::RenameFile { from: "a.md".into(), to: "b.md".into() }).result.unwrap();
    let sakuban_core::Reply::Renamed { file, rewritten, skipped } = result else { panic!("expected rename") };
    assert_eq!(file.path, "b.md");
    assert_eq!(&*file.content, "chapter");
    assert_eq!(file.hash, hash_text("chapter"));
    assert_eq!(bench.desk.refresh_error, Some(StorageError::Denied));
    assert_eq!(&*rewritten[0].content, "[[b]]");
    assert!(skipped.is_empty());
}

#[test]
fn a_chapter_removed_by_another_program_right_after_its_rename_is_told_as_removed() {
    let mut bench = Bench::new(&[("a.md", "chapter")]);
    bench.ask(Request::Workspace);
    bench.storage.vanish_once_read("b.md");
    let answer = bench.ask(Request::RenameFile { from: "a.md".into(), to: "b.md".into() });
    assert!(matches!(&answer.result, Ok(sakuban_core::Reply::Renamed { file, .. }) if file.path == "b.md"));
    let Some(sakuban_core::ServerEvent::Files { changed, removed, .. }) = answer.event else { panic!("expected an event") };
    assert_eq!((changed.len(), removed), (0, vec!["a.md".to_owned(), "b.md".to_owned()]));
}
