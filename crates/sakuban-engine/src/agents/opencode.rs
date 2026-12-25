use std::path::{Path, PathBuf};
use std::time::Duration;

use sakuban_core::{IsolationMode, text};

use super::Remembered;
use super::{
    AgentAdapter, AgentCapabilities, AgentSpec, LaunchInput, LaunchPlan, MODELS_LAST, ReadBackInput, ReadBackOutcome, RunExecutable, push_choice,
    reported_version, tool_not_installed,
};
use crate::Fallible;
use crate::context::ParserKind;
use crate::process::Run;

const PROJECT_CONFIG_OFF: [(&str, &str); 2] = [("OPENCODE_DISABLE_PROJECT_CONFIG", "1"), ("OPENCODE_CONFIG_PROJECT_DISABLE", "1")];
const EXPORT_LIMIT: usize = 64 * 1024 * 1024;

static LISTED: Remembered<PathBuf, Vec<String>> = Remembered::new(MODELS_LAST);

pub(super) struct Opencode;

fn names_a_model(line: &str) -> bool {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '@' | '-');
    line.split_once('/')
        .is_some_and(|(provider, model)| !provider.is_empty() && provider.chars().all(plain) && !model.is_empty() && !model.contains(text::is_space))
}

fn is_session_id(id: &str) -> bool {
    (1..=200).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

impl AgentAdapter for Opencode {
    fn parser(&self) -> ParserKind {
        ParserKind::Opencode
    }

    fn capabilities(&self) -> AgentCapabilities {
        AgentCapabilities { resume_session: true, preset_session_id: false, reports_usage: true, read_back: true, isolation: &[IsolationMode::Off] }
    }

    fn default_isolation(&self) -> IsolationMode {
        IsolationMode::Off
    }

    fn build_launch(&self, spec: &AgentSpec, input: &LaunchInput) -> Fallible<LaunchPlan> {
        let mut argv: Vec<String> = [&spec.program, "run", "--format", "json"].map(str::to_owned).into();
        if spec.config.auto_approve != Some(false) {
            argv.push("--auto".into());
        }
        argv.push("--standalone".into());
        push_choice(&mut argv, "--session", input.session_id.as_deref().filter(|_| input.resume));
        push_choice(&mut argv, "-m", input.model.as_deref());
        argv.extend(spec.config.extra_args.iter().flatten().cloned());
        Ok(LaunchPlan::on_stdin(argv))
    }

    fn default_model(&self, _spec: &AgentSpec) -> Option<String> {
        None
    }

    fn not_found(&self, program: &str) -> String {
        tool_not_installed(program)
    }

    fn env(&self) -> &'static [(&'static str, &'static str)] {
        &PROJECT_CONFIG_OFF
    }

    fn version(&self, run: RunExecutable<'_>) -> Option<String> {
        reported_version(run)
    }

    fn list_models(&self, executable: &Path, run: RunExecutable<'_>) -> Option<Vec<String>> {
        let list = || {
            let output = run(&["models", "--standalone"], Duration::from_secs(30)).unwrap_or_default();
            output.split('\n').map(text::trim).filter(|line| names_a_model(line)).map(str::to_owned).collect()
        };
        Some(LISTED.answer(executable.to_path_buf(), |_| true, list))
    }

    fn read_back(&self, input: ReadBackInput<'_>) -> ReadBackOutcome {
        let session = input.session_id.filter(|id| is_session_id(id));
        let (ParserKind::Opencode, Some(session)) = (input.parser.kind(), session) else { return ReadBackOutcome::Skipped };
        let mut run = Run::new(input.executable, input.cwd).args(["session", "export", "--standalone", session]).timeout(Duration::from_secs(60));
        run.command.env_clear().envs(input.env).envs(PROJECT_CONFIG_OFF);
        run.max_output = EXPORT_LIMIT;
        let output = run.finish().ok().filter(crate::process::Finished::success).map(|done| done.text()).unwrap_or_default();
        if output.is_empty() {
            ReadBackOutcome::Unreadable
        } else if input.parser.read_export(&output, input.since_ms) {
            ReadBackOutcome::Read
        } else {
            ReadBackOutcome::Unparsable
        }
    }
}
