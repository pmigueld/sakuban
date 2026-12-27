use std::collections::VecDeque;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::held;

pub const LONGEST: usize = 2048;
pub const MOST_AT_ONCE: usize = 8;
pub const AT_ONCE: Duration = Duration::from_secs(10);

#[derive(Default)]
pub struct Links {
    opened: Mutex<VecDeque<Instant>>,
}

impl Links {
    pub fn check(&self, link: &str, now: Instant) -> Result<String, String> {
        let link = web_link(link)?;
        let mut opened = held(&self.opened);
        while opened.front().is_some_and(|at| now.saturating_duration_since(*at) > AT_ONCE) {
            opened.pop_front();
        }
        if opened.len() >= MOST_AT_ONCE {
            return Err("Too many links were opened at once.".into());
        }
        opened.push_back(now);
        Ok(link)
    }
}

pub fn web_link(link: &str) -> Result<String, String> {
    if link.len() > LONGEST {
        return Err("That link is too long to open.".into());
    }
    let Some((scheme, rest)) = link.split_once(':') else { return Err("That link is not a web address.".into()) };
    if !["http", "https"].iter().any(|web| scheme.eq_ignore_ascii_case(web)) {
        return Err("Only http and https links are opened.".into());
    }
    let Some(rest) = rest.strip_prefix("//").filter(|rest| !rest.contains(|c: char| c.is_whitespace() || c.is_control() || c == '\\')) else {
        return Err("That link is not a web address.".into());
    };
    let (site, page) = rest.split_at(rest.find(['/', '?', '#']).unwrap_or(rest.len()));
    if site.contains('@') {
        return Err("Links that carry a user name or password are not opened.".into());
    }
    let host = if site.starts_with('[') { site } else { site.split(':').next().unwrap_or(site) };
    if host.is_empty() {
        return Err("That link has no site to open.".into());
    }
    let mut whole = format!("{}://{site}", scheme.to_ascii_lowercase());
    for c in page.chars() {
        if c.is_ascii() {
            whole.push(c);
        } else {
            let mut bytes = [0; 4];
            c.encode_utf8(&mut bytes).bytes().for_each(|byte| whole.push_str(&format!("%{byte:02X}")));
        }
    }
    Ok(whole)
}
