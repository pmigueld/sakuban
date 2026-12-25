use sakuban_core::RunEventKind;

use super::json::{Json, Lookup};
use super::{ParsedEvent, js};

const DETAIL_LIMIT: usize = 4000;
const EVENT_LIMIT: usize = 100_000;
const LINE_LIMIT: usize = 300;

const TELLING_INPUTS: [&str; 9] = ["command", "file_path", "filePath", "path", "pattern", "url", "query", "description", "prompt"];

impl ParsedEvent {
    fn new(kind: RunEventKind, text: String) -> Self {
        Self { kind, text, tool: None, detail: None, is_error: None }
    }

    pub(super) fn status(text: impl Into<String>) -> Self {
        Self::new(RunEventKind::Status, text.into())
    }

    pub(super) fn text(text: &str) -> Self {
        Self::new(RunEventKind::Text, truncate(text, EVENT_LIMIT))
    }

    pub(super) fn whole_text(text: impl Into<String>) -> Self {
        Self::new(RunEventKind::Text, text.into())
    }

    pub(super) fn thinking(text: &str) -> Self {
        Self::new(RunEventKind::Thinking, truncate(text, EVENT_LIMIT))
    }

    pub(super) fn whole_thinking(text: impl Into<String>) -> Self {
        Self::new(RunEventKind::Thinking, text.into())
    }

    pub(super) fn error(text: impl Into<String>) -> Self {
        Self::new(RunEventKind::Error, text.into()).marked_error()
    }

    pub(super) fn marked_error(self) -> Self {
        Self { is_error: Some(true), ..self }
    }

    pub(super) fn tool(tool: &str, input: Option<&Json>, detail: &str) -> Self {
        Self { tool: Some(tool.to_owned()), detail: Some(detail_of(detail)), ..Self::new(RunEventKind::Tool, describe(tool, input)) }
    }

    pub(super) fn tool_result(text: &str, failed: bool) -> Self {
        let line = first_line(text);
        let shown = if line.is_empty() { "(no output)".to_owned() } else { line };
        Self { detail: Some(detail_of(text)), is_error: failed.then_some(true), ..Self::new(RunEventKind::ToolResult, shown) }
    }
}

pub(super) fn plain_line(line: &str) -> Vec<ParsedEvent> {
    if js::is_blank(line) { Vec::new() } else { vec![ParsedEvent::text(line)] }
}

pub(super) fn truncate(text: &str, limit: usize) -> String {
    js::cut(text, limit).map_or_else(|| text.to_owned(), |(kept, left)| format!("{kept}\n… ({left} more characters)"))
}

pub(super) fn detail_of(text: &str) -> String {
    truncate(text, DETAIL_LIMIT)
}

pub fn first_line(text: &str) -> String {
    let line = text.split('\n').find(|line| !js::is_blank(line)).unwrap_or_default();
    js::cut(line, LINE_LIMIT).map_or_else(|| line.to_owned(), |(kept, _)| format!("{kept}…"))
}

fn describe(tool: &str, input: Option<&Json>) -> String {
    let telling = TELLING_INPUTS.iter().find_map(|key| input.field(key).text().filter(|text| !text.is_empty()));
    telling.map_or_else(|| tool.to_owned(), |text| format!("{tool}: {}", first_line(text)))
}

pub(super) fn message_text(message: Option<&Json>) -> Option<String> {
    let texts: Vec<&str> = message.field("content").items().iter().filter_map(|block| nonblank(Some(block), "text")).collect();
    let joined = texts.join("\n");
    Some(js::trim(&joined)).filter(|text| !text.is_empty()).map(str::to_owned)
}

pub(super) fn nonblank<'a>(block: Option<&'a Json>, kind: &str) -> Option<&'a str> {
    let text = if block.field("type").text() == Some(kind) { block.field(kind).text() } else { None };
    text.filter(|text| !js::is_blank(text))
}

pub(super) fn tool_result_text(content: Option<&Json>) -> String {
    let Some(Json::Array(parts)) = content else { return content.pretty() };
    let part_text = |part: &Json| match Some(part).field("type").text() {
        Some("text") => Some(part).field("text").given().map(Json::spelled).unwrap_or_default(),
        Some("image") => "[image]".to_owned(),
        _ => part.pretty(),
    };
    parts.iter().map(part_text).collect::<Vec<_>>().join("\n")
}
