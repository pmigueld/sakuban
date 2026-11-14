//! What the page may ask for: a Sakuban API request, and the Sakuban event stream.
//!
//! The page has no network access to the helper and never sees its secret. It names a request, the
//! shell checks that it is one of Sakuban's own, adds the secret and forwards it. Nothing here can
//! read a file, start a program or reach any other address.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use http_body_util::BodyExt;
use hyper::Method;
use serde::Serialize;
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;
use tauri::{State, Webview};

use crate::desk::{Desk, Unreachable};
use crate::helper;

const MAX_PATH_BYTES: usize = 4096;
/// Matches the helper's own limit on a request body.
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(300);
const EVENTS_PATH: &str = "/api/events";
/// One page needs one stream. A few more are allowed for the moment a page reloads.
const MAX_STREAMS_PER_PAGE: usize = 4;
const MAX_FRAME_BYTES: usize = 32 * 1024 * 1024;

#[derive(Serialize)]
pub struct ApiReply {
    status: u16,
    body: String,
}

/// Checks that a request is one the Sakuban interface makes, and nothing else.
pub fn check_request(method: &str, path: &str, body: Option<&str>) -> Result<Method, String> {
    let method = match method {
        "GET" => Method::GET,
        "PUT" => Method::PUT,
        "POST" => Method::POST,
        "DELETE" => Method::DELETE,
        _ => return Err("Only GET, PUT, POST and DELETE are allowed".into()),
    };
    if path.len() > MAX_PATH_BYTES {
        return Err("The request path is too long".into());
    }
    if !path.starts_with("/api/") {
        return Err("Only Sakuban API paths are allowed".into());
    }
    // Printable ASCII only: no spaces, no control characters, nothing that could start a second
    // request line or header. Anything else must arrive percent-encoded, as a browser would send it.
    if !path.bytes().all(|byte| (0x21..=0x7e).contains(&byte)) || path.contains(['#', '\\']) {
        return Err("The request path has characters that are not allowed".into());
    }
    let route = path.split('?').next().unwrap_or(path);
    if route.split('/').any(|segment| segment == "." || segment == "..") {
        return Err("The request path may not step out of the API".into());
    }
    if route == EVENTS_PATH {
        return Err("The event stream is opened with a subscription, not a request".into());
    }
    match (&method, body) {
        (&Method::GET, Some(_)) => return Err("A GET request has no body".into()),
        (&Method::GET, None) => {}
        (_, None) => return Err("A request that changes something needs a JSON body".into()),
        (_, Some(body)) if body.len() > MAX_BODY_BYTES => return Err("The request body is too large".into()),
        (_, Some(_)) => {}
    }
    Ok(method)
}

/// `session` is the number the page was given when it loaded. A request from a page that shows a
/// workspace which is no longer the open one is refused, not sent to whatever is open now.
#[tauri::command]
pub async fn api_request(desk: State<'_, Arc<Desk>>, session: u64, method: String, path: String, body: Option<String>) -> Result<ApiReply, String> {
    let method = check_request(&method, &path, body.as_deref())?;
    let link = desk.link(session).await.map_err(|error| error.to_string())?;
    let (status, body) = tokio::time::timeout(REQUEST_TIMEOUT, helper::fetch(&link, method, &path, body))
        .await
        .map_err(|_| "The Sakuban helper did not answer in time".to_string())??;
    if crate::debugging() {
        eprintln!("[bridge] {status} {path}");
    }
    Ok(ApiReply { status, body })
}

// ───────────────────────────── The event stream ─────────────────────────────

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum StreamMessage {
    /// The stream opened or dropped.
    Status { connected: bool },
    /// One event, as the JSON text the helper sent.
    Event { data: String },
}

/// Streams a page has open, by page and by the id the page gave. A stream ends when the page asks,
/// or when the page itself goes away.
#[derive(Default)]
pub struct Streams(Mutex<HashMap<(String, String), JoinHandle<()>>>);

impl Streams {
    /// Ends every stream of one page. Called when the page starts loading again: the code that was
    /// listening is gone.
    pub fn close_page(&self, page: &str) {
        let mut streams = self.0.lock().unwrap();
        streams.retain(|(owner, _), task| {
            if owner == page {
                task.abort();
                false
            } else {
                true
            }
        });
    }
}

/// Splits a server-sent event stream into the data of each event. Comments and other fields are dropped.
#[derive(Default)]
pub struct EventParser {
    pending: Vec<u8>,
    /// How much of `pending` is already known to hold no blank line, so a long event that arrives
    /// in many pieces is not searched from its start each time.
    searched: usize,
}

impl EventParser {
    /// Adds bytes and returns the events they completed. `Err` means a single event grew past any
    /// sensible size and the stream should be dropped.
    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<String>, ()> {
        self.pending.extend_from_slice(bytes);
        let mut events = Vec::new();
        loop {
            // A blank line may straddle the old end, so step back by the longest one less a byte.
            let from = self.searched.saturating_sub(3);
            let Some((at, skip)) = find_blank_line(&self.pending[from..]) else {
                self.searched = self.pending.len();
                break;
            };
            let end = from + at;
            let block = String::from_utf8_lossy(&self.pending[..end]).into_owned();
            self.pending.drain(..end + skip);
            self.searched = 0;
            let data: Vec<&str> = block
                .lines()
                .filter_map(|line| line.strip_prefix("data:"))
                .map(|value| value.strip_prefix(' ').unwrap_or(value))
                .collect();
            if !data.is_empty() {
                events.push(data.join("\n"));
            }
        }
        if self.pending.len() > MAX_FRAME_BYTES {
            return Err(());
        }
        Ok(events)
    }
}

/// The position of the first blank line and how many bytes it takes up.
fn find_blank_line(bytes: &[u8]) -> Option<(usize, usize)> {
    let lf = bytes.windows(2).position(|pair| pair == b"\n\n").map(|at| (at, 2));
    let crlf = bytes.windows(4).position(|quad| quad == b"\r\n\r\n").map(|at| (at, 4));
    match (lf, crlf) {
        (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
        (a, b) => a.or(b),
    }
}

/// Follows the helper's event stream for as long as the page listens, reconnecting when it drops.
/// It ends for good when what is open changes: the page that asked belongs to what was open before.
async fn follow(desk: Arc<Desk>, session: u64, channel: Channel<StreamMessage>) {
    let mut delay = Duration::from_millis(250);
    loop {
        let link = match desk.link(session).await {
            Ok(link) => Some(link),
            Err(Unreachable::Down) => None,
            Err(Unreachable::Changed) => {
                let _ = channel.send(StreamMessage::Status { connected: false });
                return;
            }
        };
        if let Some(link) = link {
            if let Ok(response) = helper::send(&link, Method::GET, EVENTS_PATH, None).await {
                if response.status().is_success() {
                    if channel.send(StreamMessage::Status { connected: true }).is_err() {
                        return;
                    }
                    if crate::debugging() {
                        eprintln!("[bridge] event stream open");
                    }
                    delay = Duration::from_millis(250);
                    let mut body = response.into_body();
                    let mut parser = EventParser::default();
                    'stream: while let Some(Ok(frame)) = body.frame().await {
                        let Some(bytes) = frame.data_ref() else { continue };
                        let Ok(events) = parser.push(bytes) else { break };
                        for data in events {
                            if channel.send(StreamMessage::Event { data }).is_err() {
                                break 'stream;
                            }
                        }
                    }
                }
            }
        }
        if channel.send(StreamMessage::Status { connected: false }).is_err() {
            return;
        }
        tokio::time::sleep(delay).await;
        delay = (delay * 2).min(Duration::from_secs(3));
    }
}

#[tauri::command]
pub fn subscribe_events(
    webview: Webview,
    desk: State<'_, Arc<Desk>>,
    streams: State<'_, Streams>,
    session: u64,
    id: String,
    channel: Channel<StreamMessage>,
) -> Result<(), String> {
    if id.is_empty() || id.len() > 64 {
        return Err("The subscription needs a short id".into());
    }
    let page = webview.label().to_string();
    let mut open = streams.0.lock().unwrap();
    let key = (page.clone(), id);
    if let Some(old) = open.remove(&key) {
        old.abort();
    }
    if open.keys().filter(|(owner, _)| *owner == page).count() >= MAX_STREAMS_PER_PAGE {
        return Err("This page already has too many event streams open".into());
    }
    let desk = desk.inner().clone();
    open.insert(key, tauri::async_runtime::spawn(follow(desk, session, channel)));
    Ok(())
}

#[tauri::command]
pub fn unsubscribe_events(webview: Webview, streams: State<'_, Streams>, id: String) {
    if let Some(task) = streams.0.lock().unwrap().remove(&(webview.label().to_string(), id)) {
        task.abort();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allows_the_requests_the_interface_makes() {
        assert_eq!(check_request("GET", "/api/workspace", None), Ok(Method::GET));
        assert_eq!(check_request("GET", "/api/runs/20261114-101500000-abc123/diff?path=src%2Fa.ts&scope=code", None), Ok(Method::GET));
        assert_eq!(check_request("GET", "/api/history/section?ref=01-intro%23goals", None), Ok(Method::GET));
        assert_eq!(check_request("PUT", "/api/files", Some("{}")), Ok(Method::PUT));
        assert_eq!(check_request("POST", "/api/runs", Some("{\"sectionRef\":\"a#b\"}")), Ok(Method::POST));
        assert_eq!(check_request("DELETE", "/api/runs/x", Some("{}")), Ok(Method::DELETE));
        // A file name may have dots in it; only a whole segment of dots steps out of a folder.
        assert_eq!(check_request("GET", "/api/history?path=a..b.md", None), Ok(Method::GET));
    }

    #[test]
    fn refuses_everything_else() {
        for method in ["PATCH", "OPTIONS", "HEAD", "CONNECT", "TRACE", "get", "", "GET /api/workspace HTTP/1.1\r\nX: y"] {
            assert!(check_request(method, "/api/workspace", None).is_err(), "{method:?}");
        }
        for path in [
            "",
            "/",
            "/index.html",
            "api/workspace",
            "/apix/workspace",
            "http://example.com/api/workspace",
            "//example.com/api/workspace",
            "/api/../etc/passwd",
            "/api/runs/../../x",
            "/api/./workspace",
            "/api/workspace HTTP/1.1\r\nHost: evil",
            "/api/workspace\nX-Injected: 1",
            "/api/work space",
            "/api/workspace#fragment",
            "/api/work\\space",
            "/api/wörkspace",
            "/api/workspace\0",
            "/api/events",
            "/api/events?x=1",
        ] {
            assert!(check_request("GET", path, None).is_err(), "{path:?}");
        }
        assert!(check_request("GET", &format!("/api/{}", "a".repeat(MAX_PATH_BYTES)), None).is_err());
        assert!(check_request("GET", "/api/workspace", Some("{}")).is_err());
        assert!(check_request("POST", "/api/runs", None).is_err());
        assert!(check_request("POST", "/api/runs", Some(&"x".repeat(MAX_BODY_BYTES + 1))).is_err());
    }

    #[test]
    fn splits_the_event_stream_into_events() {
        let mut parser = EventParser::default();
        assert_eq!(parser.push(b"data: {\"type\":\"hello\"}\n\n").unwrap(), vec!["{\"type\":\"hello\"}"]);
        // An event may arrive in pieces, and several may arrive at once.
        assert!(parser.push(b"data: {\"a\"").unwrap().is_empty());
        assert_eq!(parser.push(b":1}\n\ndata: 2\n\ndata: 3").unwrap(), vec!["{\"a\":1}", "2"]);
        assert_eq!(parser.push(b"\n\n").unwrap(), vec!["3"]);
        // Keep-alive comments carry nothing, and other fields are not data.
        assert!(parser.push(b": keep-alive\n\n").unwrap().is_empty());
        assert_eq!(parser.push(b"event: x\nid: 4\ndata: one\ndata: two\n\n").unwrap(), vec!["one\ntwo"]);
        assert_eq!(parser.push(b"data: crlf\r\n\r\n").unwrap(), vec!["crlf"]);
        assert_eq!(parser.push(b"data:nospace\n\n").unwrap(), vec!["nospace"]);
        // The blank line itself may be split between two pieces.
        assert!(parser.push(b"data: split\n").unwrap().is_empty());
        assert_eq!(parser.push(b"\ndata: next\r\n\r").unwrap(), vec!["split"]);
        assert_eq!(parser.push(b"\n").unwrap(), vec!["next"]);
    }

    #[test]
    fn gives_up_on_an_event_that_never_ends() {
        let mut parser = EventParser::default();
        let chunk = vec![b'x'; 1024 * 1024];
        let mut result = Ok(Vec::new());
        for _ in 0..=(MAX_FRAME_BYTES / chunk.len()) {
            result = parser.push(&chunk);
            if result.is_err() {
                break;
            }
        }
        assert!(result.is_err());
    }
}
