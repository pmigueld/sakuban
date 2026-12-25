use std::path::Path;
use std::time::Duration;

use sakuban_core::text::trim;

use crate::git::user_identity;
use crate::process::Run;
use crate::{Fallible, failed};

const ENVIRONMENT: [&str; 13] = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "LANG",
    "TMPDIR",
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "DOCKER_CONFIG",
    "XDG_CONFIG_HOME",
    "XDG_STATE_HOME",
    "XDG_CACHE_HOME",
    "XDG_RUNTIME_DIR",
];

const MAX_OUTPUT: usize = 512 * 1024 * 1024;

pub(super) const fn seconds(seconds: u64) -> Duration {
    Duration::from_secs(seconds)
}

pub(super) const fn minutes(minutes: u64) -> Duration {
    Duration::from_secs(minutes * 60)
}

#[derive(Default)]
pub(super) struct Ran {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Ran {
    pub fn success(&self) -> bool {
        self.code == 0
    }

    pub fn said_last(&self) -> String {
        let said: Vec<&str> = self.stderr.split('\n').map(trim).filter(|line| !line.is_empty()).collect();
        said[said.len().saturating_sub(3)..].join("; ")
    }

    pub fn said(&self) -> String {
        match trim(&self.stderr) {
            "" => format!("exit {}", self.code),
            said => said.to_owned(),
        }
    }
}

pub(super) fn call<'a, S: AsRef<str>>(program: &Path, args: &[S]) -> Run<'a> {
    let mut run = Run::new(program, Path::new(".")).args(args.iter().map(AsRef::as_ref)).timeout(minutes(2));
    run.command.env_clear().envs(ENVIRONMENT.iter().filter_map(|key| std::env::var_os(key).map(|value| (key, value))));
    run.max_output = MAX_OUTPUT;
    run
}

pub(super) fn ran(run: Run<'_>) -> Fallible<Ran> {
    let program = run.command.get_program().to_string_lossy().into_owned();
    let done = run.finish().map_err(|error| failed(format!("{program}: {error}")))?;
    let code = if done.success() { 0 } else { done.code.filter(|code| *code != 0).unwrap_or(1) };
    Ok(Ran { code, stdout: done.text(), stderr: done.error_text() })
}

pub(super) fn ran_well(run: Run<'_>, what: &str) -> Fallible<String> {
    let ran = ran(run)?;
    if ran.success() {
        return Ok(ran.stdout);
    }
    let said = ran.said_last();
    Err(failed(if said.is_empty() { format!("{what} failed (exit {})", ran.code) } else { format!("{what} failed: {said}") }))
}

pub(super) fn tried<S: AsRef<str>>(program: &Path, args: &[S]) -> Ran {
    ran(call(program, args).timeout(seconds(60))).unwrap_or_else(|_| Ran { code: 1, ..Ran::default() })
}

pub(super) fn identity(repo_top: &Path) -> Fallible<Vec<String>> {
    let identity = user_identity(repo_top)?;
    let or = |value: Option<String>, fallback: &str| match value.as_deref().map(trim) {
        None | Some("") => fallback.to_owned(),
        Some(value) => value.to_owned(),
    };
    let (who, at) = (or(identity.name, "Sakuban"), or(identity.email, "sakuban@localhost"));
    let set = [("AUTHOR_NAME", &who), ("AUTHOR_EMAIL", &at), ("COMMITTER_NAME", &who), ("COMMITTER_EMAIL", &at)];
    Ok(set.into_iter().flat_map(|(key, value)| ["-e".to_owned(), format!("GIT_{key}={value}")]).collect())
}
