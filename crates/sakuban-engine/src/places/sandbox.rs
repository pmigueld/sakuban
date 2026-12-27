use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use sakuban_core::{Run, RunIsolation};

use super::hosts::{deny_rules, remote_hosts};
use super::landing::{Landing, NO_HOOKS, land_result, reset_to};
use super::tools::{call, identity, minutes, ran, ran_well, seconds, tried};
use super::{COMMIT_INSIDE, PlaceCollected, PlaceLaunch, PlaceWrap, Presence, branch_of, committed, leftovers_message, place_name, remove_folder};
use crate::agents::LaunchIsolation;
use crate::context::{Context, at};
use crate::git::{RepoPaths, git_ok};
use crate::isolation::sbx_program;
use crate::parsers::json::{Json, Lookup};
use crate::{Fallible, failed};

const RESULT: &str = "refs/sakuban/result";
const IN_FOLDER: &str = r#"cd "$1" && shift && exec "$@""#;

fn sbx_for(ctx: &Context) -> Fallible<PathBuf> {
    sbx_program(ctx).ok_or_else(|| failed("`sbx` was not found"))
}

fn staging_folder(ctx: &Context, name: &str) -> PathBuf {
    ctx.state_dir.join(format!("{name}.stage"))
}

fn stage(repo: &RepoPaths, branch: &str, folder: &Path) -> Fallible<()> {
    remove_folder(folder)?;
    fs::create_dir_all(folder).map_err(at(folder))?;
    git_ok(folder, &["init", "--quiet", &format!("--initial-branch={branch}")])?;
    let fetch = ["fetch", "--quiet", "--no-tags", &repo.toplevel.to_string_lossy(), &format!("refs/heads/{branch}")];
    git_ok(folder, &[NO_HOOKS.as_slice(), &fetch].concat())?;
    reset_to(folder, "FETCH_HEAD")
}

pub(super) fn make(ctx: &Context, repo: &RepoPaths, run: &Run, agent_program: &str, say: &dyn Fn(&str)) -> Fallible<RunIsolation> {
    let sbx = sbx_for(ctx)?;
    let name = place_name(&run.id)?;
    let (folder, branch) = (staging_folder(ctx, &name), branch_of(run)?);
    stage(repo, branch, &folder)?;
    let mut args: Vec<String> =
        ["create", "--no-input", "--no-progress", "--name", &name, "--clone", "--skills", "off", "--static-mcp", "none"].map(str::to_owned).into();
    let (memory, cpus) = (ctx.user.sandbox.memory.clone(), ctx.user.sandbox.cpus.map(|cpus| cpus.to_string()));
    for (flag, size) in [("--memory", memory), ("--cpus", cpus)] {
        args.extend(size.into_iter().flat_map(|size| [flag.to_owned(), size]));
    }
    for host in remote_hosts(&repo.toplevel)? {
        args.extend(deny_rules(&host).into_iter().flat_map(|rule| ["--deny-network".to_owned(), rule]));
    }
    args.extend([agent_program.to_owned(), folder.to_string_lossy().into_owned()]);
    say(&format!("Making the sandbox {name} from a copy of {branch}"));
    ran_well(call(&sbx, &args).timeout(minutes(15)), "Making the sandbox")?;
    Ok(RunIsolation::Sandbox { sandbox: name })
}

fn start(sbx: &Path, name: &str) -> Fallible<()> {
    ran_well(call(sbx, &["run", "--detach", "--no-progress", "--name", name]).timeout(minutes(5)), "Starting the sandbox").map(drop)
}

pub(super) fn prepare(ctx: &Context, name: &str, below: &str) -> Fallible<PlaceLaunch> {
    let sbx = sbx_for(ctx)?;
    start(&sbx, name)?;
    fs::create_dir_all(&ctx.state_dir).map_err(at(&ctx.state_dir))?;
    let mut before: Vec<String> = [&*sbx.to_string_lossy(), "exec", "-i", name, "--"].map(str::to_owned).into();
    if !below.is_empty() {
        before.extend(["sh", "-c", IN_FOLDER, "sh", &staging_folder(ctx, name).join(below).to_string_lossy()].map(str::to_owned));
    }
    Ok(PlaceLaunch {
        isolation: LaunchIsolation::Sandbox,
        cwd: ctx.state_dir.clone(),
        env: BTreeMap::new(),
        wrap: PlaceWrap::Sandbox { before },
        place: format!("in the sandbox {name}"),
    })
}

fn bring_out(ctx: &Context, repo: &RepoPaths, run: &Run, sbx: &Path, name: &str, landed: Option<&str>) -> Fallible<PlaceCollected> {
    let (identity, message) = (identity(&repo.toplevel)?, leftovers_message(run));
    let identity: Vec<&str> = identity.iter().map(String::as_str).collect();
    let commit = [["exec", "-i"].as_slice(), &identity, &[name, "--", "sh", "-c", COMMIT_INSIDE]].concat();
    let said = ran_well(call(sbx, &commit).input(message.as_bytes()), "Committing what the agent left")?;
    let folder = staging_folder(ctx, name);
    let fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", &format!("sandbox-{name}"), &format!("+HEAD:{RESULT}")];
    git_ok(&folder, &[NO_HOOKS.as_slice(), &fetch].concat())?;
    let head = land_result(repo, run, Landing::Ref { repo: &folder, name: RESULT }, landed)?;
    Ok(PlaceCollected { head, committed: committed(&said), warning: None })
}

fn still_running(sbx: &Path, name: &str) -> Fallible<Option<String>> {
    let stopped = ran(call(sbx, &["stop", name]).timeout(minutes(5)))?;
    let said = Some(stopped.said_last()).filter(|said| !said.is_empty());
    Ok((!stopped.success()).then(|| said.unwrap_or_else(|| format!("the sandbox tool exited {}", stopped.code))))
}

pub(super) fn collect(ctx: &Context, repo: &RepoPaths, run: &Run, name: &str, landed: Option<&str>) -> Fallible<PlaceCollected> {
    let sbx = sbx_for(ctx)?;
    stop(ctx, name)?;
    start(&sbx, name)?;
    let collected = bring_out(ctx, repo, run, &sbx, name, landed);
    let remaining = still_running(&sbx, name).unwrap_or_else(|error| Some(error.to_string()));
    match (collected, remaining) {
        (Ok(collected), None) => Ok(collected),
        (Ok(collected), Some(why)) => {
            Ok(PlaceCollected { warning: Some(format!("The sandbox could not be stopped after its work was read: {why}")), ..collected })
        }
        (Err(error), None) => Err(failed(error)),
        (Err(error), Some(why)) => Err(failed(format!("{error}; the sandbox could not be stopped after that: {why}"))),
    }
}

fn is_listed(listing: &str, name: &str) -> Option<bool> {
    let listing = Json::parse(listing);
    let rows = listing.as_ref().filter(|rows| matches!(rows, Json::Array(_)));
    rows.map(|_| listing.as_ref().items().iter().any(|row| Some(row).field("name").text() == Some(name)))
}

fn listed(sbx: &Path, name: &str) -> Fallible<Presence> {
    let listed = ran(call(sbx, &["ls", "--json"]).timeout(seconds(60)))?;
    if !listed.success() {
        let said = Some(listed.said_last()).filter(|said| !said.is_empty()).unwrap_or_else(|| format!("exit {}", listed.code));
        return Ok(Presence::Unanswered(format!("the sandboxes could not be listed: {said}")));
    }
    Ok(match is_listed(&listed.stdout, name) {
        Some(true) => Presence::There,
        Some(false) => Presence::Gone,
        None => Presence::Unanswered("the sandbox listing could not be read".into()),
    })
}

pub(super) fn presence(ctx: &Context, name: &str) -> Fallible<Presence> {
    listed(&sbx_for(ctx)?, name)
}

pub(super) fn stop(ctx: &Context, name: &str) -> Fallible<()> {
    let Some(sbx) = sbx_program(ctx) else { return Ok(()) };
    match still_running(&sbx, name)? {
        None => Ok(()),
        Some(why) => Err(failed(format!("The run’s sandbox could not be stopped: {why}"))),
    }
}

pub(super) fn remove(ctx: &Context, name: &str) -> Fallible<()> {
    let sbx =
        sbx_program(ctx).ok_or_else(|| failed("The sandbox tool is not available, so the run’s sandbox could not be removed. Install it, then try again."))?;
    tried(&sbx, &["rm", "--force", name]);
    let remaining = match listed(&sbx, name)? {
        Presence::Gone => return remove_folder(&staging_folder(ctx, name)),
        Presence::There => format!("the sandbox {name} is still there"),
        Presence::Unanswered(why) => why,
    };
    Err(failed(format!("The run’s sandbox could not be removed: {remaining}")))
}
