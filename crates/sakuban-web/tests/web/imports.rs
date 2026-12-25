use sakuban_web::desk::{Import, Imported};
use sakuban_web::texts;

use super::{Bench, INTRO, changed, wait};

fn import(name: &str, bytes: &[u8]) -> Import {
    Import { name: name.into(), bytes: bytes.to_vec() }
}

#[test]
fn imported_files_become_chapters_and_overwrite_nothing() {
    let mut bench = Bench::usual();
    bench.open();
    let (outcome, event) = wait(bench.desk.take_in(vec![
        import("03-new.md", b"\xef\xbb\xbf# New\r\n"),
        import("01-intro.md", INTRO.as_bytes()),
        import("02-other.md", b"# Another text\n"),
        import("notes.txt", b"x"),
        import("latin.md", b"caf\xe9\n"),
    ]));
    assert_eq!(outcome.added, ["03-new.md"]);
    assert_eq!(outcome.renamed, [("02-other.md".to_owned(), "02-other-2.md".to_owned())]);
    assert_eq!(outcome.already_here, ["01-intro.md"]);
    assert_eq!(outcome.refused.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), ["notes.txt", "latin.md"]);
    assert_eq!(bench.storage.get("03-new.md").as_deref(), Some("\u{feff}# New\r\n"));
    assert_eq!(bench.storage.get("02-other-2.md").as_deref(), Some("# Another text\n"));
    assert_eq!(changed(&event).0, ["02-other-2.md", "03-new.md"]);

    let (again, event) = wait(bench.desk.take_in(vec![import("02-other.md", b"# Another text\n")]));
    assert_eq!((again.already_here, event), (vec!["02-other.md".to_owned()], None));
}

#[test]
fn the_author_is_told_what_became_of_each_file() {
    let outcome = Imported {
        added: vec!["a.md".into(), "b.md".into()],
        renamed: vec![("c.md".into(), "c-2.md".into())],
        already_here: vec!["d.md".into()],
        refused: vec![("e.txt".into(), "chapters must be .md files".into())],
    };
    let (notice, problem) = texts::imported(&outcome);
    assert_eq!(
        notice.as_deref(),
        Some("Imported 2 chapters. c.md was already here with other text, so the imported one is c-2.md. d.md was already here with the same text.")
    );
    assert_eq!(problem.as_deref(), Some("e.txt was not imported: chapters must be .md files."));
    assert_eq!(texts::imported(&Imported::default()), (None, None));
}
