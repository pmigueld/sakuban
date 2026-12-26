use std::fs;
use std::path::{Path, PathBuf};

use sakuban_core::{Run, RunEventKind, ServerEvent};
use serde_json::json;

use super::bench::{Bench, Host, Runs, read_json, shell, target, wait, wait_until};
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
        assert_eq!(runs.now(&id).undone.as_deref(), Some(kept.as_str()));
        let other = format!("refs/sakuban/undone/{}/of-another-run", id.replace('-', "0"));
        bench.git(&["update-ref", &other, "HEAD"]);
        assert!(runs.remove_worktree(&id).unwrap().worktree_removed);
        assert_eq!(set_aside(&bench).len(), 2);
        runs.delete_run(&id).unwrap();
        assert_eq!(set_aside(&bench), [other]);
    }
}

#[test]
fn what_the_author_saves_once_the_rest_is_kept_stays_and_is_not_called_undone() {
    for saved_again in [true, false] {
        let bench = Bench::scripts(json!({ "check": shell("echo checked > src/app.txt; echo x > junk.txt") }));
        let runs = bench.engine_telling(move |event| {
            if let ServerEvent::Run(run) = event
                && run.undone.is_some()
                && !tree(run).join("note.txt").exists()
            {
                write(&tree(run).join("note.txt"), "made just now\n");
                if saved_again {
                    write(&tree(run).join("src/app.txt"), "saved just now\n");
                }
            }
        });
        let run = runs.settled(&runs.one("ok").id);
        let (kept, file) = (the_only_one(&bench, &runs, &run.id), tree(&run).join("src/app.txt"));
        assert_eq!(bench.git(&["show", &format!("{kept}:src/app.txt")]), "checked");
        assert_eq!(fs::read_to_string(tree(&run).join("note.txt")).unwrap(), "made just now\n");
        let (text, junk, was_undone) = if saved_again { ("saved just now\n", true, false) } else { ("app\n", false, true) };
        assert_eq!(fs::read_to_string(file).unwrap(), text);
        let log = told(&runs, &run.id);
        assert_eq!((tree(&run).join("junk.txt").exists(), log.contains("was undone, and is kept as")), (junk, was_undone), "{log}");
        assert!(log.contains(if saved_again { "src/app.txt" } else { "note.txt was left" }), "{log}");
        assert_eq!(run.check.unwrap().error.is_some_and(|error| error.contains("could not be undone") && error.contains(&kept)), saved_again);
    }
}

#[test]
fn a_branch_that_moved_in_another_checkout_is_not_moved_back() {
    let commit = "echo theirs > theirs.txt; git add -A; git commit -q -m Theirs";
    let gone = format!("{commit}; git checkout -q --detach");
    for (there, why) in [(commit, Some("is checked out in")), (gone.as_str(), Some("was moved to")), ("true", None)] {
        let bench = Bench::scripts(json!({ "check": shell(&format!("echo x > junk.txt; {WAIT_FOR_GO}")) }));
        let runs = bench.engine();
        let run = runs.whole("ok");
        wait_until("the check to run", || bench.log.join("ready").exists());
        let (other, branch) = (bench.home.join("elsewhere"), run.branch.as_ref().unwrap());
        bench.git(&["worktree", "add", "-q", "--force", other.to_str().unwrap(), branch]);
        sh(&other, there);
        let (at, is_dirty) = (bench.git(&["rev-parse", branch]), || git(&other, &["status", "--porcelain"]));
        bench.allow("go");
        let error = runs.settled(&run.id).check.unwrap().error;
        assert_eq!((bench.git(&["rev-parse", branch]), is_dirty()), (at, String::new()), "{there}: {error:?}");
        assert_eq!(tree(&run).join("junk.txt").exists(), why.is_some(), "{there}: {error:?}");
        assert_eq!(error.is_some(), why.is_some(), "{error:?}");
        assert!(why.is_none_or(|why| error.is_some_and(|error| error.contains(why) && error.contains("nothing was undone"))));
        assert_eq!(set_aside(&bench).len(), usize::from(why.is_none()));
    }
}

#[test]
fn a_version_that_only_the_index_has_is_kept_before_the_check_is_undone() {
    for (script, more) in [("true", ""), ("echo x > junk.txt", "being written\n")] {
        let (bench, id, worktree) = died_during_a_check(script);
        let result = git(&worktree, &["rev-parse", "HEAD"]);
        write(&worktree.join("src/app.txt"), "an hour of work\n");
        write(&worktree.join("gone.txt"), "staged and deleted\n");
        git(&worktree, &["add", "src/app.txt", "gone.txt"]);
        fs::remove_file(worktree.join("gone.txt")).unwrap();
        write(&worktree.join("src/app.txt"), &format!("app\n{more}"));
        let runs = bench.engine();
        assert_eq!((git(&worktree, &["rev-parse", "HEAD"]), git(&worktree, &["status", "--porcelain"])), (result.clone(), String::new()));
        let kept = the_only_one(&bench, &runs, &id);
        let of = |name: &str| bench.git(&["show", &format!("{kept}{name}:src/app.txt")]);
        assert_eq!([of("^"), of("")], ["an hour of work".to_owned(), format!("app\n{more}").trim_end().to_owned()]);
        assert_eq!(bench.git(&["show", &format!("{kept}^:gone.txt")]), "staged and deleted");
        assert_eq!(bench.git(&["rev-parse", &format!("{kept}~2")]), result);
        assert!(!told(&runs, &id).contains("Commits were made"));
    }
}

#[test]
fn nothing_is_undone_when_a_staged_version_cannot_be_kept() {
    let (bench, id, worktree) = died_during_a_check("echo x > junk.txt");
    let conflict = "git checkout -q -b side HEAD~1; echo side > junk; echo side > src/app.txt; git commit -qam Side; git checkout -q -; echo ours > src/app.txt; git commit -qam Ours; ! git merge -q side";
    sh(&worktree, conflict);
    sh(&worktree, "echo an hour of work > work.txt; git add work.txt; echo later > work.txt");
    assert_nothing_undone(&bench, &id, &worktree, "work.txt");
    assert_eq!(git(&worktree, &["show", ":work.txt"]), "an hour of work");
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

fn sh(folder: &Path, script: &str) {
    assert!(std::process::Command::new("/bin/sh").args(["-c", script]).current_dir(folder).status().unwrap().success(), "{script}");
}

fn told(runs: &Runs, id: &str) -> String {
    runs.log(id).iter().map(|event| event.text.as_str()).collect::<Vec<_>>().join("\n")
}

fn assert_nothing_undone(bench: &Bench, id: &str, worktree: &Path, what: &str) -> String {
    let runs = bench.engine();
    let why = runs.now(id).check.unwrap().error.unwrap();
    assert!(why.contains(what) && why.contains("nothing was undone") && !told(&runs, id).contains("is kept as"), "{why}");
    assert!(worktree.join("junk.txt").exists());
    assert_eq!(set_aside(bench), Vec::<String>::new());
    why
}

#[test]
fn nothing_is_undone_when_git_cannot_take_an_edit() {
    for how in ["safecrlf", "filter", "unreadable"] {
        let (bench, id, worktree) = died_during_a_check("echo x > junk.txt");
        let (file, text) = (worktree.join("src/app.txt"), if how == "safecrlf" { "an hour of work\r\n" } else { "an hour of work\n" });
        match how {
            "safecrlf" => sh(&bench.root, "git config core.autocrlf input; git config core.safecrlf true"),
            "filter" => {
                write(&worktree.join(".gitattributes"), "*.txt filter=locked\n");
                sh(&bench.root, "git config filter.locked.clean false; git config filter.locked.required true");
            }
            _ => {}
        }
        write(&file, text);
        if how == "unreadable" {
            sh(&worktree, "chmod 000 src/app.txt");
        }
        if how == "unreadable" && fs::read(&file).is_ok() {
            continue;
        }
        assert_nothing_undone(&bench, &id, &worktree, if how == "filter" { "external filter" } else { "src/app.txt" });
        sh(&worktree, "chmod 644 src/app.txt");
        assert_eq!(fs::read_to_string(file).unwrap(), text, "{how}");
    }
}

#[test]
fn nothing_is_undone_while_git_is_locked_and_the_branch_keeps_its_commits() {
    for detached in [false, true] {
        let (bench, id, worktree) = died_during_a_check("echo x > junk.txt");
        sh(&worktree, "git commit -q --allow-empty -m Own");
        if detached {
            sh(&worktree, "git checkout -q --detach HEAD~1");
        }
        let at = |worktree: &Path| {
            (
                git(worktree, &["rev-parse", "HEAD"]),
                git(worktree, &["rev-parse", "--abbrev-ref", "HEAD"]),
                git(worktree, &["for-each-ref", "--format=%(subject)", "refs/heads/sakuban"]),
            )
        };
        let before = at(&worktree);
        write(&PathBuf::from(git(&worktree, &["rev-parse", "--absolute-git-dir"])).join("index.lock"), "");
        let runs = bench.engine();
        let why = runs.now(&id).check.unwrap().error.unwrap();
        assert!(why.contains("index.lock") && why.contains("nothing was undone") && why.contains(&the_only_one(&bench, &runs, &id)), "{why}");
        assert_eq!(at(&worktree), before);
        assert!(worktree.join("junk.txt").exists() && before.2 == "Own");
    }
}

#[test]
fn what_is_ignored_only_by_the_rules_of_today_stays_where_it_is() {
    for commit in ["true", "git add .gitignore; git commit -q -m Rules"] {
        let (bench, id, worktree) = died_during_a_check("echo x > junk.txt");
        write(&worktree.join(".env"), "KEY=typed by hand\n");
        write(&worktree.join("notes-local/plan.md"), "an hour of notes\n");
        sh(&worktree, &format!("printf '.env\\nnotes-local/\\n' >> .gitignore; {commit}"));
        let runs = bench.engine();
        assert_eq!(runs.now(&id).check.unwrap().error.as_deref(), Some("Sakuban stopped while it was running"));
        assert_eq!(fs::read_to_string(worktree.join(".env")).unwrap(), "KEY=typed by hand\n");
        assert_eq!(fs::read_to_string(worktree.join("notes-local/plan.md")).unwrap(), "an hour of notes\n");
        assert_eq!(git(&worktree, &["status", "--porcelain", "-uall"]), "?? .env\n?? notes-local/plan.md");
        let kept = the_only_one(&bench, &runs, &id);
        assert!(bench.git(&["show", &format!("{kept}:.gitignore")]).contains("notes-local/"));
        let log = told(&runs, &id);
        assert!(log.contains(".env, notes-local/plan.md were left"), "{log}");
    }
}

#[test]
fn a_file_that_is_no_longer_tracked_is_kept_before_the_old_one_comes_back() {
    let (bench, id, worktree) = died_during_a_check("true");
    sh(&worktree, "git rm -q --cached src/app.txt; echo src/app.txt >> .gitignore; git add .gitignore; git commit -q -m Untracked; echo mine > src/app.txt");
    let runs = bench.engine();
    let kept = the_only_one(&bench, &runs, &id);
    assert_eq!(bench.git(&["show", &format!("{kept}:src/app.txt")]), "mine");
    assert_eq!(fs::read_to_string(worktree.join("src/app.txt")).unwrap(), "app\n");
}

#[test]
fn an_ignored_folder_in_the_place_of_a_file_is_not_replaced_by_it() {
    let (bench, id, worktree) = died_during_a_check("true");
    sh(&worktree, "echo cache >> .gitignore; rm src/app.txt; mkdir src/app.txt; echo mine > src/app.txt/cache");
    let runs = bench.engine();
    assert_eq!(fs::read_to_string(worktree.join("src/app.txt/cache")).unwrap(), "mine\n");
    assert!(told(&runs, &id).contains("src/app.txt"), "{}", told(&runs, &id));
}

#[test]
fn an_edit_in_a_submodule_is_left_alone() {
    let update = "git -c protocol.file.allow=always submodule --quiet update --init";
    let bench = Bench::scripts(json!({ "setup": shell(update), "check": shell(&format!("echo x > junk.txt; {WAIT_FOR_GO}")) }));
    let lib = bench.home.join("lib-origin");
    fs::create_dir_all(&lib).unwrap();
    sh(&lib, "git init -q; echo lib > lib.txt; git add -A; git -c user.name=C -c user.email=c@example.com commit -q -m lib");
    let url = format!("file://{}", lib.display());
    bench.git(&["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", &url, "lib"]);
    bench.git(&["commit", "-q", "-m", "A submodule"]);
    bench.git(&["config", "submodule.recurse", "true"]);
    let mut host = Host::start(&bench, 1, "ok");
    let id = host.runs[0].clone();
    wait_until("the check to run", || bench.log.join("ready").exists());
    host.kill();
    let worktree = PathBuf::from(read_json(&bench.record(&id)).unwrap()["worktreePath"].as_str().unwrap());
    write(&worktree.join("lib/lib.txt"), "an hour of work\n");
    let runs = bench.engine();
    the_only_one(&bench, &runs, &id);
    assert_eq!(fs::read_to_string(worktree.join("lib/lib.txt")).unwrap(), "an hour of work\n");
    assert!(!worktree.join("junk.txt").exists());
}

const COMMIT: &str = "git add -A && git -c user.name=C -c user.email=c@example.com commit -q -m own";

fn with_a_repository(inside: &str) -> (Bench, String, PathBuf) {
    let (bench, id, worktree) = died_during_a_check("echo x > junk.txt");
    write(&worktree.join("own/work.txt"), "by the author\n");
    sh(&worktree.join("own"), &format!("git init -q && {inside}"));
    (bench, id, worktree)
}

#[test]
fn a_repository_that_holds_more_than_its_commits_keeps_everything_as_it_is() {
    let ignored = format!("echo cache > .gitignore && {COMMIT} && echo mine > cache");
    let stashed = format!("{COMMIT} && echo more >> work.txt && git -c user.name=C -c user.email=c@example.com stash -q && echo by the author > work.txt");
    for inside in ["true", &format!("{COMMIT} && echo new > new.txt"), &ignored, &stashed] {
        let (bench, id, worktree) = with_a_repository(inside);
        let why = assert_nothing_undone(&bench, &id, &worktree, "own");
        assert!(why.contains("repository of its own"), "{why}");
        assert_eq!(fs::read_to_string(worktree.join("own/work.txt")).unwrap(), "by the author\n");
    }
}

#[test]
fn a_repository_whose_commits_hold_all_of_it_is_kept_by_them() {
    for outside in ["true", "git add own 2>/dev/null && git commit -q -m link"] {
        let (bench, id, worktree) = with_a_repository(&format!("{COMMIT} && git branch other"));
        sh(&worktree, outside);
        let head = git(&worktree.join("own"), &["rev-parse", "HEAD"]);
        let runs = bench.engine();
        assert_eq!(runs.now(&id).check.unwrap().error.as_deref(), Some("Sakuban stopped while it was running"));
        assert!(!worktree.join("own").exists() && !worktree.join("junk.txt").exists());
        assert_eq!(git(&worktree, &["status", "--porcelain"]), "");
        assert_eq!(bench.git(&["show", &format!("{head}:work.txt")]), "by the author");
        let holding = bench.git(&["for-each-ref", "--format=%(refname)", "--contains", &head]);
        assert!(holding.lines().count() >= 2 && holding.lines().all(|name| name.starts_with(&format!("refs/sakuban/undone/{id}/"))), "{holding}");
        let kept = runs.now(&id).undone.unwrap();
        assert_eq!(bench.git(&["rev-parse", &format!("{kept}:own")]), head);
        assert_eq!(git(&worktree, &["show-ref", "--verify", "--hash", &kept]).len(), 40);
        runs.delete_run(&id).unwrap();
        assert_eq!(set_aside(&bench), Vec::<String>::new());
    }
}

#[test]
fn what_was_kept_goes_with_its_run_and_not_with_the_one_that_continued_it() {
    let bench = Bench::scripts(json!({ "check": shell("echo x > junk.txt") }));
    let runs = bench.engine();
    let first = runs.settled(&runs.many(&[target("claude", Some("haiku"))]).remove(0).id);
    bench.edit("spec/01-intro.md", "Build a feature.", "Build a feature that also logs.");
    let next = runs.settled(&wait("the run to be let go", || runs.continue_run(&first.id).ok()).id);
    let kept = [first.undone.unwrap(), next.undone.unwrap()];
    assert!(kept[0].contains(&first.id) && kept[1].contains(&next.id));
    wait("the run to be let go", || runs.delete_run(&first.id).ok());
    assert_eq!(set_aside(&bench), kept[1..]);
    runs.delete_run(&next.id).unwrap();
    assert_eq!(set_aside(&bench), Vec::<String>::new());
}
