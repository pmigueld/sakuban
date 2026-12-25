use std::collections::HashMap;

use sakuban_core::RunUsage;

use super::counts::{Counts, PerModel, plus, whole};
use super::event::{message_text, nonblank, plain_line, tool_result_text};
use super::json::{Json, Lookup};
use super::limits::{iso_time, limit_wording, time_of_seconds};
use super::{AgentParser, FailureKind, ParsedEvent, ParsedFailure, ParserKind, Terminal, js};

const LIMIT_REACHED: &str = "Claude's usage limit was reached";
const SIGNED_OUT: &str = "Claude Code is not signed in, or its sign-in was refused";
const API_FAILED: &str = "The Claude API failed";

struct Message {
    model: String,
    counts: Counts,
}

struct BlockedLimit<'a> {
    window: Option<&'a str>,
    resets_at: Option<i64>,
}

#[derive(Default)]
pub(super) struct ClaudeParser {
    messages: HashMap<String, Message>,
    anonymous: usize,
    totals: Counts,
    per_model: PerModel,
    last: Option<RunUsage>,
    cost_is_estimate: bool,
    session_id: Option<String>,
    session_saved: bool,
    resolved_model: Option<String>,
    summary: Option<String>,
    terminal: Option<Terminal>,
    failure: Option<ParsedFailure>,
    limit_window: Option<String>,
    reset_at: Option<i64>,
}

fn window_phrase(window: Option<&str>) -> &'static str {
    match window {
        Some("five_hour") => " (five-hour window)",
        Some("seven_day" | "seven_day_overage_included") => " (seven-day window)",
        Some("seven_day_opus") => " (seven-day Opus window)",
        Some("seven_day_sonnet") => " (seven-day Sonnet window)",
        Some("overage") => " (overage window)",
        _ => "",
    }
}

fn blocked_limit(info: Option<&Json>) -> Option<BlockedLimit<'_>> {
    let overage = matches!(info.field("overageStatus").text(), Some("allowed" | "allowed_warning"))
        || ["isUsingOverage", "overageInUse"].iter().any(|key| info.field(key) == Some(&Json::Bool(true)));
    let blocked = info.field("status").text() == Some("rejected") && !overage;
    blocked.then(|| BlockedLimit { window: info.field("rateLimitType").text(), resets_at: time_of_seconds(info.field("resetsAt").number()) })
}

fn result_text(event: Option<&Json>) -> Option<String> {
    let said = |value: Option<&'_ Json>| value.text().filter(|text| !js::is_blank(text)).map(str::to_owned);
    said(event.field("result")).or_else(|| {
        let errors: Vec<String> = event.field("errors").items().iter().filter_map(|error| said(Some(error))).collect();
        (!errors.is_empty()).then(|| errors.join("\n"))
    })
}

impl ClaudeParser {
    fn note_limit(&mut self, window: Option<&str>, resets_at: Option<i64>) {
        if let Some(window) = window {
            self.limit_window = Some(window.to_owned());
        }
        self.reset_at = self.reset_at.max(resets_at);
    }

    fn forget_failure(&mut self) {
        self.failure = None;
        self.limit_window = None;
        self.reset_at = None;
    }

    fn limit_failure(&self, text: Option<&str>) -> ParsedFailure {
        let lead = format!("{LIMIT_REACHED}{}", window_phrase(self.limit_window.as_deref()));
        ParsedFailure::new(FailureKind::UsageLimit, &lead, text.filter(|text| limit_wording(text).is_none()), self.reset_at)
    }

    fn assistant_failure(&mut self, event: Option<&Json>, message: Option<&Json>) -> Option<ParsedFailure> {
        let error = event.field("error").text()?;
        let text = message_text(message);
        let text = text.as_deref();
        match error {
            "rate_limit" => {
                if let Some(limit) = blocked_limit(event.field("api_error_params").field("rate_limit_info")) {
                    self.note_limit(limit.window, limit.resets_at);
                }
                Some(self.limit_failure(text))
            }
            "billing_error" => Some(ParsedFailure::new(FailureKind::UsageLimit, LIMIT_REACHED, text, None)),
            "authentication_failed" | "oauth_org_not_allowed" | "account_on_hold" | "verification_required" | "cloud_credential_error" => {
                Some(ParsedFailure::new(FailureKind::SignIn, SIGNED_OUT, text, None))
            }
            "overloaded" | "server_error" => Some(ParsedFailure::new(FailureKind::ProviderError, API_FAILED, text, None)),
            _ => None,
        }
    }

    fn live_usage(&self) -> RunUsage {
        RunUsage { cost_is_estimate: self.cost_is_estimate, ..self.per_model.usage(&self.totals) }
    }

    fn count_message(&mut self, message: Option<&Json>, model: &str) {
        let usage = message.field("usage");
        if !usage.truthy() {
            return;
        }
        let id = message.field("id").text().map_or_else(
            || {
                self.anonymous += 1;
                format!("anonymous-{}", self.anonymous - 1)
            },
            str::to_owned,
        );
        let counts = Counts {
            input: usage.field("input_tokens").number(),
            output: usage.field("output_tokens").number(),
            cache_read: usage.field("cache_read_input_tokens").number(),
            cache_write: usage.field("cache_creation_input_tokens").number(),
            ..Counts::default()
        };
        let Some(previous) = self.messages.get_mut(&id) else {
            self.totals.add(&counts);
            self.per_model.of(model).add(&counts);
            self.messages.insert(id, Message { model: model.to_owned(), counts });
            return;
        };
        let subtotal = self.per_model.of(&previous.model);
        let grow = |known: &mut Option<f64>, next: Option<f64>, total: &mut Option<f64>, subtotal: &mut Option<f64>| {
            let Some(next) = next.filter(|next| known.is_none_or(|known| *next > known)) else { return };
            let more = Some(next - known.unwrap_or(0.0));
            *known = Some(next);
            *total = plus(*total, more);
            *subtotal = plus(*subtotal, more);
        };
        grow(&mut previous.counts.input, counts.input, &mut self.totals.input, &mut subtotal.input);
        grow(&mut previous.counts.output, counts.output, &mut self.totals.output, &mut subtotal.output);
        grow(&mut previous.counts.cache_read, counts.cache_read, &mut self.totals.cache_read, &mut subtotal.cache_read);
        grow(&mut previous.counts.cache_write, counts.cache_write, &mut self.totals.cache_write, &mut subtotal.cache_write);
    }

    fn on_assistant(&mut self, event: Option<&Json>) -> Vec<ParsedEvent> {
        let message = event.field("message");
        let model = message.field("model").text().unwrap_or("unknown");
        if let Some(named) = self.assistant_failure(event, message) {
            self.failure = Some(named);
        } else if model != "<synthetic>" && event.field("error").given().is_none() && event.field("parent_tool_use_id").given().is_none() {
            self.forget_failure();
        }
        self.count_message(message, model);
        let shown = |block: &Json| {
            let block = Some(block);
            if let Some(text) = nonblank(block, "text") {
                Some(ParsedEvent::text(text))
            } else if let Some(text) = nonblank(block, "thinking") {
                Some(ParsedEvent::thinking(text))
            } else if block.field("type").text() == Some("tool_use") {
                let input = block.field("input");
                Some(ParsedEvent::tool(block.field("name").text().unwrap_or("tool"), input, &input.pretty()))
            } else {
                None
            }
        };
        message.field("content").items().iter().filter_map(shown).collect()
    }

    fn on_result(&mut self, event: Option<&Json>) -> Vec<ParsedEvent> {
        let subtype = event.field("subtype");
        let ok = subtype.text() == Some("success") && event.field("is_error") != Some(&Json::Bool(true));
        let text = event.field("result").text().filter(|text| !text.is_empty());
        let message = (!ok).then(|| text.map_or_else(|| subtype.given().map_or_else(|| "error".into(), Json::spelled), str::to_owned));
        self.terminal = Some(Terminal { ok, message: message.clone() });
        if ok && let Some(text) = text {
            self.summary = Some(text.to_owned());
        }
        if self.session_id.is_none() {
            self.session_id = event.field("session_id").text().map(str::to_owned);
        }
        if !ok {
            self.name_failure(event);
        }
        self.last = Some(self.final_usage(event));
        message.map(ParsedEvent::error).into_iter().collect()
    }

    fn name_failure(&mut self, event: Option<&Json>) {
        let words = result_text(event);
        let words = words.as_deref();
        let wording = words.and_then(limit_wording);
        let status = event.field("api_error_status").number();
        let limited = status == Some(429.0) || event.field("terminal_reason").text() == Some("blocking_limit");
        if limited || (wording.is_some() && self.failure.is_none() && !status.is_some_and(refused_or_broken)) {
            if let Some(wording) = wording {
                self.note_limit(None, wording.resets_at);
            }
            self.failure = Some(self.limit_failure(words));
        } else if matches!(status, Some(401.0 | 403.0)) {
            self.failure = Some(ParsedFailure::new(FailureKind::SignIn, SIGNED_OUT, words, None));
        } else if status.is_some_and(refused_or_broken) {
            self.failure = Some(ParsedFailure::new(FailureKind::ProviderError, API_FAILED, words, None));
        }
    }

    fn final_usage(&self, event: Option<&Json>) -> RunUsage {
        let per_model = event.field("modelUsage").map(Json::entries).unwrap_or_default();
        let used = event.field("usage");
        let mut usage = if !per_model.is_empty() {
            let mut models = PerModel::default();
            let mut total = Counts::default();
            for (model, reported) in per_model {
                let reported = Some(reported);
                let counts = Counts {
                    input: reported.field("inputTokens").number(),
                    output: reported.field("outputTokens").number(),
                    cache_read: reported.field("cacheReadInputTokens").number(),
                    cache_write: reported.field("cacheCreationInputTokens").number(),
                    reasoning: reported.field("thinkingTokens").number(),
                    cost: reported.field("costUSD").number(),
                };
                models.of(&model).add(&counts);
                total.add(&counts);
            }
            models.usage(&total)
        } else if used.is_some_and(Json::is_structure) {
            let counts = Counts {
                input: used.field("input_tokens").number(),
                output: used.field("output_tokens").number(),
                cache_read: used.field("cache_read_input_tokens").number(),
                cache_write: used.field("cache_creation_input_tokens").number(),
                ..Counts::default()
            };
            PerModel::default().usage(&counts)
        } else {
            self.live_usage()
        };
        if let Some(cost) = event.field("total_cost_usd").number() {
            usage.counts.cost_usd = Some(cost);
        }
        usage.turns = whole(event.field("num_turns").number());
        usage.cost_is_estimate = self.cost_is_estimate;
        usage.complete = true;
        usage
    }

    fn on_system(&mut self, event: Option<&Json>) -> Vec<ParsedEvent> {
        match event.field("subtype").text() {
            Some("init") => {
                if let Some(id) = event.field("session_id").text() {
                    self.session_id = Some(id.to_owned());
                }
                if let Some(model) = event.field("model").text() {
                    self.resolved_model = Some(model.to_owned());
                }
                self.cost_is_estimate = event.field("apiKeySource").text() == Some("none");
                let version = event.field("claude_code_version").text().map(|version| format!(" {version}")).unwrap_or_default();
                let mode = event.field("permissionMode").text().map(|mode| format!(", permission mode {mode}")).unwrap_or_default();
                let model = self.resolved_model.as_deref().unwrap_or("its default model");
                vec![ParsedEvent::status(format!("Claude Code{version} started with {model}{mode}"))]
            }
            Some("compact_boundary") => vec![ParsedEvent::status("The conversation was compacted")],
            Some("api_retry") => {
                let what = event.field("error").text().filter(|error| !error.is_empty()).unwrap_or("an error");
                let status = event.field("error_status").number().map(|status| format!(" ({})", js::number_text(status))).unwrap_or_default();
                let of = attempts(event.field("attempt"), event.field("max_retries"));
                vec![ParsedEvent::status(format!("The API answered {what}{status}; retrying{of}"))]
            }
            _ => Vec::new(),
        }
    }

    fn on_rate_limit(&mut self, info: Option<&Json>) -> Vec<ParsedEvent> {
        let Some(status) = info.field("status") else { return Vec::new() };
        match Some(status).text() {
            Some("allowed") => {
                self.forget_failure();
                Vec::new()
            }
            Some("rejected") => {
                let Some(limit) = blocked_limit(info) else { return Vec::new() };
                self.note_limit(limit.window, limit.resets_at);
                self.failure = Some(self.limit_failure(None));
                let resets = self.reset_at.map(|ms| format!(", resets {}", iso_time(ms))).unwrap_or_default();
                vec![ParsedEvent::status(format!("Usage limit reached{}{resets}", window_phrase(limit.window)))]
            }
            Some("allowed_warning") => {
                self.forget_failure();
                vec![ParsedEvent::status(format!("Approaching the usage limit{}", window_phrase(info.field("rateLimitType").text())))]
            }
            _ => vec![ParsedEvent::status(format!("Usage limit: {}", status.spelled()))],
        }
    }
}

fn refused_or_broken(status: f64) -> bool {
    status == 401.0 || status == 403.0 || (500.0..=599.0).contains(&status)
}

pub(super) fn attempts(attempt: Option<&Json>, most: Option<&Json>) -> String {
    match (attempt.number(), most.number()) {
        (Some(attempt), Some(most)) => format!(", attempt {} of {}", js::number_text(attempt), js::number_text(most)),
        _ => String::new(),
    }
}

impl AgentParser for ClaudeParser {
    fn kind(&self) -> ParserKind {
        ParserKind::Claude
    }

    fn expects_terminal(&self) -> bool {
        true
    }

    fn feed(&mut self, line: &str) -> Vec<ParsedEvent> {
        let Some(event) = Json::event(line) else { return plain_line(line) };
        let event = Some(&event);
        match event.field("type").text() {
            Some("system") => self.on_system(event),
            Some("assistant") => {
                self.session_saved = true;
                self.on_assistant(event)
            }
            Some("user") => {
                self.session_saved = true;
                let results =
                    event.field("message").field("content").items().iter().map(Some).filter(|block| block.field("type").text() == Some("tool_result"));
                results
                    .map(|block| ParsedEvent::tool_result(&tool_result_text(block.field("content")), block.field("is_error") == Some(&Json::Bool(true))))
                    .collect()
            }
            Some("result") => self.on_result(event),
            Some("rate_limit_event") => self.on_rate_limit(event.field("rate_limit_info")),
            _ => Vec::new(),
        }
    }

    fn usage(&self) -> RunUsage {
        self.last.clone().unwrap_or_else(|| self.live_usage())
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
