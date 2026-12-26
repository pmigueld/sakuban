use std::fs;
use std::path::{Path, PathBuf};

use sakuban_core::{Leftovers, Run, RunEndReason, RunStatus};
use serde_json::json;

use super::bench::{Bench, Runs, paths_of, refusal, shell, target};
use super::places;
use crate::files::support::{attempt_git, git, write};

fn tree(run: &Run) -> &Path {
    Path::new(run.worktree_path.as_ref().unwrap())
}

fn branch(run: &Run) -> &str {
    run.branch.as_ref().unwrap()
}

fn index_lock(run: &Run) -> PathBuf {
    PathBuf::from(git(tree(run), &["rev-parse", "--absolute-git-dir"])).join("index.lock")
}

fn held(bench: &Bench, run: &Run, path: &str) -> Option<String> {
    attempt_git(&bench.root, &["show", &format!("{}:{path}", branch(run))])
}

fn after(script: &str) -> (Bench, Runs, Run) {
    let bench = Bench::with(json!({ "agents": { "mine": { "label": "Mine", "command": shell(script), "prompt": "stdin", "parser": "text" } } }), json!({}));
    let runs = bench.engine();
    let run = runs.done(&runs.many(&[target("mine", None)]).remove(0).id);
    assert_eq!(run.status, RunStatus::Succeeded);
    (bench, runs, run)
}

fn beside_a_library(script: &str) -> (Bench, Runs, Run) {
    let bench = Bench::with(json!({ "agents": { "mine": { "label": "Mine", "command": shell(script), "prompt": "stdin", "parser": "text" } } }), json!({}));
    let lib = bench.home.join("lib-origin");
    fs::create_dir_all(&lib).unwrap();
    git(&lib, &["init", "-q"]);
    git(&lib, &["config", "uploadpack.allowAnySHA1InWant", "true"]);
    for text in ["one\n", "two\n", "three\n"] {
        write(&lib.join("lib.txt"), text);
        git(&lib, &["add", "-A"]);
        git(&lib, &["commit", "-q", "-m", "lib"]);
    }
    let url = format!("file://{}", lib.display());
    bench.git(&["-c", "protocol.file.allow=always", "submodule", "--quiet", "add", &url, "lib"]);
    git(&bench.root.join("lib"), &["checkout", "-q", "HEAD~1"]);
    bench.git(&["add", "-A"]);
    bench.git(&["commit", "-q", "-m", "A submodule"]);
    let runs = bench.engine();
    let run = runs.done(&runs.many(&[target("mine", None)]).remove(0).id);
    assert_eq!(run.status, RunStatus::Succeeded);
    (bench, runs, run)
}

fn left(run: &Run) -> (Vec<&str>, &str) {
    match run.leftovers.as_ref() {
        Some(Leftovers::Uncommitted { files, why, .. }) => (files.iter().map(String::as_str).collect(), why),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_worktree_whose_git_was_left_locked_is_removed_only_once_its_work_is_committed() {
    let (bench, runs, run) = after("echo work > work.txt; touch \"$(git rev-parse --absolute-git-dir)/index.lock\"");
    let (files, why) = left(&run);
    assert!(files == ["work.txt"] && why.contains("index.lock"), "{files:?} {why}");
    let told = refusal(runs.remove_worktree(&run.id));
    assert!(told.contains("work.txt") && told.contains("index.lock"), "{told}");
    assert_eq!(fs::read_to_string(tree(&run).join("work.txt")).unwrap(), "work\n");
    assert!(!runs.now(&run.id).worktree_removed);

    fs::remove_file(index_lock(&run)).unwrap();
    let removed = runs.remove_worktree(&run.id).unwrap();
    assert!(removed.worktree_removed && !tree(&run).exists());
    assert_eq!(held(&bench, &run, "work.txt").as_deref(), Some("work"));
    let tip = bench.git(&["rev-parse", branch(&run)]);
    assert_eq!(removed.leftovers, Some(Leftovers::Committed { commit: tip.clone() }));
    assert!(runs.says(&run.id, &tip[..8]));
    runs.delete_run(&run.id).unwrap();
    assert_eq!(bench.git(&["branch", "--list", "sakuban/*"]), "");
}

#[test]
fn a_worktree_on_no_branch_is_not_removed_with_uncommitted_work_in_it() {
    let (bench, runs, run) = after("git checkout -q --detach; echo work > work.txt; echo more >> src/app.txt");
    let (files, why) = left(&run);
    assert!(files == ["src/app.txt", "work.txt"] && why.contains("no branch"), "{files:?} {why}");
    let told = refusal(runs.remove_worktree(&run.id));
    assert!(told.contains("work.txt") && told.contains("src/app.txt") && told.contains("no branch") && told.contains(branch(&run)), "{told}");
    assert!(tree(&run).join("work.txt").exists());
    git(tree(&run), &["switch", "-q", branch(&run)]);
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
    assert_eq!(held(&bench, &run, "work.txt").as_deref(), Some("work"));
}

#[test]
fn a_repository_the_agent_made_in_its_worktree_is_not_removed_with_it() {
    let commit = "git add -A; git -c user.name=C -c user.email=c@example.com commit -q -m app";
    for (inside, ends) in [("true", "app"), (commit, "app")] {
        let (bench, runs, run) = after(&format!("echo work > work.txt; mkdir app; cd app; git init -q; echo x > x.txt; {inside}"));
        let (files, why) = left(&run);
        assert!(files.len() == 1 && files[0].trim_end_matches('/') == ends && why.contains("repository of its own"), "{files:?} {why}");
        assert_eq!(held(&bench, &run, "work.txt").as_deref(), Some("work"));
        assert!(paths_of(&run.outcome.as_ref().unwrap().files).contains(&"work.txt"));
        let told = refusal(runs.remove_worktree(&run.id));
        assert!(told.contains("app") && told.contains("repository of its own"), "{told}");
        assert_eq!(fs::read_to_string(tree(&run).join("app/x.txt")).unwrap(), "x\n");
        fs::rename(tree(&run).join("app"), bench.home.join("app")).unwrap();
        assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
        assert!(!tree(&run).exists());
    }
}

#[test]
fn a_folder_that_was_a_repository_is_taken_in_as_the_files_it_holds() {
    let app = "mkdir app; cd app; git init -q; echo source > main.txt; git add -A; git -c user.name=C -c user.email=c@example.com commit -q -m app";
    let (bench, runs, run) = after(app);
    assert_eq!(left(&run).0, ["app"]);
    fs::remove_dir_all(tree(&run).join("app/.git")).unwrap();
    write(&tree(&run).join("app/more.txt"), "by the author\n");
    let removed = runs.remove_worktree(&run.id).unwrap();
    assert!(removed.worktree_removed && matches!(removed.leftovers, Some(Leftovers::Committed { .. })));
    assert_eq!([held(&bench, &run, "app/main.txt"), held(&bench, &run, "app/more.txt")].map(Option::unwrap), ["source", "by the author"]);

    let (_bench, runs, run) = after(&format!("({app}); git add -A 2>/dev/null; git commit -q -m link; rm -rf app/.git; echo more > app/more.txt"));
    assert_eq!(run.leftovers, None);
    assert_eq!(paths_of(&run.outcome.as_ref().unwrap().files), ["app/main.txt", "app/more.txt"]);
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
}

#[test]
fn files_in_the_folder_of_a_submodule_that_is_not_checked_out_are_named_one_by_one() {
    let (bench, runs, run) = beside_a_library("echo written > lib/new.txt; echo b > lib/b.txt; echo work > work.txt");
    let (files, why) = left(&run);
    assert!(files == ["lib/b.txt", "lib/new.txt"] && why.contains("submodule") && why.contains("lib"), "{files:?} {why}");
    assert_eq!(held(&bench, &run, "work.txt").as_deref(), Some("work"));
    let told = refusal(runs.remove_worktree(&run.id));
    assert!(told.contains("lib/new.txt") && told.contains("lib/b.txt") && told.contains("submodule"), "{told}");
    fs::remove_file(tree(&run).join("lib/b.txt")).unwrap();
    fs::rename(tree(&run).join("lib/new.txt"), tree(&run).join("new.txt")).unwrap();
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
    assert_eq!(held(&bench, &run, "new.txt").as_deref(), Some("written"));
}

#[test]
fn an_edit_that_git_was_told_not_to_look_at_is_committed_too() {
    for flag in ["--assume-unchanged", "--skip-worktree"] {
        let (bench, runs, run) = after(&format!("git update-index {flag} src/app.txt; echo edited > src/app.txt"));
        assert_eq!((held(&bench, &run, "src/app.txt").as_deref(), run.leftovers.as_ref()), (Some("edited"), None), "{flag}");
        git(tree(&run), &["update-index", flag, "src/app.txt"]);
        write(&tree(&run).join("src/app.txt"), "by the author\n");
        assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
        assert_eq!(held(&bench, &run, "src/app.txt").as_deref(), Some("by the author"), "{flag}");
    }
}

#[test]
fn a_repository_whose_work_is_on_a_remote_of_its_own_goes_with_the_worktree() {
    let script = "git init -q --bare ../../../log/there.git; git clone -q ../../../log/there.git lib 2>/dev/null; cd lib; echo x > x.txt; git add -A; \
                  git -c user.name=C -c user.email=c@example.com commit -q -m lib; git push -q origin HEAD 2>/dev/null";
    let (bench, runs, run) = after(script);
    assert_eq!(run.leftovers, None);
    write(&tree(&run).join("lib/y.txt"), "not pushed\n");
    let told = refusal(runs.remove_worktree(&run.id));
    assert!(told.contains("lib"), "{told}");
    fs::remove_file(tree(&run).join("lib/y.txt")).unwrap();
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
    assert!(!tree(&run).exists() && bench.log.join("there.git").exists());
}

#[test]
fn what_the_author_left_uncommitted_in_a_worktree_is_committed_before_it_goes() {
    let (bench, runs, run) = after("echo work > work.txt; echo deps > .gitignore");
    assert_eq!(run.leftovers, None);
    let result = run.outcome.as_ref().unwrap().head_commit.clone();
    write(&tree(&run).join("note.txt"), "by the author\n");
    write(&tree(&run).join("work.txt"), "better\n");
    write(&tree(&run).join("deps/cache"), "ignored\n");
    let removed = runs.remove_worktree(&run.id).unwrap();
    assert!(removed.worktree_removed && !tree(&run).exists());
    assert_eq!([held(&bench, &run, "note.txt"), held(&bench, &run, "work.txt")].map(Option::unwrap), ["by the author", "better"]);
    assert!(matches!(removed.leftovers, Some(Leftovers::Committed { .. })));
    assert_eq!(removed.outcome.unwrap().head_commit, result);
    assert!(!bench.git(&["log", "-1", "--format=%B", branch(&run)]).contains("Mine left"));

    let (_bench, runs, run) = after("echo work > work.txt");
    assert_eq!(runs.remove_worktree(&run.id).unwrap().leftovers, None);
}

#[test]
fn a_place_that_still_holds_the_only_copy_of_the_work_is_not_removed() {
    let (_bench, places, runs) = places::plain();
    places.fail("collect", "the daemon said no");
    let run = runs.done(&places::start(&runs).id);
    assert_eq!(run.end_reason, Some(RunEndReason::BringOutFailed));
    let told = refusal(runs.remove_worktree(&run.id));
    assert!(told.contains("nowhere else") && told.contains("sandbox"), "{told}");
    assert!(places.calls("remove").is_empty() && tree(&run).exists());
    places.mend("collect");
    runs.bring_out_again(&run.id).unwrap();
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
    assert_eq!(places.calls("remove"), [places::place_of(&run)]);
}
