use sakuban_web::links::web_link;

#[test]
fn only_web_addresses_open() {
    for good in ["https://example.com/a?b#c", "HTTP://example.com", " https://example.com "] {
        assert_eq!(web_link(good), Some(good.trim()), "{good}");
    }
    for bad in [
        "javascript:alert(1)",
        "java\nscript:alert(1)",
        "data:text/html,x",
        "file:///etc/passwd",
        "mailto:a@b.c",
        "https:",
        "https://",
        "https:///x",
        "//example.com",
        "example.com",
        "https://a b",
        "",
    ] {
        assert_eq!(web_link(bad), None, "{bad:?}");
    }
}
