use std::fs::{self, File, FileTimes};
use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::{Duration, SystemTime};

use sakuban_core::{ApiError, IncomingEntry, ResolvedLink, ServerEvent, SpecFile, SpecWorkspace, hash_text};
use sakuban_engine::incoming::{WHILE_SAVING, incoming_folder, read_queue};
use sakuban_engine::workspace::{
    Disk, SaveStep, delete_spec_file, delete_spec_file_observed, list_spec_files, read_spec_file, rename_chapter, rename_chapter_observed, resolve_inside_spec,
    spec_change, workspace_of, write_spec_file, write_spec_file_observed, write_spec_file_on,
};

use crate::files::support::{Dice, INTRO, Workspace, names_in, permit, write};

const CHAPTER: &str = "01-intro.md";
const STEPS: [SaveStep; 7] =
    [SaveStep::Check, SaveStep::Prepare, SaveStep::Hold, SaveStep::Look, SaveStep::ReadReplacement, SaveStep::Replace, SaveStep::ReadHeld];

fn paths(files: &[SpecFile]) -> Vec<&str> {
    files.iter().map(|file| file.path.as_str()).collect()
}

fn mine() -> String {
    format!("{INTRO}The author's save.\n")
}

fn is_conflict<T: std::fmt::Debug>(result: Result<T, ApiError>, text: Option<&str>) {
    match result {
        Err(ApiError::Conflict { file }) => assert_eq!(file.as_ref().map(|file| &*file.content), text),
        other => panic!("expected a conflict, got {other:?}"),
    }
}

#[test]
fn a_write_based_on_stale_text_is_refused_with_the_chapter_as_it_is() {
    let ws = Workspace::new();
    let files = list_spec_files(&ws.ctx).unwrap();
    assert_eq!(paths(&files), ["01-intro.md", "02-other.md"]);
    assert_eq!((files[0].hash.as_str(), &*files[0].content), (hash_text(INTRO).as_str(), INTRO));

    let saved = write_spec_file(&ws.ctx, CHAPTER, &mine(), Some(&files[0].hash)).unwrap();
    assert_eq!((&*saved.content, saved.hash), (mine().as_str(), hash_text(&mine())));
    assert_eq!(ws.read("spec/01-intro.md"), mine());

    is_conflict(write_spec_file(&ws.ctx, CHAPTER, "clobber", Some(&files[0].hash)), Some(&mine()));
    is_conflict(write_spec_file(&ws.ctx, CHAPTER, "clobber", None), Some(&mine()));
    is_conflict(write_spec_file(&ws.ctx, "09-gone.md", "clobber", Some("a hash")), None);
    is_conflict(delete_spec_file(&ws.ctx, CHAPTER, "a hash"), Some(&mine()));
    assert_eq!(ws.read("spec/01-intro.md"), mine());
    assert_eq!(names_in(&ws.root.join("spec")), ["01-intro.md", "02-other.md"]);
    assert_eq!(read_queue(&ws.ctx), []);
}

#[test]
fn chapters_are_created_renamed_and_deleted() {
    let ws = Workspace::new();
    let created = write_spec_file(&ws.ctx, "part/03-new.md", "# New\n", None).unwrap();
    assert_eq!((created.path.as_str(), ws.read("spec/part/03-new.md").as_str()), ("part/03-new.md", "# New\n"));

    let renamed = rename_chapter(&ws.ctx, "part/03-new.md", "03-renamed.md").unwrap();
    assert_eq!(renamed.file.path, "03-renamed.md");
    assert!(!ws.root.join("spec/part/03-new.md").exists());
    let refusal = |from: &str, to: &str| rename_chapter(&ws.ctx, from, to).unwrap_err();
    assert_eq!(refusal("03-renamed.md", "02-other.md"), ApiError::Refused("A chapter already exists at 02-other.md".into()));
    assert_eq!(refusal("missing.md", "x.md"), ApiError::NotFound("No chapter at missing.md".into()));
    assert_eq!(refusal("03-renamed.md", "./03-renamed.md"), ApiError::Invalid("The new name is the same as the old one".into()));
    assert!(matches!(refusal("03-renamed.md", "../x.md"), ApiError::Invalid(_)));

    delete_spec_file(&ws.ctx, "03-renamed.md", &hash_text("# New\n")).unwrap();
    assert!(!ws.root.join("spec/03-renamed.md").exists());
    assert_eq!(delete_spec_file(&ws.ctx, "03-renamed.md", "x").unwrap_err(), ApiError::NotFound("No chapter at 03-renamed.md".into()));
    assert_eq!(read_spec_file(&ws.ctx, "03-renamed.md").unwrap(), None);
}

fn assert_links_resolve(ws: &Workspace) {
    let built = SpecWorkspace::build(&list_spec_files(&ws.ctx).unwrap(), None);
    for section in built.sections() {
        for link in &section.links {
            assert!(!matches!(built.resolve_link(&section.chapter_key, link), ResolvedLink::Broken), "{link:?} in {}", section.reference);
        }
    }
}

#[test]
fn renaming_a_chapter_rewrites_the_links_that_named_it_in_every_chapter() {
    let ws = Workspace::holding(&[
        ("spec/01-intro.md", "# Intro\n\nSee [[02-other#detail]], [[other]] and itself: [[01-intro#intro|here]].\n"),
        ("spec/02-other.md", "---\nparent: \"[[intro#intro]]\"\n---\n\n# Other\n\n## Detail\n\nBack to [[intro]]. Not a link: `[[02-other]]`.\n"),
    ]);
    let renamed = rename_chapter(&ws.ctx, "02-other.md", "part/05-rest.md").unwrap();
    assert_eq!((renamed.skipped.len(), paths(&renamed.rewritten)), (0, vec!["01-intro.md"]));
    assert_eq!(ws.read("spec/01-intro.md"), "# Intro\n\nSee [[part/05-rest#detail]], [[rest]] and itself: [[01-intro#intro|here]].\n");
    assert_eq!(&*renamed.file.content, ws.read("spec/part/05-rest.md"));
    assert!(renamed.file.content.contains("Not a link: `[[02-other]]`"));

    let second = rename_chapter(&ws.ctx, "01-intro.md", "01-start.md").unwrap();
    assert!(second.file.content.contains("itself: [[01-start#intro|here]]"));
    let rest = ws.read("spec/part/05-rest.md");
    assert!(rest.contains("parent: \"[[start#intro]]\"") && rest.contains("Back to [[start]]."), "{rest}");
    assert_links_resolve(&ws);
}

#[test]
fn a_rename_that_only_changes_the_number_still_rewrites_the_names_that_carry_it() {
    let ws = Workspace::holding(&[("spec/01-a.md", "# A\n\n[[02-b]] [[b]]\n"), ("spec/02-b.md", "# B\n\n[[01-a#a]]\n")]);
    let renamed = rename_chapter(&ws.ctx, "02-b.md", "03-b.md").unwrap();
    assert_eq!(ws.read("spec/01-a.md"), "# A\n\n[[03-b]] [[b]]\n");
    assert_eq!((renamed.file.path.as_str(), renamed.skipped.len()), ("03-b.md", 0));
    assert_links_resolve(&ws);
}

#[test]
fn a_rename_names_the_chapters_it_could_not_rewrite() {
    let files = [("spec/01-a.md", "# A\n\n[[03-c]]\n"), ("spec/02-b.md", "# B\n\n[[03-c]]\n"), ("spec/03-c.md", "# C\n")];
    let ws = Workspace::without_repository(&files);
    let meddle = |step: SaveStep| {
        if step == SaveStep::Check {
            ws.write("spec/02-b.md", "# B, changed\n\n[[03-c]]\n")
        }
    };
    let result = rename_chapter_observed(&ws.ctx, "03-c.md", "04-d.md", &meddle).unwrap();
    assert_eq!((paths(&result.rewritten), result.skipped), (vec!["01-a.md"], vec!["02-b.md".to_owned()]));
    assert_eq!((ws.read("spec/01-a.md").as_str(), ws.read("spec/02-b.md").as_str()), ("# A\n\n[[04-d]]\n", "# B, changed\n\n[[03-c]]\n"));
}

#[test]
fn nothing_outside_the_specification_folder_is_read_or_written_through_a_link() {
    let ws = Workspace::new();
    let outside = ws.root.join("outside");
    write(&outside.join("secret.md"), "secret\n");
    symlink(&outside, ws.root.join("spec/escape")).unwrap();
    symlink(outside.join("secret.md"), ws.root.join("spec/05-linked.md")).unwrap();
    symlink(outside.join("absent.md"), ws.root.join("spec/06-dangling.md")).unwrap();
    symlink(".", ws.root.join("spec/itself")).unwrap();

    let refused = ApiError::Invalid("path resolves outside the specification folder".into());
    let secret = hash_text("secret\n");
    for path in ["escape/secret.md", "05-linked.md", "ESCAPE/secret.md", "itself/escape/secret.md"] {
        if path.starts_with("ESCAPE") && !ws.root.join("SPEC").exists() {
            continue;
        }
        for hash in [Some(secret.as_str()), Some("guess"), None] {
            assert_eq!(write_spec_file(&ws.ctx, path, "overwritten", hash).unwrap_err(), refused, "{path}");
        }
        assert_eq!(delete_spec_file(&ws.ctx, path, "guess").unwrap_err(), refused, "{path}");
        assert_eq!(rename_chapter(&ws.ctx, path, "07-taken.md").unwrap_err(), refused, "{path}");
        assert_eq!(rename_chapter(&ws.ctx, "02-other.md", path).unwrap_err(), refused, "{path}");
    }
    assert_eq!(write_spec_file(&ws.ctx, "escape/new.md", "x", None).unwrap_err(), refused);
    assert_eq!(write_spec_file(&ws.ctx, "escape/deeper/new.md", "x", None).unwrap_err(), refused);
    assert_eq!(names_in(&outside), ["secret.md"]);
    assert_eq!(fs::read_to_string(outside.join("secret.md")).unwrap(), "secret\n");
    assert_eq!(paths(&list_spec_files(&ws.ctx).unwrap()), ["01-intro.md", "02-other.md"]);
}

#[test]
fn a_link_to_a_file_that_does_not_exist_cannot_place_a_chapter_outside() {
    let ws = Workspace::new();
    let outside = ws.root.join("outside.md");
    symlink(&outside, ws.root.join("spec/06-dangling.md")).unwrap();
    let result = write_spec_file(&ws.ctx, "06-dangling.md", "x", None);
    assert!(!outside.exists(), "{result:?}");
}

#[test]
fn a_specification_folder_that_is_itself_a_link_works_and_still_holds_its_chapters_in() {
    let ws = Workspace::without_repository(&[("real/01-a.md", "# A\n"), ("other/x.md", "# X\n")]);
    symlink(ws.root.join("real"), ws.root.join("spec")).unwrap();
    symlink(ws.root.join("other"), ws.root.join("real/other")).unwrap();
    assert_eq!(resolve_inside_spec(&ws.ctx, "part/new.md").unwrap(), ws.root.join("real/part/new.md"));
    write_spec_file(&ws.ctx, "01-a.md", "# B\n", Some(&hash_text("# A\n"))).unwrap();
    assert_eq!(ws.read("real/01-a.md"), "# B\n");
    assert!(matches!(write_spec_file(&ws.ctx, "other/x.md", "y", None), Err(ApiError::Invalid(_))));
}

#[test]
fn a_chapter_that_is_a_link_is_written_through_and_only_the_link_is_deleted() {
    let ws = Workspace::holding(&[("spec/shared/text.md", "# Shared\n")]);
    let link = ws.root.join("spec/01-link.md");
    symlink("shared/text.md", &link).unwrap();
    write_spec_file(&ws.ctx, "01-link.md", "# Written\n", Some(&hash_text("# Shared\n"))).unwrap();
    assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
    assert_eq!(ws.read("spec/shared/text.md"), "# Written\n");

    delete_spec_file(&ws.ctx, "01-link.md", &hash_text("# Written\n")).unwrap();
    assert!(fs::symlink_metadata(&link).is_err());
    assert_eq!(ws.read("spec/shared/text.md"), "# Written\n");
    assert_eq!(read_queue(&ws.ctx), []);
}

#[test]
fn a_write_keeps_the_permissions_and_leaves_nothing_else_behind() {
    let ws = Workspace::new();
    let file = ws.root.join("spec/01-intro.md");
    for mode in [0o640, 0o600, 0o755] {
        fs::set_permissions(&file, fs::Permissions::from_mode(mode)).unwrap();
        let hash = read_spec_file(&ws.ctx, CHAPTER).unwrap().unwrap().hash;
        write_spec_file(&ws.ctx, CHAPTER, &format!("changed {mode}\n"), Some(&hash)).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o777, mode);
    }
    assert_eq!(names_in(&ws.root.join("spec")), ["01-intro.md", "02-other.md"]);
}

#[test]
fn a_write_never_hands_on_the_right_to_run_as_the_owner() {
    for mode in [0o4755, 0o2755, 0o1644] {
        let ws = Workspace::new();
        let file = ws.root.join("spec/01-intro.md");
        permit(&file, mode);
        write_spec_file(&ws.ctx, CHAPTER, "changed\n", Some(&hash_text(INTRO))).unwrap();
        assert_eq!(fs::metadata(&file).unwrap().mode() & 0o7777, mode & 0o777, "{mode:o}");
    }
}

fn on_disk_or_queued(ws: &Workspace, folders: &[&str]) -> Vec<String> {
    let texts = |folder: &&str| names_in(&ws.root.join(folder)).into_iter().map(|name| ws.root.join(folder).join(name)).collect::<Vec<_>>();
    let files = folders.iter().filter(|folder| ws.root.join(folder).is_dir()).flat_map(texts);
    files.filter_map(|file| fs::read_to_string(file).ok()).chain(read_queue(&ws.ctx).into_iter().filter_map(|entry| entry.proposed)).collect()
}

#[test]
fn a_deletion_takes_the_chapter_that_was_checked_wherever_the_folder_turns_meanwhile() {
    for step in STEPS {
        for linked in [true, false] {
            let ws = Workspace::without_repository(&[("one/a.md", "# One\n"), ("two/a.md", "# Two\n")]);
            let at = |name: &str| ws.root.join(name);
            if linked {
                symlink("one", at("spec")).unwrap()
            } else {
                fs::rename(at("one"), at("spec")).unwrap()
            }
            let turn = |now: SaveStep| {
                if now != step {
                    return;
                }
                if linked {
                    symlink("two", at("next")).unwrap();
                    fs::rename(at("next"), at("spec")).unwrap();
                } else {
                    fs::rename(at("spec"), at("one")).unwrap();
                    fs::rename(at("two"), at("spec")).unwrap();
                }
            };
            let done = delete_spec_file_observed(&ws.ctx, "a.md", &hash_text("# One\n"), &turn);
            let left = on_disk_or_queued(&ws, &["one", "two", "spec"]);
            assert!(left.contains(&"# Two\n".to_owned()), "{step:?}, linked {linked}: {left:?}");
            assert_eq!(left.contains(&"# One\n".to_owned()), done.is_err(), "{step:?}, linked {linked}: {done:?} {left:?}");
        }
    }
}

#[test]
fn a_deletion_of_a_link_never_takes_a_text_that_was_put_in_its_place() {
    for step in STEPS {
        let ws = Workspace::without_repository(&[("spec/shared/text.md", "# Shared\n")]);
        let link = ws.root.join("spec/01-link.md");
        symlink("shared/text.md", &link).unwrap();
        let meddle = |now: SaveStep| {
            if now == step {
                act(Outside::Replace, &link, "# Own\n");
            }
        };
        let happened = std::cell::Cell::new(false);
        let done = delete_spec_file_observed(&ws.ctx, "01-link.md", &hash_text("# Shared\n"), &|now| {
            happened.set(happened.get() || now == step);
            meddle(now);
        });
        let left = on_disk_or_queued(&ws, &["spec", "spec/shared"]);
        assert_eq!(left.contains(&"# Own\n".to_owned()), happened.get(), "{step:?}: {done:?} {left:?}");
        assert!(left.contains(&"# Shared\n".to_owned()), "{step:?}");
    }
}

#[test]
fn a_deletion_leaves_alone_what_is_not_a_chapter_any_more() {
    let ws = Workspace::new();
    let target = ws.root.join("spec/01-intro.md");
    let meddle = |now: SaveStep| {
        if now == SaveStep::Replace {
            fs::remove_file(&target).unwrap();
            write(&target.join("inside.md"), "# Inside\n");
        }
    };
    delete_spec_file_observed(&ws.ctx, CHAPTER, &hash_text(INTRO), &meddle).unwrap_err();
    assert_eq!(ws.read("spec/01-intro.md/inside.md"), "# Inside\n");
    assert_eq!(names_in(&ws.root.join("spec")), ["01-intro.md", "02-other.md"]);
}

#[test]
fn a_rename_never_replaces_a_chapter_that_was_created_meanwhile() {
    let ws = Workspace::new();
    let meddle = |now: SaveStep| {
        if now == SaveStep::Replace {
            ws.write("spec/part/03-new.md", "# Created meanwhile\n");
        }
    };
    let refusal = rename_chapter_observed(&ws.ctx, CHAPTER, "part/03-new.md", &meddle).unwrap_err();
    assert_eq!(refusal, ApiError::Refused("A chapter already exists at part/03-new.md".into()));
    assert_eq!((ws.read("spec/01-intro.md").as_str(), ws.read("spec/part/03-new.md").as_str()), (INTRO, "# Created meanwhile\n"));
}

#[test]
fn a_rename_that_was_made_is_never_reported_as_failed_when_a_link_cannot_be_rewritten() {
    let ws = Workspace::without_repository(&[("spec/01-a.md", "# A\n\n[[03-c]]\n"), ("spec/part/02-b.md", "# B\n\n[[03-c]]\n"), ("spec/03-c.md", "# C\n")]);
    permit(&ws.root.join("spec/part"), 0o555);
    let result = rename_chapter(&ws.ctx, "03-c.md", "04-d.md");
    permit(&ws.root.join("spec/part"), 0o755);
    let result = result.unwrap();
    assert_eq!((result.file.path.as_str(), paths(&result.rewritten), result.skipped), ("04-d.md", vec!["01-a.md"], vec!["part/02-b.md".to_owned()]));
}

#[test]
fn a_reader_never_sees_half_a_chapter() {
    let ws = Workspace::holding(&[("spec/01-a.md", &"a".repeat(400_000))]);
    let (done, reads, file) = (AtomicBool::new(false), AtomicU32::new(0), ws.root.join("spec/01-a.md"));
    std::thread::scope(|scope| {
        scope.spawn(|| {
            while !done.load(Ordering::Relaxed) {
                let text = fs::read(&file).unwrap();
                assert!(text.len() == 400_000 && text.iter().all(|byte| *byte == text[0]), "{} bytes", text.len());
                reads.fetch_add(1, Ordering::Relaxed);
            }
        });
        let mut hash = hash_text(&"a".repeat(400_000));
        for letter in ["b", "c"].into_iter().cycle() {
            hash = write_spec_file(&ws.ctx, "01-a.md", &letter.repeat(400_000), Some(&hash)).unwrap().hash;
            if reads.load(Ordering::Relaxed) >= 40 {
                break;
            }
        }
        done.store(true, Ordering::Relaxed);
    });
}

#[test]
fn of_many_writes_based_on_the_same_text_one_wins_and_the_rest_are_told() {
    let ws = Workspace::new();
    let (hash, won) = (hash_text(INTRO), AtomicU32::new(0));
    std::thread::scope(|scope| {
        for writer in 0..8 {
            let (ctx, hash, won) = (&ws.ctx, &hash, &won);
            scope.spawn(move || {
                let text = format!("# Writer {writer}\n");
                match spec_change(ctx, || write_spec_file(ctx, CHAPTER, &text, Some(hash))) {
                    Ok(written) => {
                        assert_eq!(*written.content, *text);
                        won.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(ApiError::Conflict { file: Some(file) }) => assert!(file.content.starts_with("# Writer ")),
                    Err(error) => panic!("{error}"),
                }
            });
        }
    });
    assert_eq!(won.load(Ordering::Relaxed), 1);
    assert_eq!(read_queue(&ws.ctx), []);
}

#[test]
fn hidden_files_folders_and_other_kinds_are_not_chapters() {
    let ws = Workspace::without_repository(&[
        ("spec/10-b.md", "b"),
        ("spec/9-a.MD", "a"),
        ("spec/part/01-c.md", "c"),
        ("spec/part/.draft.md", ""),
        ("spec/.git/x.md", ""),
        ("spec/notes.txt", ""),
        ("spec/folder.md/01-in.md", "in"),
        ("spec/é.md", "é"),
    ]);
    assert_eq!(paths(&list_spec_files(&ws.ctx).unwrap()), ["10-b.md", "9-a.MD", "folder.md/01-in.md", "part/01-c.md", "é.md"]);
    let empty = Workspace::without_repository(&[]);
    assert_eq!(list_spec_files(&empty.ctx).unwrap(), []);
    assert_eq!(read_spec_file(&empty.ctx, "01-a.md").unwrap(), None);
    write_spec_file(&empty.ctx, "01-a.md", "# A\n", None).unwrap();
    assert_eq!(empty.read("spec/01-a.md"), "# A\n");
}

#[test]
fn bytes_that_are_not_text_are_read_as_the_old_program_read_them() {
    let ws = Workspace::without_repository(&[]);
    fs::create_dir_all(ws.root.join("spec")).unwrap();
    fs::write(ws.root.join("spec/01-a.md"), b"# A\n\xff\xfe\xe2\x82\n").unwrap();
    let file = read_spec_file(&ws.ctx, "01-a.md").unwrap().unwrap();
    assert_eq!(&*file.content, "# A\n\u{fffd}\u{fffd}\u{fffd}\n");
    assert_eq!(file.hash, hash_text(&file.content));
}

fn listed(ws: &Workspace) -> Vec<(String, String)> {
    let spec = ws.root.join("spec");
    names_in(&spec).into_iter().filter(|name| name.ends_with(".md")).map(|name| (name.clone(), fs::read_to_string(spec.join(name)).unwrap())).collect()
}

fn four_chapters() -> Workspace {
    let ws = Workspace::without_repository(&[]);
    for index in 0..4 {
        let text = format!("# Chapter {index}\n\n## One <!-- section:id=\"c{index}-one\" -->\n\nBody.\n");
        ws.write(&format!("spec/0{index}-chapter.md"), &text);
    }
    ws
}

fn change_something(ws: &Workspace, dice: &mut Dice, counter: usize) {
    let spec = ws.root.join("spec");
    let names = listed(ws);
    let (kind, note) = (dice.below(4), dice.word("ab#[]\n ", 20));
    let fresh = spec.join(format!("{}-new.md", 100 + counter));
    if names.is_empty() || kind == 0 {
        return fs::write(fresh, format!("# Added {counter}\n\n## Body <!-- section:id=\"add-{counter}\" -->\n\n{note}\n")).unwrap();
    }
    let (name, text) = dice.pick(&names);
    match kind {
        1 => fs::write(spec.join(name), format!("{text}\n{note}\n")).unwrap(),
        2 => fs::remove_file(spec.join(name)).unwrap(),
        _ => fs::rename(spec.join(name), fresh).unwrap(),
    }
}

fn digest(workspace: &SpecWorkspace) -> String {
    let chapters = workspace.chapters.iter().map(|chapter| format!("{:?}", (&chapter.key, &chapter.hash, &chapter.title, &chapter.sections)));
    chapters.collect::<Vec<_>>().join("\n")
}

#[test]
fn the_files_and_the_workspace_kept_between_requests_match_a_fresh_read_after_any_changes() {
    let ws = four_chapters();
    let mut dice = Dice::new(11);
    for counter in 0..150 {
        change_something(&ws, &mut dice, counter);
        let files = list_spec_files(&ws.ctx).unwrap();
        let held: Vec<_> = files.iter().map(|file| (file.path.clone(), file.content.to_string())).collect();
        assert_eq!(held, listed(&ws), "after {counter} changes");
        assert!(files.iter().all(|file| file.hash == hash_text(&file.content)));
        assert_eq!(digest(&workspace_of(&ws.ctx, &files)), digest(&SpecWorkspace::build(&files, None)), "after {counter} changes");
    }
}

fn set_modified(path: &Path, time: SystemTime) {
    File::options().write(true).open(path).unwrap().set_times(FileTimes::new().set_modified(time).set_accessed(time)).unwrap();
}

fn text_of(ws: &Workspace, path: &str) -> String {
    read_spec_file(&ws.ctx, path).unwrap().unwrap().content.to_string()
}

#[test]
fn a_chapter_rewritten_with_the_same_size_and_time_is_still_seen() {
    let ws = Workspace::without_repository(&[("spec/01-a.md", "# A\n\nAAAA\n")]);
    let path = ws.root.join("spec/01-a.md");
    let now = SystemTime::now();
    set_modified(&path, now);
    assert_eq!(text_of(&ws, "01-a.md"), "# A\n\nAAAA\n");
    fs::write(&path, "# A\n\nBBBB\n").unwrap();
    set_modified(&path, now);
    assert_eq!(text_of(&ws, "01-a.md"), "# A\n\nBBBB\n");
}

#[test]
fn a_chapter_replaced_by_one_of_the_same_size_and_an_old_time_is_seen_and_not_overwritten() {
    let ws = Workspace::without_repository(&[("spec/01-a.md", "# A\n\nAAAA\n")]);
    let (path, replacement) = (ws.root.join("spec/01-a.md"), ws.root.join("spec/.replacement"));
    let old = SystemTime::now() - Duration::from_secs(60);
    set_modified(&path, old);
    let first = read_spec_file(&ws.ctx, "01-a.md").unwrap().unwrap();
    fs::write(&replacement, "# A\n\nBBBB\n").unwrap();
    set_modified(&replacement, old);
    fs::rename(&replacement, &path).unwrap();
    assert_eq!(text_of(&ws, "01-a.md"), "# A\n\nBBBB\n");
    is_conflict(write_spec_file(&ws.ctx, "01-a.md", "# A\n\nCCCC\n", Some(&first.hash)), Some("# A\n\nBBBB\n"));
    assert_eq!(ws.read("spec/01-a.md"), "# A\n\nBBBB\n");
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Outside {
    Write,
    Replace,
    Remove,
}

fn act(action: Outside, target: &Path, text: &str) {
    match action {
        Outside::Write => fs::write(target, text).unwrap(),
        Outside::Replace => {
            let own = target.with_file_name(".outside-probe.tmp");
            fs::write(&own, text).unwrap();
            fs::rename(own, target).unwrap();
        }
        Outside::Remove => {
            let _ = fs::remove_file(target);
        }
    }
}

struct Meddler<'a> {
    target: PathBuf,
    plan: &'a [(SaveStep, Outside, &'a str)],
}

impl Meddler<'_> {
    fn at(&self, step: SaveStep) {
        for (_, action, text) in self.plan.iter().filter(|(when, ..)| *when == step) {
            act(*action, &self.target, text);
        }
    }
}

const DISKS: [Disk; 3] = [Disk::Exchanges, Disk::Links, Disk::Renames];

fn save_amid(ws: &Workspace, plan: &[(SaveStep, Outside, &str)]) -> Result<SpecFile, ApiError> {
    save_on(Disk::Exchanges, ws, plan)
}

fn save_on(disk: Disk, ws: &Workspace, plan: &[(SaveStep, Outside, &str)]) -> Result<SpecFile, ApiError> {
    let meddler = Meddler { target: ws.root.join("spec/01-intro.md"), plan };
    write_spec_file_on(&ws.ctx, disk, CHAPTER, &mine(), Some(&hash_text(INTRO)), &|step| meddler.at(step))
}

fn changes(queue: &[IncomingEntry]) -> Vec<(Option<&str>, Option<&str>)> {
    assert!(queue.iter().all(|entry| entry.who == WHILE_SAVING && entry.base != entry.proposed));
    queue.iter().map(|entry| (entry.base.as_deref(), entry.proposed.as_deref())).collect()
}

#[test]
fn a_change_made_by_a_program_at_any_step_of_a_save_is_on_disk_or_in_the_queue() {
    let outside = format!("{INTRO}A program got here.\n");
    for (disk, step) in DISKS.into_iter().flat_map(|disk| STEPS.map(|step| (disk, step))) {
        for action in [Outside::Write, Outside::Replace, Outside::Remove] {
            let ws = Workspace::new();
            let result = save_on(disk, &ws, &[(step, action, &outside)]);
            let (queue, text) = (read_queue(&ws.ctx), fs::read_to_string(ws.root.join("spec/01-intro.md")).ok());
            let proposed = (action != Outside::Remove).then_some(outside.as_str());
            let case = format!("{action:?} before {step:?} where the disk {disk:?}");
            match (step, action) {
                (SaveStep::Check, _) => {
                    is_conflict(result, proposed);
                    assert_eq!((text.as_deref(), changes(&queue)), (proposed, vec![]), "{case}");
                }
                (SaveStep::ReadReplacement, _) => {
                    assert_eq!((&*result.unwrap().content, text), (mine().as_str(), Some(mine())), "{case}");
                    assert_eq!(changes(&queue), [], "{case}");
                }
                (SaveStep::ReadHeld, _) => {
                    assert_eq!((text.as_deref(), changes(&queue)), (proposed, vec![]), "{case}");
                }
                _ => {
                    assert_eq!((&*result.unwrap().content, text), (mine().as_str(), Some(mine())), "{case}");
                    assert_eq!(changes(&queue), [(Some(INTRO), proposed)], "{case}");
                }
            }
            assert!(names_in(&ws.root.join("spec")).iter().all(|name| !name.starts_with('.')), "{case}");
        }
    }
}

#[test]
fn a_change_made_while_a_disk_without_exchanges_holds_the_old_text_is_queued() {
    let outside = format!("{INTRO}A program got here.\n");
    let (copied, swap) = (SaveStep::Copied, SaveStep::Swap);
    let gaps = [(Disk::Renames, copied, Outside::Write), (Disk::Renames, copied, Outside::Replace), (Disk::Renames, copied, Outside::Remove)];
    for (disk, step, action) in gaps.into_iter().chain([(Disk::Renames, swap, Outside::Write), (Disk::Links, swap, Outside::Write)]) {
        let ws = Workspace::new();
        let done = std::cell::Cell::new(false);
        let target = ws.root.join("spec/01-intro.md");
        let meddle = |now| {
            if now == step && !done.replace(true) {
                act(action, &target, &outside);
            }
        };
        write_spec_file_on(&ws.ctx, disk, CHAPTER, &mine(), Some(&hash_text(INTRO)), &meddle).unwrap();
        let proposed = (action != Outside::Remove).then_some(outside.as_str());
        let case = format!("{action:?} before {step:?} where the disk {disk:?}");
        assert_eq!((ws.read("spec/01-intro.md"), changes(&read_queue(&ws.ctx))), (mine(), vec![(Some(INTRO), proposed)]), "{case}");
        assert!(done.get() && names_in(&ws.root.join("spec")).iter().all(|name| !name.starts_with('.')), "{case}");
    }
}

#[test]
fn a_new_chapter_and_a_rename_never_land_on_a_file_that_came_meanwhile() {
    for disk in DISKS {
        let ws = Workspace::new();
        let target = ws.root.join("spec/03-new.md");
        let meddle = |step| {
            if step == SaveStep::Replace {
                fs::write(&target, "# Theirs\n").unwrap();
            }
        };
        write_spec_file_on(&ws.ctx, disk, "03-new.md", "# Mine\n", None, &meddle).unwrap();
        assert_eq!((ws.read("spec/03-new.md").as_str(), changes(&read_queue(&ws.ctx))), ("# Mine\n", vec![(None, Some("# Theirs\n"))]), "{disk:?}");
    }
}

#[test]
fn a_rename_that_is_refused_makes_no_folder() {
    let ws = Workspace::new();
    assert!(rename_chapter(&ws.ctx, "09-nothing.md", "new/a.md").is_err());
    assert!(rename_chapter(&ws.ctx, CHAPTER, CHAPTER).is_err());
    assert!(!ws.root.join("spec/new").exists());
}

#[test]
fn a_replacement_removed_before_it_was_read_is_queued_as_a_removal() {
    let ws = Workspace::new();
    save_amid(&ws, &[(SaveStep::Look, Outside::Replace, "# Replaced\n"), (SaveStep::ReadReplacement, Outside::Remove, "")]).unwrap();
    assert_eq!(ws.read("spec/01-intro.md"), mine());
    assert_eq!(changes(&read_queue(&ws.ctx)), [(Some(INTRO), None)]);
}

#[test]
fn both_observed_versions_are_queued_when_the_replacement_changes_again() {
    let ws = Workspace::new();
    save_amid(&ws, &[(SaveStep::Look, Outside::Replace, "# First\n"), (SaveStep::Replace, Outside::Write, "# Second\n")]).unwrap();
    assert_eq!(ws.read("spec/01-intro.md"), mine());
    let queue = read_queue(&ws.ctx);
    let mut versions = changes(&queue);
    versions.sort();
    assert_eq!(versions, [(Some(INTRO), Some("# First\n")), (Some(INTRO), Some("# Second\n"))]);
}

#[test]
fn a_program_that_rewrites_the_same_text_during_a_save_leaves_nothing_to_review() {
    for step in [SaveStep::Prepare, SaveStep::Look, SaveStep::Replace] {
        for action in [Outside::Write, Outside::Replace] {
            let ws = Workspace::new();
            save_amid(&ws, &[(step, action, INTRO)]).unwrap();
            assert_eq!((ws.read("spec/01-intro.md"), read_queue(&ws.ctx)), (mine(), vec![]));
        }
    }
}

#[test]
fn a_chapter_a_program_creates_while_it_is_being_created_is_queued() {
    for step in [SaveStep::Prepare, SaveStep::Hold, SaveStep::Look] {
        let ws = Workspace::new();
        let target = ws.root.join("spec/03-new.md");
        let meddle = |now: SaveStep| {
            if now == step {
                fs::write(&target, "# New\n\nFrom a program.\n").unwrap()
            }
        };
        let written = write_spec_file_observed(&ws.ctx, "03-new.md", "# New\n\nThe author.\n", None, &meddle).unwrap();
        assert_eq!((&*written.content, ws.read("spec/03-new.md")), ("# New\n\nThe author.\n", "# New\n\nThe author.\n".to_owned()));
        assert_eq!(changes(&read_queue(&ws.ctx)), [(None, Some("# New\n\nFrom a program.\n"))], "{step:?}");
    }
}

#[test]
fn a_change_made_while_a_chapter_is_deleted_is_queued_and_a_removal_is_not() {
    let outside = format!("{INTRO}Written before the removal.\n");
    for action in [Outside::Write, Outside::Replace, Outside::Remove] {
        let ws = Workspace::new();
        let plan = [(SaveStep::Replace, action, outside.as_str())];
        let meddler = Meddler { target: ws.root.join("spec/01-intro.md"), plan: &plan };
        delete_spec_file_observed(&ws.ctx, CHAPTER, &hash_text(INTRO), &|step| meddler.at(step)).unwrap();
        assert_eq!(names_in(&ws.root.join("spec")), ["02-other.md"]);
        let expected = if action == Outside::Remove { vec![] } else { vec![(Some(INTRO), Some(outside.as_str()))] };
        assert_eq!(changes(&read_queue(&ws.ctx)), expected, "{action:?}");
    }
}

fn assert_rescued(ws: &Workspace, outside: &str, reason: &str) {
    assert_eq!((ws.read("spec/01-intro.md"), read_queue(&ws.ctx)), (mine(), vec![]));
    let events = ws.take_events();
    let [ServerEvent::IncomingLost { path, reason: given, rescued_path: Some(rescued) }] = events.as_slice() else { panic!("{events:?}") };
    assert!(path == CHAPTER && given.contains(reason), "{given}");
    assert_eq!(Path::new(rescued).parent(), Some(ws.ctx.state_dir.as_path()));
    assert_eq!(fs::read_to_string(rescued).unwrap(), outside);
}

#[test]
fn a_save_stands_when_the_queue_cannot_take_the_outside_text_which_is_kept_beside_it() {
    let ws = Workspace::new();
    write(&incoming_folder(&ws.ctx), "not a folder");
    save_amid(&ws, &[(SaveStep::Replace, Outside::Write, "# Outside\n")]).unwrap();
    assert_rescued(&ws, "# Outside\n", "incoming");

    let ws = Workspace::new();
    let large = "x".repeat(2 * 1024 * 1024 + 1);
    save_amid(&ws, &[(SaveStep::Look, Outside::Replace, &large)]).unwrap();
    assert_rescued(&ws, &large, "larger than the 2 MiB");
}

#[test]
fn a_text_written_into_the_copied_chapter_is_kept_beside_it_when_it_can_be_put_nowhere_else() {
    let ws = Workspace::new();
    write(&incoming_folder(&ws.ctx), "not a folder");
    permit(&ws.ctx.state_dir, 0o500);
    let saved = save_on(Disk::Renames, &ws, &[(SaveStep::Copied, Outside::Write, "# Outside\n")]);
    permit(&ws.ctx.state_dir, 0o700);
    saved.unwrap();
    let events = ws.take_events();
    let [ServerEvent::IncomingLost { rescued_path: Some(rescued), .. }] = events.as_slice() else { panic!("{events:?}") };
    assert_eq!(fs::read_to_string(rescued).unwrap(), "# Outside\n");
    assert_eq!(names_in(&ws.root.join("spec")).iter().filter(|name| name.starts_with('.')).count(), 1);
}

#[test]
fn a_removal_that_cannot_be_queued_is_reported_without_a_file() {
    let ws = Workspace::new();
    write(&incoming_folder(&ws.ctx), "not a folder");
    save_amid(&ws, &[(SaveStep::Look, Outside::Remove, "")]).unwrap();
    assert!(matches!(ws.take_events().as_slice(), [ServerEvent::IncomingLost { rescued_path: None, .. }]));
    assert_eq!(names_in(&ws.ctx.state_dir), ["incoming"]);
}

#[test]
fn review_unreadable_edit_survives_publication() {
    let ws = Workspace::new();
    let path = ws.root.join("spec/01-intro.md");
    write_spec_file_observed(&ws.ctx, CHAPTER, &mine(), Some(&hash_text(INTRO)), &|step| {
        if step == SaveStep::Look {
            fs::write(&path, "outside").unwrap();
            fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).unwrap()
        }
    })
    .unwrap();
    assert_eq!(ws.read("spec/01-intro.md"), mine());
    if !read_queue(&ws.ctx).is_empty() {
        assert_eq!(read_queue(&ws.ctx)[0].proposed.as_deref(), Some("outside"));
        return;
    }
    let events = ws.take_events();
    let [ServerEvent::IncomingLost { rescued_path: Some(file), .. }] = events.as_slice() else { panic!("{events:?}") };
    fs::set_permissions(file, fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(fs::read_to_string(file).unwrap(), "outside");
}

#[test]
fn review_parents_cannot_redirect_a_save_or_rename() {
    for rename in [false, true] {
        let ws = Workspace::new();
        let dir = ws.root.join("spec/part");
        let outside = ws.root.join("outside");
        for p in [&dir, &outside] {
            fs::create_dir(p).unwrap();
            fs::write(p.join("a.md"), INTRO).unwrap()
        }
        let swap = |step| {
            if step == if rename { SaveStep::Replace } else { SaveStep::Prepare } {
                fs::rename(&dir, ws.root.join("spec/old")).unwrap();
                symlink(&outside, &dir).unwrap()
            }
        };
        if rename {
            let _ = rename_chapter_observed(&ws.ctx, "part/a.md", "part/b.md", &swap);
        } else {
            let _ = write_spec_file_observed(&ws.ctx, "part/a.md", "mine", Some(&hash_text(INTRO)), &swap);
        }
        assert_eq!(fs::read_to_string(outside.join("a.md")).unwrap(), INTRO);
        assert_eq!(names_in(&outside), ["a.md"]);
    }
}

#[test]
fn failed_queue_and_rescue_keep_the_displaced_replacement() {
    for disk in DISKS {
        let ws = Workspace::new();
        write(&ws.ctx.state_dir, "blocked");
        save_on(disk, &ws, &[(SaveStep::Look, Outside::Replace, "# Outside\n")]).unwrap();
        let events = ws.take_events();
        let [ServerEvent::IncomingLost { rescued_path: Some(file), .. }] = events.as_slice() else { panic!("{disk:?} {events:?}") };
        assert_eq!(fs::read_to_string(file).unwrap(), "# Outside\n");
    }
}
