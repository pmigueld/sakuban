use sakuban_engine::context::ParserKind;
use sakuban_engine::parsers::{AgentParser, FailureKind, create_parser};
use serde_json::{Map, Value, json};

use super::golden::{self, list};

fn kind(name: &Value) -> ParserKind {
    serde_json::from_value(name.clone()).unwrap()
}

enum Input {
    Line(String),
    Export(String, Option<i64>),
}

fn input(raw: &Value, lines: &[Value]) -> Input {
    let line = |at: &Value| lines[usize::try_from(at.as_u64().unwrap()).unwrap()].as_str().unwrap().to_owned();
    match raw {
        Value::Number(_) => Input::Line(line(raw)),
        Value::Array(pieces) => {
            let piece = |piece: &Value| piece[0].as_str().unwrap().repeat(usize::try_from(piece[1].as_u64().unwrap()).unwrap());
            Input::Line(pieces.iter().map(piece).collect())
        }
        _ => Input::Export(line(&raw["export"]), raw["since"].as_i64()),
    }
}

#[test]
fn every_line_gives_the_events_and_the_state_the_old_parsers_gave() {
    let golden = golden::read("agents-parsers.json");
    let lines = list(&golden["lines"]);
    let (mut fed, mut unlike) = (0, Vec::new());
    for (at, case) in list(&golden["cases"]).iter().enumerate() {
        let mut parser = create_parser(kind(&case["kind"]));
        let mut expected: Map<String, Value> = Map::new();
        let steps = list(&case["steps"]);
        for (step, raw) in list(&case["inputs"]).iter().enumerate() {
            let events = match input(raw, lines) {
                Input::Line(line) => json!(parser.feed(&line).iter().map(golden::event).collect::<Vec<_>>()),
                Input::Export(text, since) => json!(parser.read_export(&text, since)),
            };
            let Some(old) = steps.get(step) else { break };
            fed += 1;
            let old_events = if old["read"].is_boolean() { old["read"].clone() } else { json!(list(&old["events"])) };
            expected.extend(old["state"].as_object().into_iter().flatten().map(|(key, value)| (key.clone(), golden::as_kept(key, value))));
            let state = golden::state(parser.as_ref());
            if events != old_events {
                unlike.push(format!("case {at} ({}), line {step}\n  new {events}\n  old {old_events}", case["from"]));
            }
            for (key, value) in state.iter().filter(|(key, value)| expected.get(*key) != Some(value)) {
                unlike.push(format!("case {at} ({}), line {step}, {key}\n  new {value}\n  old {}", case["from"], expected.get(key).unwrap_or(&Value::Null)));
            }
            if unlike.len() > 20 {
                break;
            }
        }
    }
    assert!(unlike.is_empty(), "{} differences after {fed} lines:\n{}", unlike.len(), unlike.join("\n"));
    println!("{fed} lines in {} cases", list(&golden["cases"]).len());
}

fn fed(kind: ParserKind, lines: &[Value]) -> Box<dyn AgentParser> {
    let mut parser = create_parser(kind);
    for line in lines {
        parser.feed(&line.to_string());
    }
    parser
}

fn blocked() -> Value {
    json!({ "type": "rate_limit_event", "rate_limit_info": { "status": "rejected", "rateLimitType": "five_hour", "resetsAt": 1_790_000_000 } })
}

fn worked(extra: &Value) -> Value {
    let mut event = json!({ "type": "assistant", "message": { "model": "claude-test", "content": [{ "type": "text", "text": "Carrying on." }] } });
    event.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    event
}

#[test]
fn a_limit_is_dropped_once_the_model_answers_but_not_when_only_a_subagent_does() {
    let limited = fed(ParserKind::Claude, &[blocked()]);
    let failure = limited.failure().unwrap();
    assert_eq!((failure.kind, failure.resets_at.as_deref()), (FailureKind::UsageLimit, Some("2026-09-21T14:13:20.000Z")));
    assert!(fed(ParserKind::Claude, &[blocked(), worked(&json!({}))]).failure().is_none());
    assert!(fed(ParserKind::Claude, &[blocked(), worked(&json!({ "parent_tool_use_id": "toolu_1" }))]).failure().is_some());
}

#[test]
fn a_session_counts_as_saved_only_once_it_holds_a_message() {
    let header = json!({ "type": "session", "id": "s" });
    let message = json!({ "type": "message_end", "message": { "role": "user", "content": [] } });
    assert_eq!(fed(ParserKind::Pi, std::slice::from_ref(&header)).session_saved(), Some(false));
    assert_eq!(fed(ParserKind::Pi, &[header, message]).session_saved(), Some(true));
    let init = json!({ "type": "system", "subtype": "init", "session_id": "s", "model": "m" });
    assert_eq!(fed(ParserKind::Claude, std::slice::from_ref(&init)).session_saved(), Some(false));
    assert_eq!(fed(ParserKind::Claude, &[init, worked(&json!({}))]).session_saved(), Some(true));
    for kind in [ParserKind::Opencode, ParserKind::Text] {
        assert_eq!(fed(kind, &[blocked()]).session_saved(), None);
    }
}

#[test]
fn lines_the_old_parsers_threw_at_are_read_as_far_as_they_go() {
    let holes = json!([null, 5, { "type": "text", "text": "kept" }, { "type": "tool_result", "content": "kept" }]);
    for (kind, line) in [
        (ParserKind::Claude, json!({ "type": "assistant", "message": { "content": holes } })),
        (ParserKind::Claude, json!({ "type": "user", "message": { "content": holes } })),
        (ParserKind::Claude, json!({ "type": "result", "modelUsage": { "m": null } })),
    ] {
        let events = create_parser(kind).feed(&line.to_string());
        assert_eq!(events.len(), 1, "{line}");
    }
}

#[test]
fn a_huge_or_deeply_nested_line_is_shown_cut_and_not_read_as_an_event() {
    let deep = format!("{{\"type\":{}", "[".repeat(3_000_000));
    for kind in [ParserKind::Claude, ParserKind::Opencode, ParserKind::Pi, ParserKind::Text] {
        let events = create_parser(kind).feed(&deep);
        assert!(events[0].text.ends_with("\n… (2900008 more characters)"), "{kind:?}");
    }
}

#[test]
fn a_sum_no_number_can_hold_is_unknown_and_stays_so() {
    let mut parser = create_parser(ParserKind::Opencode);
    let step = |amount: &str| format!(r#"{{"type":"step_finish","part":{{"cost":{amount},"tokens":{{"input":{amount},"output":1}}}}}}"#);
    parser.feed(&step("1e308"));
    let one = parser.usage().counts;
    assert_eq!((one.cost_usd, one.input_tokens, one.output_tokens), (Some(1e308), None, Some(1)));
    for amount in ["1e308", "1"] {
        parser.feed(&step(amount));
        let counts = parser.usage().counts;
        assert_eq!((counts.cost_usd, counts.input_tokens), (None, None));
    }
    assert_eq!(parser.usage().counts.output_tokens, Some(3));
}
