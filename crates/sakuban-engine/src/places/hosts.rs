use std::collections::BTreeSet;
use std::path::Path;

use sakuban_core::text::trim;

use crate::git::{GitOptions, git, git_ok};
use crate::{Fallible, failed};

const ALWAYS: &str = "github.com";

pub fn remote_hosts(repo_top: &Path) -> Fallible<Vec<String>> {
    let listed = git_ok(repo_top, &["remote"])?;
    let mut hosts = BTreeSet::from([ALWAYS.to_owned()]);
    for name in listed.split('\n').map(trim).filter(|name| !name.is_empty()) {
        for (which, flags) in [("fetch", ["--all"].as_slice()), ("push", &["--push", "--all"])] {
            for url in remote_urls(repo_top, name, flags)? {
                let host = host_of(&url, cfg!(windows)).map_err(|why| {
                    failed(format!("The sandbox is not made: a {which} URL of remote \"{name}\" cannot be checked ({why}), so its host could not be blocked"))
                })?;
                hosts.extend(host);
            }
        }
    }
    Ok(hosts.into_iter().collect())
}

fn remote_urls(repo_top: &Path, name: &str, flags: &[&str]) -> Fallible<Vec<String>> {
    let ran = git(repo_top, &[["remote", "get-url"].as_slice(), flags, &[name]].concat(), &GitOptions::default())?;
    if ran.success() {
        return Ok(ran.text().split('\n').filter(|url| !url.is_empty()).map(str::to_owned).collect());
    }
    let said = trim(&ran.stderr);
    let said = if said.is_empty() { format!("exit {}", ran.code) } else { said.to_owned() };
    Err(failed(format!("The sandbox is not made: remote \"{name}\" cannot be read ({said})")))
}

fn scheme(url: &str) -> Option<(&str, &str)> {
    let end = url.find(|c: char| !c.is_ascii_alphanumeric() && !matches!(c, '+' | '.' | '-'))?;
    url.starts_with(|c: char| c.is_ascii_alphabetic()).then(|| url.split_at(end))
}

fn scp_host(url: &str) -> Option<&str> {
    let after_user = url.find(['@', '/']).filter(|at| url[*at..].starts_with('@')).map(|at| &url[at + 1..]);
    let bracketed = |text: &'_ str| text.strip_prefix('[').and_then(|rest| rest.find(']')).map(|end| end + 2).filter(|end| text[*end..].starts_with(':'));
    let plain = |text: &'_ str| text.find(['/', ':']).filter(|end| text[*end..].starts_with(':'));
    after_user.into_iter().chain([url]).find_map(|text| bracketed(text).or_else(|| plain(text)).map(|end| &text[..end]))
}

pub fn host_of(url: &str, windows: bool) -> Result<Option<String>, &'static str> {
    if let Some((name, rest)) = scheme(url) {
        if rest.starts_with("::") {
            return Err("it uses a transport helper");
        }
        if let Some(rest) = rest.strip_prefix("://") {
            if name.eq_ignore_ascii_case("file") {
                return Ok(None);
            }
            let authority = rest.split(['/', '?', '#']).next().unwrap_or_default();
            return authority_host(authority.rsplit('@').next().unwrap_or_default()).map(Some);
        }
    }
    let drive = matches!(url.as_bytes(), [letter, b':', b'\\' | b'/', ..] if letter.is_ascii_alphabetic());
    if windows && drive {
        return Ok(None);
    }
    scp_host(url).map(authority_host).transpose()
}

fn is_port(text: &str) -> bool {
    text.is_empty() || text.strip_prefix(':').is_some_and(|port| port.bytes().all(|digit| digit.is_ascii_digit()))
}

fn authority_host(authority: &str) -> Result<String, &'static str> {
    if let Some((address, _)) = authority.strip_prefix('[').and_then(|rest| rest.split_once(']')).filter(|(_, port)| is_port(port)) {
        let readable = address.contains(':') && address.bytes().all(|byte| byte.is_ascii_hexdigit() || matches!(byte, b':' | b'.'));
        return if readable { Ok(address.to_ascii_lowercase()) } else { Err("its IPv6 address cannot be read") };
    }
    let (name, port) = authority.split_at(authority.find(':').unwrap_or(authority.len()));
    if !is_port(port) {
        return Err("its host and port cannot be told apart");
    }
    let host = name.to_lowercase();
    if !host.contains(|c: char| c.is_ascii_alphanumeric()) {
        return Err("it names no host");
    }
    if !host.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')) {
        return Err("its host name has characters that cannot be checked");
    }
    let last = without_dot(&host).rsplit('.').next().unwrap_or_default();
    let decimal = !last.is_empty() && last.bytes().all(|byte| byte.is_ascii_digit());
    let hexadecimal = last.strip_prefix("0x").is_some_and(|digits| digits.bytes().all(|byte| byte.is_ascii_hexdigit()));
    if (decimal || hexadecimal) && !is_ipv4(&host) {
        return Err("its host is a number that a resolver may read as an address");
    }
    Ok(host)
}

fn without_dot(host: &str) -> &str {
    host.strip_suffix('.').unwrap_or(host)
}

fn is_ipv4(host: &str) -> bool {
    let part = |part: &str| (1..=3).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_digit());
    host.split('.').count() == 4 && host.split('.').all(part)
}

pub fn deny_rules(host: &str) -> Vec<String> {
    if host.contains(':') {
        return vec![format!("{host}/128")];
    }
    if is_ipv4(host) {
        return vec![format!("{host}/32")];
    }
    let bare = without_dot(host);
    let names = if bare == host { vec![host] } else { vec![host, bare] };
    let subdomains = bare.contains('.');
    names.into_iter().flat_map(|name| std::iter::once(name.to_owned()).chain(subdomains.then(|| format!("**.{name}")))).collect()
}
