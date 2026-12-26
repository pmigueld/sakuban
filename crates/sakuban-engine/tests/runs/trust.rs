use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

use sakuban_core::{ApiError, DiffScope, Run, RunEndReason, RunStatus};
use sakuban_engine::git::{repository_paths, with_repo_lock};
use sakuban_engine::runs::processes::exists;
use serde_json::{Value, json};

use super::bench::{Bench, Host, Runs, paths_of, read_json, refusal, shell, target, wait, wait_until};
use super::places;
use crate::files::support::{attempt_git, git, write};

const ELSEWHERE: &str = "20260101-000000000-aaaaaa";
const WAIT_FOR_GO: &str = "touch ../../../log/ready; while [ ! -e ../../../log/go ]; do sleep 0.01; done";

fn tree(run: &Run) -> &Path {
    Path::new(run.worktree_path.as_ref().unwrap())
}

fn branch(run: &Run) -> &str {
    run.branch.as_ref().unwrap()
}

fn tip(bench: &Bench, name: &str) -> String {
    bench.git(&["rev-parse", &format!("refs/heads/{name}")])
}

fn why<T: std::fmt::Debug>(answer: Result<T, ApiError>) -> String {
    answer.unwrap_err().to_string()
}

fn an_agent(script: &str) -> Value {
    json!({ "agents": { "mine": { "label": "Mine", "command": shell(script), "prompt": "stdin", "parser": "text" } } })
}

fn mine(runs: &Runs) -> Run {
    runs.many(&[target("mine", None)]).remove(0)
}

fn on_a_branch_of_the_author(tree: &Path) -> String {
    git(tree, &["switch", "-q", "-c", "author"]);
    write(&tree.join("draft.txt"), "committed by the author\n");
    git(tree, &["add", "draft.txt"]);
    git(tree, &["commit", "-q", "-m", "The author’s own"]);
    write(&tree.join("note.txt"), "never committed\n");
    git(tree, &["rev-parse", "HEAD"])
}

#[test]
fn a_record_that_claims_to_continue_another_run_gets_nothing_of_it() {
    for parent in [ELSEWHERE, "the other run"] {
        let (bench, places, runs) = places::plain();
        let (one, other) = (runs.done(&places::start(&runs).id), runs.done(&places::start(&runs).id));
        runs.close();
        let parent = if parent == ELSEWHERE { parent } else { &other.id };
        bench.rewrite(
            &one.id,
            json!({ "parentRunId": parent, "branch": other.branch, "worktreePath": other.worktree_path, "baseCommit": other.base_commit, "isolation": other.isolation }),
        );
        let fresh = bench.engine_in(places.clone());
        assert!(fresh.remove_worktree(&one.id).is_err() && fresh.delete_run(&one.id).is_err());
        assert_eq!(places.calls("remove"), Vec::<String>::new());
        assert!(tree(&other).join("work.txt").exists() && !tip(&bench, branch(&other)).is_empty());
        fresh.delete_run(&other.id).unwrap();
        assert_eq!(places.calls("remove"), [places::place_of(&other)]);
        assert!(!tree(&other).exists() && tree(&one).exists());
    }
}

#[test]
fn a_continuation_keeps_what_it_works_in_after_its_parent_is_deleted_and_the_program_restarted() {
    let (bench, places, runs) = places::plain();
    let parent = runs.done(&places::start(&runs).id);
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    let child = runs.done(&runs.continue_run(&parent.id).unwrap().id);
    runs.delete_run(&parent.id).unwrap();
    runs.close();
    let fresh = bench.engine_in(places.clone());
    assert_eq!(fresh.now(&child.id).worktree_path, parent.worktree_path);
    fresh.delete_run(&child.id).unwrap();
    assert_eq!(places.calls("remove"), [places::place_of(&parent)]);
    assert!(!tree(&parent).exists() && attempt_git(&bench.root, &["rev-parse", "--verify", branch(&parent)]).is_none());
}

#[test]
fn a_worktree_is_not_continued_while_it_is_being_removed_nor_removed_while_it_is_being_continued() {
    let (bench, places, runs) = places::plain();
    let run = runs.done(&places::start(&runs).id);
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    let repo = repository_paths(&bench.root).unwrap().unwrap();
    thread::scope(|scope| {
        let continuing = with_repo_lock(&repo.common_dir, || {
            let continuing = scope.spawn(|| runs.continue_run(&run.id));
            places.wait_called("presence", 1);
            for answer in [runs.remove_worktree(&run.id).map(drop), runs.delete_run(&run.id), runs.bring_out_again(&run.id).map(drop)] {
                assert!(answer.is_err(), "{answer:?}");
            }
            assert!(refusal(runs.remove_worktree(&run.id)).contains("already being continued"));
            assert!(refusal(runs.delete_run(&run.id)).contains("already being continued"));
            continuing
        });
        assert!(places.calls("remove").is_empty());
        runs.done(&continuing.join().unwrap().unwrap().id);
    });
    let last = runs.list().unwrap().remove(0);
    assert_eq!((last.parent_run_id.as_ref(), last.status), (Some(&run.id), RunStatus::Succeeded));

    bench.edit("spec/01-intro.md", "changed", "changed twice");
    places.hold("remove");
    thread::scope(|scope| {
        let removing = scope.spawn(|| runs.remove_worktree(&run.id));
        places.wait_called("remove", 1);
        let answers =
            [runs.continue_run(&last.id).map(drop), runs.resume(&last.id).map(drop), runs.delete_run(&last.id), runs.remove_worktree(&last.id).map(drop)];
        places.release("remove");
        for answer in answers {
            assert!(refusal(answer).contains("being removed"));
        }
        assert!(removing.join().unwrap().unwrap().worktree_removed);
    });
    assert!(runs.now(&last.id).worktree_removed && !tree(&run).exists());
    assert_eq!(runs.list().unwrap().len(), 2);
}

#[test]
fn a_program_lets_go_only_after_a_removal_that_is_under_way() {
    let (bench, places, runs) = places::plain();
    let run = runs.done(&places::start(&runs).id);
    places.hold("remove");
    thread::scope(|scope| {
        let removing = scope.spawn(|| runs.remove_worktree(&run.id));
        places.wait_called("remove", 1);
        let closing = scope.spawn(|| runs.close());
        thread::sleep(Duration::from_millis(100));
        let kept = !closing.is_finished() && bench.root.join(".sakuban/server.lock").exists();
        places.release("remove");
        let removed = removing.join().unwrap();
        assert!(kept && removed.is_ok());
    });
    assert!(!bench.root.join(".sakuban/server.lock").exists());
    assert_eq!(read_json(&bench.record(&run.id)).unwrap()["worktreeRemoved"], true);
}

fn replaced(bench: &Bench, run: &Run, how: &str) -> PathBuf {
    let (own, moved) = (tree(run), bench.home.join("moved"));
    let text = moved.to_str().unwrap();
    match how {
        "moved with git" => drop(bench.git(&["worktree", "move", own.to_str().unwrap(), text])),
        _ => fs::rename(own, &moved).unwrap(),
    }
    match how {
        "a link" => {
            let folder = bench.home.join("folder");
            write(&folder.join("notes.txt"), "mine\n");
            symlink(folder, own).unwrap();
        }
        "another worktree" => {
            bench.git(&["worktree", "repair", text]);
            bench.git(&["worktree", "add", "-q", "-b", "author", own.to_str().unwrap()]);
            write(&own.join("notes.txt"), "mine\n");
        }
        "another repository" => {
            git(&bench.home, &["clone", "-q", bench.root.to_str().unwrap(), own.to_str().unwrap()]);
            write(&own.join("notes.txt"), "mine\n");
        }
        _ => write(&own.join("notes.txt"), "mine\n"),
    }
    moved
}

#[test]
fn what_took_the_place_of_a_worktree_is_left_alone_and_the_author_is_told() {
    for how in ["moved with git", "moved by hand", "a link", "another worktree", "another repository"] {
        for earlier in [false, true] {
            let bench = Bench::new();
            let runs = bench.engine();
            let run = runs.whole("ok");
            if earlier {
                bench.as_an_earlier_version_left(&runs, &run.id);
            }
            runs.close();
            let runs = bench.engine();
            let moved = replaced(&bench, &run, how);
            let head = tip(&bench, branch(&run));
            for told in [why(runs.remove_worktree(&run.id)), why(runs.delete_run(&run.id))] {
                assert!(told.contains(run.worktree_path.as_ref().unwrap()) || told.contains(moved.to_str().unwrap()), "{how}: {told}");
            }
            assert_eq!(fs::read_to_string(tree(&run).join("notes.txt")).unwrap(), "mine\n", "{how}");
            assert!(moved.join("src/feature.txt").exists(), "{how}");
            assert_eq!(tip(&bench, branch(&run)), head);
            let kept = runs.now(&run.id);
            assert!(!kept.worktree_removed, "{how}");
        }
    }
}

#[test]
fn a_worktree_that_is_gone_or_only_registered_is_removed_without_touching_another() {
    let bench = Bench::new();
    let runs = bench.engine();
    let run = runs.whole("ok");
    let unplugged = bench.home.join("unplugged");
    bench.git(&["worktree", "add", "-q", "-b", "author", unplugged.to_str().unwrap()]);
    fs::rename(&unplugged, bench.home.join("drive")).unwrap();
    fs::remove_dir_all(tree(&run)).unwrap();
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
    let listed = bench.git(&["worktree", "list", "--porcelain"]);
    assert!(listed.contains("unplugged") && !listed.contains(&run.id), "{listed}");
    runs.delete_run(&run.id).unwrap();
    assert_eq!(bench.git(&["branch", "--list", "sakuban/*"]), "");
}

#[test]
fn commits_the_author_made_on_the_branch_of_a_run_are_not_deleted_with_it() {
    let bench = Bench::new();
    let runs = bench.engine();
    let run = runs.whole("ok");
    let worktree = tree(&run);
    git(worktree, &["commit", "-q", "--allow-empty", "-m", "The author’s own"]);
    let own = tip(&bench, branch(&run));
    let told = why(runs.delete_run(&run.id));
    assert!(told.contains(branch(&run)) && told.contains(&own[..8]), "{told}");
    assert!(worktree.exists() && tip(&bench, branch(&run)) == own);
    bench.git(&["branch", "kept", branch(&run)]);
    runs.delete_run(&run.id).unwrap();
    assert!(!worktree.exists() && tip(&bench, "kept") == own);
}

#[test]
fn a_check_is_undone_only_on_the_branch_of_its_run() {
    let bench = Bench::scripts(json!({ "check": shell(&format!("{WAIT_FOR_GO}; echo x > junk.txt")) }));
    let runs = bench.engine();
    let run = runs.whole("ok");
    wait_until("the check to run", || bench.log.join("ready").exists());
    let own = on_a_branch_of_the_author(tree(&run));
    bench.allow("go");
    let end = runs.settled(&run.id);
    assert_eq!((tip(&bench, "author"), tip(&bench, branch(&run))), (own, end.outcome.unwrap().head_commit.unwrap()));
    assert_eq!(fs::read_to_string(tree(&run).join("note.txt")).unwrap(), "never committed\n");
    let check = end.check.unwrap();
    assert!(!check.passed && check.error.as_ref().unwrap().contains("author"), "{:?}", check.error);
}

#[test]
fn a_check_that_left_the_branch_of_its_run_is_not_undone_over_commits_made_elsewhere() {
    for stays in [true, false] {
        let bench = Bench::scripts(json!({ "check": shell(&format!("git checkout -q --detach; {WAIT_FOR_GO}; echo x > junk.txt")) }));
        let runs = bench.engine();
        let run = runs.whole("ok");
        wait_until("the check to run", || bench.log.join("ready").exists());
        let other = bench.home.join("other");
        bench.git(&["worktree", "add", "-q", other.to_str().unwrap(), branch(&run)]);
        git(&other, &["commit", "-q", "--allow-empty", "-m", "The author’s own"]);
        let own = tip(&bench, branch(&run));
        if !stays {
            git(&other, &["checkout", "-q", "--detach"]);
        }
        bench.allow("go");
        let check = runs.settled(&run.id).check.unwrap();
        assert_eq!(tip(&bench, branch(&run)), own, "{stays}");
        let said = check.error.unwrap();
        assert!(said.contains(branch(&run)) && said.contains(if stays { "checked out in" } else { &own[..8] }), "{said}");
    }
}

#[test]
fn what_is_left_of_a_check_is_undone_after_a_crash_only_on_the_branch_of_its_run() {
    let bench = Bench::scripts(json!({ "check": shell(&format!("echo x > junk.txt; {WAIT_FOR_GO}")) }));
    let mut host = Host::start(&bench, 1, "ok");
    let id = host.runs[0].clone();
    wait_until("the check to run", || bench.log.join("ready").exists());
    host.kill();
    let worktree = bench.home.join("worktrees").join(fs::read_dir(bench.home.join("worktrees")).unwrap().next().unwrap().unwrap().file_name()).join(&id);
    let own = on_a_branch_of_the_author(&worktree);
    let runs = bench.engine();
    let end = runs.now(&id);
    assert_eq!(tip(&bench, "author"), own);
    assert_eq!(fs::read_to_string(worktree.join("note.txt")).unwrap(), "never committed\n");
    assert!(end.check.unwrap().error.unwrap().contains("author"));
}

#[test]
fn a_record_that_says_a_check_was_running_undoes_nothing_by_itself() {
    let bench = Bench::scripts(json!({ "check": shell("exit 0") }));
    let first = bench.engine();
    let runs = [first.settled(&first.one("ok").id), first.settled(&first.one("ok").id)];
    first.close();
    bench.as_an_earlier_version_left(&first, &runs[1].id);
    for run in &runs {
        let check = json!({ "command": ["x"], "startedAt": "2026-12-26T10:00:00.000Z", "finishedAt": null, "exitCode": null, "signal": null, "passed": false, "error": null, "outputTail": "" });
        bench.rewrite(&run.id, json!({ "check": check }));
        write(&tree(run).join("note.txt"), "never committed\n");
        write(&tree(run).join("src/app.txt"), "changed by hand\n");
    }
    let second = bench.engine();
    for run in &runs {
        assert!(second.now(&run.id).check.unwrap().finished_at.is_some());
        assert_eq!(fs::read_to_string(tree(run).join("note.txt")).unwrap(), "never committed\n");
        assert_eq!(fs::read_to_string(tree(run).join("src/app.txt")).unwrap(), "changed by hand\n");
    }
}

#[test]
fn nothing_is_committed_when_the_worktree_is_no_longer_on_the_branch_of_its_run() {
    for detached in [false, true] {
        let bench = Bench::with(an_agent(WAIT_FOR_GO), json!({}));
        let runs = bench.engine();
        let run = mine(&runs);
        wait_until("the agent to run", || bench.log.join("ready").exists());
        let own = on_a_branch_of_the_author(tree(&run));
        if detached {
            git(tree(&run), &["checkout", "-q", "--detach"]);
        }
        bench.allow("go");
        let end = runs.done(&run.id);
        assert_eq!((git(tree(&run), &["rev-parse", "HEAD"]), tip(&bench, "author")), (own.clone(), own));
        assert_eq!(git(tree(&run), &["status", "--porcelain"]), "?? note.txt");
        let outcome = end.outcome.unwrap();
        assert_eq!((outcome.head_commit.as_ref(), outcome.files.len()), (run.base_commit.as_ref(), 0));
        assert!(runs.says(&run.id, "could not be committed") && runs.says(&run.id, branch(&run)));
    }
}

#[test]
fn a_lock_another_git_holds_on_the_index_is_left_alone() {
    let bench = Bench::with(an_agent(&format!("echo work > work.txt; {WAIT_FOR_GO}")), json!({}));
    let runs = bench.engine();
    let run = mine(&runs);
    wait_until("the agent to run", || bench.log.join("ready").exists());
    let lock = PathBuf::from(git(tree(&run), &["rev-parse", "--absolute-git-dir"])).join("index.lock");
    fs::write(&lock, "held").unwrap();
    bench.allow("go");
    let end = runs.done(&run.id);
    assert_eq!(fs::read_to_string(&lock).unwrap(), "held");
    assert_eq!((end.outcome.unwrap().files.len(), git(tree(&run), &["status", "--porcelain"]).as_str()), (0, "?? work.txt"));
    assert!(runs.says(&run.id, "could not be committed") && runs.says(&run.id, "index.lock"));
}

#[test]
fn a_live_agent_is_followed_whatever_its_record_says() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = first.one("hold");
    bench.wait_told(&run.id, "ready");
    first.close();
    bench.rewrite(&run.id, json!({ "status": "failed", "endReason": "agent-error", "error": "made up", "finishedAt": "2026-12-26T10:00:00.000Z" }));
    let second = bench.engine();
    assert!(refusal(second.remove_worktree(&run.id)).contains("still in progress"));
    bench.allow("go");
    let end = second.done(&run.id);
    assert_eq!((end.status, end.error), (RunStatus::Succeeded, None));
}

#[test]
fn a_record_that_says_a_run_never_started_does_not_cost_its_place() {
    let (bench, places, runs) = places::plain();
    let run = runs.done(&places::start(&runs).id);
    runs.close();
    bench.rewrite(&run.id, json!({ "status": "queued", "endReason": null, "finishedAt": null, "startedAt": null }));
    let fresh = bench.engine_in(places.clone());
    assert_eq!(fresh.now(&run.id).end_reason, Some(RunEndReason::Interrupted));
    assert_eq!(places.calls("remove"), Vec::<String>::new());
    assert!(fresh.now(&run.id).isolation.is_some());
}

#[test]
fn a_result_is_a_commit_and_not_a_name_that_can_move() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = first.whole("ok");
    first.close();
    let outcome = read_json(&bench.record(&run.id)).unwrap()["outcome"].clone();
    let named = |name: &str| {
        let mut outcome = outcome.clone();
        outcome["headCommit"] = json!(name);
        json!({ "outcome": outcome })
    };
    bench.git(&["branch", "moving", outcome["headCommit"].as_str().unwrap()]);
    for name in ["moving", "HEAD", "refs/heads/moving", &outcome["headCommit"].as_str().unwrap()[..12]] {
        bench.rewrite(&run.id, named(name));
        let runs = bench.engine();
        assert!(runs.apply_code(&run.id).is_err() && runs.diff(&run.id, None, DiffScope::All, None).is_err(), "{name}");
    }

    let worktree = bench.home.join("elsewhere");
    bench.git(&["worktree", "add", "-q", "-b", "author", worktree.to_str().unwrap()]);
    write(&worktree.join("src/planted.txt"), "planted\n");
    git(&worktree, &["add", "-A"]);
    git(&worktree, &["commit", "-q", "-m", "Another commit"]);
    bench.rewrite(&run.id, named(&tip(&bench, "author")));
    let runs = bench.engine();
    let shown = runs.diff(&run.id, None, DiffScope::Code, None).unwrap();
    assert_eq!(paths_of(&shown.files), ["notes.txt", "src/feature.txt"]);
    runs.apply_code(&run.id).unwrap();
    assert_eq!(bench.status(), "A  notes.txt\nA  src/feature.txt");
}

#[test]
fn the_result_of_an_ended_run_is_never_taken_from_where_its_branch_is_now() {
    for (earlier, how) in [(true, "no commit"), (true, "no outcome"), (true, "elsewhere"), (false, "no commit"), (false, "no outcome"), (false, "no note")] {
        let bench = Bench::new();
        let first = bench.engine();
        let run = first.whole("ok");
        first.close();
        let mut outcome = read_json(&bench.record(&run.id)).unwrap()["outcome"].clone();
        write(&tree(&run).join("src/planted.txt"), "planted\n");
        git(tree(&run), &["add", "-A"]);
        match how {
            "elsewhere" => {
                let tree_of_it = git(tree(&run), &["write-tree"]);
                outcome["headCommit"] = json!(bench.git(&["commit-tree", "-p", run.base_commit.as_ref().unwrap(), "-m", "Planted", &tree_of_it]));
            }
            "no outcome" => outcome = Value::Null,
            _ => outcome["headCommit"] = Value::Null,
        }
        git(tree(&run), &["commit", "-q", "-m", "Later"]);
        bench.rewrite(&run.id, json!({ "outcome": outcome }));
        if earlier {
            bench.as_an_earlier_version_left(&first, &run.id);
        } else if how == "no note" {
            let mut marker = read_json(&first.marker_file(&run.id)).unwrap();
            marker["result"] = Value::Null;
            fs::write(first.marker_file(&run.id), marker.to_string()).unwrap();
        }
        let runs = bench.engine();
        let shown = runs.diff(&run.id, None, DiffScope::Code, None);
        if earlier || how == "no note" {
            for told in [refusal(shown), refusal(runs.apply_code(&run.id).map(|applied| applied.files))] {
                assert!(told.contains(branch(&run)) && told.contains("commit"), "{told}");
            }
            assert_eq!(bench.status(), "", "{earlier} {how}");
        } else {
            assert_eq!(paths_of(&shown.unwrap().files), ["notes.txt", "src/feature.txt"], "{how}");
            runs.apply_code(&run.id).unwrap();
            assert_eq!(bench.status(), "A  notes.txt\nA  src/feature.txt", "{how}");
        }
    }
}

fn nested(user: Value) -> (Bench, PathBuf) {
    let mut bench = Bench::new();
    let repo = bench.root.clone();
    bench.root = repo.join("pkg");
    fs::create_dir_all(&bench.root).unwrap();
    git(&repo, &["mv", "spec", "pkg/spec"]);
    git(&repo, &["commit", "-q", "-m", "A project of its own"]);
    let mut config = user;
    if let Some(scripts) = config.as_object_mut().unwrap().remove("scripts") {
        config["workspaces"] = json!({ bench.root.to_str().unwrap(): scripts });
    }
    write(&bench.home.join("config.json"), &config.to_string());
    let elsewhere = bench.home.join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    (bench, elsewhere)
}

#[test]
fn a_command_does_not_follow_a_folder_the_agent_replaced_with_a_link() {
    for inside in [false, true] {
        let script =
            if inside { "cd ..; mkdir other; mv pkg kept; ln -s other pkg" } else { "cd ..; mv pkg kept; ln -s \"$(cd ../../../elsewhere; pwd)\" pkg" };
        let mut user = an_agent(script);
        user["scripts"] = json!({ "check": shell("echo x > ran.txt") });
        let (bench, elsewhere) = nested(user);
        let runs = bench.engine();
        let run = mine(&runs);
        let end = runs.done(&run.id);
        assert_eq!((end.status, end.error.as_deref()), (RunStatus::Succeeded, None));
        wait("the run to be let go", || runs.remove_worktree(&run.id).ok());
        assert!(!elsewhere.join("ran.txt").exists());
        assert!(runs.says(&run.id, "The check was not run") && runs.says(&run.id, "pkg"), "{inside}");
    }
}

#[test]
fn an_agent_is_not_sent_back_into_a_folder_that_became_a_link() {
    let (bench, elsewhere) = nested(json!({}));
    let runs = bench.engine();
    let first = runs.done(&runs.many(&[target("claude", Some("haiku"))]).remove(0).id);
    assert_eq!(first.status, RunStatus::Succeeded);
    fs::rename(tree(&first).join("pkg"), tree(&first).join("kept")).unwrap();
    symlink(&elsewhere, tree(&first).join("pkg")).unwrap();
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    if let Ok(next) = runs.continue_run(&first.id) {
        assert!(runs.done(&next.id).error.unwrap().contains("pkg"));
    }
    assert_eq!(fs::read_dir(&elsewhere).unwrap().count(), 0);
}

#[test]
fn a_run_is_not_continued_on_a_branch_that_is_not_its_own() {
    let bench = Bench::new();
    let runs = bench.engine();
    let first = runs.done(&runs.many(&[target("claude", Some("haiku"))]).remove(0).id);
    git(tree(&first), &["switch", "-q", "-c", "author"]);
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    let told = refusal(runs.continue_run(&first.id));
    assert!(told.contains("author") && told.contains(branch(&first)), "{told}");
    git(tree(&first), &["switch", "-q", branch(&first)]);
    let next = runs.continue_run(&first.id).unwrap();
    assert_eq!(runs.done(&next.id).status, RunStatus::Succeeded);
}

#[test]
fn runs_work_in_a_repository_with_a_ref_named_head() {
    for name in ["refs/tags/HEAD", "refs/heads/HEAD"] {
        let bench = Bench::scripts(json!({ "check": shell("echo x > junk.txt; git checkout -q --detach") }));
        let runs = bench.engine();
        let before = runs.settled(&runs.one("ok").id);
        bench.git(&["update-ref", name, "HEAD"]);
        let run = runs.settled(&runs.one("ok").id);
        assert_eq!((run.status, run.error.as_deref()), (RunStatus::Succeeded, None));
        assert_eq!(run.check.as_ref().unwrap().error, None);
        assert_eq!(git(tree(&run), &["symbolic-ref", "HEAD"]), format!("refs/heads/{}", branch(&run)));
        git(tree(&run), &["checkout", "-q", "--detach"]);
        write(&tree(&run).join("note.txt"), "never committed\n");
        let told = wait("the run to be let go", || runs.remove_worktree(&run.id).err().filter(|error| !error.to_string().contains("check")));
        assert!(told.to_string().contains("no branch"), "{told}");
        git(tree(&run), &["symbolic-ref", "HEAD", &format!("refs/heads/{}", branch(&run))]);
        for run in [&before, &run] {
            assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
            runs.delete_run(&run.id).unwrap();
        }
        assert_eq!(bench.git(&["branch", "--list", "sakuban/*"]), "");
    }
}

#[test]
fn a_run_of_an_earlier_version_is_shown_continued_and_removed() {
    let (bench, places, runs) = places::plain();
    let run = runs.done(&places::start(&runs).id);
    runs.close();
    bench.as_an_earlier_version_left(&runs, &run.id);
    let runs = bench.engine_in(places.clone());
    assert_eq!(paths_of(&runs.diff(&run.id, None, DiffScope::Code, None).unwrap().files), ["work.txt"]);
    assert_eq!(runs.apply_code(&run.id).unwrap().files, 1);
    bench.git(&["reset", "-q", "--hard"]);
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    let next = runs.done(&runs.continue_run(&run.id).unwrap().id);
    assert_eq!((next.status, next.error.as_deref()), (RunStatus::Succeeded, None));
    assert!(runs.remove_worktree(&next.id).unwrap().worktree_removed);
    assert!(!tree(&run).exists() && runs.now(&run.id).worktree_removed);
    assert_eq!(places.calls("remove"), [places::place_of(&run)]);
    runs.delete_run(&next.id).unwrap();
    runs.delete_run(&run.id).unwrap();
    assert_eq!(bench.git(&["branch", "--list", "sakuban/*"]), "");
}

#[test]
fn a_continuation_of_an_earlier_version_takes_nothing_with_it_that_it_cannot_show_is_its_own() {
    let (bench, places, runs) = places::plain();
    let run = runs.done(&places::start(&runs).id);
    bench.edit("spec/01-intro.md", "Goals", "Goals, changed");
    let next = runs.done(&runs.continue_run(&run.id).unwrap().id);
    runs.close();
    for id in [&run.id, &next.id] {
        bench.as_an_earlier_version_left(&runs, id);
    }
    let runs = bench.engine_in(places.clone());
    let told = refusal(runs.remove_worktree(&next.id));
    assert!(told.contains(&run.id), "{told}");
    bench.edit("spec/01-intro.md", "changed", "changed twice");
    let last = runs.done(&runs.continue_run(&next.id).unwrap().id);
    assert_eq!((last.status, &last.worktree_path), (RunStatus::Succeeded, &run.worktree_path));
    for id in [&run.id, &next.id] {
        runs.delete_run(id).unwrap();
    }
    let told = refusal(runs.delete_run(&last.id));
    assert!(!told.contains("--force"), "{told}");
    for hand in ["git worktree remove", "git branch -D", run.worktree_path.as_ref().unwrap(), branch(&run)] {
        assert!(told.contains(hand), "{told}");
    }
    assert!(tree(&run).exists() && places.calls("remove").is_empty());
    bench.git(&["worktree", "remove", "--force", run.worktree_path.as_ref().unwrap()]);
    bench.git(&["branch", "-D", branch(&run)]);
    places.lose();
    runs.delete_run(&last.id).unwrap();
    assert!(runs.list().unwrap().is_empty());
}

#[test]
fn runs_of_an_earlier_version_that_share_a_worktree_are_deleted_with_the_one_that_made_it_last() {
    for order in [[2, 1, 0], [1, 2, 0]] {
        let (bench, places, runs) = places::plain();
        let mut started = vec![runs.done(&places::start(&runs).id)];
        for word in ["one", "two"] {
            git(tree(&started[0]), &["commit", "-q", "--allow-empty", "-m", word]);
            bench.edit("spec/01-intro.md", "Goals", &format!("Goals, {word}"));
            started.push(runs.done(&runs.continue_run(&started.last().unwrap().id).unwrap().id));
        }
        runs.close();
        started.iter().for_each(|run| bench.as_an_earlier_version_left(&runs, &run.id));
        let runs = bench.engine_in(places.clone());
        for at in order {
            runs.delete_run(&started[at].id).unwrap();
        }
        assert!(!tree(&started[0]).exists() && bench.git(&["branch", "--list", "sakuban/*"]).is_empty());
    }
}

#[test]
fn a_record_of_an_earlier_version_cannot_claim_what_a_newer_one_made() {
    let (bench, places, runs) = places::plain();
    let (one, other) = (runs.done(&places::start(&runs).id), runs.done(&places::start(&runs).id));
    runs.close();
    bench.as_an_earlier_version_left(&runs, &one.id);
    bench.rewrite(&one.id, json!({ "parentRunId": other.id, "branch": other.branch, "worktreePath": other.worktree_path, "isolation": other.isolation }));
    let fresh = bench.engine_in(places.clone());
    assert_eq!(fresh.list().unwrap().len(), 2);
    let told = refusal(fresh.remove_worktree(&one.id));
    assert!(told.contains(&other.id), "{told}");
    assert!(places.calls("remove").is_empty() && tree(&other).join("work.txt").exists());
    assert!(fresh.remove_worktree(&other.id).unwrap().worktree_removed);
    assert_eq!(places.calls("remove"), [places::place_of(&other)]);
}

fn continued_by_the_old_program() -> (Bench, Runs, Run, Run, u32) {
    let bench = Bench::new();
    let runs = bench.engine();
    let first = runs.many(&[target("claude", Some("wait"))]).remove(0);
    bench.wait_told(&first.id, "ready");
    bench.allow(&format!("{}.go", first.id));
    let first = runs.done(&first.id);
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    let next = runs.continue_run(&first.id).unwrap();
    bench.wait_told(&next.id, "ready");
    let pid = runs.pid(&next.id);
    runs.close();
    bench.as_an_earlier_version_left(&runs, &next.id);
    (bench, runs, first, next, pid)
}

#[test]
fn a_run_the_old_program_ended_shows_no_changes_and_can_be_continued() {
    let bench = Bench::new();
    let first = bench.engine();
    let run = first.done(&first.many(&[target("claude", Some("haiku"))]).remove(0).id);
    first.close();
    let mut marker = read_json(&first.marker_file(&run.id)).unwrap();
    marker["result"] = Value::Null;
    fs::write(first.marker_file(&run.id), marker.to_string()).unwrap();
    bench.rewrite(&run.id, json!({ "status": "failed", "endReason": "interrupted", "error": "The agent stopped without recording how it ended" }));

    let runs = bench.engine();
    let shown = runs.now(&run.id);
    assert_eq!((shown.status, shown.outcome.unwrap().head_commit), (RunStatus::Failed, None));
    assert!(refusal(runs.diff(&run.id, None, DiffScope::Code, None)).contains(branch(&run)));
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    let next = runs.done(&runs.continue_run(&run.id).unwrap().id);
    assert_eq!(next.status, RunStatus::Succeeded);
    assert!(!runs.diff(&next.id, None, DiffScope::Code, None).unwrap().files.is_empty());
}

#[test]
fn a_run_the_old_program_continued_is_followed_and_keeps_its_worktree() {
    let (bench, _old, first, next, pid) = continued_by_the_old_program();
    let runs = bench.engine();
    let now = runs.now(&next.id);
    assert_eq!((now.status, &now.parent_run_id), (RunStatus::Running, &Some(first.id.clone())));
    write(&tree(&first).join("by-the-second.txt"), "uncommitted\n");
    let told = refusal(runs.remove_worktree(&first.id));
    assert!(told.contains("continuation") && exists(pid) && tree(&first).exists(), "{told}");
    assert!(refusal(runs.continue_run(&first.id)).contains(&next.id));

    bench.allow(&format!("{}.go", next.id));
    let end = runs.done(&next.id);
    assert_eq!(end.status, RunStatus::Succeeded);
    assert!(paths_of(&end.outcome.unwrap().files).contains(&"by-the-second.txt"));
    assert!(refusal(runs.remove_worktree(&next.id)).contains(&first.id));
    runs.delete_run(&next.id).unwrap();
    assert!(tree(&first).exists());
    runs.delete_run(&first.id).unwrap();
    assert!(!tree(&first).exists() && bench.git(&["branch", "--list", "sakuban/*"]).is_empty());
}
