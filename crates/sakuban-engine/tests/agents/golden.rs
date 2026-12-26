use std::path::PathBuf;

use sakuban_core::{RunUsage, TokenCounts, hash_text};
use sakuban_engine::parsers::{AgentParser, FailureKind, ParsedEvent};
use serde_json::{Map, Value, json};

const WHOLE_TEXT: usize = 400;

pub fn read(name: &str) -> Value {
    let folder = std::env::var_os("SAKUBAN_GOLDEN_DIR").map_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/golden"), PathBuf::from);
    let text = std::fs::read_to_string(folder.join(name)).unwrap();
    serde_json::from_str(&text).unwrap()
}

pub fn packed(text: &str) -> Value {
    let units = text.encode_utf16().count();
    if units > WHOLE_TEXT { json!({ "units": units, "hash": hash_text(text) }) } else { json!(text) }
}

fn packed_or_null(text: Option<&str>) -> Value {
    text.map_or(Value::Null, packed)
}

pub fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

pub fn number(value: &Value) -> Option<f64> {
    value.as_f64().or_else(|| value["number"].as_str().map(|text| text.parse().unwrap()))
}

pub fn event(event: &ParsedEvent) -> Value {
    let mut fields = Map::from_iter([("kind".to_owned(), serde_json::to_value(event.kind).unwrap()), ("text".to_owned(), packed(&event.text))]);
    fields.extend(event.tool.as_deref().map(|tool| ("tool".to_owned(), packed(tool))));
    fields.extend(event.detail.as_deref().map(|detail| ("detail".to_owned(), packed(detail))));
    fields.extend(event.is_error.map(|failed| ("isError".to_owned(), json!(failed))));
    Value::Object(fields)
}

pub fn state(parser: &dyn AgentParser) -> Map<String, Value> {
    let terminal = parser.terminal().map(|end| json!({ "ok": end.ok, "message": packed_or_null(end.message.as_deref()) }));
    let failure = parser.failure().map(|failure| {
        let kind = match failure.kind {
            FailureKind::UsageLimit => "usage-limit",
            FailureKind::SignIn => "sign-in",
            FailureKind::ProviderError => "provider-error",
        };
        json!({ "kind": kind, "message": packed(&failure.message), "resetsAt": failure.resets_at })
    });
    let mut state = Map::from_iter([
        ("sessionId".to_owned(), packed_or_null(parser.session_id())),
        ("sessionSaved".to_owned(), json!(parser.session_saved())),
        ("resolvedModel".to_owned(), packed_or_null(parser.resolved_model())),
        ("summary".to_owned(), packed_or_null(parser.summary())),
        ("terminal".to_owned(), json!(terminal)),
        ("failure".to_owned(), json!(failure)),
    ]);
    state.extend(usage(&parser.usage()));
    state
}

fn usage(usage: &RunUsage) -> impl Iterator<Item = (String, Value)> {
    let RunUsage { counts, turns, by_model, complete, cost_is_estimate } = usage;
    let models: Map<String, Value> = by_model.iter().map(|(model, counts)| (model.to_owned(), Value::Object(tokens(counts)))).collect();
    let names = by_model.keys().map(packed).collect();
    let rest = [
        ("turns", json!(turns)),
        ("byModel", Value::Object(models)),
        ("models", names),
        ("complete", json!(complete)),
        ("costIsEstimate", json!(cost_is_estimate)),
    ];
    tokens(counts).into_iter().chain(rest.map(|(key, value)| (key.to_owned(), value))).map(|(key, value)| (format!("usage.{key}"), value))
}

fn tokens(counts: &TokenCounts) -> Map<String, Value> {
    let TokenCounts { input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, cost_usd } = counts;
    let whole = [
        ("inputTokens", input_tokens),
        ("outputTokens", output_tokens),
        ("cacheReadTokens", cache_read_tokens),
        ("cacheWriteTokens", cache_write_tokens),
        ("reasoningTokens", reasoning_tokens),
    ];
    let mut fields: Map<String, Value> = whole.into_iter().map(|(key, value)| (key.to_owned(), json!(value))).collect();
    fields.insert("costUsd".into(), json!(cost_usd));
    fields
}

pub fn as_kept(key: &str, old: &Value) -> Value {
    let field = key.rsplit('.').next().unwrap();
    match (field, old) {
        ("byModel", Value::Object(models)) => {
            let kept = |counts: &Value| counts.as_object().unwrap().iter().map(|(key, value)| (key.clone(), as_kept(key, value))).collect();
            Value::Object(models.iter().map(|(model, counts)| (model.clone(), Value::Object(kept(counts)))).collect())
        }
        ("costUsd", _) => json!(number(old)),
        ("inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "reasoningTokens" | "turns", _) => {
            json!(number(old).filter(|count| (0.0..u64::MAX as f64).contains(count)).map(|count| count.round() as u64))
        }
        _ => old.clone(),
    }
}
