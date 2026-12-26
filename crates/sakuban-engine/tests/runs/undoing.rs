use std::fs;
use std::path::{Path, PathBuf};

use sakuban_core::{Run, RunEventKind};
use serde_json::json;

use super::bench::{Bench, Host, Runs, read_json, shell, wait_until};
use crate::files::support::{git, write};

const WAIT_FOR_GO: &str = "touch ../../../log/ready; while [ ! -e ../../../log/go ]; do sleep 0.01; done";

fn tree(run: &Run) -> &Path {
    Path::new(run.worktree_path.as_ref().unwrap())
}

fn set_aside(bench: &Bench) -> Vec<String> {
    bench.git(&["for-each-ref", "--format=%(refname)", "refs/sakuban"]).lines().map(str::to_owned).collect()
}

fn the_only_one(bench: &Bench, runs: &Runs, id: &str) -> String {
    let [name] = &set_aside(bench)[..] else { panic!("{:?}", set_aside(bench)) };
    assert!(name.contains(id) && runs.says(id, name), "{name}");
    name.clone()
}

fn died_during_a_check(script: &str) -> (Bench, String, PathBuf) {
    let bench = Bench::scripts(json!({ "check": shell(&format!("{script}; {WAIT_FOR_GO}")) }));
    let mut host = Host::start(&bench, 1, "ok");
    let id = host.runs[0].clone();
    wait_until("the check to run", || bench.log.join("ready").exists());
    host.kill();
    let worktree = PathBuf::from(read_json(&bench.record(&id)).unwrap()["worktreePath"].as_str().unwrap());
    (bench, id, worktree)
}

#[test]
fn what_the_author_did_after_a_crash_is_kept_before_the_check_is_undone() {
    for earlier in [false, true] {
        let (bench, id, worktree) = died_during_a_check("echo x > junk.txt");
        if earlier {
            let state = bench.home.join("state").join(fs::read_dir(bench.home.join("state")).unwrap().next().unwrap().unwrap().file_name());
            fs::write(state.join(format!("{id}.run")), "").unwrap();
        }
        let result = git(&worktree, &["rev-parse", "HEAD"]);
        write(&worktree.join("fix.txt"), "by the author\n");
        git(&worktree, &["add", "fix.txt"]);
        git(&worktree, &["commit", "-q", "-m", "The author’s own fix"]);
        let own = git(&worktree, &["rev-parse", "HEAD"]);
        write(&worktree.join("src/app.txt"), "being written by the author\n");
        write(&worktree.join("note.txt"), "never added\n");
        let runs = bench.engine();
        let end = runs.now(&id);
        assert!(end.check.as_ref().unwrap().finished_at.is_some());
        assert_eq!((git(&worktree, &["rev-parse", "HEAD"]), git(&worktree, &["status", "--porcelain"])), (result.clone(), String::new()));
        let kept = the_only_one(&bench, &runs, &id);
        assert_eq!(bench.git(&["rev-parse", &format!("{kept}^")]), own);
        for (path, text) in [("fix.txt", "by the author"), ("src/app.txt", "being written by the author"), ("note.txt", "never added"), ("junk.txt", "x")] {
            assert_eq!(bench.git(&["show", &format!("{kept}:{path}")]), text);
        }
        assert_eq!(end.outcome.unwrap().head_commit, Some(result));
        runs.delete_run(&id).unwrap();
        assert_eq!(set_aside(&bench), [kept]);
    }
}

#[test]
fn a_commit_made_while_a_check_runs_is_kept_and_named_in_the_log() {
    for edited in [false, true] {
        let bench = Bench::scripts(json!({ "check": shell(WAIT_FOR_GO) }));
        let runs = bench.engine();
        let run = runs.whole("ok");
        wait_until("the check to run", || bench.log.join("ready").exists());
        git(tree(&run), &["commit", "-q", "--allow-empty", "-m", "The author’s own"]);
        let own = git(tree(&run), &["rev-parse", "HEAD"]);
        if edited {
            write(&tree(&run).join("note.txt"), "never added\n");
        }
        bench.allow("go");
        let end = runs.settled(&run.id);
        assert_eq!(end.check.unwrap().error, None);
        let kept = the_only_one(&bench, &runs, &run.id);
        assert_eq!(bench.git(&["merge-base", &own, &kept]), own);
        assert_eq!(bench.git(&["ls-tree", "--name-only", &kept, "note.txt"]).is_empty(), !edited);
        assert!(runs.log(&run.id).iter().any(|event| event.kind == RunEventKind::Error && event.text.contains(&kept)));
    }
}

#[test]
fn a_check_that_changed_nothing_sets_nothing_aside() {
    let bench = Bench::scripts(json!({ "check": shell("exit 0") }));
    let runs = bench.engine();
    let run = runs.whole("ok");
    assert!(runs.settled(&run.id).check.unwrap().passed);
    assert_eq!(set_aside(&bench), Vec::<String>::new());
}

#[test]
fn nothing_is_undone_after_a_crash_when_not_everything_can_be_kept() {
    let commit = "git add -A && git -c user.name=C -c user.email=c@example.com commit -q -m own";
    for (inside, outside) in [("true", "true"), (commit, "true"), (commit, "git add own 2>/dev/null && git commit -q -m link")] {
        let (bench, id, worktree) = died_during_a_check("echo x > junk.txt");
        fs::create_dir(worktree.join("own")).unwrap();
        write(&worktree.join("own/work.txt"), "by the author\n");
        let made = std::process::Command::new("/bin/sh").args(["-c", &format!("git init -q && {inside}")]).current_dir(worktree.join("own")).status();
        assert!(made.unwrap().success());
        assert!(std::process::Command::new("/bin/sh").args(["-c", outside]).current_dir(&worktree).status().unwrap().success());
        let runs = bench.engine();
        let why = runs.now(&id).check.unwrap().error.unwrap();
        assert!(why.contains("own") && why.contains("repository of its own") && why.contains("nothing was undone"), "{why}");
        assert_eq!(fs::read_to_string(worktree.join("own/work.txt")).unwrap(), "by the author\n");
        assert!(worktree.join("junk.txt").exists());
    }
}
