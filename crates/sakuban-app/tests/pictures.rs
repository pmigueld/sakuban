use std::io::{Cursor, Read};
use std::sync::Mutex;
use std::time::Duration;

use rune_update::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use sakuban_app::pictures::{LONGEST_FETCH, fetch, may_fetch, transport};

struct Site {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
    asked: Mutex<Vec<HttpRequest>>,
}

impl Site {
    fn with(status: u16, body: &[u8]) -> Self {
        Self { status, headers: Vec::new(), body: body.to_vec(), asked: Mutex::default() }
    }
}

impl Transport for Site {
    fn get(&self, request: &HttpRequest) -> Result<HttpResponse, TransportError> {
        self.asked.lock().unwrap().push(request.clone());
        Ok(HttpResponse { status: self.status, headers: self.headers.clone(), body: Box::new(Cursor::new(self.body.clone())) })
    }
}

struct Trickle;

impl Read for Trickle {
    fn read(&mut self, part: &mut [u8]) -> std::io::Result<usize> {
        std::thread::sleep(Duration::from_millis(2));
        part[0] = 1;
        Ok(1)
    }
}

impl Transport for Trickle {
    fn get(&self, _: &HttpRequest) -> Result<HttpResponse, TransportError> {
        Ok(HttpResponse { status: 200, headers: Vec::new(), body: Box::new(Self) })
    }
}

const PICTURE: &str = "https://example.com/a.png";

#[test]
fn a_picture_is_fetched_without_cookies_or_referrer() {
    let site = Site::with(200, b"picture");
    assert_eq!(fetch(&site, PICTURE, 7, LONGEST_FETCH).as_deref(), Ok(&b"picture"[..]));
    let asked = site.asked.lock().unwrap();
    assert_eq!((asked.len(), asked[0].url.as_str(), asked[0].timeout), (1, PICTURE, Some(Duration::from_secs(10))));
    assert_eq!(asked[0].headers.iter().map(|(name, _)| name.as_str()).collect::<Vec<_>>(), ["accept"]);
    assert!(LONGEST_FETCH < Duration::from_secs(60));
}

#[test]
fn a_picture_that_is_too_large_or_missing_or_slow_is_given_up() {
    assert!(fetch(&Site::with(200, b"pictures"), PICTURE, 7, LONGEST_FETCH).is_err());
    let told = Site { headers: vec![("Content-Length".into(), "8".into())], ..Site::with(200, b"") };
    assert!(fetch(&told, PICTURE, 7, LONGEST_FETCH).is_err());
    assert!(fetch(&Site::with(404, b"no"), PICTURE, 7, LONGEST_FETCH).is_err());
    assert!(fetch(&Trickle, PICTURE, usize::MAX, Duration::from_millis(50)).is_err());
}

struct DeadAtFirst(Mutex<Vec<Duration>>);

impl Transport for DeadAtFirst {
    fn get(&self, request: &HttpRequest) -> Result<HttpResponse, TransportError> {
        let mut asked = self.0.lock().unwrap();
        asked.push(request.timeout.unwrap());
        if asked.len() == 1 {
            return Err(TransportError::Network("connect timeout".into()));
        }
        Site::with(200, b"picture").get(request)
    }
}

#[test]
fn an_address_that_does_not_answer_leaves_time_for_another_try() {
    let site = DeadAtFirst(Mutex::default());
    assert_eq!(fetch(&site, PICTURE, 7, LONGEST_FETCH).as_deref(), Ok(&b"picture"[..]));
    let asked = site.0.lock().unwrap();
    assert!(asked.len() == 2 && asked[0] <= LONGEST_FETCH / 4 && asked[1] > LONGEST_FETCH / 2, "{asked:?}");
}

#[test]
fn the_debug_output_names_the_site_and_never_the_address_of_a_picture() {
    const PRIVATE: &str = "https://media.example.com:8443/team/plan.png?token=SECRET#SECRET";
    struct Redirecting(fn(String) -> TransportError);
    impl Transport for Redirecting {
        fn get(&self, _: &HttpRequest) -> Result<HttpResponse, TransportError> {
            Err(self.0(format!("{PRIVATE} led to cdn.example.net/SECRET")))
        }
    }
    for kind in [TransportError::Policy, TransportError::RedirectRefused, TransportError::Tls, TransportError::Network, TransportError::Io] {
        let line = fetch(&Redirecting(kind), PRIVATE, 7, LONGEST_FETCH).unwrap_err().for_the_log(PRIVATE);
        assert!(line.starts_with("a picture from media.example.com:8443: "), "{line}");
        assert!(!["SECRET", "plan", "team", "cdn"].iter().any(|private| line.contains(private)), "{line}");
    }
    let missing = fetch(&Site::with(404, b"no"), PRIVATE, 7, LONGEST_FETCH).unwrap_err();
    assert_eq!(missing.for_the_log(PRIVATE), "a picture from media.example.com:8443: The site answered 404.");
    for bad in ["https://name:SECRET@example.com/a.png", "SECRET", "data:image/png;base64,SECRET"] {
        let line = fetch(&Site::with(200, b""), bad, 7, LONGEST_FETCH).unwrap_err().for_the_log(bad);
        assert!(!line.contains("SECRET") && !line.contains("name"), "{line}");
    }
}

#[test]
fn an_answer_is_not_asked_for_twice() {
    let site = Site::with(404, b"no");
    assert!(fetch(&site, PICTURE, 7, LONGEST_FETCH).is_err());
    assert_eq!(site.asked.lock().unwrap().len(), 1);
}

#[test]
fn only_https_is_asked() {
    for bad in ["http://example.com/a.png", "file:///a.png", "https://user@example.com/a.png", "https://", "data:image/png;base64,AA"] {
        let site = Site::with(200, b"");
        assert!(!may_fetch(bad) && fetch(&site, bad, 7, LONGEST_FETCH).is_err(), "{bad}");
        assert!(site.asked.lock().unwrap().is_empty());
    }
}

#[test]
fn nothing_listens_and_the_real_transport_says_so() {
    let refused = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    assert!(fetch(&transport(), &format!("https://127.0.0.1:{refused}/a.png"), 7, Duration::from_secs(10)).is_err());
}

#[test]
#[ignore = "asks a real site: SAKUBAN_TEST_PICTURE=https://…"]
fn a_real_picture_arrives() {
    let url = std::env::var("SAKUBAN_TEST_PICTURE").unwrap();
    let bytes = fetch(&transport(), &url, sakuban_ui::PICTURE_BYTES, LONGEST_FETCH).unwrap();
    assert!(!bytes.is_empty());
    assert!(fetch(&transport(), &url, bytes.len() - 1, LONGEST_FETCH).is_err());
}
