use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex};

use sakuban_core::{IsolationMode, Run, RunIsolation};
use sakuban_engine::Fallible;
use sakuban_engine::agents::LaunchIsolation;
use sakuban_engine::context::Context;
use sakuban_engine::git::{RepoPaths, repository_paths};
use sakuban_engine::places::{PlaceLaunch, Places, Presence, RealPlaces, checkout_guards, deny_rules, host_of, leftovers_message, place_name, remote_hosts};
use serde_json::{Value, json};

use super::adapters::{answer, compare, none_wrong, place};
use super::detection::{as_the_child, in_a_process_of_its_own, replaced};
use super::golden::{list, packed, read};
use crate::files::support::Folder;

const RUN: &str = "sakuban-20260102-030405678-abc123";
const COMMITTED_AT: [(&str, &str); 2] = [("GIT_AUTHOR_DATE", "2026-01-02T03:04:05Z"), ("GIT_COMMITTER_DATE", "2026-01-02T03:04:05Z")];

fn shell(here: &Path, script: &str) -> String {
    let done = Command::new("/bin/sh").args(["-c", script]).current_dir(here).envs(COMMITTED_AT).output().unwrap();
    assert!(done.status.success(), "{script}\n{}", String::from_utf8_lossy(&done.stderr));
    String::from_utf8(done.stdout).unwrap()
}

fn set_rules(here: &Path, rules: &Value) {
    for tool in ["docker", "sbx"] {
        fs::write(here.join(format!("rules.{tool}")), format!("{}\n", rules[tool].as_str().unwrap_or_default())).unwrap();
    }
}

fn mode(path: &Path) -> u32 {
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

fn names_in(folder: &Path) -> Value {
    let mut names: Vec<String> = match fs::read_dir(folder) {
        Ok(entries) => entries.map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned()).collect(),
        Err(_) => return Value::Null,
    };
    names.sort();
    json!(names)
}

fn launched(launch: PlaceLaunch) -> Value {
    let argv = launch.wrap.argv(&["pi", "--mode", "json"].map(str::to_owned));
    let (isolation, extension) = match &launch.isolation {
        LaunchIsolation::Container { extension_file, session_dir } => (json!({ "mode": "container", "sessionDir": session_dir }), Some(extension_file)),
        LaunchIsolation::Sandbox => (json!({ "mode": "sandbox" }), None),
        LaunchIsolation::Off { .. } => panic!("a place that is no place"),
    };
    let extension = extension.map(|file| {
        let (folder, name) = (file.parent().unwrap(), file.to_string_lossy());
        let (start, hash) = name.strip_suffix(".ts").unwrap().rsplit_once('-').unwrap();
        assert!(hash.len() == 16 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()), "{name}");
        json!({
            "source": packed(&fs::read_to_string(file).unwrap()),
            "mode": mode(file),
            "folderMode": mode(folder),
            "name": format!("{start}-<hash>.ts"),
            "beside": fs::read_dir(folder).unwrap().count(),
        })
    });
    let cwd_mode = extension.is_some().then(|| mode(&launch.cwd));
    json!({ "isolation": isolation, "extension": extension, "cwd": launch.cwd, "cwdMode": cwd_mode, "env": launch.env, "argv": argv, "place": launch.place })
}

struct Playing<'a> {
    ctx: &'a Context,
    repo: &'a RepoPaths,
    run: &'a Run,
    scenario: &'a Value,
    told: RefCell<Vec<String>>,
    landed: RefCell<Option<String>>,
}

impl Playing<'_> {
    fn take(&self, step: &Value, isolation: &RunIsolation) -> Value {
        let Self { ctx, repo, run, scenario, told, landed } = self;
        let nothing = |()| Value::Null;
        if let Some(prefix) = step["prepare"].as_str() {
            return answer(RealPlaces.prepare(ctx, repo, run, isolation, Path::new("/opt/pi"), prefix), launched);
        }
        match step.as_str().unwrap() {
            "make" => {
                let mode = if scenario["mode"] == "sandbox" { IsolationMode::Sandbox } else { IsolationMode::Container };
                let program = scenario["program"].as_str().unwrap_or("pi");
                answer(RealPlaces.make(ctx, repo, run, mode, program, &|text| told.borrow_mut().push(text.into())), |made| json!(made))
            }
            "collect" => answer(
                {
                    let collected = RealPlaces.collect(ctx, repo, run, isolation, landed.borrow().as_deref());
                    collected.inspect(|collected| *landed.borrow_mut() = Some(collected.head.clone()))
                },
                |collected| json!({ "head": collected.head, "committed": collected.committed, "warning": collected.warning }),
            ),
            "exists" => json!({ "value": RealPlaces.presence(ctx, isolation) == Presence::There }),
            "presence" => match RealPlaces.presence(ctx, isolation) {
                Presence::There => json!("there"),
                Presence::Gone => json!("gone"),
                Presence::Unanswered(why) => json!({ "unanswered": why }),
            },
            "stop" => answer(RealPlaces.stop(ctx, isolation), nothing),
            "remove" => answer(RealPlaces.remove(ctx, isolation), nothing),
            other => panic!("{other}"),
        }
    }
}

fn calls(here: &Path) -> Vec<Vec<String>> {
    let log = fs::read_to_string(here.join("calls")).unwrap_or_default();
    log.split_terminator('\u{1e}').map(|call| call.split('\u{1f}').map(str::to_owned).collect()).collect()
}

fn received(here: &Path) -> BTreeSet<String> {
    let log = fs::read_to_string(here.join("received")).unwrap_or_default();
    let of_the_shell = ["PWD", "OLDPWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"];
    log.lines().filter(|name| !of_the_shell.contains(name)).map(str::to_owned).collect()
}

#[test]
#[ignore = "runs in the process another test starts"]
fn a_scenario() {
    as_the_child(|here, scenario| {
        shell(here, scenario["setup"].as_str().unwrap());
        place(here, &json!({ "tools/docker": scenario["docker"], "tools/sbx": scenario["sbx"], "home/config.json": scenario["config"] }));
        if let Some(script) = scenario["shell"].as_str() {
            shell(here, script);
        }
        set_rules(here, &scenario["rules"]);
        let ctx = Context::open(&here.join("workspace"), Some(&here.join("home")), Arc::new(|_| {})).unwrap();
        let repo = repository_paths(&ctx.root).unwrap().unwrap();
        let mut run: Run = serde_json::from_value(scenario["run"].clone()).unwrap();
        if scenario["basedOnMain"] == true {
            run.base_commit = Some(shell(here, "git -C workspace rev-parse main").trim().to_owned());
        }
        let playing = Playing { ctx: &ctx, repo: &repo, run: &run, scenario, told: RefCell::default(), landed: RefCell::default() };
        let mut isolation = match scenario["mode"].as_str() {
            Some("sandbox") => RunIsolation::Sandbox { sandbox: RUN.into() },
            _ => RunIsolation::Container { volume: RUN.into(), image: "node:24-bookworm".into() },
        };
        let mut answers = Vec::new();
        for step in list(&scenario["steps"]) {
            if let Some(script) = step["shell"].as_str() {
                shell(here, script);
            } else if step["rules"].is_object() {
                set_rules(here, &step["rules"]);
            } else if step["stored"].is_object() {
                isolation = serde_json::from_value(step["stored"].clone()).unwrap();
            } else {
                answers.push(playing.take(step, &isolation));
            }
        }
        let ran: Vec<Value> = list(&names_in(here)).iter().filter(|name| name.as_str().unwrap().ends_with("-ran")).cloned().collect();
        let (state, told) = (names_in(&ctx.state_dir), playing.told.take());
        let end = shell(here, scenario["end"].as_str().unwrap());
        json!({ "answers": answers, "told": told, "calls": calls(here), "received": received(here), "ran": ran, "state": state, "end": end, "folder": ctx.state_dir })
    });
}

fn environment(here: &Path) -> BTreeMap<String, String> {
    let below = |path: &str| here.join(path).to_string_lossy().into_owned();
    let set = [
        ("PATH", below("path")),
        ("HOME", below("author")),
        ("TMPDIR", below("tmp")),
        ("LANG", "C".into()),
        ("DOCKER_HOST", "unix:///nowhere".into()),
        ("XDG_CONFIG_HOME", below("author/xdg")),
        ("GIT_CONFIG_NOSYSTEM", "1".into()),
        ("SECRET_TOKEN", "not for tools".into()),
        ("ANTHROPIC_API_KEY", "not for tools".into()),
    ];
    set.map(|(key, value)| (key.to_owned(), value)).into()
}

fn as_told_now(old: &Value) -> Value {
    let words = [
        ("ENOENT: no such file or directory, posix_spawn '<here>/tools/none'", "<here>/tools/none: No such file or directory (os error 2)"),
        ("git core.hooksPath=/dev/null failed: fatal: couldn't find", "git fetch failed: fatal: couldn't find"),
        ("git core.hooksPath=/dev/null failed: fatal: '<here>/sbx", "git fetch failed: fatal: '<here>/sbx"),
    ];
    let mut told = words.iter().fold(old.clone(), |old, (before, now)| replaced(&old, before, now));
    for answer in told["answers"].as_array_mut().unwrap() {
        if answer["error"].as_str().is_some_and(|error| error.starts_with("The run record names an unexpected") && answer["step"] == "exists") {
            *answer = json!({ "value": false, "step": "exists" });
        }
    }
    told
}

fn any_bundle(text: &str) -> String {
    let mut parts = text.split("/bundle-");
    let mut named = parts.next().unwrap().to_owned();
    for part in parts {
        named.push_str("/bundle-any");
        named.push_str(part.find('/').map_or(part, |end| &part[end..]));
    }
    named
}

fn with_steps(said: &Value, steps: &[Value]) -> Value {
    let mut said = said.clone();
    let asked = steps.iter().filter(|step| step.is_string() || step["prepare"].is_string());
    for (answer, step) in said["answers"].as_array_mut().unwrap().iter_mut().zip(asked) {
        answer["step"] = step.clone();
    }
    said
}

fn link_tools(golden: &Value, here: &Path) {
    for name in list(&golden["linked"]).iter().map(|name| name.as_str().unwrap()) {
        let real = ["/usr/bin", "/bin"].map(|folder| Path::new(folder).join(name)).into_iter().find(|file| file.exists()).unwrap();
        place(here, &json!({ format!("path/{name}"): format!("#!/bin/sh\nexec {} \"$@\"\n", real.display()) }));
    }
}

fn said(golden: &Value, scenario: &Value) -> Value {
    let folder = Folder::new();
    let here = folder.path().to_string_lossy().into_owned();
    link_tools(golden, folder.path());
    let mut given = golden.clone();
    given.as_object_mut().unwrap().extend(replaced(scenario, "<here>", &here).as_object().unwrap().clone());
    given.as_object_mut().unwrap().remove("scenarios");
    let new = in_a_process_of_its_own("places::a_scenario", folder.path(), &given, &environment(folder.path()));
    let state = new["folder"].as_str().unwrap().to_owned();
    serde_json::from_str(&any_bundle(&replaced(&replaced(&new, &state, "<state>"), &here, "<here>").to_string())).unwrap()
}

const NOT_ANSWERED: [&str; 3] =
    ["the volume cannot be asked after", "the volume cannot be asked after and nothing is said", "the daemon is silent about the container"];

fn asks_whose(call: &Value) -> bool {
    list(call).iter().any(|arg| arg.as_str().unwrap().contains("Labels"))
}

fn play(golden: &Value, scenario: &Value) -> Vec<String> {
    let mut new = said(golden, scenario);
    new["calls"].as_array_mut().unwrap().retain(|call| !asks_whose(call));
    let steps = list(&scenario["steps"]);
    let (new, mut old, mut wrong) = (with_steps(&new, steps), as_told_now(&with_steps(&scenario["said"], steps)), Vec::new());
    if NOT_ANSWERED.contains(&scenario["name"].as_str().unwrap()) {
        let calls = old["calls"].as_array_mut().unwrap();
        calls.truncate(calls.len() - 3);
    }
    for part in ["answers", "calls"] {
        let (new, old) = (list(&new[part]), list(&old[part]));
        compare(&format!("{} {part}", scenario["name"]), &mut wrong, &json!(new.len()), &json!(old.len()));
        for (at, (new, old)) in new.iter().zip(old).enumerate() {
            compare(&format!("{} {part} {at}", scenario["name"]), &mut wrong, new, old);
        }
    }
    for part in ["told", "received", "ran", "state", "end"] {
        compare(&format!("{} {part}", scenario["name"]), &mut wrong, &new[part], &old[part]);
    }
    wrong
}

#[test]
fn places_make_the_same_calls_in_the_same_order_and_give_the_same_answers() {
    let golden = read("agents-places.json");
    let scenarios = list(&golden["scenarios"]);
    let (next, wrong) = (Mutex::new(scenarios.iter()), Mutex::new(Vec::new()));
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| {
                while let Some(scenario) = { next.lock().unwrap().next() } {
                    let found = play(&golden, scenario);
                    wrong.lock().unwrap().extend(found);
                }
            });
        }
    });
    none_wrong(&wrong.into_inner().unwrap(), scenarios.len());
}

const WORK: &str = "cd docker/volumes/*/repo && echo made > made.txt && mkdir kept && echo made > kept/in.txt && git add -A && git -c user.name=Agent -c user.email=agent@example.com commit -q -m made";

fn container_run(steps: Value, more: Value) -> Value {
    let golden = read("agents-places.json");
    let mut scenario = golden["scenarios"][0].clone();
    scenario["steps"] = steps;
    for (key, value) in more.as_object().unwrap() {
        match value {
            Value::Object(fields) => scenario[key].as_object_mut().unwrap().extend(fields.clone()),
            value => scenario[key] = value.clone(),
        }
    }
    said(&golden, &scenario)
}

struct Mismatch {
    what: &'static str,
    done: &'static str,
    refused: &'static str,
    kept: (&'static str, &'static str),
    undone: &'static str,
}

const MISMATCHES: [Mismatch; 13] = [
    Mismatch {
        what: "the worktree is on another branch",
        done: "cd tree && git checkout -q -b mine && echo mine >> packages/app/a.txt",
        refused: "the run’s worktree is on the branch mine and not on sakuban/intro-1",
        kept: ("git -C tree log -1 --format=%s mine; cat tree/packages/app/a.txt", "Initial\napp\nmine\n"),
        undone: "cd tree && git checkout -q packages/app/a.txt && git checkout -q sakuban/intro-1",
    },
    Mismatch {
        what: "the worktree is on no branch",
        done: "cd tree && git checkout -q --detach && echo mine > mine.txt && git add mine.txt && git commit -q -m mine",
        refused: "the run’s worktree is on no branch and not on sakuban/intro-1",
        kept: ("git -C tree log -1 --format=%s", "mine\n"),
        undone: "git -C tree checkout -q sakuban/intro-1",
    },
    Mismatch {
        what: "a file was edited",
        done: "echo mine >> tree/packages/app/a.txt",
        refused: "files were changed in the run’s worktree: packages/app/a.txt",
        kept: ("cat tree/packages/app/a.txt", "app\nmine\n"),
        undone: "git -C tree checkout -q packages/app/a.txt",
    },
    Mismatch {
        what: "a new file was staged",
        done: "echo mine > tree/mine.txt && git -C tree add mine.txt",
        refused: "files were changed in the run’s worktree: mine.txt",
        kept: ("cat tree/mine.txt", "mine\n"),
        undone: "git -C tree reset -q",
    },
    Mismatch {
        what: "a new file is where the work has one",
        done: "echo mine > tree/made.txt",
        refused: "files in the run’s worktree are in the way of the work: made.txt",
        kept: ("cat tree/made.txt", "mine\n"),
        undone: "rm tree/made.txt",
    },
    Mismatch {
        what: "an ignored file is where the work has one",
        done: "echo made.txt >> workspace/.git/info/exclude && echo mine > tree/made.txt",
        refused: "files in the run’s worktree are in the way of the work: made.txt",
        kept: ("cat tree/made.txt", "mine\n"),
        undone: "rm tree/made.txt",
    },
    Mismatch {
        what: "a folder is where the work has a file",
        done: "mkdir tree/made.txt && echo mine > tree/made.txt/mine",
        refused: "files in the run’s worktree are in the way of the work: made.txt/mine",
        kept: ("cat tree/made.txt/mine", "mine\n"),
        undone: "rm -r tree/made.txt",
    },
    Mismatch {
        what: "a file is where the work has a folder",
        done: "echo mine > tree/kept",
        refused: "files in the run’s worktree are in the way of the work: kept",
        kept: ("cat tree/kept", "mine\n"),
        undone: "rm tree/kept",
    },
    Mismatch {
        what: "the branch has a commit of the author",
        done: "cd tree && echo mine > mine.txt && git add mine.txt && git commit -q -m mine",
        refused: "the branch sakuban/intro-1 has commits that did not come from the run",
        kept: ("git -C workspace log -1 --format=%s sakuban/intro-1", "mine\n"),
        undone: "git -C tree reset -q --hard HEAD~1",
    },
    Mismatch {
        what: "the folder is a repository of its own",
        done: "rm -rf tree && git init -q -b sakuban/intro-1 tree && cd tree && echo mine > mine.txt && git add -A && git -c user.name=A -c user.email=a@b.c commit -q -m own",
        refused: "tree is not a worktree of this repository",
        kept: ("git -C tree log -1 --format=%s; cat tree/mine.txt", "own\nmine\n"),
        undone: "rm -rf tree && git -C workspace worktree prune && git -C workspace worktree add -q ../tree sakuban/intro-1",
    },
    Mismatch {
        what: "the worktree is gone and the branch is checked out",
        done: "cd workspace && git worktree remove --force ../tree && git checkout -q sakuban/intro-1",
        refused: "the branch sakuban/intro-1 is checked out at <here>/workspace",
        kept: ("git -C workspace status --porcelain; git -C workspace log -1 --format=%s", "Initial\n"),
        undone: "git -C workspace checkout -q main",
    },
    Mismatch {
        what: "the worktree is gone and the branch has a commit of the author",
        done: "cd tree && echo mine > mine.txt && git add mine.txt && git commit -q -m mine && git -C ../workspace worktree remove --force ../tree",
        refused: "the branch sakuban/intro-1 has commits that did not come from the run",
        kept: ("git -C workspace log -1 --format=%s sakuban/intro-1", "mine\n"),
        undone: "git -C workspace branch -q -f sakuban/intro-1 main",
    },
    Mismatch {
        what: "the worktree was made anew elsewhere",
        done: "cd workspace && git worktree remove --force ../tree && git worktree add -q ../again sakuban/intro-1",
        refused: "the branch sakuban/intro-1 is checked out at <here>/again",
        kept: ("git -C again status --porcelain; git -C again log -1 --format=%s", "Initial\n"),
        undone: "git -C workspace worktree remove --force ../again",
    },
];

#[test]
fn work_is_put_only_where_nothing_is_lost_and_stays_in_its_place_until_then() {
    let wrong = Mutex::new(Vec::new());
    std::thread::scope(|scope| {
        for mismatches in MISMATCHES.chunks(MISMATCHES.len().div_ceil(4)) {
            let wrong = &wrong;
            scope.spawn(move || {
                for Mismatch { what, done, refused, kept: (look, kept), undone } in mismatches {
                    let look = format!("{{ {look}; }} > seen");
                    let steps = json!(["make", { "shell": WORK }, { "shell": done }, "collect", { "shell": look }, { "shell": undone }, "collect"]);
                    let new = container_run(steps, json!({ "end": "cat seen; git -C workspace log -1 --format=%s sakuban/intro-1" }));
                    let error = new["answers"][1]["error"].as_str().unwrap_or("nothing was refused");
                    let (end, landed) = (new["end"].as_str().unwrap(), &new["answers"][2]);
                    if !error.contains(refused) || end != format!("{kept}made\n") || landed["value"]["head"].is_null() {
                        wrong.lock().unwrap().push(format!("{what}\n  {error}\n  {end:?}\n  {landed}"));
                    }
                }
            });
        }
    });
    none_wrong(&wrong.into_inner().unwrap(), MISMATCHES.len());
}

#[test]
fn work_that_was_brought_out_before_may_be_written_anew_by_the_agent() {
    let anew = "cd docker/volumes/*/repo && git -c user.name=Agent -c user.email=agent@example.com commit -q --amend -m anew";
    let steps = json!(["make", { "shell": WORK }, "collect", { "shell": anew }, { "shell": "echo mine > tree/mine.txt" }, "collect"]);
    let new = container_run(steps, json!({ "end": "git -C workspace log --format=%s sakuban/intro-1; cat tree/mine.txt" }));
    assert_eq!((new["answers"][2]["error"].as_str(), new["end"].as_str()), (None, Some("anew\nInitial\nmine\n")));
}

#[test]
fn work_is_put_on_its_branch_when_the_worktree_or_the_branch_is_gone() {
    for gone in ["rm -rf tree", "cd workspace && git worktree remove --force ../tree && git branch -q -D sakuban/intro-1"] {
        let steps = json!(["make", { "shell": WORK }, { "shell": gone }, "collect"]);
        let new = container_run(steps, json!({ "end": "git -C workspace log --format=%s sakuban/intro-1" }));
        assert_eq!((new["answers"][1]["error"].as_str(), new["end"].as_str()), (None, Some("made\nInitial\n")), "{gone}");
    }
}

#[test]
fn files_a_filter_of_the_author_changes_are_not_taken_for_edits() {
    let filtered = "cd workspace && git config filter.loud.clean 'sed s/LOUD/low/' && git config filter.loud.smudge 'sed s/low/LOUD/' \
        && echo '*.bin filter=loud' > .gitattributes && echo low > a.bin && git add -A && git commit -q -m filtered \
        && git worktree remove --force ../tree && git branch -q -f sakuban/intro-1 main && git worktree add -q ../tree sakuban/intro-1";
    let more = "cd docker/volumes/*/repo && echo more > more.txt";
    let steps = json!(["make", { "shell": "cat tree/a.bin > seen" }, { "shell": WORK }, "collect", { "shell": more }, "collect"]);
    let new = container_run(steps, json!({ "shell": filtered, "basedOnMain": true, "end": "cat seen; git -C workspace log --format=%s sakuban/intro-1" }));
    let end = "LOUD\nSakuban: work Pi left uncommitted\nmade\nfiltered\nInitial\n";
    assert_eq!((new["answers"][1]["error"].as_str(), new["answers"][2]["error"].as_str(), new["end"].as_str()), (None, None, Some(end)));
}

#[test]
fn a_volume_or_container_that_is_not_labelled_as_one_of_a_run_is_left_alone() {
    for (kind, label) in [("volumes", "20260102-030405678-zzzzzz"), ("volumes", ""), ("containers", "somebody"), ("containers", "")] {
        let file = format!("docker/{kind}/{RUN}.label");
        let steps = json!(["make", { "prepare": "" }, { "shell": format!("cat {file} > label; echo {label} > {file}") }, "remove", { "shell": format!("[ -d docker/{kind}/{RUN} ] && cat label > {file}") }, "remove", "exists"]);
        let new = container_run(steps, json!({ "end": "true" }));
        let (error, last) = (new["answers"][2]["error"].as_str().unwrap_or("nothing was refused"), &new["answers"].as_array().unwrap()[3..]);
        assert!(error.contains(&format!("the {} {RUN} is not marked as one of this run", kind.trim_end_matches('s'))), "{kind} {label}: {error}");
        assert_eq!(last, [json!({ "value": null }), json!({ "value": false })], "{kind} {label}");
    }
}

#[test]
fn a_place_that_cannot_be_asked_is_not_taken_for_gone() {
    let silent = |tool: &str, asked: &str| json!({ "rules": { tool: format!("case \"$*\" in \"{asked}\"*) echo \"not signed in\" >&2; exit 1 ;; esac") } });
    let unreadable = json!({ "rules": { "sbx": "case \"$*\" in ls*) echo nonsense; exit 0 ;; esac" } });
    let steps = |odd: &[Value]| {
        let asked = odd.iter().flat_map(|rules| [rules.clone(), json!("presence")]);
        json!([vec![json!("presence"), json!("make"), json!("presence")], asked.collect()].concat())
    };
    let container = container_run(steps(&[silent("docker", "volume inspect")]), json!({ "end": "true" }));
    let sandbox = container_run(steps(&[silent("sbx", "ls"), unreadable]), json!({ "mode": "sandbox", "end": "true" }));
    let last = |new: &Value| [&new["answers"][0], &new["answers"][2]].map(Value::clone);
    assert_eq!((last(&container), last(&sandbox)), ([json!("gone"), json!("there")], [json!("gone"), json!("there")]));
    let why = |new: &Value, at: usize| new["answers"][at]["unanswered"].as_str().unwrap_or("it answered").to_owned();
    assert_eq!(why(&container, 3), "checking the run’s volume failed: not signed in");
    assert_eq!([why(&sandbox, 3), why(&sandbox, 4)], ["the sandboxes could not be listed: not signed in", "the sandbox listing could not be read"]);
    for tool in ["container", "sandbox"] {
        let none = container_run(json!([{ "stored": stored(tool) }, "presence"]), json!({ "config": "{}", "end": "true" }));
        assert!(why(&none, 0).contains("was not found"), "{none}");
    }
}

fn stored(mode: &str) -> Value {
    if mode == "sandbox" { json!({ "mode": mode, "sandbox": RUN }) } else { json!({ "mode": mode, "volume": RUN, "image": "node:24-bookworm" }) }
}

#[cfg(target_os = "linux")]
fn most_memory() -> i64 {
    let status = fs::read_to_string("/proc/self/status").unwrap();
    let peak = status.lines().find_map(|line| line.strip_prefix("VmHWM:")).unwrap();
    peak.trim().strip_suffix(" kB").unwrap().parse::<i64>().unwrap() * 1024
}

#[cfg(not(target_os = "linux"))]
fn most_memory() -> i64 {
    let mut used = std::mem::MaybeUninit::<libc::rusage>::zeroed();
    unsafe {
        assert_eq!(libc::getrusage(libc::RUSAGE_SELF, used.as_mut_ptr()), 0);
        used.assume_init().ru_maxrss
    }
}

#[test]
#[ignore = "runs in the process another test starts"]
fn a_large_branch() {
    as_the_child(|here, scenario| {
        shell(here, scenario["setup"].as_str().unwrap());
        place(here, &json!({ "tools/docker": scenario["docker"], "home/config.json": scenario["config"] }));
        shell(here, "/bin/dd if=/dev/urandom of=tree/payload bs=1048576 count=64 2>/dev/null; git -C tree add -A; git -C tree commit -q -m payload");
        let ctx = Context::open(&here.join("workspace"), Some(&here.join("home")), Arc::new(|_| {})).unwrap();
        let repo = repository_paths(&ctx.root).unwrap().unwrap();
        let run: Run = serde_json::from_value(scenario["run"].clone()).unwrap();
        let made = RealPlaces.make(&ctx, &repo, &run, IsolationMode::Container, "pi", &|_| {}).unwrap();
        let head = shell(here, "git -C tree rev-parse HEAD; git -C tree reset -q --hard HEAD~1");
        let collected = RealPlaces.collect(&ctx, &repo, &run, &made, None).unwrap();
        json!({ "same": head.trim() == collected.head, "memory": most_memory() })
    });
}

#[test]
fn a_large_branch_goes_in_and_out_without_passing_through_memory() {
    let (golden, folder) = (read("agents-places.json"), Folder::new());
    let mut given = replaced(&golden["scenarios"][0], "<here>", &folder.path().to_string_lossy());
    for part in ["setup", "docker"] {
        given[part] = golden[part].clone();
    }
    link_tools(&golden, folder.path());
    let done = in_a_process_of_its_own("places::a_large_branch", folder.path(), &given, &environment(folder.path()));
    assert_eq!(done["same"], true);
    assert!(done["memory"].as_i64().unwrap() < 48 * 1024 * 1024, "{done}");
}

fn host(url: &str, windows: bool) -> Value {
    host_of(url, windows).map_or_else(|why| json!({ "why": why }), |host| json!(host))
}

#[test]
fn hosts_are_read_from_remote_addresses_and_blocked_as_before() {
    let golden = read("agents-places.json");
    let (cases, rules, mut wrong) = (list(&golden["hosts"]["cases"]), list(&golden["hosts"]["rules"]), Vec::new());
    for case in cases {
        let url = case[0].as_str().unwrap();
        compare(url, &mut wrong, &host(url, false), &case[1]);
        compare(&format!("{url} on Windows"), &mut wrong, &host(url, true), case.get(2).unwrap_or(&case[1]));
    }
    for case in rules {
        compare("rules", &mut wrong, &json!(deny_rules(case[0].as_str().unwrap())), &case[1]);
    }
    none_wrong(&wrong, cases.len() + rules.len());
    assert!(cases.len() > 3000);
}

#[test]
fn the_settings_of_a_repository_name_the_same_drivers_and_hosts() {
    fn check(cases: &Value, wrong: &mut Vec<String>, ask: impl Fn(&Path) -> Fallible<Vec<String>>) {
        for case in list(cases) {
            let (folder, config) = (Folder::new(), case[0].as_str().unwrap());
            shell(folder.path(), "git init -q r && printf '[filter \"inc\"]\\n\\tsmudge = cat\\n' > more");
            for (key, value) in config.lines().map(|line| line.split_once(' ').unwrap()) {
                assert!(Command::new("git").args(["config", "--add", key, value]).current_dir(folder.join("r")).status().unwrap().success());
            }
            compare(config, wrong, &answer(ask(&folder.join("r")), |found| json!(found)), &case[1]);
        }
    }
    let (golden, mut wrong) = (read("agents-places.json"), Vec::new());
    check(&golden["guards"], &mut wrong, checkout_guards);
    check(&golden["remotes"], &mut wrong, remote_hosts);
    none_wrong(&wrong, list(&golden["guards"]).len() + list(&golden["remotes"]).len());
}

#[test]
fn a_place_is_named_after_its_run_and_a_commit_made_inside_says_which_run_it_is_of() {
    let (golden, mut wrong) = (read("agents-places.json"), Vec::new());
    for case in list(&golden["names"]) {
        compare("name", &mut wrong, &answer(place_name(case[0].as_str().unwrap()), |name| json!(name)), &case[1]);
    }
    for case in list(&golden["messages"]) {
        let run: Run = serde_json::from_value(case["run"].clone()).unwrap();
        compare("message", &mut wrong, &json!(leftovers_message(&run)), &case["message"]);
    }
    none_wrong(&wrong, list(&golden["names"]).len() + list(&golden["messages"]).len());
}
