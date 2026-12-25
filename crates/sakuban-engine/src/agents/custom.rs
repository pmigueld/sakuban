use sakuban_core::{ApiError, IsolationMode};

use super::{AgentAdapter, AgentCapabilities, AgentSpec, LaunchInput, LaunchPlan};
use crate::Fallible;
use crate::context::{ParserKind, PromptMode};

const PROMPT_PLACEHOLDER: &str = "<context>";

struct Custom(ParserKind);

pub(super) fn adapter(parser: ParserKind) -> &'static dyn AgentAdapter {
    match parser {
        ParserKind::Claude => &Custom(ParserKind::Claude),
        ParserKind::Opencode => &Custom(ParserKind::Opencode),
        ParserKind::Codex => &Custom(ParserKind::Codex),
        ParserKind::Pi => &Custom(ParserKind::Pi),
        ParserKind::Text => &Custom(ParserKind::Text),
    }
}

impl AgentAdapter for Custom {
    fn parser(&self) -> ParserKind {
        self.0
    }

    fn capabilities(&self) -> AgentCapabilities {
        AgentCapabilities { resume_session: false, preset_session_id: false, reports_usage: false, read_back: false, isolation: &[IsolationMode::Off] }
    }

    fn default_isolation(&self) -> IsolationMode {
        IsolationMode::Off
    }

    fn build_launch(&self, spec: &AgentSpec, input: &LaunchInput) -> Fallible<LaunchPlan> {
        let program = std::slice::from_ref(&spec.program);
        let template = spec.config.command.as_deref().unwrap_or(program);
        let model = input.model.clone().or_else(|| self.default_model(spec));
        if model.is_none() && template.iter().any(|part| part.contains("{model}")) {
            return Err(ApiError::Invalid(format!("{} needs a model", spec.label)));
        }
        let model = model.unwrap_or_default();
        let prompt_file = input.prompt_file.to_string_lossy();
        let mut argv: Vec<String> = template.iter().map(|part| part.replace("{model}", &model).replace("{promptFile}", &prompt_file)).collect();
        let mut display = argv.clone();
        if spec.prompt == PromptMode::Arg {
            argv.push(input.prompt.clone());
            display.push(PROMPT_PLACEHOLDER.into());
        }
        for line in [&mut argv, &mut display] {
            line.extend(spec.config.extra_args.iter().flatten().cloned());
        }
        Ok(LaunchPlan { argv, display, stdin: spec.prompt == PromptMode::Stdin })
    }

    fn default_model(&self, spec: &AgentSpec) -> Option<String> {
        spec.static_models.first().cloned()
    }

    fn not_found(&self, program: &str) -> String {
        format!("`{program}` (from your Sakuban config) was not found.")
    }
}
