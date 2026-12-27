use std::collections::BTreeMap;
use std::fs::{self, File, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Mutex, PoisonError};

use sakuban_core::text::trim;
use sakuban_core::{Run, RunIsolation, hash_text};

use super::landing::{Landing, land_result};
use super::tools::{Ran, call, identity, minutes, ran, ran_well, seconds, tried};
use super::{COMMIT_INSIDE, PlaceCollected, PlaceLaunch, PlaceWrap, Presence, branch_of, committed, leftovers_message, place_name, remove_folder};
use crate::agents::{LaunchIsolation, private_folder};
use crate::context::{Context, at};
use crate::git::RepoPaths;
use crate::isolation::docker_program;
use crate::{Fallible, failed};

const WORKSPACE: &str = "/work/repo";
const USER: &str = "1000:1000";
const LOCKED_DOWN: [&str; 7] = ["--network", "none", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--init"];

const PI_TOOLS: &str = include_str!("../../assets/pi-container-tools.ts");

const SEED: &str = "set -e; cat > /tmp/base.bundle; git clone -q --branch \"$1\" /tmp/base.bundle /work/repo; git -C /work/repo remote remove origin";

const HOLDS: &str = r#"if [ ! -d /work/repo/.git ]; then echo missing; exit 0; fi
if git -C /work/repo -c core.hooksPath=/dev/null -c core.fsmonitor=false merge-base --is-ancestor "$1" HEAD 2>/dev/null; then echo holds; else echo other; fi"#;

const VOLUME_GONE: &str = "the run’s volume has been removed";
const VOLUME_EMPTY: &str = "the run’s volume is empty, so it does not hold the run’s work";
const VOLUME_WRONG: &str = "the run’s volume does not hold the run’s work";

fn docker_for(ctx: &Context) -> Fallible<PathBuf> {
    docker_program(ctx).ok_or_else(|| failed("`docker` was not found"))
}

fn mentions(text: &str, wanted: &[&str]) -> bool {
    let text = text.to_ascii_lowercase();
    wanted.iter().any(|wanted| text.contains(wanted))
}

struct BundleFolder(PathBuf);

impl BundleFolder {
    fn new(ctx: &Context) -> Fallible<Self> {
        static NEXT: AtomicU32 = AtomicU32::new(0);
        fs::create_dir_all(&ctx.state_dir).map_err(at(&ctx.state_dir))?;
        loop {
            let folder = ctx.state_dir.join(format!("bundle-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            if !folder.exists() {
                private_folder(&folder)?;
                return Ok(Self(folder));
            }
        }
    }

    fn file(&self) -> PathBuf {
        self.0.join("run.bundle")
    }
}

impl Drop for BundleFolder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn new_private_file(file: &Path) -> Fallible<File> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(file).map_err(at(file))
}

fn pi_extension(ctx: &Context) -> Fallible<PathBuf> {
    static WRITING: Mutex<()> = Mutex::new(());
    let folder = ctx.home.join("pi");
    let file = folder.join(format!("container-tools-{}.ts", hash_text(PI_TOOLS)));
    let _one_at_a_time = WRITING.lock().unwrap_or_else(PoisonError::into_inner);
    if fs::read(&file).is_ok_and(|kept| kept == PI_TOOLS.as_bytes()) {
        return Ok(file);
    }
    private_folder(&folder)?;
    let partial = file.with_extension(format!("ts.{}.tmp", std::process::id()));
    let _ = fs::remove_file(&partial);
    std::io::Write::write_all(&mut new_private_file(&partial)?, PI_TOOLS.as_bytes()).map_err(at(&partial))?;
    fs::rename(&partial, &file).map_err(at(&file))?;
    Ok(file)
}

fn ensure_image(docker: &Path, image: &str, say: &dyn Fn(&str)) -> Fallible<()> {
    if ran(call(docker, &["image", "inspect", "--format", "{{.Id}}", image]).timeout(seconds(30)))?.success() {
        return Ok(());
    }
    say(&format!("Pulling the image {image} for the run's container; this happens once"));
    ran_well(call(docker, &["pull", "--quiet", image]).timeout(minutes(30)), &format!("Pulling {image}")).map(drop)
}

pub(super) fn make(ctx: &Context, repo: &RepoPaths, run: &Run, say: &dyn Fn(&str)) -> Fallible<RunIsolation> {
    let docker = docker_for(ctx)?;
    let image = ctx.user.container.image.as_str();
    let volume = place_name(&run.id)?;
    let branch = branch_of(run)?;
    ensure_image(&docker, image, say)?;
    let folder = BundleFolder::new(ctx)?;
    let (file, mount) = (folder.file(), format!("{volume}:/work"));
    let bundle = ["-C", &repo.toplevel.to_string_lossy(), "bundle", "create", &file.to_string_lossy(), &format!("refs/heads/{branch}")];
    let bundled = ran(call(Path::new("git"), &bundle).timeout(minutes(10)))?;
    if !bundled.success() {
        return Err(failed(format!("git bundle failed: {}", trim(&bundled.stderr))));
    }
    ran_well(call(&docker, &["volume", "create", "--label", &format!("sakuban.run={}", run.id), &volume]), "Making the volume")?;
    let own = ["run", "--rm", "--network", "none", "-v", &mount, "--entrypoint", "chown", image, USER, "/work"];
    ran_well(call(&docker, &own), "Preparing the volume")?;
    let seed = ["--user", USER, "-e", "HOME=/tmp", "-v", &mount, "--entrypoint", "sh", image, "-c", SEED, "sh", branch];
    let seed = [["run", "--rm", "-i"].as_slice(), &LOCKED_DOWN, &seed].concat();
    let bundle = File::open(&file).map_err(at(&file))?;
    ran_well(call(&docker, &seed).reading(bundle).timeout(minutes(10)), "Cloning the run’s branch into its volume")?;
    say(&format!("Made the volume {volume} with a clone of {branch}; its tools will run in {image}, with no network"));
    Ok(RunIsolation::Container { image: image.to_owned(), volume })
}

fn volume_exists(docker: &Path, name: &str) -> Fallible<bool> {
    let inspected = ran(call(docker, &["volume", "inspect", name]).timeout(seconds(60)))?;
    if inspected.success() {
        return Ok(true);
    }
    if mentions(&inspected.stderr, &["no such volume"]) {
        return Ok(false);
    }
    Err(failed(format!("checking the run’s volume failed: {}", inspected.said())))
}

fn is_commit(text: &str) -> bool {
    (40..=64).contains(&text.len()) && text.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn what_it_holds(docker: &Path, name: &str, run: &Run) -> Fallible<String> {
    let base = run.base_commit.as_deref().filter(|commit| is_commit(commit));
    let base = base.ok_or_else(|| failed("the run has no base commit to check its volume against"))?;
    let read = call(docker, &["exec", "--user", USER, name, "sh", "-c", HOLDS, "sh", base]).timeout(seconds(60));
    ran_well(read, "Reading the run’s volume").map(|said| trim(&said).to_owned())
}

fn environment(repo: &RepoPaths) -> Fallible<Vec<String>> {
    Ok(["-e", "HOME=/tmp"].map(str::to_owned).into_iter().chain(identity(&repo.toplevel)?).collect())
}

fn refs(args: &[String]) -> Vec<&str> {
    args.iter().map(String::as_str).collect()
}

fn start(docker: &Path, repo: &RepoPaths, run: &Run, name: &str, image: &str) -> Fallible<String> {
    if !volume_exists(docker, name)? {
        return Err(failed(VOLUME_GONE));
    }
    let remove = || tried(docker, &["rm", "--force", name]);
    remove();
    let environment = environment(repo)?;
    let (label, mount) = (format!("sakuban.run={}", run.id), format!("{name}:/work"));
    let args = [
        ["run", "--detach", "--name", name, "--label", &label].as_slice(),
        &LOCKED_DOWN,
        &["--user", USER],
        &refs(&environment),
        &["-v", &mount, "-w", WORKSPACE, "--entrypoint", "sleep", image, "infinity"],
    ]
    .concat();
    let id = ran_well(call(docker, &args), "Starting the run’s container")?;
    let holds = what_it_holds(docker, name, run);
    if holds.as_deref() == Ok("holds") {
        return Ok(trim(&id).to_owned());
    }
    remove();
    if holds? == "missing" {
        if let Some(why) = why_not_own(docker, "volume", name)? {
            return Err(failed(why));
        }
        tried(docker, &["volume", "rm", "--force", name]);
        return Err(failed(VOLUME_EMPTY));
    }
    Err(failed(VOLUME_WRONG))
}

pub(super) fn prepare(ctx: &Context, repo: &RepoPaths, run: &Run, place: [&str; 2], executable: &Path, below: &str) -> Fallible<PlaceLaunch> {
    let [name, image] = place;
    let docker = docker_for(ctx)?;
    let container = start(&docker, repo, run, name, image)?;
    let (cwd, session_dir) = (ctx.state_dir.join(format!("{name}.pi")), ctx.state_dir.join("pi-sessions"));
    private_folder(&cwd)?;
    private_folder(&session_dir)?;
    let workspace = if below.is_empty() { WORKSPACE.to_owned() } else { format!("{WORKSPACE}/{below}") };
    let docker = docker.to_string_lossy().into_owned();
    let env = [("SAKUBAN_TOOLS_CONTAINER", container), ("SAKUBAN_DOCKER", docker), ("SAKUBAN_TOOLS_WORKSPACE", workspace)];
    Ok(PlaceLaunch {
        isolation: LaunchIsolation::Container { extension_file: pi_extension(ctx)?, session_dir },
        cwd,
        env: BTreeMap::from(env.map(|(key, value)| (key.to_owned(), value))),
        wrap: PlaceWrap::Container { executable: executable.to_string_lossy().into_owned() },
        place: format!("with its tools in the container {name}"),
    })
}

pub(super) fn collect(ctx: &Context, repo: &RepoPaths, run: &Run, place: [&str; 2], landed: Option<&str>) -> Fallible<PlaceCollected> {
    let [name, image] = place;
    let docker = docker_for(ctx)?;
    stop(ctx, name)?;
    if !volume_exists(&docker, name)? {
        return Err(failed(VOLUME_GONE));
    }
    let (environment, mount, message) = (environment(repo)?, format!("{name}:/work"), leftovers_message(run));
    let inside =
        [["run", "--rm", "-i"].as_slice(), &LOCKED_DOWN, &["--user", USER], &refs(&environment), &["-v", &mount, "-w", WORKSPACE, "--entrypoint"]].concat();
    let commit = [inside.as_slice(), &["sh", image, "-c", COMMIT_INSIDE]].concat();
    let said = ran_well(call(&docker, &commit).input(message.as_bytes()), "Committing what the agent left")?;
    let folder = BundleFolder::new(ctx)?;
    let file = folder.file();
    let bundle = ["git", image, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "bundle", "create", "-", "HEAD"];
    let bundle = call(&docker, &[inside.as_slice(), &bundle].concat()).writing(new_private_file(&file)?).timeout(minutes(10));
    ran_well(bundle, "Bundling the run’s work")?;
    let head = land_result(repo, run, Landing::Bundle(&file), landed)?;
    Ok(PlaceCollected { head, committed: committed(&said), warning: None })
}

enum There {
    Yes(String),
    No,
    Unknown(String),
}

fn there(docker: &Path, kind: &str, name: &str) -> Fallible<There> {
    inspected(docker, kind, if kind == "container" { "{{.Id}}" } else { "{{.Name}}" }, name)
}

fn inspected(docker: &Path, kind: &str, format: &str, name: &str) -> Fallible<There> {
    let inspected = ran(call(docker, &[kind, "inspect", "--format", format, name]).timeout(seconds(30)))?;
    if inspected.success() {
        return Ok(There::Yes(inspected.stdout));
    }
    if mentions(&inspected.stderr, &["no such container", "no such volume", "no such object"]) {
        return Ok(There::No);
    }
    let said = Some(inspected.said_last()).filter(|said| !said.is_empty()).unwrap_or_else(|| format!("exit {}", inspected.code));
    Ok(There::Unknown(format!("the Docker daemon did not answer ({said})")))
}

fn why_not_own(docker: &Path, kind: &str, name: &str) -> Fallible<Option<String>> {
    let format = if kind == "container" { r#"{{index .Config.Labels "sakuban.run"}}"# } else { r#"{{index .Labels "sakuban.run"}}"# };
    Ok(match inspected(docker, kind, format, name)? {
        There::No => None,
        There::Unknown(why) => Some(why),
        There::Yes(said) => {
            let own = place_name(trim(&said)).is_ok_and(|marked| kind == "container" || marked == name);
            (!own).then(|| format!("the {kind} {name} is not marked as one of this run, so it is left alone"))
        }
    })
}

pub(super) fn presence(ctx: &Context, name: &str) -> Fallible<Presence> {
    Ok(if volume_exists(&docker_for(ctx)?, name)? { Presence::There } else { Presence::Gone })
}

pub(super) fn stop(ctx: &Context, name: &str) -> Fallible<()> {
    let Some(docker) = docker_program(ctx) else { return Ok(()) };
    let removed: Ran = ran(call(&docker, &["rm", "--force", name]).timeout(seconds(60)))?;
    let remaining = match there(&docker, "container", name)? {
        There::No => return Ok(()),
        There::Unknown(why) => why,
        There::Yes(_) => match removed.said_last().as_str() {
            "" => format!("the container {name} is still there"),
            said => format!("the container {name} is still there: {said}"),
        },
    };
    Err(failed(format!("The run’s container could not be stopped: {remaining}")))
}

pub(super) fn remove(ctx: &Context, name: &str) -> Fallible<()> {
    let docker = docker_program(ctx)
        .ok_or_else(|| failed("Docker is not available, so the run’s container and volume could not be removed. Start Docker and try again."))?;
    for (kind, remove) in [("container", ["rm", "--force", name].as_slice()), ("volume", &["volume", "rm", "--force", name])] {
        if let Some(why) = why_not_own(&docker, kind, name)? {
            return Err(failed(format!("The run’s container could not be removed: {why}")));
        }
        tried(&docker, remove);
    }
    remove_folder(&ctx.state_dir.join(format!("{name}.pi")))?;
    for kind in ["container", "volume"] {
        let remaining = match there(&docker, kind, name)? {
            There::No => continue,
            There::Yes(_) => format!("the {kind} {name} is still there"),
            There::Unknown(why) => why,
        };
        return Err(failed(format!("The run’s container could not be removed: {remaining}")));
    }
    Ok(())
}
