use std::io::Read;
use std::time::{Duration, Instant};

use rune_update::transport::{HttpRequest, Transport, UreqTransport};

pub const LONGEST_FETCH: Duration = Duration::from_secs(45);
const FIRST_TRY: Duration = Duration::from_secs(10);

pub fn may_fetch(url: &str) -> bool {
    url.starts_with("https://") && crate::links::web_link(url).is_ok()
}

enum Trouble {
    Final(String),
    Connection(String),
}

pub fn fetch(transport: &dyn Transport, url: &str, most: usize, longest: Duration) -> Result<Vec<u8>, String> {
    if !may_fetch(url) {
        return Err("Only pictures at an https address are shown.".into());
    }
    let until = Instant::now() + longest;
    match fetch_once(transport, url, most, longest.min(FIRST_TRY)) {
        Err(Trouble::Connection(problem)) if Instant::now() >= until => Err(problem),
        Err(Trouble::Connection(_)) => fetch_once(transport, url, most, until.saturating_duration_since(Instant::now())).map_err(Trouble::told),
        settled => settled.map_err(Trouble::told),
    }
}

impl Trouble {
    fn told(self) -> String {
        let (Self::Final(problem) | Self::Connection(problem)) = self;
        problem
    }
}

fn fetch_once(transport: &dyn Transport, url: &str, most: usize, longest: Duration) -> Result<Vec<u8>, Trouble> {
    let until = Instant::now() + longest;
    let headers = vec![("accept".into(), "image/*".into())];
    let asked = transport.get(&HttpRequest { url: url.into(), headers, timeout: Some(longest) });
    let response = asked.map_err(|error| Trouble::Connection(error.to_string()))?;
    if response.status != 200 {
        return Err(Trouble::Final(format!("The site answered {}.", response.status)));
    }
    let too_large = || Trouble::Final("The picture is too large.".into());
    if response.header("content-length").and_then(|length| length.parse::<usize>().ok()).is_some_and(|length| length > most) {
        return Err(too_large());
    }
    let mut body = response.body;
    let mut bytes = Vec::new();
    let mut part = [0; 32 * 1024];
    loop {
        if Instant::now() >= until {
            return Err(Trouble::Connection("The picture took too long to arrive.".into()));
        }
        match body.read(&mut part) {
            Ok(0) => return Ok(bytes),
            Ok(count) if bytes.len() + count > most => return Err(too_large()),
            Ok(count) => bytes.extend_from_slice(&part[..count]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(Trouble::Connection(error.to_string())),
        }
    }
}

pub fn transport() -> UreqTransport {
    UreqTransport::new().with_timeout(LONGEST_FETCH)
}
