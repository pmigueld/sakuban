use std::time::Instant;

use sakuban_app::links::{AT_ONCE, LONGEST, Links, MOST_AT_ONCE, web_link};

#[test]
fn only_ordinary_web_links_leave_the_app() {
    for good in ["https://example.com/docs?q=1#top", "http://example.com", "http://127.0.0.1:1420/", "https://[::1]:80/a", "https://example.com?q"] {
        assert_eq!(web_link(good).as_deref(), Ok(good));
    }
    assert_eq!(web_link("HTTPS://example.com/é").as_deref(), Ok("https://example.com/%C3%A9"));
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
        "https:///path",
        "https://:80/",
        "https:example.com",
        "https://example.com/a b",
        "https://example.com\\@evil.com",
        "https://example.com/\n",
        "example.com",
        "/Applications/Calculator.app",
        "",
    ] {
        assert!(web_link(bad).is_err(), "{bad:?}");
    }
    assert!(web_link(&format!("https://example.com/{}", "a".repeat(LONGEST))).is_err());
}

#[test]
fn only_a_few_links_open_at_once() {
    let (links, now) = (Links::default(), Instant::now());
    for _ in 0..MOST_AT_ONCE {
        assert!(links.check("https://example.com", now).is_ok());
    }
    assert!(links.check("https://example.com", now).is_err());
    assert!(links.check("file:///etc", now + AT_ONCE * 2).is_err());
    assert!(links.check("https://example.com", now + AT_ONCE * 2).is_ok());
}
