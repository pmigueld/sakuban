use std::collections::BTreeMap;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Mutex, OnceLock};
use std::time::Duration;

use sakuban_core::{ApiError, GitState, RunsAvailability, RunsBlocker, ServerEvent, SpecFile, hash_text};
use sakuban_engine::context::Context;
use sakuban_engine::git::RepoInfo;
use sakuban_engine::history::{chapter_history, checkpoint, section_history};
use sakuban_engine::incoming::{IncomingDraft, enqueue_incoming, incoming_folder};
use sakuban_engine::watch::{Asking, RunsCheck, SpecWatcher, watch_spec};
use sakuban_engine::workspace::{list_spec_files, rename_chapter, write_spec_file};

use crate::files::support::{Dice, INTRO, OTHER, Workspace, found_git, git, program, rerun, wait_for, write};

const SETTLED: Duration = Duration::from_millis(400);

fn place(ws: &Workspace, path: &Path, text: &str) {
    let ready = ws.home.join("ready");
    fs::write(&ready, text).unwrap();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::rename(ready, path).unwrap();
}

fn until(ws: &Workspace, what: &str, last: impl Fn(&ServerEvent) -> bool) -> Vec<ServerEvent> {
    wait_for(what, || ws.events().last().is_some_and(&last).then_some(()));
    ws.take_events()
}

fn blocker(repo: Option<&RepoInfo>) -> Option<RunsBlocker> {
    let Some(repo) = repo else { return Some(RunsBlocker::NoRepository) };
    if repo.head.is_none() { Some(RunsBlocker::NoCommits) } else { repo.operation.map(|_| RunsBlocker::Operation) }
}

fn availability(blocker: Option<RunsBlocker>) -> RunsAvailability {
    RunsAvailability { available: blocker.is_none(), reason: None, blocker }
}

fn runs() -> RunsCheck {
    Arc::new(|repo, _| Ok(availability(blocker(repo))))
}

fn watched(ws: &Workspace) -> SpecWatcher {
    watch_spec(&ws.ctx, runs()).unwrap()
}

fn still(watcher: &SpecWatcher) -> usize {
    wait_for("the watcher to come to rest", || {
        let before = watcher.scans();
        std::thread::sleep(SETTLED);
        (watcher.scans() == before).then_some(before)
    })
}

fn opened(ws: &Workspace) -> SpecWatcher {
    let watcher = watched(ws);
    watcher.open().unwrap();
    still(&watcher);
    assert_eq!(ws.take_events(), []);
    watcher
}

fn paths(files: &[SpecFile]) -> Vec<&str> {
    files.iter().map(|file| file.path.as_str()).collect()
}

fn files_event(events: &[ServerEvent]) -> (Vec<&str>, Vec<&str>) {
    match events {
        [ServerEvent::Files { changed, removed, .. }] => (paths(changed), removed.iter().map(String::as_str).collect()),
        other => panic!("expected one files event, got {other:?}"),
    }
}

fn noticed(ws: &Workspace, watcher: &SpecWatcher) -> Vec<ServerEvent> {
    wait_for("an event", || (!ws.events().is_empty()).then_some(()));
    still(watcher);
    ws.take_events()
}

fn git_event(events: &[ServerEvent]) -> Option<RunsBlocker> {
    match events {
        [ServerEvent::Git { runs: Some(runs), .. }] => {
            assert_eq!(runs.available, runs.blocker.is_none());
            runs.blocker
        }
        other => panic!("expected one git event, got {other:?}"),
    }
}

#[test]
fn nothing_is_said_about_the_repository_the_first_time_it_is_read() {
    let ws = Workspace::new();
    let watcher = watched(&ws);
    let contents = watcher.open().unwrap();
    assert_eq!(paths(&contents.files), ["01-intro.md", "02-other.md"]);
    assert_eq!(contents.state.runs, availability(None));
    let git = contents.state.git.unwrap();
    assert_eq!((git.branch.as_deref(), git.dirty_spec_files.len()), (Some("main"), 0));
    assert_eq!(watcher.flush().unwrap().files, contents.files);
    assert_eq!(ws.events(), []);
}

#[test]
fn what_git_does_outside_is_noticed_once_each_without_being_asked() {
    let ws = Workspace::uncommitted(&[("spec/01-intro.md", INTRO)]);
    let (git_dir, aside) = (ws.root.join(".git"), ws.home.join("git"));
    fs::rename(&git_dir, &aside).unwrap();
    let watcher = watched(&ws);
    assert_eq!(watcher.open().unwrap().state.runs.blocker, Some(RunsBlocker::NoRepository));
    still(&watcher);

    fs::rename(&aside, &git_dir).unwrap();
    assert_eq!(git_event(&noticed(&ws, &watcher)), Some(RunsBlocker::NoCommits));

    ws.commit("Made in a terminal");
    until(
        &ws,
        "the commit",
        |event| matches!(event, ServerEvent::Git { git: Some(git), runs: Some(runs) } if git.dirty_spec_files.is_empty() && runs.available),
    );

    write(&git_dir.join("MERGE_HEAD"), &ws.git(&["rev-parse", "HEAD"]));
    assert_eq!(git_event(&noticed(&ws, &watcher)), Some(RunsBlocker::Operation));
    fs::remove_file(git_dir.join("MERGE_HEAD")).unwrap();
    assert_eq!(git_event(&noticed(&ws, &watcher)), None);

    ws.git(&["switch", "-q", "-c", "feature/deep"]);
    ws.git(&["commit", "-q", "--allow-empty", "-m", "On a branch in a folder"]);
    let head = ws.git(&["rev-parse", "HEAD"]);
    let there = |git: &GitState| git.branch.as_deref() == Some("feature/deep") && git.head.as_ref() == Some(&head);
    until(&ws, "the branch", |event| matches!(event, ServerEvent::Git { git: Some(git), .. } if there(git)));
    ws.git(&["pack-refs", "--all"]);
    still(&watcher);
    assert_eq!(ws.take_events(), []);

    fs::rename(&git_dir, &aside).unwrap();
    assert_eq!(git_event(&noticed(&ws, &watcher)), Some(RunsBlocker::NoRepository));
}

#[test]
fn a_commit_in_a_worktree_of_another_repository_is_noticed() {
    let ws = Workspace::new();
    let tree = ws.home.join("tree");
    ws.git(&["worktree", "add", "-q", "-b", "side", tree.to_str().unwrap()]);
    let events = Arc::<Mutex<Vec<ServerEvent>>>::default();
    let sink = events.clone();
    let ctx = Context::open(&tree, Some(&ws.home), Arc::new(move |event| sink.lock().unwrap().push(event))).unwrap();
    let watcher = watch_spec(&ctx, runs()).unwrap();
    assert_eq!(watcher.open().unwrap().state.git.unwrap().branch.as_deref(), Some("side"));
    still(&watcher);
    ws.git(&["commit", "-q", "--allow-empty", "-m", "Elsewhere"]);
    still(&watcher);
    assert_eq!(*events.lock().unwrap(), []);
    git(&tree, &["commit", "-q", "--allow-empty", "-m", "Here"]);
    wait_for("the commit", || events.lock().unwrap().iter().any(|event| matches!(event, ServerEvent::Git { .. })).then_some(()));
}

#[test]
fn a_first_checkpoint_answers_with_the_state_it_made_and_says_so_once() {
    let ws = Workspace::uncommitted(&[("spec/01-intro.md", INTRO)]);
    let watcher = opened(&ws);
    let (commit, state) = checkpoint(&ws.ctx, "First", || Ok(watcher.flush()?.state)).unwrap();
    assert_eq!((commit.subject.as_str(), state.runs.clone()), ("First", availability(None)));
    still(&watcher);
    let events = ws.take_events();
    let Some(ServerEvent::Git { git, runs }) = events.last() else { panic!("{events:?}") };
    assert_eq!((git, runs), (&state.git, &Some(state.runs)));
    assert!(events.len() <= 2, "{events:?}");
}

#[test]
fn runs_are_asked_about_actively_only_when_the_workspace_is_opened() {
    let ws = Workspace::new();
    let asked = Arc::<Mutex<Vec<Asking>>>::default();
    let seen = asked.clone();
    let check: RunsCheck = Arc::new(move |_, asking| {
        seen.lock().unwrap().push(asking);
        Ok(availability(None))
    });
    let watcher = watch_spec(&ws.ctx, check).unwrap();
    let asked = || std::mem::take(&mut *asked.lock().unwrap());
    watcher.tick().unwrap();
    still(&watcher);
    assert_eq!(asked(), []);
    place(&ws, &ws.root.join("spec/03-new.md"), "# Before the page opened\n");
    let early = noticed(&ws, &watcher);
    assert!(matches!(early.as_slice(), [ServerEvent::Files { git: Some(_), runs: None, .. }]), "{early:?}");
    assert_eq!(asked(), []);

    watcher.flush().unwrap();
    assert_eq!(asked(), [Asking::Actively]);
    watcher.flush().unwrap();
    assert_eq!(asked(), [Asking::Passively]);
    watcher.open().unwrap();
    assert_eq!(asked(), [Asking::Actively]);
    still(&watcher);
    assert_eq!(asked(), []);
    place(&ws, &ws.root.join("spec/03-new.md"), "# After\n");
    noticed(&ws, &watcher);
    assert_eq!(asked(), [Asking::Passively]);
    watcher.tick().unwrap();
    watcher.tick().unwrap();
    assert_eq!(asked(), []);
}

#[test]
fn chapters_written_by_an_editor_are_announced_once_however_it_saves() {
    let ws = Workspace::new();
    let watcher = opened(&ws);
    let spec = ws.root.join("spec");

    let shows = |text: &'static str| move |event: &ServerEvent| matches!(event, ServerEvent::Files { changed, .. } if changed.len() == 1 && &*changed[0].content == text);
    fs::write(spec.join("01-intro.md"), "# Written in place\n").unwrap();
    let events = until(&ws, "the text written in place", shows("# Written in place\n"));
    let Some(ServerEvent::Files { changed, git: Some(git), runs: Some(_), .. }) = events.last() else { panic!("{events:?}") };
    assert_eq!((changed[0].path.as_str(), git.dirty_spec_files.as_slice()), ("01-intro.md", ["01-intro.md".to_owned()].as_slice()));

    fs::write(spec.join(".01-intro.md.swp"), "# Renamed over\n").unwrap();
    fs::rename(spec.join(".01-intro.md.swp"), spec.join("01-intro.md")).unwrap();
    assert_eq!(files_event(&noticed(&ws, &watcher)), (vec!["01-intro.md"], vec![]));

    fs::rename(spec.join("01-intro.md"), spec.join("01-intro.md~")).unwrap();
    fs::write(spec.join("01-intro.md"), "# Backed up first\n").unwrap();
    fs::remove_file(spec.join("01-intro.md~")).unwrap();
    until(&ws, "the text written beside its backup", shows("# Backed up first\n"));

    fs::rename(spec.join("01-intro.md"), spec.join("03-intro.md")).unwrap();
    assert_eq!(files_event(&noticed(&ws, &watcher)), (vec!["03-intro.md"], vec!["01-intro.md"]));

    fs::remove_file(spec.join("03-intro.md")).unwrap();
    assert_eq!(files_event(&noticed(&ws, &watcher)), (vec![], vec!["03-intro.md"]));

    place(&ws, &spec.join("02-other.md"), OTHER);
    still(&watcher);
    assert_eq!(ws.take_events(), []);
}

#[test]
fn folders_of_chapters_are_followed_as_they_come_and_go() {
    let ws = Workspace::new();
    let watcher = opened(&ws);
    place(&ws, &ws.root.join("spec/part/deep/03-new.md"), "# New\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["part/deep/03-new.md"]);
    place(&ws, &ws.root.join("spec/part/deep/03-new.md"), "# Newer\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["part/deep/03-new.md"]);

    write(&ws.root.join("elsewhere/a.md"), "# A\n");
    write(&ws.root.join("elsewhere/b/c.md"), "# C\n");
    fs::rename(ws.root.join("elsewhere"), ws.root.join("spec/moved")).unwrap();
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["moved/a.md", "moved/b/c.md"]);
    place(&ws, &ws.root.join("spec/moved/b/c.md"), "# Changed after the move\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["moved/b/c.md"]);

    fs::rename(ws.root.join("spec/moved"), ws.root.join("elsewhere")).unwrap();
    assert_eq!(files_event(&noticed(&ws, &watcher)).1, ["moved/a.md", "moved/b/c.md"]);
}

#[test]
fn a_specification_folder_may_come_later_be_replaced_and_go() {
    let ws = Workspace::without_repository(&[("sakuban.config.json", "{\"specDir\":\"docs/product/spec\"}")]);
    let watcher = opened(&ws);
    fs::create_dir(ws.root.join("docs")).unwrap();
    still(&watcher);
    fs::create_dir(ws.root.join("docs/product")).unwrap();
    still(&watcher);
    place(&ws, &ws.root.join("docs/product/spec/01-a.md"), "# A\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["01-a.md"]);
    place(&ws, &ws.root.join("docs/product/spec/01-a.md"), "# B\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["01-a.md"]);

    let spec = ws.root.join("docs/product/spec");
    place(&ws, &ws.root.join("docs/product/next/02-b.md"), "# Next\n");
    fs::rename(&spec, ws.root.join("docs/product/old")).unwrap();
    fs::rename(ws.root.join("docs/product/next"), &spec).unwrap();
    wait_for("the replacement", || {
        ws.events().iter().any(|event| matches!(event, ServerEvent::Files { changed, .. } if paths(changed) == ["02-b.md"])).then_some(())
    });
    still(&watcher);
    ws.take_events();
    place(&ws, &spec.join("02-b.md"), "# In the new folder\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["02-b.md"]);
    place(&ws, &ws.root.join("docs/product/old/01-a.md"), "# In the old folder\n");
    still(&watcher);
    assert_eq!(ws.take_events(), []);

    fs::remove_dir_all(ws.root.join("docs")).unwrap();
    wait_for("the removal", || ws.events().iter().any(|event| matches!(event, ServerEvent::Files { removed, .. } if removed == &["02-b.md"])).then_some(()));
    still(&watcher);
    ws.take_events();
    place(&ws, &spec.join("03-c.md"), "# Back again\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["03-c.md"]);
}

#[test]
fn a_specification_folder_that_is_a_link_is_followed_and_so_is_a_link_that_turns_elsewhere() {
    let ws = Workspace::without_repository(&[("one/01-a.md", "# One\n"), ("two/01-a.md", "# Two\n")]);
    symlink("one", ws.root.join("spec")).unwrap();
    let watcher = opened(&ws);
    place(&ws, &ws.root.join("one/01-a.md"), "# One, changed\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["01-a.md"]);
    symlink("two", ws.root.join("next")).unwrap();
    fs::rename(ws.root.join("next"), ws.root.join("spec")).unwrap();
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["01-a.md"]);
    place(&ws, &ws.root.join("two/01-a.md"), "# Two, changed\n");
    assert_eq!(files_event(&noticed(&ws, &watcher)).0, ["01-a.md"]);
}

#[test]
fn the_app_s_own_writes_are_announced_once() {
    let ws = Workspace::new();
    let watcher = opened(&ws);
    write_spec_file(&ws.ctx, "01-intro.md", "# Mine\n", Some(&hash_text(INTRO))).unwrap();
    watcher.flush().unwrap();
    still(&watcher);
    assert_eq!(files_event(&ws.take_events()), (vec!["01-intro.md"], vec![]));

    rename_chapter(&ws.ctx, "01-intro.md", "01-start.md").unwrap();
    watcher.flush().unwrap();
    still(&watcher);
    assert_eq!(files_event(&ws.take_events()), (vec!["01-start.md"], vec!["01-intro.md"]));
}

#[test]
fn a_queued_change_is_announced_once_and_so_is_a_decision() {
    let ws = Workspace::new();
    let watcher = opened(&ws);
    let changed = INTRO.replace("Build a feature.", "Build two features.");
    let draft = IncomingDraft { path: "01-intro.md", base: Some(INTRO), proposed: Some(&changed), who: "agent-x", rescue: false };
    enqueue_incoming(&ws.ctx, draft).unwrap();
    assert_eq!(noticed(&ws, &watcher), [ServerEvent::Incoming]);
    watcher.flush().unwrap();
    assert_eq!(ws.take_events(), []);
    place(&ws, &ws.ctx.state_dir.join("incoming-decisions.json"), "{}\n");
    assert_eq!(noticed(&ws, &watcher), [ServerEvent::Incoming]);
    fs::remove_dir_all(incoming_folder(&ws.ctx)).unwrap();
    assert_eq!(noticed(&ws, &watcher), [ServerEvent::Incoming]);
    enqueue_incoming(&ws.ctx, draft).unwrap();
    assert_eq!(noticed(&ws, &watcher), [ServerEvent::Incoming]);
}

#[test]
fn the_watcher_sleeps_while_nothing_that_concerns_it_changes() {
    let ws = Workspace::new();
    let watcher = opened(&ws);
    let before = wait_for("a while without a scan, longer than any poll", || {
        let before = watcher.scans();
        std::thread::sleep(Duration::from_millis(4_500));
        (watcher.scans() == before).then_some(before)
    });

    ws.write("src/app.txt", "code\n");
    ws.write(".sakuban/runs/one/log.txt", "output\n");
    ws.write("spec/.draft.md.swp", "typing\n");
    ws.write(".git/objects/aa/tmp_obj", "x");
    write(&ws.ctx.state_dir.join("sessions/one/log.jsonl"), "{}\n");
    ws.git(&["hash-object", "-w", "src/app.txt"]);
    for path in &list_spec_files(&ws.ctx).unwrap() {
        fs::read(ws.root.join("spec").join(&path.path)).unwrap();
    }
    std::thread::sleep(SETTLED);
    assert_eq!(watcher.scans(), before, "changes that concern nobody");
    assert_eq!(ws.take_events(), []);
}

fn replay(shown: &mut BTreeMap<String, String>, events: Vec<ServerEvent>) {
    for event in events {
        let ServerEvent::Files { changed, removed, .. } = event else { continue };
        assert!(!changed.is_empty() || !removed.is_empty());
        for path in removed {
            assert!(shown.remove(&path).is_some(), "{path} was removed twice");
        }
        for file in changed {
            let before = shown.insert(file.path.clone(), file.content.to_string());
            assert_ne!(before.as_deref(), Some(&*file.content), "{} was announced without a change", file.path);
        }
    }
}

fn on_disk(ctx: &Context) -> BTreeMap<String, String> {
    list_spec_files(ctx).unwrap().into_iter().map(|file| (file.path, file.content.to_string())).collect()
}

fn disturb(spec: &Path, dice: &mut Dice, counter: usize) {
    let folder = spec.join(dice.pick(&["", "a", "a/b", "c"]));
    let _ = fs::create_dir_all(&folder);
    let file = folder.join(format!("0{}-x.md", dice.below(4)));
    match dice.below(7) {
        0 | 1 => fs::write(&file, format!("# {counter}\n")).unwrap(),
        2 => {
            let temp = folder.join(".saving");
            fs::write(&temp, format!("# {counter}, renamed over\n")).unwrap();
            fs::rename(temp, &file).unwrap();
        }
        3 => drop(fs::remove_file(&file)),
        4 => drop(fs::rename(&file, spec.join(format!("1{}-y.md", dice.below(3))))),
        5 => drop(fs::remove_dir_all(spec.join(dice.pick(&["a", "a/b", "c"])))),
        _ => drop(fs::rename(spec.join("a"), spec.join("c"))),
    }
}

#[test]
fn the_events_alone_tell_what_is_on_disk_after_any_changes_by_other_programs() {
    let ws = Workspace::without_repository(&[("spec/01-x.md", "# One\n")]);
    let watcher = opened(&ws);
    let (mut shown, mut dice) = (on_disk(&ws.ctx), Dice::new(23));
    for round in 0..25 {
        for step in 0..=dice.below(6) {
            disturb(&ws.root.join("spec"), &mut dice, round * 10 + step);
            if dice.below(3) == 0 {
                std::thread::sleep(Duration::from_millis(dice.below(120) as u64));
            }
            if dice.below(5) == 0 {
                watcher.flush().unwrap();
            }
        }
        let expected = on_disk(&ws.ctx);
        wait_for("the events to tell of every change", || {
            replay(&mut shown, ws.take_events());
            (shown == expected).then_some(())
        });
    }
    still(&watcher);
    assert_eq!(ws.take_events(), []);
}

#[test]
fn steady_writing_is_told_of_while_it_goes_on() {
    let ws = Workspace::new();
    let _watcher = opened(&ws);
    let mut count = 0;
    wait_for("an event amid the writing", || {
        count += 1;
        ws.write("spec/01-intro.md", &format!("# Line {count}\n"));
        (!ws.events().is_empty()).then_some(())
    });
}

#[test]
fn a_chapter_written_before_its_new_folder_is_watched_is_found_all_the_same() {
    let ws = Workspace::without_repository(&[]);
    let (spec, events) = (ws.root.join("spec"), Arc::<Mutex<Vec<String>>>::default());
    let sink = {
        let (spec, events) = (spec.clone(), events.clone());
        Arc::new(move |event| {
            let ServerEvent::Files { changed, .. } = event else { return };
            if events.lock().unwrap().is_empty() {
                write(&spec.join("deep/02-b.md"), "# B\n");
                std::thread::sleep(SETTLED);
            }
            events.lock().unwrap().extend(changed.into_iter().map(|file| file.path));
        })
    };
    let ctx = Context::open(&ws.root, Some(&ws.home), sink).unwrap();
    let watcher = watch_spec(&ctx, runs()).unwrap();
    watcher.open().unwrap();
    place(&ws, &spec.join("01-a.md"), "# A\n");
    wait_for("the second chapter", || events.lock().unwrap().iter().any(|path| path == "deep/02-b.md").then_some(()));
}

#[test]
fn an_answer_is_never_older_than_the_question() {
    let ws = Workspace::new();
    let watcher = opened(&ws);
    std::thread::scope(|scope| {
        for writer in 0..8 {
            let (ws, watcher) = (&ws, &watcher);
            scope.spawn(move || {
                let path = format!("1{writer}-own.md");
                for turn in 0..12 {
                    let text = format!("# {writer} wrote {turn}\n");
                    ws.write(&format!("spec/{path}"), &text);
                    let contents = if turn % 3 == 0 { watcher.open() } else { watcher.flush() }.unwrap();
                    let answered = contents.files.iter().find(|file| file.path == path).map(|file| &*file.content);
                    assert_eq!(answered, Some(text.as_str()));
                }
            });
        }
    });
    still(&watcher);
    let mut shown = BTreeMap::from([("01-intro.md", INTRO), ("02-other.md", OTHER)].map(|(path, text)| (path.to_owned(), text.to_owned())));
    replay(&mut shown, ws.take_events());
    assert_eq!(shown, on_disk(&ws.ctx));
}

#[test]
fn questions_asked_during_a_scan_wait_for_one_more_that_is_as_thorough_as_any_of_them() {
    let ws = Workspace::new();
    let (inside, release) = (Arc::new(Barrier::new(2)), Arc::new(Barrier::new(2)));
    let (hold, asked) = (Arc::new(AtomicBool::new(false)), Arc::<Mutex<Vec<Asking>>>::default());
    let check: RunsCheck = Arc::new({
        let (inside, release, hold, asked) = (inside.clone(), release.clone(), hold.clone(), asked.clone());
        move |_, asking| {
            asked.lock().unwrap().push(asking);
            if hold.swap(false, Ordering::SeqCst) {
                inside.wait();
                release.wait();
            }
            Ok(availability(None))
        }
    });
    let watcher = watch_spec(&ws.ctx, check).unwrap();
    watcher.open().unwrap();
    still(&watcher);
    asked.lock().unwrap().clear();
    hold.store(true, Ordering::SeqCst);
    std::thread::scope(|scope| {
        scope.spawn(|| watcher.flush().unwrap());
        inside.wait();
        for index in 0..6 {
            let watcher = &watcher;
            scope.spawn(move || match index {
                0..3 => watcher.tick().unwrap(),
                3 => drop(watcher.open().unwrap()),
                _ => drop(watcher.flush().unwrap()),
            });
        }
        wait_for("everyone to ask", || (watcher.waiting() >= 6).then_some(()));
        assert_eq!(asked.lock().unwrap().as_slice(), [Asking::Passively]);
        release.wait();
    });
    assert_eq!(asked.lock().unwrap().as_slice(), [Asking::Passively, Asking::Actively]);
}

#[test]
fn a_scan_that_fails_or_panics_is_told_to_whoever_asked_and_loses_no_change() {
    let ws = Workspace::new();
    let trouble = Arc::new(AtomicUsize::new(0));
    let check: RunsCheck = Arc::new({
        let trouble = trouble.clone();
        move |_, _| match trouble.load(Ordering::SeqCst) {
            0 => Ok(availability(None)),
            1 => Err(ApiError::Failed("on purpose".into())),
            _ => panic!("on purpose"),
        }
    });
    let watcher = watch_spec(&ws.ctx, check).unwrap();
    watcher.open().unwrap();
    still(&watcher);
    trouble.store(1, Ordering::SeqCst);
    place(&ws, &ws.root.join("spec/03-new.md"), "# New\n");
    assert_eq!(watcher.flush().unwrap_err(), ApiError::Failed("on purpose".into()));
    trouble.store(2, Ordering::SeqCst);
    let answer = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| watcher.flush()));
    assert!(!matches!(answer, Ok(Ok(_))), "{answer:?}");
    assert_eq!(ws.take_events(), []);
    trouble.store(0, Ordering::SeqCst);
    wait_for("the change to be told without another", || (!ws.events().is_empty()).then_some(()));
    assert_eq!(files_event(&ws.take_events()), (vec!["03-new.md"], vec![]));
}

#[test]
fn a_closed_watcher_says_nothing_more_and_may_be_closed_from_its_own_event() {
    let ws = Workspace::new();
    let watcher = opened(&ws);
    watcher.close();
    watcher.close();
    let before = watcher.scans();
    ws.write("spec/01-intro.md", "# Too late\n");
    std::thread::sleep(SETTLED);
    assert_eq!((watcher.scans(), ws.take_events().len()), (before, 0));
    drop(watcher);

    let slot = Arc::<OnceLock<SpecWatcher>>::default();
    let closed = Arc::new(AtomicBool::new(false));
    let sink = {
        let (slot, closed) = (slot.clone(), closed.clone());
        Arc::new(move |_| {
            slot.get().inspect(|watcher| watcher.close());
            closed.store(true, Ordering::SeqCst);
        })
    };
    let ctx = Context::open(&ws.root, Some(&ws.home), sink).unwrap();
    slot.set(watch_spec(&ctx, runs()).unwrap()).unwrap_or_else(|_| unreachable!());
    ws.write("spec/01-intro.md", "# Closes it\n");
    wait_for("the watcher to close itself", || closed.load(Ordering::SeqCst).then_some(()));
}

const DEAF: &str = "SAKUBAN_DEAF_GIT";

#[test]
fn a_git_that_cannot_be_run_leaves_the_chapters_readable() {
    let ws = Workspace::new();
    let shim = ws.home.join("bin/git");
    write(&shim, "not a program\n");
    let given = [found_git(), ws.root.display().to_string(), ws.home.display().to_string()].join("\n");
    rerun("files::watch::the_child_whose_git_cannot_be_run", &[("PATH", shim.parent().unwrap().to_str().unwrap()), (DEAF, &given)]);
}

#[test]
fn the_child_whose_git_cannot_be_run() {
    let Ok(given) = std::env::var(DEAF) else { return };
    let [git, root, home] = given.lines().collect::<Vec<_>>()[..] else { panic!("{given}") };
    let events = Arc::<Mutex<Vec<ServerEvent>>>::default();
    let sink = events.clone();
    let ctx = Context::open(Path::new(root), Some(Path::new(home)), Arc::new(move |event| sink.lock().unwrap().push(event))).unwrap();
    let watcher = watch_spec(&ctx, runs()).unwrap();
    let contents = watcher.open().unwrap();
    assert_eq!(
        (paths(&contents.files), contents.state.git, contents.state.runs.blocker),
        (vec!["01-intro.md", "02-other.md"], None, Some(RunsBlocker::NoRepository))
    );
    assert_eq!(chapter_history(&ctx, None).unwrap(), []);
    assert_eq!(section_history(&ctx, "01-intro#goals").unwrap().len(), 1);
    let refusal = checkpoint(&ctx, "x", || unreachable!()).unwrap_err();
    assert!(matches!(&refusal, ApiError::Failed(text) if text.starts_with("Git failed in")), "{refusal}");

    program(&Path::new(home).join("bin/git"), &format!("#!/bin/sh\nexec '{git}' \"$@\"\n"));
    wait_for("git to be asked again", || events.lock().unwrap().iter().any(|event| matches!(event, ServerEvent::Git { git: Some(_), .. })).then_some(()));
}
