use sakuban_core::{ApiError, DiffScope, Reply, Request, ResolvedLink, RunScope, SpecWorkspace, hash_text};
use sakuban_web::storage::StorageError;

use super::{Bench, INTRO, OTHER, write};

#[test]
fn opens_every_chapter_with_its_text_and_hash_and_says_runs_are_elsewhere() {
    let mut bench = Bench::usual();
    let snapshot = bench.open();
    assert_eq!(snapshot.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["01-intro.md", "02-other.md"]);
    assert_eq!((&*snapshot.files[0].content, snapshot.files[0].hash.clone()), (INTRO, hash_text(INTRO)));
    assert_eq!((snapshot.name.as_str(), snapshot.spec_dir.as_str(), snapshot.git), ("project", "spec", None));
    assert!(!snapshot.runs.available);
    assert!(snapshot.runs.reason.unwrap().contains("app on your computer"));
}

#[test]
fn leaves_out_what_is_not_a_chapter() {
    let mut bench = Bench::new(&[("01-a.md", "# A\n"), (".draft.md", "x"), ("part/.git/x.md", "x"), ("notes.txt", "x"), ("part/02-b.MD", "# B\n")]);
    assert_eq!(bench.open().files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["01-a.md", "part/02-b.MD"]);
}

#[test]
fn refuses_a_write_based_on_stale_text() {
    let mut bench = Bench::usual();
    let longer = format!("{INTRO}More.\n");
    let saved = bench.write("01-intro.md", &longer, Some(&hash_text(INTRO))).unwrap();
    assert_eq!((&*saved.content, saved.hash), (longer.as_str(), hash_text(&longer)));

    match bench.write("01-intro.md", "clobber", Some(&hash_text(INTRO))) {
        Err(ApiError::Conflict { file: Some(file) }) => assert_eq!(&*file.content, longer),
        other => panic!("expected a conflict, got {other:?}"),
    }
    assert_eq!(bench.storage.get("01-intro.md"), Some(longer));
}

#[test]
fn a_program_that_writes_between_the_check_and_the_save_is_not_overwritten() {
    let mut bench = Bench::usual();
    bench.storage.write_in_between("01-intro.md", "Written by an editor.\n");
    match bench.write("01-intro.md", "Mine.\n", Some(&hash_text(INTRO))) {
        Err(ApiError::Conflict { file: Some(file) }) => assert_eq!(&*file.content, "Written by an editor.\n"),
        other => panic!("expected a conflict, got {other:?}"),
    }
    assert_eq!(bench.storage.get("01-intro.md").as_deref(), Some("Written by an editor.\n"));
}

#[test]
fn keeps_every_byte_of_a_chapter() {
    let odd = "\u{feff}# A\r\n\r\ntext without an end";
    let mut bench = Bench::new(&[("a.md", odd)]);
    assert_eq!(&*bench.open().files[0].content, odd);
    let longer = format!("{odd}\r\n\u{0}…");
    assert_eq!(&*bench.write("a.md", &longer, Some(&hash_text(odd))).unwrap().content, longer);
    assert_eq!(bench.storage.get("a.md"), Some(longer));
}

#[test]
fn rewrites_the_links_that_named_a_renamed_chapter_in_every_chapter() {
    let mut bench = Bench::new(&[
        ("01-intro.md", "# Intro\n\nSee [[02-other#detail]], [[other]] and itself: [[01-intro#intro|here]].\n"),
        ("02-other.md", "---\nparent: \"[[intro#intro]]\"\n---\n\n# Other\n\n## Detail\n\nBack to [[intro]]. Not a link: `[[02-other]]`.\n"),
    ]);
    let (file, rewritten, skipped) = bench.rename("02-other.md", "part/05-rest.md").unwrap();
    assert_eq!(skipped, Vec::<String>::new());
    assert_eq!(rewritten.iter().map(|file| file.path.as_str()).collect::<Vec<_>>(), ["01-intro.md"]);
    assert_eq!(bench.storage.get("01-intro.md").as_deref(), Some("# Intro\n\nSee [[part/05-rest#detail]], [[rest]] and itself: [[01-intro#intro|here]].\n"));
    assert_eq!(bench.storage.get("part/05-rest.md").as_deref(), Some(&*file.content));
    assert!(file.content.contains("Not a link: `[[02-other]]`"));

    let (file, _, _) = bench.rename("01-intro.md", "01-start.md").unwrap();
    assert!(file.content.contains("itself: [[01-start#intro|here]]"));
    let rest = bench.storage.get("part/05-rest.md").unwrap();
    assert!(rest.contains("parent: \"[[start#intro]]\""), "{rest}");
    assert!(rest.contains("Back to [[start]]."), "{rest}");

    let spec = SpecWorkspace::build(&bench.open().files, None);
    for chapter in &spec.chapters {
        for link in chapter.sections.iter().flat_map(|section| &section.links) {
            assert_ne!(spec.resolve_link(&chapter.key, link), ResolvedLink::Broken, "{link:?} in {}", chapter.key);
        }
    }
}

#[test]
fn creates_renames_and_deletes_chapters() {
    let mut bench = Bench::usual();
    assert_eq!(&*bench.write("part/03-new.md", "# New\n", None).unwrap().content, "# New\n");
    assert!(matches!(bench.write("part/03-new.md", "x", None), Err(ApiError::Conflict { file: Some(_) })));

    assert_eq!(bench.rename("part/03-new.md", "03-renamed.md").unwrap().0.path, "03-renamed.md");
    assert_eq!(bench.storage.get("part/03-new.md"), None);
    assert!(matches!(bench.rename("03-renamed.md", "02-other.md"), Err(ApiError::Refused(_))));
    assert_eq!(bench.storage.get("02-other.md").as_deref(), Some(OTHER));
    assert!(matches!(bench.rename("missing.md", "x.md"), Err(ApiError::NotFound(_))));
    assert!(matches!(bench.rename("03-renamed.md", "./03-renamed.md"), Err(ApiError::Invalid(_))));

    assert!(matches!(bench.delete("03-renamed.md", "wrong"), Err(ApiError::Conflict { file: Some(_) })));
    assert_eq!(bench.delete("03-renamed.md", &hash_text("# New\n")), Ok(Reply::Done));
    assert_eq!(bench.storage.get("03-renamed.md"), None);
    assert!(matches!(bench.delete("03-renamed.md", "any"), Err(ApiError::NotFound(_))));
}

#[test]
fn never_writes_outside_the_specification_folder() {
    let mut bench = Bench::usual();
    for request in [
        write("../outside/x.md", "x", None),
        write("README.txt", "x", None),
        write(".git/hooks.md", "x", None),
        Request::RenameFile { from: "01-intro.md".into(), to: "../01-intro.md".into() },
        Request::DeleteFile { path: "/etc/x.md".into(), base_hash: String::new() },
    ] {
        assert!(matches!(bench.result(request.clone()), Err(ApiError::Invalid(_))), "{request:?}");
    }
    assert_eq!(bench.storage.paths(), ["01-intro.md", "02-other.md"]);
}

#[test]
fn everything_that_needs_the_app_says_so() {
    let mut bench = Bench::usual();
    for request in [
        Request::Agents,
        Request::Runs,
        Request::Incoming,
        Request::History { path: None },
        Request::Checkpoint { message: "x".into() },
        Request::StartRuns { section_ref: "01-intro#goals".into(), scope: RunScope::Slice, targets: Vec::new(), expected_revision: None },
        Request::RunDiff { id: "x".into(), path: None, scope: DiffScope::Code, against: None },
    ] {
        assert!(matches!(bench.result(request.clone()), Err(ApiError::Unsupported(_))), "{request:?}");
    }
}

#[test]
fn a_folder_that_cannot_be_used_is_a_plain_failure() {
    let mut bench = Bench::usual();
    bench.storage.fail_with(Some(StorageError::Denied));
    match bench.write("01-intro.md", "x", Some(&hash_text(INTRO))) {
        Err(ApiError::Failed(text)) => assert!(text.contains("Open it again"), "{text}"),
        other => panic!("expected a failure, got {other:?}"),
    }
    bench.storage.fail_with(None);
    assert_eq!(bench.storage.get("01-intro.md").as_deref(), Some(INTRO));
}
