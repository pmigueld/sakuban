use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

use sakuban_core::ApiError;
use sakuban_engine::git::{
    GitOptions, HeadTree, RepoInfo, RepoOperation, RepoPaths, UserIdentity, commit_identity_env, existing_refs, git, git_is_missing, git_ok, git_retry,
    head_tree_and_branch, read_blobs, read_git_state, repo_info, repo_info_uncached, repository_mark, repository_paths, user_identity, with_repo_lock,
    worktree_status,
};

use super::support::{Dice, Folder, Workspace, attempt_git, commit_all, git as run, start_repository, write};

fn plain(cwd: &Path, args: &[&str]) -> sakuban_engine::git::GitOutput {
    git(cwd, args, &GitOptions::default()).unwrap()
}

fn old_head_and_branch(cwd: &Path) -> (Option<String>, Option<String>) {
    let read = |args: &[&str]| Some(plain(cwd, args)).filter(|done| done.success()).map(|done| done.text().trim().to_owned());
    (read(&["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]), read(&["symbolic-ref", "--quiet", "--short", "HEAD"]))
}

fn head_and_branch(repo: Option<RepoInfo>) -> (Option<String>, Option<String>) {
    repo.map(|repo| (repo.head, repo.branch)).unwrap_or_default()
}

fn born(folder: &Folder) -> PathBuf {
    let root = folder.join("repository");
    write(&root.join("spec.md"), "# A\n");
    start_repository(&root);
    commit(&root, "first");
    root
}

fn commit(root: &Path, message: &str) {
    write(&root.join("spec.md"), &format!("# A\n\n{message}.\n"));
    commit_all(root, message);
}

fn diverged(root: &Path) {
    run(root, &["checkout", "-q", "-b", "side"]);
    commit(root, "side");
    run(root, &["checkout", "-q", "main"]);
    commit(root, "main");
}

const STATES: [&str; 9] = ["unborn", "born", "detached", "orphan", "mid-merge", "mid-rebase", "worktree", "subdirectory", "no repository"];

fn in_state(folder: &Folder, state: &str) -> PathBuf {
    if state == "no repository" {
        return folder.path().to_path_buf();
    }
    if state == "unborn" {
        start_repository(folder.path());
        return folder.path().to_path_buf();
    }
    let root = born(folder);
    match state {
        "detached" => drop(run(&root, &["checkout", "-q", "--detach"])),
        "orphan" => drop(run(&root, &["checkout", "-q", "--orphan", "fresh"])),
        "mid-merge" => {
            diverged(&root);
            assert_eq!(attempt_git(&root, &["merge", "-q", "side"]), None);
        }
        "mid-rebase" => {
            diverged(&root);
            assert_eq!(attempt_git(&root, &["rebase", "main", "side"]), None);
        }
        "worktree" => {
            let other = folder.join("other");
            run(&root, &["worktree", "add", "-q", "-b", "side/wt", "--", other.to_str().unwrap(), "HEAD"]);
            return other;
        }
        "subdirectory" => {
            write(&root.join("sub/spec.md"), "# B\n");
            return root.join("sub");
        }
        _ => {}
    }
    root
}

#[test]
fn one_call_tells_the_head_and_branch_two_used_to_in_every_state_of_a_repository() {
    let mut dice = Dice::new(2);
    for state in STATES {
        for round in 0..2 {
            let folder = Folder::new();
            let root = in_state(&folder, state);
            let name = dice.word("aZ0-_./üñ@{}", 20);
            if round == 1 && attempt_git(&root, &["check-ref-format", "--branch", &name]).is_some() && ["born", "worktree"].contains(&state) {
                attempt_git(&root, &["checkout", "-q", "-b", &name]);
            }
            let old = old_head_and_branch(&root);
            let fresh = repo_info_uncached(&root).unwrap();
            assert_eq!(head_and_branch(fresh.clone()), old, "{state} {name}");
            assert_eq!(repo_info(&root).unwrap(), fresh, "{state}");
            assert_eq!(repo_info(&root).unwrap(), fresh, "{state}, from what is known");
            assert_eq!(repository_paths(&root).unwrap(), fresh.as_ref().map(|repo| repo.paths.clone()), "{state}");
            assert_eq!(fresh.is_none(), state == "no repository");
            let operation = match state {
                "mid-merge" => Some(RepoOperation::Merge),
                "mid-rebase" => Some(RepoOperation::Rebase),
                _ => None,
            };
            assert_eq!(fresh.as_ref().and_then(|repo| repo.operation), operation);
            if state == "subdirectory" {
                assert_eq!(fresh.unwrap().paths.prefix, "sub/");
            }
        }
    }
}

#[test]
fn branches_named_like_options_or_like_head_keep_their_names() {
    for name in ["--force", "a/b/c", "üñí-name--x", "a.b", "x@y", "sakuban/run-1", "main"] {
        let folder = Folder::new();
        let root = born(&folder);
        run(&root, &["update-ref", &format!("refs/heads/{name}"), "HEAD"]);
        run(&root, &["symbolic-ref", "HEAD", &format!("refs/heads/{name}")]);
        assert_eq!(repo_info(&root).unwrap().unwrap().branch.as_deref(), Some(name));
        assert_eq!(head_and_branch(repo_info(&root).unwrap()), old_head_and_branch(&root));
    }
    for reference in ["refs/tags/HEAD", "refs/heads/HEAD", "refs/remotes/HEAD", "refs/HEAD"] {
        let folder = Folder::new();
        let root = born(&folder);
        run(&root, &["update-ref", reference, "HEAD"]);
        for attached in [false, true] {
            if attached {
                run(&root, &["symbolic-ref", "HEAD", reference]);
            }
            let old = old_head_and_branch(&root);
            assert_eq!(head_and_branch(repo_info_uncached(&root).unwrap()), old, "{reference}");
            assert_eq!(head_and_branch(repo_info(&root).unwrap()), old, "{reference}");
            let tree = run(&root, &["rev-parse", &format!("{}^{{tree}}", old.0.as_ref().unwrap())]);
            assert_eq!(head_tree_and_branch(&root).unwrap(), HeadTree { head: old.0.unwrap(), tree, branch: old.1 }, "{reference}");
        }
    }
}

#[test]
fn one_call_tells_the_head_tree_and_branch_of_a_snapshot() {
    for state in ["born", "detached", "worktree", "mid-merge"] {
        let folder = Folder::new();
        let root = in_state(&folder, state);
        let (head, branch) = old_head_and_branch(&root);
        let tree = run(&root, &["rev-parse", "HEAD^{tree}"]);
        assert_eq!(head_tree_and_branch(&root).unwrap(), HeadTree { head: head.unwrap(), tree, branch }, "{state}");
    }
    let folder = Folder::new();
    let error = head_tree_and_branch(&in_state(&folder, "unborn")).unwrap_err();
    assert!(error.to_string().starts_with("git rev-parse failed: "), "{error}");
}

#[test]
fn the_author_is_read_in_one_call_whatever_the_shape_of_the_settings() {
    let shapes = [
        "",
        "[user]\n\tname = Local Name\n",
        "[user]\n\temail = local@example.com\n",
        "[user]\n\tname = Ünïcode Nàme\n\temail = ünï@example.com\n",
        "[user]\n\tname = \n\temail = local@example.com\n",
        "[user]\n\tname = \"   \"\n",
        "[user]\n\tname = First\n\tname = Second\n",
        "[user]\n\tname = Local\n[user]\n\tname\n",
        "[USER]\n\tNAME = Shouting\n",
        "[user]\n\tname = \"Multi\\nLine\"\n",
        "[user]\n\tname = Before\n[include]\n\tpath = ../included\n",
        "[include]\n\tpath = ../included\n[user]\n\tname = After\n",
        "[includeIf \"onbranch:main\"]\n\tpath = ../included\n",
        "[includeIf \"onbranch:elsewhere\"]\n\tpath = ../included\n",
        "[user \"other\"]\n\tname = Not this one\n",
    ];
    for shape in shapes {
        let folder =
            Folder::holding(&[("repository/spec.md", "# A\n"), ("repository/included", "[user]\n\tname = Included\n\temail = included@example.com\n")]);
        let root = folder.join("repository");
        run(&root, &["init", "-q", "-b", "main", "--template="]);
        let config = root.join(".git/config");
        fs::write(&config, fs::read_to_string(&config).unwrap() + shape).unwrap();
        let old =
            |key: &str| Some(plain(&root, &["config", "--get", key])).filter(|done| done.success()).map(|done| done.text().trim_end_matches('\n').to_owned());
        let identity = UserIdentity { name: old("user.name"), email: old("user.email") };
        assert_eq!(user_identity(&root).unwrap(), identity, "{shape:?}");
        let missing = |value: &Option<String>| value.as_deref().unwrap_or("").trim().is_empty();
        let mut expected = Vec::new();
        for (key, fallback, gone) in [("NAME", "Sakuban", missing(&identity.name)), ("EMAIL", "sakuban@localhost", missing(&identity.email))] {
            if gone {
                expected.extend([(format!("GIT_AUTHOR_{key}"), fallback.to_owned()), (format!("GIT_COMMITTER_{key}"), fallback.to_owned())]);
            }
        }
        assert_eq!(commit_identity_env(&root).unwrap(), expected, "{shape:?}");
    }
}

#[test]
fn refs_are_found_by_their_whole_name() {
    let refs = [
        "refs/heads/sakuban",
        "refs/heads/sakuban-runs",
        "refs/heads/sakuban/foo",
        "refs/heads/sakuban-runs-old",
        "refs/heads/other",
        "refs/tags/sakuban",
        "--bogus",
    ];
    let presents: [&[&str]; 7] = [&[], &refs[..1], &refs[1..2], &refs[..2], &refs[2..3], &refs[3..4], &refs[5..6]];
    for present in presents {
        let folder = Folder::new();
        let root = born(&folder);
        for name in present {
            run(&root, &["update-ref", name, "HEAD"]);
        }
        assert_eq!(existing_refs(&root, &refs).unwrap().into_iter().collect::<Vec<_>>(), present, "{present:?}");
    }
    assert!(existing_refs(Path::new("/"), &refs).unwrap().is_empty());
    assert!(existing_refs(Path::new("/no/such/folder"), &[]).unwrap().is_empty());
}

fn same_as_a_fresh_look(root: &Path) -> Option<RepoInfo> {
    let fresh = repo_info_uncached(root).unwrap();
    assert_eq!(repo_info(root).unwrap(), fresh);
    assert_eq!(repository_paths(root).unwrap(), fresh.as_ref().map(|repo| repo.paths.clone()));
    fresh
}

#[test]
fn what_is_known_of_a_repository_matches_a_fresh_look_after_any_changes_to_it() {
    let mut dice = Dice::new(3);
    for _ in 0..12 {
        let folder = Folder::holding(&[("spec.md", "# A\n")]);
        let root = folder.path();
        for step in 0..5 {
            match *dice.pick(&["init", "commit", "branch", "remove", "bare", "unbare", "merge"]) {
                "init" => drop(attempt_git(root, &["init", "-q", "-b", "main", "--template="])),
                "commit" => {
                    write(&root.join("spec.md"), &format!("# A\n\nChange {step}.\n"));
                    attempt_git(root, &["add", "-A"]);
                    attempt_git(root, &["-c", "user.name=A", "-c", "user.email=a@example.com", "commit", "-q", "-m", "change"]);
                }
                "branch" => drop(attempt_git(root, &["checkout", "-q", "-b", &format!("branch-{step}")])),
                "remove" => drop(fs::remove_dir_all(root.join(".git"))),
                "bare" => drop(attempt_git(root, &["config", "core.bare", "true"])),
                "unbare" => drop(attempt_git(root, &["config", "core.bare", "false"])),
                _ if root.join(".git").exists() => fs::write(root.join(".git/MERGE_HEAD"), "x").unwrap(),
                _ => {}
            }
            same_as_a_fresh_look(root);
        }
    }
}

#[test]
fn known_paths_are_let_go_when_git_would_find_another_repository() {
    let folder = Folder::new();
    let root = born(&folder);
    let inner = root.join("sub");
    write(&inner.join("spec.md"), "# B\n");
    assert_eq!(same_as_a_fresh_look(&inner).unwrap().paths.prefix, "sub/");
    run(&inner, &["init", "-q", "-b", "nested", "--template="]);
    assert_eq!(same_as_a_fresh_look(&inner).unwrap().paths.prefix, "");
    fs::remove_dir_all(&inner).unwrap();
    assert_eq!(same_as_a_fresh_look(&inner), None);

    let (first, second) = (folder.join("first"), folder.join("second"));
    for tree in [&first, &second] {
        run(&root, &["worktree", "add", "-q", "--detach", "--", tree.to_str().unwrap(), "HEAD"]);
    }
    let before = same_as_a_fresh_look(&second).unwrap();
    assert_eq!(before.paths.common_dir, root.join(".git"));
    fs::copy(first.join(".git"), second.join(".git")).unwrap();
    assert_ne!(same_as_a_fresh_look(&second).unwrap().paths.git_dir, before.paths.git_dir);
    fs::remove_file(second.join(".git")).unwrap();
    assert_eq!(same_as_a_fresh_look(&second), None);

    let link = folder.join("link");
    symlink(&root, &link).unwrap();
    assert_eq!(same_as_a_fresh_look(&link).unwrap().paths.toplevel, root);
    fs::remove_file(&link).unwrap();
    symlink(&first, &link).unwrap();
    assert_eq!(same_as_a_fresh_look(&link).unwrap().paths.toplevel, first);

    run(&root, &["config", "core.bare", "true"]);
    assert_eq!(same_as_a_fresh_look(&root), None);
    run(&root, &["config", "core.bare", "false"]);
    assert!(same_as_a_fresh_look(&root).is_some());
}

#[test]
fn a_call_keeps_output_errors_and_the_exit_code_apart() {
    let ws = Workspace::new();
    let done = plain(&ws.root, &["rev-parse", "--verify", "refs/heads/missing"]);
    assert_eq!((done.stdout.as_slice(), done.stderr.as_str(), done.code), (b"".as_slice(), "fatal: Needed a single revision\n", 128));
    let id = git(&ws.root, &["hash-object", "--stdin"], &GitOptions { input: Some("text\n"), env: &[] }).unwrap();
    assert_eq!(id.text(), "8e27be7d6154a1f68ea9160ef0e18691d20560dc\n");
    let asked = [("GIT_AUTHOR_NAME", Some("Someone")), ("LC_ALL", None)];
    let who = git(&ws.root, &["var", "GIT_AUTHOR_IDENT"], &GitOptions { input: None, env: &asked }).unwrap();
    assert!(who.text().starts_with("Someone <"), "{}", who.text());
    assert_eq!(git_ok(&ws.root, &["log", "--format=%s"]).unwrap(), "Initial");
}

#[test]
fn a_refusal_names_the_command_and_a_git_that_cannot_start_is_told_apart() {
    let ws = Workspace::new();
    let refused = git_ok(&ws.root, &["-c", "core.hooksPath=/dev/null", "--literal-pathspecs", "checkout", "nowhere"]).unwrap_err();
    assert_eq!(refused.to_string(), "git checkout failed: error: pathspec 'nowhere' did not match any file(s) known to git");
    let silent = git_ok(&ws.root, &["rev-parse", "--verify", "--quiet", "refs/heads/nowhere"]).unwrap_err();
    assert_eq!(silent.to_string(), "git rev-parse failed: exit 1");
    let missing = git_ok(&ws.root.join("nowhere"), &["status"]).unwrap_err();
    assert!(git_is_missing(&missing) && !git_is_missing(&refused), "{missing}");
    assert_eq!(repo_info(&ws.root.join("nowhere")).unwrap(), None);
    assert_eq!(repository_paths(&ws.root.join("nowhere")).unwrap(), None);
}

#[test]
fn a_command_that_meets_another_git_s_lock_waits_for_it_and_any_other_refusal_is_final() {
    let ws = Workspace::new();
    let lock = ws.root.join(".git/index.lock");
    ws.write("spec/03-new.md", "# New\n");
    fs::write(&lock, "").unwrap();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            std::thread::sleep(Duration::from_millis(150));
            fs::remove_file(&lock).unwrap();
        });
        git_retry(&ws.root, &["add", "-A"], &GitOptions::default()).unwrap();
    });
    assert_eq!(ws.git(&["diff", "--cached", "--name-only"]), "spec/03-new.md");
    let started = std::time::Instant::now();
    assert!(git_retry(&ws.root, &["add", "nowhere"], &GitOptions::default()).is_err());
    assert!(started.elapsed() < Duration::from_millis(100));
}

#[test]
fn writes_to_one_repository_take_turns() {
    let ws = Workspace::new();
    std::thread::scope(|scope| {
        for number in 0..6 {
            let (ws, name) = (&ws, format!("branch-{number}"));
            scope.spawn(move || {
                with_repo_lock(&ws.root.join(".git"), || {
                    write(&ws.root.join("src").join(&name), &name);
                    git_ok(&ws.root, &["add", "-A"]).unwrap();
                    git_ok(&ws.root, &["commit", "-q", "-m", &name]).unwrap();
                });
            });
        }
    });
    assert_eq!(ws.git(&["rev-list", "--count", "HEAD"]), "7");
}

#[test]
fn blobs_come_back_in_the_order_asked_with_nothing_for_what_is_not_there() {
    let ws = Workspace::holding(&[("spec/a.md", "# A\n"), ("spec/empty.md", ""), ("spec/wide.md", "ünï 中\n\nno newline")]);
    fs::write(ws.root.join("spec/raw.md"), b"a\xffb\n").unwrap();
    ws.commit("raw");
    let wanted =
        ["HEAD:spec/a.md", "HEAD:nowhere.md", "HEAD:spec", "HEAD:spec/wide.md", "HEAD:spec/empty.md", "HEAD:with space", "HEAD:spec/raw.md"].map(String::from);
    let found = read_blobs(&ws.root, &wanted).unwrap();
    assert_eq!(found, [Some("# A\n"), None, None, Some("ünï 中\n\nno newline"), Some(""), None, Some("a\u{fffd}b\n")].map(|text| text.map(String::from)));
    assert_eq!(read_blobs(Path::new("/no/such/folder"), &[]).unwrap(), Vec::<Option<String>>::new());
    assert!(matches!(read_blobs(Path::new("/"), &wanted), Err(ApiError::Failed(text)) if text.starts_with("git cat-file failed: ")));
}

#[test]
fn one_status_call_names_the_same_uncommitted_chapters_as_the_whole_read() {
    let mut dice = Dice::new(4);
    let ws = Workspace::holding(&[
        ("spec/01-a.md", "# A\n\nLong enough to be seen as renamed.\n"),
        ("spec/02-b.md", "# B\n"),
        ("spec/part/03-c.MD", "# C\n"),
        ("spec/note.txt", "x\n"),
        ("src/a.md", "x\n"),
    ]);
    for step in 0..40 {
        let names: Vec<_> = ws.git(&["ls-files", "-c", "-o", "-z", "spec"]).split('\0').filter(|name| ws.root.join(name).is_file()).map(String::from).collect();
        let fresh = format!("spec/{}{step} ünï \t.md", dice.word("ab-", 3));
        match (dice.below(6), names.is_empty()) {
            (0, _) | (_, true) => ws.write(&fresh, "# New\n"),
            (1, _) => ws.write(dice.pick(&names).trim_start_matches('/'), &format!("# Changed {step}\n")),
            (2, _) => fs::remove_file(ws.root.join(dice.pick(&names))).unwrap(),
            (3, _) => fs::rename(ws.root.join(dice.pick(&names)), ws.root.join(&fresh)).unwrap(),
            (4, _) => drop(ws.git(&["add", "-A"])),
            _ => ws.commit("some"),
        }
        let (repo, state) = worktree_status(&ws.ctx).unwrap().unwrap();
        assert_eq!(Some(&repo), repo_info(&ws.root).unwrap().as_ref());
        assert_eq!(Some(state), read_git_state(&ws.ctx, Some(&repo)).unwrap());
    }
}

#[test]
fn uncommitted_chapters_are_named_below_the_specification_folder_only() {
    let ws = Workspace::holding(&[("app/spec/01-a.md", "# A\n"), ("app/spec/02-b.md", "# B\n\nA text to follow.\n"), ("spec/x.md", "x\n")]);
    let app = Workspace::without_repository(&[]);
    let ctx = sakuban_engine::Context::open(&ws.root.join("app"), Some(&app.home), super::support::quiet()).unwrap();
    ws.write("app/spec/01-a.md", "changed\n");
    ws.write("app/other.md", "x\n");
    ws.write("spec/x.md", "changed\n");
    ws.write("app/spec/\u{ff5e}.md", "x\n");
    ws.write("app/spec/𠀀.md", "x\n");
    ws.git(&["mv", "app/spec/02-b.md", "app/spec/03-c.md"]);
    let (repo, state) = worktree_status(&ctx).unwrap().unwrap();
    assert_eq!(repo.paths.prefix, "app/");
    assert_eq!(state.dirty_spec_files, ["01-a.md", "02-b.md", "03-c.md", "𠀀.md", "\u{ff5e}.md"]);
    assert_eq!(read_git_state(&ctx, Some(&repo)).unwrap(), Some(state));
    assert_eq!(read_git_state(&ctx, None).unwrap(), None);
    assert_eq!(worktree_status(&app.ctx).unwrap(), None);
}

#[test]
fn a_chapter_replaced_by_one_of_the_same_size_and_second_reads_as_changed() {
    let ws = Workspace::holding(&[("spec/01-a.md", "# A\n\nAAAA\n")]);
    let chapter = ws.root.join("spec/01-a.md");
    let old = SystemTime::now() - Duration::from_secs(10);
    let backdate = |path: &Path| fs::File::options().write(true).open(path).unwrap().set_modified(old).unwrap();
    backdate(&chapter);
    ws.git(&["update-index", "-q", "--refresh"]);
    ws.write("spec/.replacement", "# A\n\nBBBB\n");
    backdate(&ws.root.join("spec/.replacement"));
    fs::rename(ws.root.join("spec/.replacement"), &chapter).unwrap();
    assert_eq!(worktree_status(&ws.ctx).unwrap().unwrap().1.dirty_spec_files, ["01-a.md"]);
}

#[test]
fn the_mark_of_a_repository_changes_with_anything_that_decides_whether_runs_can_start() {
    let ws = Workspace::uncommitted(&[("spec/01-a.md", "# A\n")]);
    let look = || {
        let repo = repo_info(&ws.root).unwrap();
        (repository_mark(&ws.root, repo.as_ref().map(|repo| &repo.paths)), repo)
    };
    let mut seen = vec![look().0];
    let mut changed = |what: &str| {
        let (mark, repo) = look();
        assert_eq!(mark, repository_mark(&ws.root, repo.as_ref().map(|repo| &repo.paths)), "{what} settles");
        assert!(!seen.contains(&mark), "{what}");
        seen.push(mark);
    };
    ws.commit("first");
    changed("a commit");
    ws.git(&["checkout", "-q", "-b", "other"]);
    changed("a branch");
    ws.git(&["checkout", "-q", "--detach"]);
    changed("a detached head");
    ws.git(&["pack-refs", "--all"]);
    changed("packed refs");
    fs::write(ws.root.join(".git/MERGE_HEAD"), "x").unwrap();
    changed("a merge");
    fs::rename(ws.root.join(".git"), ws.home.join("git")).unwrap();
    changed("no repository");
    fs::rename(ws.home.join("git"), ws.root.join(".git")).unwrap();
    assert_ne!(repository_mark(&ws.root, None), seen[6]);
}

const COUNTING: &str = "SAKUBAN_COUNTING_IN";

fn counted(what: &str) -> Vec<String> {
    let ws = Workspace::new();
    let real = String::from_utf8(Command::new("sh").args(["-c", "command -v git"]).output().unwrap().stdout).unwrap();
    let (shim, log) = (ws.home.join("bin/git"), ws.home.join("calls"));
    write(&shim, &format!("#!/bin/sh\nprintf '%s\\n' \"$*\" >> '{}'\nexec '{}' \"$@\"\n", log.display(), real.trim()));
    fs::set_permissions(&shim, fs::Permissions::from_mode(0o755)).unwrap();
    let path = format!("{}:{}", shim.parent().unwrap().display(), std::env::var("PATH").unwrap());
    let child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "files::git::the_counted_child", "--nocapture"])
        .env("PATH", path)
        .env(COUNTING, format!("{what}\n{}\n{}", ws.root.display(), ws.home.display()))
        .output()
        .unwrap();
    assert!(child.status.success(), "{}", String::from_utf8_lossy(&child.stdout));
    fs::read_to_string(&log).unwrap().lines().map(String::from).collect()
}

#[test]
fn the_counted_child() {
    let Ok(asked) = std::env::var(COUNTING) else { return };
    let mut asked = asked.lines();
    let (what, root, home) = (asked.next().unwrap(), PathBuf::from(asked.next().unwrap()), PathBuf::from(asked.next().unwrap()));
    let ctx = sakuban_engine::Context::open(&root, Some(&home), super::support::quiet()).unwrap();
    match what {
        "paths" => (0..5).for_each(|_| drop(repository_paths(&root).unwrap().unwrap())),
        "info" => (0..3).for_each(|_| drop(repo_info(&root).unwrap().unwrap())),
        "status" => (0..3).for_each(|_| drop(worktree_status(&ctx).unwrap().unwrap())),
        "snapshot" => drop(head_tree_and_branch(&root).unwrap()),
        "identity" => drop(commit_identity_env(&root).unwrap()),
        "blobs" => drop(read_blobs(&root, &["HEAD:spec/01-intro.md", "HEAD:spec/02-other.md"].map(String::from)).unwrap()),
        other => panic!("{other}"),
    }
}

#[test]
fn git_is_asked_once_for_each_question_and_never_for_what_is_known() {
    let commands = |what: &str| counted(what).iter().map(|call| call.split(' ').next().unwrap().to_owned()).collect::<Vec<_>>();
    assert_eq!(commands("paths"), ["rev-parse"]);
    assert_eq!(commands("info"), ["rev-parse"; 3]);
    assert_eq!(commands("status"), ["rev-parse", "status", "status", "status"]);
    assert_eq!(commands("snapshot"), ["rev-parse"]);
    assert_eq!(commands("identity"), ["config"]);
    assert_eq!(commands("blobs"), ["cat-file"]);
}

#[test]
fn paths_say_where_a_worktree_s_repository_is() {
    let folder = Folder::new();
    let other = in_state(&folder, "worktree");
    let root = folder.join("repository");
    let expected = RepoPaths { toplevel: other.clone(), common_dir: root.join(".git"), git_dir: root.join(".git/worktrees/other"), prefix: String::new() };
    assert_eq!(repository_paths(&other).unwrap(), Some(expected));
}
