mod claude;
mod codex;
mod counts;
mod event;
pub(crate) mod js;
pub(crate) mod json;
mod limits;
mod opencode;
mod pi;
mod text;

use sakuban_core::{RunEventKind, RunUsage, TokenCounts};

pub(crate) use codex::codex_counts;
pub use event::first_line;

use crate::context::ParserKind;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedEvent {
    pub kind: RunEventKind,
    pub text: String,
    pub tool: Option<String>,
    pub detail: Option<String>,
    pub is_error: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Terminal {
    pub ok: bool,
    pub message: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FailureKind {
    UsageLimit,
    SignIn,
    ProviderError,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedFailure {
    pub kind: FailureKind,
    pub message: String,
    pub resets_at: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct SessionRecord {
    pub counts: Option<TokenCounts>,
    pub turns: u64,
    pub model: Option<String>,
}

pub trait AgentParser: Send {
    fn kind(&self) -> ParserKind;
    fn expects_terminal(&self) -> bool;
    fn feed(&mut self, line: &str) -> Vec<ParsedEvent>;
    fn usage(&self) -> RunUsage;
    fn session_id(&self) -> Option<&str>;
    fn session_saved(&self) -> Option<bool>;
    fn resolved_model(&self) -> Option<&str>;
    fn summary(&self) -> Option<&str>;
    fn terminal(&self) -> Option<&Terminal>;
    fn failure(&self) -> Option<&ParsedFailure>;

    fn read_export(&mut self, _export: &str, _since_ms: Option<i64>) -> bool {
        false
    }

    fn apply_session_record(&mut self, _record: &SessionRecord) {}

    fn forget_usage(&mut self) {}
}

pub fn create_parser(kind: ParserKind) -> Box<dyn AgentParser> {
    match kind {
        ParserKind::Claude => Box::<claude::ClaudeParser>::default(),
        ParserKind::Opencode => Box::<opencode::OpencodeParser>::default(),
        ParserKind::Codex => Box::<codex::CodexParser>::default(),
        ParserKind::Pi => Box::<pi::PiParser>::default(),
        ParserKind::Text => Box::<text::TextParser>::default(),
    }
}
