use sakuban_core::RunUsage;

use super::claude::attempts;
use super::counts::{Counts, PerModel};
use super::event::{first_line, message_text, nonblank, plain_line, tool_result_text};
use super::json::{Json, Lookup};
use super::limits::names_limit;
use super::{AgentParser, FailureKind, ParsedEvent, ParsedFailure, ParserKind, Terminal, js};

const TRUNCATED: &str = "Response was truncated: the model reached its output token limit.";

const LIMIT_WORDS: [&str; 13] = [
    "usage_limit_reached",
    "usage_not_included",
    "rate_limit_exceeded",
    "you have hit your chatgpt usage limit",
    "you've reached your chatgpt workspace's usage limit",
    "monthly usage limit reached",
    "gousagelimiterror",
    "freeusagelimiterror",
    "insufficient_quota",
    "out of budget",
    "quota exceeded",
    "available balance",
    "billing",
];

const LIMIT_CODES: [&str; 2] = ["subscription_sharing_usage_limit_exceeded", "subscription_sharing_workplace_individual_usage_limit_exceeded"];

const SIGN_IN_WORDS: [&str; 7] =
    ["no api key for ", "no api key found for", "authentication failed for \"", "authentication_error", "invalid_api_key", "invalid x-api-key", "unauthorized"];

const PROVIDER_WORDS: [&str; 20] = [
    "fetch failed",
    "connection error",
    "connection refused",
    "connection lost",
    "socket hang up",
    "network error",
    "getaddrinfo",
    "enotfound",
    "eai_again",
    "other side closed",
    "reset before headers",
    "upstreamconnect",
    "stream ended without",
    "stream disconnected before completion",
    "stream was interrupted",
    "http/2 stream failed",
    "http2 stream failed",
    "time out",
    "timed out",
    "timeout",
];

const PROVIDER_CODES: [&str; 2] = ["subscription_sharing_usage_unavailable", "subscription_sharing_user_unavailable"];

#[derive(Default)]
pub(super) struct PiParser {
    counts: Counts,
    by_model: PerModel,
    turns: u64,
    cost_is_estimate: bool,
    complete: bool,
    session_id: Option<String>,
    session_saved: bool,
    resolved_model: Option<String>,
    summary: Option<String>,
    last_stop: Option<String>,
    last_error: Option<String>,
    terminal: Option<Terminal>,
    failure: Option<ParsedFailure>,
}

struct Wording<'a> {
    text: &'a str,
    lower: String,
}

impl<'a> Wording<'a> {
    fn new(text: &'a str) -> Self {
        Self { text, lower: text.to_ascii_lowercase() }
    }

    fn says(&self, words: &[&str]) -> bool {
        words.iter().any(|word| self.lower.contains(word))
    }

    fn holds(&self, codes: &[&str]) -> bool {
        codes.iter().any(|code| self.text.contains(code))
    }

    fn starts_with_status(&self, statuses: impl Fn(&str) -> bool) -> Option<&'a str> {
        self.text.get(..3).filter(|status| statuses(status)).map(|_| &self.text[3..])
    }

    fn is_limit(&self) -> bool {
        self.says(&LIMIT_WORDS) || self.holds(&LIMIT_CODES) || self.names_plan_code() || self.names_claude_limit()
    }

    fn names_plan_code(&self) -> bool {
        self.text.match_indices("\"code\"").any(|(at, code)| {
            let value = self.text[at + code.len()..].trim_start_matches(js::is_space).strip_prefix(':').map(|rest| rest.trim_start_matches(js::is_space));
            let number = value.map(|value| value.strip_prefix('"').unwrap_or(value)).and_then(|value| value.strip_prefix("1308"));
            number.is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_digit()))
        })
    }

    fn names_claude_limit(&self) -> bool {
        self.lower.split(['\n', '·']).any(|stretch| stretch.split_once("you've hit your ").is_some_and(|(_, rest)| names_limit(rest)))
    }

    fn is_sign_in(&self) -> bool {
        let refused = self.starts_with_status(|status| matches!(status, "401" | "403"));
        self.says(&SIGN_IN_WORDS) || self.asks_to_sign_in() || refused.is_some_and(|rest| !rest.starts_with(js::is_word))
    }

    fn asks_to_sign_in(&self) -> bool {
        let mut lines = self.lower.split(['\n', '\r', '\u{2028}', '\u{2029}']);
        lines.any(|line| line.split_once("run '/login ").is_some_and(|(_, rest)| rest.contains("' to re-authenticate")))
    }

    fn is_provider_error(&self) -> bool {
        self.says(&PROVIDER_WORDS) || self.holds(&PROVIDER_CODES) || self.reaches_upstream() || self.starts_with_provider_error() || self.names_api_error()
    }

    fn reaches_upstream(&self) -> bool {
        self.lower.match_indices("upstream").any(|(at, word)| {
            let mut rest = self.lower[at + word.len()..].chars();
            let joint = rest.next().filter(|c| c.len_utf16() == 1 && !matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'));
            joint.is_some() && rest.as_str().starts_with("connect")
        })
    }

    fn starts_with_provider_error(&self) -> bool {
        let failing = |status: &str| status == "429" || (status.starts_with('5') && status.bytes().all(|byte| byte.is_ascii_digit()));
        let coded = self.starts_with_status(failing).is_some_and(|rest| {
            rest.strip_prefix(':').is_some_and(|rest| rest.starts_with(js::is_space)) || rest.trim_start_matches(js::is_space).starts_with('{')
        });
        coded || ["provider stopped with: ", "provider finish_reason: "].iter().any(|lead| self.lower.starts_with(lead))
    }

    fn names_api_error(&self) -> bool {
        self.lower.match_indices("api error (").any(|(at, words)| {
            let status = &self.lower.as_bytes()[at + words.len()..];
            let bounded = !self.lower[..at].ends_with(js::is_word);
            bounded && status.len() >= 5 && status[..3].iter().all(u8::is_ascii_digit) && &status[3..5] == b"):"
        })
    }
}

fn failure_of(text: &str) -> Option<ParsedFailure> {
    let wording = Wording::new(text);
    let named = |kind, lead| Some(ParsedFailure::new(kind, lead, Some(text), None));
    if wording.is_limit() {
        named(FailureKind::UsageLimit, "The usage limit was reached")
    } else if wording.is_sign_in() {
        named(FailureKind::SignIn, "Pi is not signed in to its model provider, or its sign-in was refused")
    } else if wording.is_provider_error() {
        named(FailureKind::ProviderError, "The model provider failed")
    } else {
        None
    }
}

impl PiParser {
    fn on_assistant(&mut self, message: Option<&Json>) -> Vec<ParsedEvent> {
        self.summary = message_text(message);
        self.last_stop = message.field("stopReason").text().map(str::to_owned);
        self.last_error = message.field("errorMessage").text().filter(|text| !js::is_blank(text)).map(str::to_owned);
        match (self.last_stop.as_deref(), &self.last_error) {
            (Some("error"), Some(error)) => self.failure = failure_of(error),
            (Some("error" | "aborted") | None, _) => {}
            _ => self.failure = None,
        }

        let requested = message.field("model").text();
        let served = message.field("responseModel").text().or(requested).filter(|model| !model.is_empty());
        let provider = message.field("provider").text().filter(|provider| !provider.is_empty());
        let named = served.map(|served| provider.map_or_else(|| served.to_owned(), |provider| format!("{provider}/{served}")));
        if named.is_some() {
            self.resolved_model.clone_from(&named);
        }
        self.turns += 1;

        let usage = message.field("usage");
        if usage.is_some_and(Json::is_structure) {
            let cost = usage.field("cost");
            let counts = Counts {
                input: usage.field("input").number(),
                output: usage.field("output").number(),
                cache_read: usage.field("cacheRead").number(),
                cache_write: usage.field("cacheWrite").number(),
                reasoning: usage.field("reasoning").number(),
                cost: cost.field("total").number(),
            };
            self.counts.add(&counts);
            self.by_model.of(named.as_deref().unwrap_or("unknown")).add(&counts);
            if counts.cost.is_some() && cost.field("totalFromProvider") != Some(&Json::Bool(true)) {
                self.cost_is_estimate = true;
            }
        }

        let shown =
            |block: &Json| nonblank(Some(block), "text").map(ParsedEvent::text).or_else(|| nonblank(Some(block), "thinking").map(ParsedEvent::thinking));
        message.field("content").items().iter().filter_map(shown).collect()
    }

    fn on_settled(&mut self, aborted: bool) -> Vec<ParsedEvent> {
        self.complete = true;
        let error_or = |fallback: &str| Some(self.last_error.clone().unwrap_or_else(|| fallback.to_owned()));
        let (ok, message) = match self.last_stop.as_deref() {
            _ if aborted => (false, error_or("Request aborted")),
            Some("error") => (false, error_or("Request error")),
            Some("aborted") => (false, error_or("Request aborted")),
            Some("length") => (false, Some(TRUNCATED.to_owned())),
            Some("stop" | "toolUse" | "deferred") => (true, None),
            _ => (false, None),
        };
        self.terminal = Some(Terminal { ok, message: message.clone() });
        if ok { Vec::new() } else { vec![ParsedEvent::error(message.unwrap_or_else(|| "Pi finished without an assistant message".into()))] }
    }

    fn on_compacted(event: Option<&Json>) -> Vec<ParsedEvent> {
        if event.field("result").is_some_and(Json::is_structure) {
            return vec![ParsedEvent::status("The conversation was compacted")];
        }
        let error = event.field("errorMessage").text().map(first_line).filter(|error| !error.is_empty());
        error.map(|error| ParsedEvent::status(format!("The conversation could not be compacted: {error}"))).into_iter().collect()
    }
}

impl AgentParser for PiParser {
    fn kind(&self) -> ParserKind {
        ParserKind::Pi
    }

    fn expects_terminal(&self) -> bool {
        true
    }

    fn feed(&mut self, line: &str) -> Vec<ParsedEvent> {
        let Some(event) = Json::event(line) else { return plain_line(line) };
        let event = Some(&event);
        match event.field("type").text() {
            Some("session") => {
                if self.session_id.is_none() {
                    self.session_id = event.field("id").text().map(str::to_owned);
                }
            }
            Some("message_end") => {
                let message = event.field("message");
                let role = message.field("role").text();
                self.session_saved |= matches!(role, Some("user" | "assistant"));
                if role == Some("assistant") {
                    return self.on_assistant(message);
                }
            }
            Some("tool_execution_start") => {
                let input = event.field("args");
                return vec![ParsedEvent::tool(event.field("toolName").text().unwrap_or("tool"), input, &input.given().pretty())];
            }
            Some("tool_execution_end") => {
                let result = event.field("result").given();
                let content = if result.is_some_and(Json::is_structure) { result.field("content").given() } else { result };
                return vec![ParsedEvent::tool_result(&tool_result_text(content), event.field("isError") == Some(&Json::Bool(true)))];
            }
            Some("agent_settled") => return self.on_settled(event.field("aborted") == Some(&Json::Bool(true))),
            Some("auto_retry_start") => {
                let what = event.field("errorMessage").text().filter(|text| !text.is_empty()).map_or_else(|| "an error".into(), first_line);
                let of = attempts(event.field("attempt"), event.field("maxAttempts"));
                return vec![ParsedEvent::status(format!("The model provider answered {what}; retrying{of}"))];
            }
            Some("auto_retry_end") => {
                let given_up = event.field("success") == Some(&Json::Bool(false));
                if let Some(error) = event.field("finalError").text().filter(|error| given_up && !error.is_empty()) {
                    self.failure = failure_of(error);
                }
            }
            Some("compaction_end") => return Self::on_compacted(event),
            _ => {}
        }
        Vec::new()
    }

    fn usage(&self) -> RunUsage {
        RunUsage {
            turns: (!self.counts.is_empty()).then_some(self.turns),
            complete: self.complete,
            cost_is_estimate: self.cost_is_estimate,
            ..self.by_model.usage(&self.counts)
        }
    }

    fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    fn session_saved(&self) -> Option<bool> {
        Some(self.session_saved)
    }

    fn resolved_model(&self) -> Option<&str> {
        self.resolved_model.as_deref()
    }

    fn summary(&self) -> Option<&str> {
        self.summary.as_deref()
    }

    fn terminal(&self) -> Option<&Terminal> {
        self.terminal.as_ref()
    }

    fn failure(&self) -> Option<&ParsedFailure> {
        self.failure.as_ref()
    }
}
