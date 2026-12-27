use std::fs;
use std::path::{Path, PathBuf};

use sakuban_core::{DiffScope, Run};
use serde_json::{Value, json};

use super::bench::{Bench, Runs, shell, target, wait_until};
use crate::files::support::{git, write};

const APP: &str = "git init -q; git config user.name C; git config user.email c@example.com; echo '*.txt filter=x' > .gitattributes; echo aaaa > main.txt; \
                   git add -A; git commit -q -m one; git commit -q --allow-empty -m two";

fn programs(log: &Path) -> String {
    let ran = |name: &str| format!("touch {}/ran-{name}", log.display());
    [
        ("core.fsmonitor", format!("{}; false", ran("monitor"))),
        ("filter.x.clean", format!("{}; cat", ran("clean"))),
        ("filter.x.process", format!("{}; false", ran("process"))),
        ("core.hooksPath", format!("{}/hooks", log.display())),
        ("diff.external", ran("diff")),
        ("remote.origin.url", log.display().to_string()),
        ("remote.origin.promisor", "true".into()),
        ("remote.origin.uploadpack", ran("fetch")),
        ("extensions.partialClone", "origin".into()),
    ]
    .iter()
    .map(|(name, value)| format!("git config {name} '{value}'; "))
    .collect()
}

fn ran(bench: &Bench) -> Vec<String> {
    let names = fs::read_dir(&bench.log).unwrap().map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned());
    names.filter(|name| name.starts_with("ran-")).collect()
}

fn tree(run: &Run) -> &Path {
    Path::new(run.worktree_path.as_ref().unwrap())
}

fn an_agent(script: &str, scripts: &Value) -> (Bench, Runs, Run) {
    let script = format!(
        "L=$(cd ../../../log && pwd); touch $L/ready; while [ ! -e $L/traps ]; do sleep 0.01; done; {script}; touch $L/made; while [ ! -e $L/end ]; do sleep 0.01; done"
    );
    let agents = json!({ "mine": { "label": "Mine", "command": shell(&script), "prompt": "stdin", "parser": "text" } });
    let bench = Bench::with(json!({ "agents": agents, "scripts": scripts }), json!({}));
    fs::create_dir_all(bench.log.join("hooks")).unwrap();
    for hook in ["post-checkout", "post-commit", "pre-commit", "post-index-change", "reference-transaction"] {
        crate::files::support::program(&bench.log.join("hooks").join(hook), &format!("#!/bin/sh\ntouch {}/ran-hook\n", bench.log.display()));
    }
    let runs = bench.engine();
    let run = runs.many(&[target("mine", None)]).remove(0);
    write(&bench.log.join("traps"), &programs(&bench.log));
    wait_until("the repository to be made", || bench.log.join("made").exists());
    (bench, runs, run)
}

const TRAPS: &str = "sh $L/traps";
const LOST: &str = "one=$(git rev-parse HEAD~1); rm -f .git/objects/$(echo $one | cut -c1-2)/$(echo $one | cut -c3-)";
const DIRTY: &str = "sleep 1; echo bbbb > main.txt";

#[test]
fn no_program_named_by_a_repository_the_agent_made_is_ever_started() {
    let linked = "printf '[submodule \"app\"]\\n path = app\\n url = x\\n ignore = none\\n' > .gitmodules; git add -A 2>/dev/null; git commit -q -m link";
    for (between, scripts) in [("true", json!({})), (linked, json!({})), (linked, json!({ "check": shell("echo x > junk.txt") }))] {
        for harm in ["true", LOST] {
            let script = format!("mkdir app; (cd app; {APP}); {between}; (cd app; {TRAPS}; {harm}; {DIRTY})");
            let (bench, runs, run) = an_agent(&script, &scripts);
            let _ = runs.diff(&run.id, None, DiffScope::All, None);
            assert_eq!(ran(&bench), Vec::<String>::new(), "while the agent works");
            bench.allow("end");
            runs.done(&run.id);
            assert_eq!(ran(&bench), Vec::<String>::new(), "when the run ended");
            assert!(runs.remove_worktree(&run.id).is_err());
            assert_eq!(ran(&bench), Vec::<String>::new(), "when it was to be removed");
            runs.delete_run(&run.id).unwrap();
            assert_eq!(ran(&bench), Vec::<String>::new(), "when it was deleted");
        }
    }
}

#[test]
fn no_program_named_by_a_repository_in_place_of_the_worktrees_own_is_ever_started() {
    let (bench, runs, run) = an_agent(&format!("mv .git $L/own-git; {APP}; {TRAPS}; {DIRTY}"), &json!({}));
    let shown = runs.diff(&run.id, None, DiffScope::All, None);
    assert_eq!(ran(&bench), Vec::<String>::new(), "{shown:?}");
    bench.allow("end");
    runs.done(&run.id);
    assert!(runs.remove_worktree(&run.id).is_err());
    assert_eq!(ran(&bench), Vec::<String>::new());
    assert!(tree(&run).join("main.txt").exists());
    let own: PathBuf = bench.log.join("own-git");
    assert!(git(&bench.root, &["worktree", "list"]).contains(&run.id) && own.exists());
}
