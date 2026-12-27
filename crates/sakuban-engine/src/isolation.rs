use std::path::{Path, PathBuf};
use std::time::Duration;

use sakuban_core::IsolationMode;
use sakuban_core::text::trim;

use crate::agents::{Remembered, find_executable};
use crate::context::Context;
use crate::process::Run;

const PROBE_OUTPUT: usize = 4 * 1024 * 1024;
const MISSING_SANDBOX: &str = "It runs in a Docker Sandbox, and `sbx` was not found. Install Docker Sandboxes (https://docs.docker.com/ai/sandboxes/), or name the program as `sandbox.sbx` in your Sakuban settings.";

static READY: Remembered<(IsolationMode, PathBuf), Option<String>> = Remembered::new(Duration::from_secs(30));

pub fn docker_program(ctx: &Context) -> Option<PathBuf> {
    ctx.user.container.docker.as_ref().map(PathBuf::from).or_else(|| find_executable("docker", None))
}

pub fn sbx_program(ctx: &Context) -> Option<PathBuf> {
    ctx.user.sandbox.sbx.as_ref().map(PathBuf::from).or_else(|| find_executable("sbx", None))
}

pub fn forget_isolation_readiness() {
    READY.forget();
}

fn missing_docker_message(system: &str) -> String {
    let install = if system == "linux" { "Install Docker Engine" } else { "Install Docker Desktop" };
    format!("Its tools run in a Docker container, and `docker` was not found. {install}, or name the program as `container.docker` in your Sakuban settings.")
}

fn stopped_docker_message(detail: &str, system: &str) -> String {
    let start = if system == "linux" { "Start the Docker service (e.g. `sudo systemctl start docker`)" } else { "Start Docker Desktop" };
    let detail = if detail.is_empty() { String::new() } else { format!(" ({detail})") };
    format!("Docker is not running, so its tools have nowhere to run. {start}.{detail}")
}

fn sandbox_not_ready_message(detail: &str) -> String {
    let detail = if detail.is_empty() { String::new() } else { format!(": {detail}") };
    format!("The sandbox tool is not ready{detail}. Run `sbx login` in a terminal.")
}

fn probe(program: &Path, args: &[&str], timeout: Duration) -> Result<(), String> {
    let mut run = Run::new(program, Path::new(".")).args(args).timeout(timeout);
    run.max_output = PROBE_OUTPUT;
    let done = run.finish().map_err(|error| format!("{}: {error}", program.display()))?;
    if done.success() {
        return Ok(());
    }
    let said = done.error_text();
    Err(match said.split('\n').map(trim).find(|line| !line.is_empty()) {
        Some(line) => line.to_owned(),
        None if done.overflowed => "stdout maxBuffer length exceeded".into(),
        None if said.is_empty() => format!("Command failed: {} {}", program.display(), args.join(" ")),
        None => format!("Command failed: {} {}\n{said}", program.display(), args.join(" ")),
    })
}

pub fn isolation_problem(ctx: &Context, mode: IsolationMode) -> Option<String> {
    let (program, missing) = match mode {
        IsolationMode::Off => return None,
        IsolationMode::Container => (docker_program(ctx), missing_docker_message(std::env::consts::OS)),
        IsolationMode::Sandbox => (sbx_program(ctx), MISSING_SANDBOX.to_owned()),
    };
    let Some(program) = program else { return Some(missing) };
    READY.answer(
        (mode, program.clone()),
        |_| true,
        || match mode {
            IsolationMode::Sandbox => probe(&program, &["ls", "--json"], Duration::from_secs(15)).err().map(|detail| sandbox_not_ready_message(&detail)),
            _ => {
                let asked = probe(&program, &["version", "--format", "{{.Server.Version}}"], Duration::from_secs(10));
                asked.err().map(|detail| stopped_docker_message(&detail, std::env::consts::OS))
            }
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn how_to_get_docker_running_depends_on_the_system_as_before() {
        let golden: serde_json::Value = serde_json::from_str(include_str!("../tests/golden/agents-detection.json")).unwrap();
        for old in golden["docker"].as_array().unwrap() {
            let system = match old["system"].as_str().unwrap() {
                "darwin" => "macos",
                "win32" => "windows",
                same => same,
            };
            assert_eq!(missing_docker_message(system), old["missing"]);
            assert_eq!(stopped_docker_message("", system), old["stopped"]);
            assert_eq!(stopped_docker_message("why", system), old["detailed"]);
        }
    }
}
