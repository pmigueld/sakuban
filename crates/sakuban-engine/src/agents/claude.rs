use sakuban_core::IsolationMode;

use super::{AgentAdapter, AgentCapabilities, AgentSpec, LaunchInput, LaunchIsolation, LaunchPlan, RunExecutable, reported_version, tool_not_installed};
use crate::context::ParserKind;
use crate::{Fallible, failed};

pub const MODELS: [&str; 4] = ["fable", "opus", "sonnet", "haiku"];
pub const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];
const DISALLOWED: &str = "Bash(git push *)";

pub(super) struct Claude;

impl AgentAdapter for Claude {
    fn parser(&self) -> ParserKind {
        ParserKind::Claude
    }

    fn capabilities(&self) -> AgentCapabilities {
        AgentCapabilities {
            resume_session: true,
            preset_session_id: true,
            reports_usage: true,
            read_back: false,
            isolation: &[IsolationMode::Off, IsolationMode::Sandbox],
        }
    }

    fn default_isolation(&self) -> IsolationMode {
        IsolationMode::Off
    }

    fn build_launch(&self, spec: &AgentSpec, input: &LaunchInput) -> Fallible<LaunchPlan> {
        let config = &spec.config;
        let session = input.session_id.as_deref().filter(|id| !id.is_empty()).ok_or_else(|| failed("Claude Code runs need a session id"))?;
        let mut argv: Vec<String> =
            [&spec.program, "-p", "--output-format", "stream-json", "--verbose", "--setting-sources", "user", "--permission-mode"].map(str::to_owned).into();
        argv.push(config.permission_mode.clone().filter(|mode| !mode.is_empty()).unwrap_or_else(|| "auto".into()));
        argv.extend(["--permission-prompts", "none"].map(str::to_owned));
        let allowed = config.allowed_tools.clone().unwrap_or_default();
        let disallowed = config.disallowed_tools.clone().unwrap_or_else(|| vec![DISALLOWED.into()]);
        for (flag, tools) in [("--allowedTools", allowed), ("--disallowedTools", disallowed)] {
            if !tools.is_empty() {
                argv.push(flag.into());
                argv.extend(tools);
            }
        }
        argv.extend([if input.resume { "--resume" } else { "--session-id" }, session].map(str::to_owned));
        super::push_choice(&mut argv, "--model", input.model.as_deref());
        super::push_choice(&mut argv, "--effort", input.effort.as_deref());
        if input.isolation == LaunchIsolation::Sandbox {
            argv.push("--strict-mcp-config".into());
        }
        argv.extend(config.extra_args.iter().flatten().cloned());
        Ok(LaunchPlan::on_stdin(argv))
    }

    fn default_model(&self, _spec: &AgentSpec) -> Option<String> {
        None
    }

    fn not_found(&self, program: &str) -> String {
        tool_not_installed(program)
    }

    fn version(&self, run: RunExecutable<'_>) -> Option<String> {
        reported_version(run)
    }
}
