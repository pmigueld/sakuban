//! Where the window may go, and how a link in the document leaves it.
//!
//! The window shows the packaged interface and nothing else. It never navigates to another
//! address and never opens a second window: a page from elsewhere inside this window would sit
//! one bug away from the shell's commands. A link the author clicks opens in their own browser.

use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::Url;

const MAX_URL_BYTES: usize = 2048;
/// A page gone wrong must not be able to bury the author in browser tabs.
const MAX_OPENS: usize = 8;
const OPENS_WINDOW: Duration = Duration::from_secs(10);

static RECENT_OPENS: Mutex<VecDeque<Instant>> = Mutex::new(VecDeque::new());

/// Whether `url` is the packaged interface. `dev` is the development server's address, in a
/// development build only.
pub fn is_app_url(url: &Url, dev: Option<&Url>) -> bool {
    if let Some(dev) = dev {
        if url.scheme() == dev.scheme() && url.host_str() == dev.host_str() && url.port_or_known_default() == dev.port_or_known_default() {
            return true;
        }
    }
    // The interface is served from the app's own scheme; on Windows that scheme is spelled as a host.
    match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => url.port().is_none(),
        #[cfg(windows)]
        ("http" | "https", Some("tauri.localhost")) => url.port().is_none(),
        _ => false,
    }
}

/// Checks that `input` is an ordinary web address, the only kind of link handed to the system.
pub fn external_url(input: &str) -> Result<Url, String> {
    if input.len() > MAX_URL_BYTES {
        return Err("That link is too long to open".into());
    }
    let url = Url::parse(input).map_err(|_| "That link is not a web address".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("Only http and https links are opened".into());
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err("That link has no site to open".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("Links that carry a user name or password are not opened".into());
    }
    Ok(url)
}

fn allow_another_open() -> bool {
    let now = Instant::now();
    let mut recent = RECENT_OPENS.lock().unwrap();
    while recent.front().is_some_and(|at| now.duration_since(*at) > OPENS_WINDOW) {
        recent.pop_front();
    }
    if recent.len() >= MAX_OPENS {
        return false;
    }
    recent.push_back(now);
    true
}

/// Opens a web link in the author's browser.
#[tauri::command]
pub fn open_external(url: String) -> Result<(), String> {
    let url = external_url(&url)?;
    if !allow_another_open() {
        return Err("Too many links were opened at once".into());
    }
    tauri_plugin_opener::open_url(url.as_str(), None::<&str>).map_err(|error| format!("The link could not be opened: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(text: &str) -> Url {
        Url::parse(text).unwrap()
    }

    #[test]
    fn the_window_stays_on_the_packaged_interface() {
        assert!(is_app_url(&url("tauri://localhost"), None));
        assert!(is_app_url(&url("tauri://localhost/index.html#/s/01-intro%23goals"), None));
        for other in [
            "https://example.com/",
            "http://localhost:3000/",
            "http://127.0.0.1:1420/",
            "tauri://example.com/",
            "tauri://localhost.evil.com/",
            "tauri://localhost:8080/",
            "http://tauri.evil.com/",
            "file:///etc/passwd",
            "about:blank",
            "data:text/html,<script>1</script>",
            "javascript:alert(1)",
        ] {
            assert!(!is_app_url(&url(other), None), "{other}");
        }
    }

    #[cfg(not(windows))]
    #[test]
    fn a_host_named_like_the_scheme_is_not_the_interface() {
        // The mistake behind CVE-2026-42184: a remote host whose first label matches the scheme.
        assert!(!is_app_url(&url("http://tauri.localhost/"), None));
        assert!(!is_app_url(&url("http://tauri.localhost.evil.com/"), None));
    }

    #[test]
    fn a_development_build_also_allows_its_own_server_and_nothing_near_it() {
        let dev = url("http://127.0.0.1:1420/");
        assert!(is_app_url(&url("http://127.0.0.1:1420/src/main.tsx"), Some(&dev)));
        assert!(!is_app_url(&url("http://127.0.0.1:1421/"), Some(&dev)));
        assert!(!is_app_url(&url("https://127.0.0.1:1420/"), Some(&dev)));
        assert!(!is_app_url(&url("http://127.0.0.1.evil.com:1420/"), Some(&dev)));
    }

    #[test]
    fn only_ordinary_web_links_leave_the_app() {
        assert!(external_url("https://example.com/docs?q=1#top").is_ok());
        assert!(external_url("http://example.com").is_ok());
        for bad in [
            "file:///Applications/Calculator.app",
            "javascript:alert(1)",
            "data:text/html,hi",
            "mailto:someone@example.com",
            "ssh://host/",
            "vscode://open?file=/etc/passwd",
            "x-apple.systempreferences:com.apple.preference.security",
            "https://user:secret@example.com/",
            "https://user@example.com/",
            "https://",
            "example.com",
            "/Applications/Calculator.app",
            "",
        ] {
            assert!(external_url(bad).is_err(), "{bad:?}");
        }
        assert!(external_url(&format!("https://example.com/{}", "a".repeat(MAX_URL_BYTES))).is_err());
    }
}
