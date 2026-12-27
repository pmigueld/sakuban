use std::path::{Path, PathBuf};
use std::time::Duration;

use sakuban_core::{IsolationMode, text};

use super::Remembered;
use super::{
    AgentAdapter, AgentCapabilities, AgentSpec, LaunchInput, LaunchIsolation, LaunchPlan, MODELS_LAST, RunExecutable, push_choice, reported_version,
    tool_not_installed,
};
use crate::context::ParserKind;
use crate::parsers::json::{Json, Lookup};
use crate::{Fallible, failed};

pub const EFFORTS: [&str; 7] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

const TOOLS: &str = "read,bash,edit,write";
const NOTHING_OF_THE_FOLDER: [&str; 6] = ["--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-context-files", "--no-mcp"];
const SUBSCRIPTION_NOTE: &str =
    "Through Pi, a Claude subscription draws on paid extra usage rather than your plan (Pi's own warning). Claude Code uses the plan.";

static LISTED: Remembered<PathBuf, Vec<String>> = Remembered::new(MODELS_LAST);

pub(super) struct Pi;

fn columns(line: &str) -> Vec<&str> {
    let mut columns = Vec::new();
    let mut rest = text::trim(line);
    let mut from = 0;
    while let Some(at) = rest[from..].find(text::is_space).map(|at| from + at) {
        let after = text::trim_start(&rest[at..]);
        let gap = &rest[at..rest.len() - after.len()];
        if text::utf16_len(gap) < 2 {
            from = at + gap.len();
            continue;
        }
        columns.push(&rest[..at]);
        rest = after;
        from = 0;
    }
    columns.push(rest);
    columns
}

fn model_of(line: &str) -> Option<String> {
    match columns(line).as_slice() {
        [provider, model, _, ..] if *provider != "provider" && *model != "model" => Some(format!("{provider}/{model}")),
        _ => None,
    }
}

impl AgentAdapter for Pi {
    fn parser(&self) -> ParserKind {
        ParserKind::Pi
    }

    fn capabilities(&self) -> AgentCapabilities {
        AgentCapabilities {
            resume_session: true,
            preset_session_id: true,
            reports_usage: true,
            read_back: false,
            isolation: &[IsolationMode::Off, IsolationMode::Container],
        }
    }

    fn default_isolation(&self) -> IsolationMode {
        IsolationMode::Container
    }

    fn build_launch(&self, spec: &AgentSpec, input: &LaunchInput) -> Fallible<LaunchPlan> {
        let session = input.session_id.as_deref().filter(|id| !id.is_empty()).ok_or_else(|| failed("Pi runs need a session id"))?;
        let mut argv: Vec<String> = [&spec.program, "--mode", "json"].map(str::to_owned).into();
        argv.extend(NOTHING_OF_THE_FOLDER.iter().chain(&["--tools", TOOLS]).map(ToString::to_string));
        let (extension, sessions) = match &input.isolation {
            LaunchIsolation::Container { extension_file, session_dir } => (Some(extension_file), Some(session_dir)),
            LaunchIsolation::Off { session_dir } => (None, session_dir.as_ref()),
            LaunchIsolation::Sandbox => (None, None),
        };
        for (flag, path) in [("-e", extension), ("--session-dir", sessions)] {
            push_choice(&mut argv, flag, path.map(|path| path.to_string_lossy()).as_deref());
        }
        argv.extend([if input.resume { "--session" } else { "--session-id" }, session].map(str::to_owned));
        push_choice(&mut argv, "--model", input.model.as_deref());
        push_choice(&mut argv, "--thinking", input.effort.as_deref());
        argv.extend(spec.config.extra_args.iter().flatten().cloned());
        Ok(LaunchPlan::on_stdin(argv))
    }

    fn default_model(&self, _spec: &AgentSpec) -> Option<String> {
        None
    }

    fn not_found(&self, program: &str) -> String {
        tool_not_installed(program)
    }

    fn billing_note(&self, run: RunExecutable<'_>) -> Option<String> {
        let output = run(&["auth", "check", "--provider", "anthropic", "--json", "--no-refresh"], Duration::from_secs(15))?;
        let check = Json::parse(&output);
        let says = |key: &str, value: &str| check.as_ref().field(key).text() == Some(value);
        (says("status", "ready") && says("authType", "oauth")).then(|| SUBSCRIPTION_NOTE.into())
    }

    fn version(&self, run: RunExecutable<'_>) -> Option<String> {
        reported_version(run)
    }

    fn list_models(&self, executable: &Path, run: RunExecutable<'_>) -> Option<Vec<String>> {
        let list = || {
            let args: Vec<&str> = std::iter::once("--list-models").chain(NOTHING_OF_THE_FOLDER).collect();
            run(&args, Duration::from_secs(30)).unwrap_or_default().split('\n').filter_map(model_of).collect()
        };
        Some(LISTED.answer(executable.to_path_buf(), |models| !models.is_empty(), list))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_are_parted_by_two_spaces_or_more() {
        assert_eq!(columns("  a b  c\t\td \u{a0} e "), ["a b", "c", "d", "e"]);
        assert_eq!(columns(""), [""]);
    }
}
