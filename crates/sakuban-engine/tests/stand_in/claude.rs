use std::fs;

use serde_json::{Value, json};

use crate::agent::{Desk, append, emit, input};

fn option<'a>(args: &'a [String], name: &str) -> Option<&'a str> {
    args.iter().position(|arg| arg == name).and_then(|at| args.get(at + 1)).map(String::as_str)
}

pub fn main(args: &[String]) -> i32 {
    if args.iter().any(|arg| arg == "--version") {
        println!("9.9.9 (Claude Code)");
        return 0;
    }
    let desk = Desk::here();
    let sessions = desk.log.join("sessions");
    let _ = fs::create_dir_all(&sessions);
    desk.note("stdin", &input());
    desk.note("args", &json!(args).to_string());

    let resume = option(args, "--resume");
    let session = resume.or_else(|| option(args, "--session-id")).unwrap_or_default();
    let result = |fields: Value| {
        let mut event = json!({ "type": "result", "session_id": session });
        for (key, value) in fields.as_object().into_iter().flatten() {
            event[key] = value.clone();
        }
        emit(event);
    };
    if resume.is_some() && !sessions.join(session).exists() {
        let text = format!("No conversation found with session ID: {session}");
        result(json!({ "subtype": "error_during_execution", "is_error": true, "result": text }));
        return 1;
    }
    let _ = fs::write(sessions.join(session), "x");
    let model = option(args, "--model").unwrap_or("claude-default");
    let named = format!("claude-{model}-test");
    emit(json!({
        "type": "system", "subtype": "init", "session_id": session, "model": named, "permissionMode": option(args, "--permission-mode"),
        "apiKeySource": "none", "claude_code_version": "9.9.9",
    }));
    append("work.txt", &format!("{} {}\n", if resume.is_some() { "continued" } else { "started" }, desk.run));
    if model == "wait" {
        desk.note("ready", "");
        desk.wait_for("go");
    }
    if model == "limit" && resume.is_none() {
        let text = "You've hit your 5-hour limit · resets 3pm";
        let info = json!({ "status": "rejected", "resetsAt": 1_790_000_000, "rateLimitType": "five_hour" });
        emit(json!({ "type": "rate_limit_event", "rate_limit_info": info, "session_id": session }));
        let usage = json!({ "input_tokens": 0, "output_tokens": 0 });
        let message = json!({ "id": format!("msg_{}_limit", desk.run), "model": "<synthetic>", "content": [{ "type": "text", "text": text }], "usage": usage });
        emit(json!({ "type": "assistant", "message": message, "parent_tool_use_id": null, "error": "rate_limit", "session_id": session }));
        result(json!({
            "subtype": "success", "is_error": true, "api_error_status": 429, "terminal_reason": "api_error", "num_turns": 1, "result": text,
            "total_cost_usd": 0, "modelUsage": {},
        }));
        return 1;
    }
    let message = json!({ "id": format!("msg_{}", desk.run), "model": named, "content": [{ "type": "text", "text": "Done." }], "usage": { "input_tokens": 1, "output_tokens": 2 } });
    emit(json!({ "type": "assistant", "message": message, "session_id": session }));
    let used = json!({ "inputTokens": 10, "outputTokens": 20, "cacheReadInputTokens": 30, "cacheCreationInputTokens": 40, "costUSD": 0.001 });
    let text = if resume.is_some() { "Updated for the new specification." } else { "Built it." };
    result(json!({ "subtype": "success", "is_error": false, "num_turns": 1, "result": text, "total_cost_usd": 0.001, "modelUsage": { named: used } }));
    0
}
