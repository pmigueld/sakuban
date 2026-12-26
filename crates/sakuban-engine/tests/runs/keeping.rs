use std::fs;
use std::path::{Path, PathBuf};

use sakuban_core::{Leftovers, Run, RunEndReason, RunStatus};
use serde_json::json;

use super::bench::{Bench, Runs, paths_of, refusal, shell, target};
use super::places;
use crate::files::support::{attempt_git, git, start_repository, write};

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
    start_repository(&lib);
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
fn a_version_that_only_the_index_has_is_committed_on_its_own_before_the_files() {
    let (bench, runs, run) = after("echo work > work.txt; echo again > again.txt");
    let place = tree(&run);
    let stage = |path: &str, staged: &str, back: Option<&str>| {
        write(&place.join(path), staged);
        git(place, &["add", path]);
        back.map_or_else(|| fs::remove_file(place.join(path)).unwrap(), |text| write(&place.join(path), text));
    };
    stage("work.txt", "an hour of work\n", Some("work\n"));
    stage("again.txt", "one more hour\n", Some("something else\n"));
    stage("gone.txt", "staged and deleted\n", None);
    let removed = runs.remove_worktree(&run.id).unwrap();
    assert!(removed.worktree_removed && !place.exists());
    let was = |path: &str| attempt_git(&bench.root, &["show", &format!("{}^:{path}", branch(&run))]);
    assert_eq!(["work.txt", "again.txt", "gone.txt"].map(|path| was(path).unwrap()), ["an hour of work", "one more hour", "staged and deleted"]);
    assert_eq!(["work.txt", "again.txt"].map(|path| held(&bench, &run, path).unwrap()), ["work", "something else"]);
    assert_eq!(held(&bench, &run, "gone.txt"), None);
    let Some(Leftovers::Committed { commit }) = removed.leftovers else { panic!("{:?}", removed.leftovers) };
    assert_eq!(bench.git(&["rev-parse", branch(&run)]), commit);
    assert!(bench.git(&["log", "-1", "--format=%s", &format!("{commit}^")]).ends_with(", as it was staged"));
}

#[test]
fn a_version_the_agent_only_staged_is_in_its_result_too() {
    let (bench, _runs, run) = after("echo staged > work.txt; git add work.txt; echo later > work.txt");
    let of = |name: &str| bench.git(&["show", &format!("{}{name}:work.txt", branch(&run))]);
    assert_eq!([of("^"), of("")], ["staged", "later"]);
    assert_eq!(run.outcome.unwrap().commits.len(), 2);
}

#[test]
fn a_staged_version_that_cannot_be_committed_keeps_the_worktree() {
    let (bench, runs, run) = after("echo work > work.txt; echo again > again.txt");
    let place = tree(&run);
    git(place, &["checkout", "-q", "-b", "side", "HEAD~1"]);
    write(&place.join("again.txt"), "from the side\n");
    git(place, &["add", "-A"]);
    git(place, &["commit", "-q", "-m", "Side"]);
    git(place, &["checkout", "-q", branch(&run)]);
    assert_eq!(attempt_git(place, &["merge", "-q", "side"]), None);
    write(&place.join("work.txt"), "an hour of work\n");
    git(place, &["add", "work.txt"]);
    write(&place.join("work.txt"), "work\n");
    let why = refusal(runs.remove_worktree(&run.id));
    assert!(why.contains("work.txt") && why.contains("unmerged"), "{why}");
    assert_eq!(git(place, &["show", ":work.txt"]), "an hour of work");
    git(place, &["add", "again.txt"]);
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
    assert_eq!(bench.git(&["show", &format!("{}^:work.txt", branch(&run))]), "an hour of work");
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

#[test]
fn a_place_that_cannot_be_asked_may_still_hold_the_only_copy() {
    let (_bench, places, runs) = places::plain();
    places.fail("collect", "the daemon said no");
    let run = runs.done(&places::start(&runs).id);
    places.fail("presence", "the daemon is silent");
    let told = refusal(runs.remove_worktree(&run.id));
    assert!(told.contains("could not be asked") && told.contains("the daemon is silent"), "{told}");
    assert!(places.calls("remove").is_empty() && tree(&run).exists());
    let told = refusal(runs.bring_out_again(&run.id));
    assert!(told.contains("the daemon is silent"), "{told}");
    let kept = runs.now(&run.id);
    assert!(kept.isolation == run.isolation && kept.agent_ending.is_some() && !kept.worktree_removed);
}

#[test]
fn a_place_that_is_not_listed_is_not_destroyed_while_work_is_missing() {
    let (_bench, places, runs) = places::plain();
    places.fail("collect", "the daemon said no");
    let run = runs.done(&places::start(&runs).id);
    places.lose();
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed && !tree(&run).exists());
    assert!(places.calls("remove").is_empty());
    assert_eq!(runs.now(&run.id).isolation, run.isolation);
    assert!(runs.says(&run.id, &format!("{} is not there any more", places::place_of(&run))));
    runs.delete_run(&run.id).unwrap();
    assert_eq!(places.calls("remove"), [places::place_of(&run)]);
}

const UPDATE: &str = "git -c protocol.file.allow=always submodule --quiet update --init";
const COMMIT: &str = "git add -A; git -c user.name=C -c user.email=c@example.com commit -q -m mine";

#[test]
fn what_came_from_a_remote_is_never_the_only_copy() {
    for library in [
        UPDATE.to_owned(),
        format!("{UPDATE} --depth 1"),
        format!("{UPDATE}; git submodule --quiet deinit -f --all"),
        format!("{UPDATE} --depth 1; rm -rf lib"),
    ] {
        let (_bench, runs, run) = beside_a_library(&format!("{library}; echo work > work.txt"));
        assert_eq!(run.leftovers, None, "{library}");
        if library.ends_with("--depth 1") {
            git(tree(&run), &["submodule", "--quiet", "deinit", "-f", "--all"]);
        }
        assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed, "{library}");
        assert!(!tree(&run).exists());
        runs.delete_run(&run.id).unwrap();
    }
    let up = "mkdir ../../../log/up; (cd ../../../log/up; git init -q; git config user.name U; git config user.email u@example.com; git commit -q --allow-empty -m one; \
              git checkout -q --detach; git commit -q --allow-empty -m release; git tag v1; git checkout -q -); git clone -q ../../../log/up reference 2>/dev/null";
    for then in ["true", "git -C reference checkout -q v1", "git -C reference checkout -q -b mine v1", "git -C reference reset -q --hard v1"] {
        let (_bench, runs, run) = after(&format!("{up}; {then}; echo work > work.txt"));
        assert_eq!(run.leftovers, None, "{then}");
        assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed, "{then}");
    }
}

#[test]
fn what_was_committed_in_a_repository_inside_holds_the_removal_up_wherever_it_is() {
    let clone = "git init -q --bare ../../../log/there.git; git clone -q ../../../log/there.git own 2>/dev/null; cd own; echo x > x.txt";
    for how in [
        format!("{clone}; {COMMIT}; git push -q origin HEAD; git checkout -q --detach; echo y > y.txt; {COMMIT}; git tag v2; git checkout -q -"),
        format!("{clone}; {COMMIT}; git push -q origin HEAD; echo y > x.txt; git -c user.name=C -c user.email=c@example.com stash -q"),
        format!("mkdir own; cd own; git init -q; git config core.logAllRefUpdates false; echo x > x.txt; {COMMIT}"),
        format!("mkdir -p own; echo x > own/x.txt; {COMMIT}; cd own; git init -q; {COMMIT}"),
        format!("mkdir -p own; echo x > own/x.txt; {COMMIT}; cd own; git init -q; echo y > x.txt; {COMMIT}; echo x > x.txt; {COMMIT}"),
        format!("git worktree add -q --detach own; cd own; echo x > x.txt; {COMMIT}"),
    ] {
        let (_bench, runs, run) = after(&how);
        assert!(left(&run).0.contains(&"own") && left(&run).1.contains("repository of its own"), "{how}: {:?}", run.leftovers);
        assert!(refusal(runs.remove_worktree(&run.id)).contains("own"), "{how}");
        assert!(tree(&run).join("own/.git").exists());
    }
    let (_bench, runs, run) = beside_a_library(&format!("{UPDATE}; (cd lib; echo mine > lib.txt; {COMMIT}); git submodule --quiet deinit -f --all"));
    let (files, why) = left(&run);
    assert!(files == ["lib"] && why.contains("submodule") && why.contains("on no remote"), "{files:?} {why}");
    let told = refusal(runs.remove_worktree(&run.id));
    assert!(told.contains("lib") && told.contains("git submodule update --init"), "{told}");
}

#[test]
fn a_worktree_of_the_same_repository_inside_goes_when_its_branch_has_everything() {
    let (bench, runs, run) =
        after(&format!("git worktree add -q .helper -b helper; (cd .helper; echo x > x.txt; {COMMIT}); echo .helper >> .gitignore; git init -q src"));
    assert_eq!(run.leftovers, None);
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
    assert_eq!(bench.git(&["show", "helper:x.txt"]), "x");
    let (_bench, runs, run) = after("git worktree add -q helper -b helper");
    assert_eq!(run.leftovers, None);
    assert!(runs.remove_worktree(&run.id).unwrap().worktree_removed);
}
