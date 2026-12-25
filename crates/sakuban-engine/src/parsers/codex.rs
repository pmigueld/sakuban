use sakuban_core::{RunUsage, TokenCounts};

use super::counts::Counts;
use super::json::{Json, Lookup};
use super::limits::{iso_time, limit_wording};
use super::{AgentParser, FailureKind, ParsedEvent, ParsedFailure, ParserKind, SessionRecord, Terminal, js};

#[derive(Default)]
pub(super) struct CodexParser {
    session_id: Option<String>,
    saved: bool,
    model: Option<String>,
    answer: Option<String>,
    latest: Option<String>,
    terminal: Option<Terminal>,
    failure: Option<ParsedFailure>,
    usage: RunUsage,
}

pub(crate) fn codex_counts(last: Option<&Json>, baseline: Option<&Json>) -> TokenCounts {
    let since = |key: &str| last.field(key).number().map(|value| (value - baseline.field(key).number().unwrap_or(0.0)).max(0.0));
    let cached = since("cached_input_tokens");
    let counts = Counts {
        input: since("input_tokens").map(|input| (input - cached.unwrap_or(0.0)).max(0.0)),
        output: since("output_tokens"),
        cache_read: cached,
        cache_write: since("cache_write_input_tokens"),
        reasoning: since("reasoning_output_tokens"),
        cost: None,
    };
    counts.tokens()
}

fn named_input(key: &str, value: Option<&Json>) -> Json {
    Json::Object(value.map(|value| (key.to_owned(), value.clone())).into_iter().collect())
}

fn tool(name: &str, input: &Json) -> ParsedEvent {
    ParsedEvent::tool(name, Some(input), &input.pretty())
}

fn spelled_or_empty(value: Option<&Json>) -> String {
    value.given().map(Json::spelled).unwrap_or_default()
}

impl CodexParser {
    fn on_item(&mut self, item: Option<&Json>, started: bool) -> Vec<ParsedEvent> {
        let kind = item.field("type").text();
        match (kind, started) {
            (Some("command_execution"), true) => vec![tool("shell", &named_input("command", item.field("command")))],
            (Some("command_execution"), false) => {
                let failed = !matches!(item.field("exit_code"), Some(Json::Number(0.0)));
                vec![ParsedEvent::tool_result(&spelled_or_empty(item.field("aggregated_output")), failed)]
            }
            (Some("mcp_tool_call"), true) => {
                let name = format!("{}.{}", item.field("server").spelled(), item.field("tool").spelled());
                let input = item.field("arguments");
                vec![ParsedEvent::tool(&name, input, &input.pretty())]
            }
            (Some("mcp_tool_call"), false) => {
                let error = item.field("error");
                let failed = error.truthy() || item.field("status").text() == Some("failed");
                vec![ParsedEvent::tool_result(&error.given().or(item.field("result")).pretty(), failed)]
            }
            (Some(kind), false) => self.on_completed(kind, item),
            _ => Vec::new(),
        }
    }

    fn on_completed(&mut self, kind: &str, item: Option<&Json>) -> Vec<ParsedEvent> {
        let text = item.field("text").text().filter(|text| !js::is_blank(text));
        match kind {
            "agent_message" => {
                let Some(text) = text else { return Vec::new() };
                self.failure = None;
                self.latest = Some(text.to_owned());
                if item.field("phase").text() == Some("final_answer") {
                    self.answer = Some(text.to_owned());
                }
                vec![ParsedEvent::whole_text(text)]
            }
            "reasoning" => text.map(ParsedEvent::whole_thinking).into_iter().collect(),
            "file_change" => {
                let changes = item.field("changes").items().iter().map(Some);
                let paths: Vec<String> = changes.map(|change| format!("{} {}", change.field("kind").spelled(), change.field("path").spelled())).collect();
                let paths = paths.join("\n");
                vec![ParsedEvent::tool("edit", Some(&named_input("path", Some(&Json::Text(paths.clone())))), &paths)]
            }
            "web_search" => vec![tool("web_search", &named_input("query", item.field("query")))],
            "todo_list" => {
                let tasks = item.field("items").items().iter().map(Some);
                let line = |task: Option<&Json>| format!("[{}] {}", if task.field("completed").truthy() { 'x' } else { ' ' }, task.field("text").spelled());
                vec![ParsedEvent::whole_text(tasks.map(line).collect::<Vec<_>>().join("\n"))]
            }
            "error" => vec![ParsedEvent::whole_text(spelled_or_empty(item.field("message"))).marked_error()],
            _ => Vec::new(),
        }
    }
}

impl AgentParser for CodexParser {
    fn kind(&self) -> ParserKind {
        ParserKind::Codex
    }

    fn expects_terminal(&self) -> bool {
        true
    }

    fn feed(&mut self, line: &str) -> Vec<ParsedEvent> {
        let Some(event) = Json::event(line) else {
            return if js::is_blank(line) { Vec::new() } else { vec![ParsedEvent::whole_text(line)] };
        };
        let event = Some(&event);
        match event.field("type").text() {
            Some("thread.started") => {
                if let Some(id) = event.field("thread_id").text() {
                    self.session_id = Some(id.to_owned());
                }
            }
            Some("turn.started") => {
                self.saved = true;
                self.terminal = None;
            }
            Some("item.started") => return self.on_item(event.field("item"), true),
            Some("item.completed") => return self.on_item(event.field("item"), false),
            Some("turn.completed") => {
                self.failure = None;
                self.usage = RunUsage { counts: codex_counts(event.field("usage"), None), complete: true, ..RunUsage::default() };
                self.terminal = Some(Terminal { ok: true, message: None });
            }
            Some("turn.failed") => {
                let message = event.field("error").field("message").given().map_or_else(|| "Codex failed".into(), Json::spelled);
                self.failure = limit_wording(&message).map(|limit| ParsedFailure {
                    kind: FailureKind::UsageLimit,
                    message: message.clone(),
                    resets_at: limit.resets_at.map(iso_time),
                });
                self.terminal = Some(Terminal { ok: false, message: Some(message.clone()) });
                return vec![ParsedEvent::error(message)];
            }
            Some("error") => return vec![ParsedEvent::whole_text(spelled_or_empty(event.field("message"))).marked_error()],
            _ => {}
        }
        Vec::new()
    }

    fn usage(&self) -> RunUsage {
        self.usage.clone()
    }

    fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    fn session_saved(&self) -> Option<bool> {
        Some(self.saved)
    }

    fn resolved_model(&self) -> Option<&str> {
        self.model.as_deref()
    }

    fn summary(&self) -> Option<&str> {
        self.answer.as_deref().or(self.latest.as_deref())
    }

    fn terminal(&self) -> Option<&Terminal> {
        self.terminal.as_ref()
    }

    fn failure(&self) -> Option<&ParsedFailure> {
        self.failure.as_ref()
    }

    fn apply_session_record(&mut self, record: &SessionRecord) {
        self.model.clone_from(&record.model);
        self.usage = RunUsage::default();
        let Some(counts) = &record.counts else { return };
        self.usage = RunUsage { counts: counts.clone(), turns: Some(record.turns), complete: true, ..RunUsage::default() };
        if let Some(model) = record.model.as_ref().filter(|model| !model.is_empty()) {
            self.usage.by_model.insert(model.clone(), counts.clone());
        }
    }

    fn forget_usage(&mut self) {
        self.usage = RunUsage::default();
    }
}
