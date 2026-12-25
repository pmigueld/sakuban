use sakuban_core::RunUsage;

use super::counts::{Counts, PerModel};
use super::event::plain_line;
use super::json::{Json, Lookup};
use super::limits::limit_wording;
use super::{AgentParser, FailureKind, ParsedEvent, ParsedFailure, ParserKind, Terminal, js};

const LIMIT_REACHED: &str = "The usage limit was reached";

#[derive(Default)]
pub(super) struct OpencodeParser {
    counts: Counts,
    steps: u64,
    complete: bool,
    exported: Option<RunUsage>,
    session_id: Option<String>,
    resolved_model: Option<String>,
    step_text: String,
    last_text: Option<String>,
    exported_summary: Option<String>,
    terminal: Option<Terminal>,
    failure: Option<ParsedFailure>,
}

fn model_name(model: Option<&Json>) -> Option<String> {
    let id = model.field("id").text()?;
    let provider = model.field("providerID").given().map(Json::spelled).unwrap_or_default();
    let name = format!("{provider}/{id}");
    Some(name.strip_prefix('/').map(str::to_owned).unwrap_or(name))
}

fn or_empty(value: Option<&Json>) -> String {
    value.given().pretty()
}

impl OpencodeParser {
    fn on_text(&mut self, part: Option<&Json>) -> Vec<ParsedEvent> {
        let Some(text) = part.field("text").text().filter(|text| !js::is_blank(text)) else { return Vec::new() };
        self.step_text.push('\n');
        self.step_text.push_str(text);
        self.last_text = Some(text.to_owned());
        vec![ParsedEvent::text(text)]
    }

    fn on_tool(part: Option<&Json>) -> Vec<ParsedEvent> {
        let state = part.field("state");
        let input = state.field("input");
        let mut events = vec![ParsedEvent::tool(part.field("tool").text().unwrap_or("tool"), input, &or_empty(input))];
        let output = state.field("output").given();
        match state.field("status").text() {
            Some("completed") => events.push(ParsedEvent::tool_result(&output.pretty(), false)),
            Some("error") => events.push(ParsedEvent::tool_result(&state.field("error").given().or(output).pretty(), true)),
            _ => {}
        }
        events
    }

    fn on_step_finish(&mut self, part: Option<&Json>) {
        self.failure = None;
        self.counts.add(&Counts::of_step(part.field("tokens"), part.field("cost")));
        self.steps += 1;
        if let Some(reason) = part.field("reason").text().filter(|reason| !reason.is_empty() && *reason != "tool-calls") {
            let ok = matches!(reason, "stop" | "end-turn" | "end_turn");
            self.terminal = Some(Terminal { ok, message: (!ok).then(|| format!("The model stopped: {reason}")) });
            self.complete = ok;
        }
    }

    fn on_error(&mut self, error: Option<&Json>) -> Vec<ParsedEvent> {
        let data = error.field("data");
        let name = error.field("name").text();
        let message = [data.field("message").text(), error.field("message").text(), name].into_iter().flatten().find(|text| !text.is_empty());
        let message = message.unwrap_or("opencode reported an error");
        self.terminal = Some(Terminal { ok: false, message: Some(message.to_owned()) });
        let api_status = data.field("statusCode").number().filter(|_| name == Some("APIError"));
        let named = |kind, lead| Some(ParsedFailure::new(kind, lead, Some(message), None));
        let failure = match api_status {
            Some(429.0) => named(FailureKind::UsageLimit, LIMIT_REACHED),
            Some(401.0 | 403.0) => named(FailureKind::SignIn, "opencode is not signed in, or its sign-in was refused"),
            _ if name == Some("ProviderAuthError") => named(FailureKind::SignIn, "opencode is not signed in, or its sign-in was refused"),
            Some(500.0..=599.0) => named(FailureKind::ProviderError, "The model provider failed"),
            _ => limit_wording(message).map(|wording| ParsedFailure::new(FailureKind::UsageLimit, LIMIT_REACHED, Some(message), wording.resets_at)),
        };
        if failure.is_some() {
            self.failure = failure;
        }
        vec![ParsedEvent::error(message)]
    }

    fn apply_export(&mut self, root: Option<&Json>, since_ms: Option<i64>) -> bool {
        let info = root.field("info");
        let messages = root.field("messages").items();
        if messages.contains(&Json::Null) {
            return false;
        }
        let created = |message: Option<&Json>| message.field("time").field("created").number().unwrap_or(0.0);
        let mine: Vec<Option<&Json>> = messages.iter().map(Some).filter(|&message| since_ms.is_none_or(|since| created(message) >= since as f64)).collect();
        let is = |message: Option<&Json>, kind: &str| message.field("type").text() == Some(kind);

        let mut steps = 0;
        let mut models = PerModel::default();
        for &message in mine.iter().filter(|&&message| is(message, "assistant") && message.field("tokens").truthy()) {
            steps += 1;
            let model = model_name(message.field("model")).unwrap_or_else(|| "unknown".into());
            models.of(&model).add(&Counts::of_step(message.field("tokens"), message.field("cost")));
        }
        let session_total = info.field("tokens").filter(|tokens| since_ms.is_none() && Some(*tokens).truthy());
        if steps == 0 && session_total.is_none() {
            return true;
        }
        let total = session_total.map_or_else(|| models.total(), |tokens| Counts::of_step(Some(tokens), info.field("cost")));
        self.exported = Some(RunUsage { turns: Some(steps), complete: true, cost_is_estimate: true, ..models.usage(&total) });
        self.complete = true;
        if let Some(model) = model_name(info.field("model")) {
            self.resolved_model = Some(model);
        }
        let idle = mine.iter().rev().find(|&&message| is(message, "idle"));
        if let Some(outcome) = idle.and_then(|&idle| idle.field("outcome").text()) {
            let ok = outcome == "succeeded";
            self.terminal = Some(Terminal { ok, message: (!ok).then(|| format!("opencode reported {outcome}")) });
        }
        if self.last_text.is_none() {
            let last = mine.iter().rev().find(|&&message| is(message, "assistant") && matches!(message.field("content"), Some(Json::Array(_))));
            let content = last.map(|&last| last.field("content").items()).unwrap_or_default();
            if content.contains(&Json::Null) {
                return false;
            }
            let texts: Vec<&str> = content.iter().map(Some).filter(|&block| is(block, "text")).filter_map(|block| block.field("text").text()).collect();
            let joined = texts.join("\n");
            if !js::is_blank(&joined) {
                self.exported_summary = Some(js::trim(&joined).to_owned());
            }
        }
        true
    }
}

impl AgentParser for OpencodeParser {
    fn kind(&self) -> ParserKind {
        ParserKind::Opencode
    }

    fn expects_terminal(&self) -> bool {
        false
    }

    fn feed(&mut self, line: &str) -> Vec<ParsedEvent> {
        let Some(event) = Json::event(line) else { return plain_line(line) };
        let event = Some(&event);
        if self.session_id.is_none() {
            self.session_id = event.field("sessionID").text().map(str::to_owned);
        }
        let part = event.field("part");
        match event.field("type").text() {
            Some("step_start") => self.step_text.clear(),
            Some("text") => return self.on_text(part),
            Some("reasoning") => {
                return part.field("text").text().filter(|text| !js::is_blank(text)).map(ParsedEvent::thinking).into_iter().collect();
            }
            Some("tool_use") => return Self::on_tool(part),
            Some("step_finish") => self.on_step_finish(part),
            Some("error") => return self.on_error(event.field("error").given().or(part.field("error"))),
            _ => {}
        }
        Vec::new()
    }

    fn usage(&self) -> RunUsage {
        self.exported.clone().unwrap_or_else(|| RunUsage {
            turns: (self.steps > 0).then_some(self.steps),
            complete: self.complete,
            cost_is_estimate: true,
            ..PerModel::default().usage(&self.counts)
        })
    }

    fn session_id(&self) -> Option<&str> {
        self.session_id.as_deref()
    }

    fn session_saved(&self) -> Option<bool> {
        None
    }

    fn resolved_model(&self) -> Option<&str> {
        self.resolved_model.as_deref()
    }

    fn summary(&self) -> Option<&str> {
        let step = Some(js::trim(&self.step_text)).filter(|text| !text.is_empty());
        self.exported_summary.as_deref().or(step).or(self.last_text.as_deref())
    }

    fn terminal(&self) -> Option<&Terminal> {
        self.terminal.as_ref()
    }

    fn failure(&self) -> Option<&ParsedFailure> {
        self.failure.as_ref()
    }

    fn read_export(&mut self, export: &str, since_ms: Option<i64>) -> bool {
        match Json::parse(export) {
            Some(root) => self.apply_export(Some(&root), since_ms),
            None => false,
        }
    }
}
