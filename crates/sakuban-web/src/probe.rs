use std::cell::Cell;

use js_sys::Reflect;
use sakuban_core::{ApiError, Reply, Request, ServerEvent};
use sakuban_ui::{Backend, HostRequest, Inbound, Inbox, Opening, Ticket};
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;

use crate::browser::{Browser, show_as_drawn};

pub fn start() {
    let inbox = Inbox::default();
    let browser = Browser::open(inbox.clone());
    let tickets = Cell::new(0);
    let displayed = Cell::new(Opening::default());
    let probe = Closure::<dyn Fn(String) -> String>::new(move |asked: String| {
        let asked: Value = serde_json::from_str(&asked).unwrap_or_default();
        run(&browser, &inbox, &tickets, &displayed, &asked).to_string()
    });
    if let Some(window) = web_sys::window() {
        Reflect::set(&window, &"sakubanProbe".into(), &probe.into_js_value()).ok();
    }
    show_as_drawn();
}

fn run(browser: &Browser, inbox: &Inbox, tickets: &Cell<u64>, displayed: &Cell<Opening>, asked: &Value) -> Value {
    let text = |name: &str| asked[name].as_str().unwrap_or_default().to_owned();
    let send = |request| {
        tickets.set(tickets.get() + 1);
        browser.send(displayed.get(), Ticket(tickets.get()), request);
        json!(tickets.get())
    };
    let host = |request| {
        browser.host(request);
        Value::Null
    };
    match asked["op"].as_str().unwrap_or_default() {
        "messages" => {
            let received: Vec<Inbound> = inbox.drain().into_iter().collect();
            for inbound in &received {
                if let Inbound::Host(reply) = inbound
                    && reply.open.is_some()
                {
                    displayed.set(reply.opening);
                    send(Request::Workspace);
                }
            }
            received.into_iter().map(message).collect()
        }
        "picture" => json!(browser.fetch_picture(&text("url"))),
        "address" => json!(browser.address()),
        "showAddress" => {
            browser.show_address(asked["section"].as_str());
            Value::Null
        }
        "workspace" => send(Request::Workspace),
        "write" => send(Request::WriteFile { path: text("path"), content: text("content"), base_hash: asked["base"].as_str().map(str::to_owned) }),
        "rename" => send(Request::RenameFile { from: text("from"), to: text("to") }),
        "delete" => send(Request::DeleteFile { path: text("path"), base_hash: text("base") }),
        "runs" => send(Request::Runs),
        "chooseFolder" => host(HostRequest::ChooseFolder),
        "openRecent" => host(HostRequest::OpenRecent(text("id"))),
        "openLink" => host(HostRequest::OpenLink(text("url"))),
        "import" => host(HostRequest::ImportFiles),
        "export" => host(HostRequest::ExportFiles),
        "keep" => host(HostRequest::StorePreference { key: text("key"), value: text("value") }),
        "preference" => json!(browser.preference(&text("key"))),
        "unsaved" => {
            browser.hold_unsaved_text(asked["value"].as_bool().unwrap_or_default());
            Value::Null
        }
        "capabilities" => json!({ "openFolder": browser.capabilities().open_folder, "browserFiles": browser.capabilities().browser_files }),
        _ => json!("unknown"),
    }
}

fn message(inbound: Inbound) -> Value {
    match inbound {
        Inbound::Reply { ticket, result: Ok(reply) } => json!({ "ticket": ticket.0, "ok": replied(reply) }),
        Inbound::Reply { ticket, result: Err(error) } => {
            json!({ "ticket": ticket.0, "error": refused(&error), "text": error.to_string(), "file": conflicting(&error) })
        }
        Inbound::Event { event: ServerEvent::Files { changed, removed, .. }, .. } => json!({ "event": "files", "changed": changed, "removed": removed }),
        Inbound::Event { .. } => json!({ "event": "other" }),
        Inbound::Picture { url, result } => json!({ "picture": url, "ok": result.is_ok() }),
        Inbound::Chosen(folder) => json!({ "chosen": folder }),
        Inbound::Connected(connected) => json!({ "connected": connected }),
        Inbound::Host(reply) => json!({ "host": {
            "open": reply.open,
            "recent": reply.recent().iter().map(|folder| json!({ "id": folder.id, "name": folder.name, "path": folder.path })).collect::<Value>(),
            "problem": reply.problem,
            "notice": reply.notice,
        } }),
    }
}

fn replied(reply: Reply) -> Value {
    match reply {
        Reply::Workspace(snapshot) => json!(snapshot),
        Reply::File(file) => json!(file),
        Reply::Renamed { file, rewritten, skipped } => json!({ "file": file, "rewritten": rewritten, "skipped": skipped }),
        _ => Value::Null,
    }
}

fn refused(error: &ApiError) -> &'static str {
    match error {
        ApiError::Conflict { .. } => "conflict",
        ApiError::Outdated { .. } => "outdated",
        ApiError::Refused(_) => "refused",
        ApiError::Invalid(_) => "invalid",
        ApiError::NotFound(_) => "not-found",
        ApiError::Unsupported(_) => "unsupported",
        ApiError::Failed(_) => "failed",
    }
}

fn conflicting(error: &ApiError) -> Value {
    match error {
        ApiError::Conflict { file } => json!(file),
        _ => Value::Null,
    }
}
