pub fn web_link(url: &str) -> Option<&str> {
    let url = url.trim();
    let (scheme, rest) = url.split_once(':')?;
    let known = scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
    let host = rest.strip_prefix("//")?;
    let clean = !url.chars().any(|c| c.is_control() || c.is_whitespace());
    (known && clean && !host.is_empty() && !host.starts_with('/')).then_some(url)
}
