use std::borrow::Cow;
use std::fmt;
use std::io::Read;
use std::time::{Duration, Instant};

use rune_update::transport::{HttpRequest, Transport, TransportError, UreqTransport};

pub const LONGEST_FETCH: Duration = Duration::from_secs(45);
const FIRST_TRY: Duration = Duration::from_secs(10);

pub fn may_fetch(url: &str) -> bool {
    url.starts_with("https://") && crate::links::web_link(url).is_ok()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Trouble {
    NotAllowed,
    Answered(u16),
    TooLarge,
    TooSlow,
    Connection { what: &'static str, detail: String },
}

impl fmt::Display for Trouble {
    fn fmt(&self, out: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Connection { detail, .. } => out.write_str(detail),
            settled => out.write_str(&settled.without_detail()),
        }
    }
}

impl Trouble {
    fn without_detail(&self) -> Cow<'static, str> {
        match self {
            Self::NotAllowed => "Only pictures at an https address are shown.".into(),
            Self::Answered(status) => format!("The site answered {status}.").into(),
            Self::TooLarge => "The picture is too large.".into(),
            Self::TooSlow => "The picture took too long to arrive.".into(),
            Self::Connection { what, .. } => (*what).into(),
        }
    }

    pub fn for_the_log(&self, url: &str) -> String {
        let site = url.split_once("://").and_then(|(_, rest)| rest.split(['/', '?', '#']).next()).filter(|_| may_fetch(url));
        format!("a picture from {}: {}", site.unwrap_or("an address that is not asked"), self.without_detail())
    }
}

impl From<TransportError> for Trouble {
    fn from(error: TransportError) -> Self {
        let what = match error {
            TransportError::Policy(_) => "The address was not allowed.",
            TransportError::RedirectRefused(_) => "The site sent the request elsewhere, and that was refused.",
            TransportError::Tls(_) => "No secure connection could be made.",
            TransportError::Network(_) => "The site could not be reached.",
            TransportError::Io(_) => "The connection broke off.",
        };
        Self::Connection { what, detail: error.to_string() }
    }
}

pub fn fetch(transport: &dyn Transport, url: &str, most: usize, longest: Duration) -> Result<Vec<u8>, Trouble> {
    if !may_fetch(url) {
        return Err(Trouble::NotAllowed);
    }
    let until = Instant::now() + longest;
    match fetch_once(transport, url, most, longest.min(FIRST_TRY)) {
        Err(Trouble::Connection { .. } | Trouble::TooSlow) if Instant::now() < until => {
            fetch_once(transport, url, most, until.saturating_duration_since(Instant::now()))
        }
        settled => settled,
    }
}

fn fetch_once(transport: &dyn Transport, url: &str, most: usize, longest: Duration) -> Result<Vec<u8>, Trouble> {
    let until = Instant::now() + longest;
    let headers = vec![("accept".into(), "image/*".into())];
    let response = transport.get(&HttpRequest { url: url.into(), headers, timeout: Some(longest) })?;
    if response.status != 200 {
        return Err(Trouble::Answered(response.status));
    }
    if response.header("content-length").and_then(|length| length.parse::<usize>().ok()).is_some_and(|length| length > most) {
        return Err(Trouble::TooLarge);
    }
    let mut body = response.body;
    let mut bytes = Vec::new();
    let mut part = [0; 32 * 1024];
    loop {
        if Instant::now() >= until {
            return Err(Trouble::TooSlow);
        }
        match body.read(&mut part) {
            Ok(0) => return Ok(bytes),
            Ok(count) if bytes.len() + count > most => return Err(Trouble::TooLarge),
            Ok(count) => bytes.extend_from_slice(&part[..count]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(TransportError::Io(error.to_string()).into()),
        }
    }
}

pub fn transport() -> UreqTransport {
    UreqTransport::new().with_timeout(LONGEST_FETCH)
}
