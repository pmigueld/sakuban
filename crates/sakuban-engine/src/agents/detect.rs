use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use std::time::Duration;

use sakuban_core::{AgentInfo, AgentModel, ApiError, IsolationMode};

use super::Remembered;
use super::{AgentSpec, Detected, agent_specs};
use crate::context::{Context, normal};
use crate::isolation::isolation_problem;
use crate::parsers::js::cut;
use crate::process::{Finished, Run};
use crate::workspace::SpecMemory;
use crate::{Fallible, failed};

const PROBE_OUTPUT: usize = 4 * 1024 * 1024;

struct Asked {
    by: Weak<SpecMemory>,
    about: [String; 4],
}

impl PartialEq for Asked {
    fn eq(&self, other: &Self) -> bool {
        self.by.ptr_eq(&other.by) && self.about == other.about
    }
}

static DETECTED: Remembered<Asked, Fallible<Detected>> = Remembered::new(Duration::from_secs(60));

pub fn find_executable(program: &str, path: Option<&str>) -> Option<PathBuf> {
    if program.contains('/') {
        return Some(PathBuf::from(program)).filter(|file| file.is_absolute() && is_executable(file));
    }
    let inherited = search_path();
    let folders = std::env::split_paths(path.unwrap_or(&inherited)).filter(|folder| !folder.as_os_str().is_empty());
    folders.map(|folder| folder.join(program)).find(|file| is_executable(file)).map(|file| if file.is_absolute() { normal(&file) } else { file })
}

fn search_path() -> String {
    std::env::var_os("PATH").map(|path| path.to_string_lossy().into_owned()).unwrap_or_default()
}

#[cfg(unix)]
fn is_executable(file: &Path) -> bool {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    let Ok(name) = CString::new(file.as_os_str().as_bytes()) else { return false };
    file.is_file() && unsafe { libc::access(name.as_ptr(), libc::X_OK) == 0 }
}

#[cfg(not(unix))]
fn is_executable(file: &Path) -> bool {
    file.is_file()
}

pub(crate) fn private_folder(folder: &Path) -> Fallible<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder).map_err(|error| failed(format!("{}: {error}", folder.display())))
}

fn mode_words(mode: IsolationMode) -> &'static str {
    match mode {
        IsolationMode::Off => "on your machine",
        IsolationMode::Container => "with its tools in a container",
        IsolationMode::Sandbox => "in a sandbox",
    }
}

fn mode_name(mode: IsolationMode) -> &'static str {
    match mode {
        IsolationMode::Off => "off",
        IsolationMode::Container => "container",
        IsolationMode::Sandbox => "sandbox",
    }
}

fn isolation_reason(ctx: &Context, spec: &AgentSpec) -> Option<String> {
    let modes = spec.adapter.capabilities().isolation;
    if modes.contains(&spec.isolation) {
        return isolation_problem(ctx, spec.isolation);
    }
    let supported = modes.iter().map(|mode| format!("\"{}\"", mode_name(*mode))).collect::<Vec<_>>().join(" or ");
    Some(format!("{} cannot run {}. Set its `isolation` to {supported} in your Sakuban settings.", spec.label, mode_words(spec.isolation)))
}

fn detect(ctx: &Context, spec: &AgentSpec) -> Fallible<Detected> {
    let adapter = spec.adapter;
    let mut info = AgentInfo {
        id: spec.id.clone(),
        label: spec.label.clone(),
        available: false,
        version: None,
        reason: None,
        models: as_models(spec.static_models.clone()),
        efforts: spec.efforts.clone(),
        default_model: None,
        isolation: spec.isolation,
        isolation_modes: adapter.capabilities().isolation.to_vec(),
        billing_note: None,
    };
    let Some(executable) = find_executable(&spec.program, None) else {
        info.reason = Some(adapter.not_found(&spec.program));
        return Ok(Detected { spec: spec.clone(), info, executable: None });
    };
    private_folder(&ctx.state_dir)?;
    let run = |args: &[&str], timeout: Duration| {
        let mut run = Run::new(&executable, &ctx.state_dir).args(args).timeout(timeout);
        run.command.envs(adapter.env().iter().copied());
        run.max_output = PROBE_OUTPUT;
        run.finish().ok().filter(Finished::success).map(|done| done.text())
    };
    info.version = adapter.version(&run);
    if let Some(models) = adapter.list_models(&executable, &run) {
        info.models = as_models(models);
    }
    info.billing_note = adapter.billing_note(&run);
    info.reason = isolation_reason(ctx, spec);
    info.available = info.reason.is_none();
    info.default_model = adapter.default_model(spec);
    Ok(Detected { spec: spec.clone(), info, executable: Some(executable) })
}

fn as_models(ids: Vec<String>) -> Vec<AgentModel> {
    ids.into_iter().map(|id| AgentModel { label: id.clone(), id }).collect()
}

fn remembered(ctx: &Context, spec: &AgentSpec) -> Fallible<Detected> {
    let about = [spec.id.clone(), spec.program.clone(), mode_name(spec.isolation).to_owned(), search_path()];
    DETECTED.answer(Asked { by: Arc::downgrade(&ctx.memory), about }, Result::is_ok, || detect(ctx, spec))
}

pub fn list_agents(ctx: &Context) -> Fallible<Vec<AgentInfo>> {
    let specs = agent_specs(ctx);
    std::thread::scope(|scope| {
        let detections: Vec<_> = specs.iter().map(|spec| scope.spawn(|| remembered(ctx, spec))).collect();
        let answers = detections.into_iter().map(|detection| detection.join().unwrap_or_else(|_| Err(failed("An agent could not be looked for"))));
        answers.map(|answer| answer.map(|detected| detected.info)).collect()
    })
}

pub fn get_agent(ctx: &Context, id: &str) -> Fallible<Detected> {
    let spec = agent_specs(ctx).into_iter().find(|spec| spec.id == id);
    let named = cut(id, 60).map_or_else(|| id.to_owned(), |(named, _)| named);
    let spec = spec.ok_or_else(|| ApiError::Invalid(format!("Unknown agent: {named}")))?;
    remembered(ctx, &spec)
}
