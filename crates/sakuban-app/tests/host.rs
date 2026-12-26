use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use rune_update::transport::{HttpRequest, HttpResponse, Transport, TransportError};
use sakuban_app::desk::{Desk, Window};
use sakuban_app::host::{Desktop, Host, Screen};
use sakuban_app::links::Links;
use sakuban_app::preferences::Preferences;
use sakuban_ui::{Backend, HostRequest, Inbound, Inbox, RecentFolder};

use super::support::{Folder, Made, looking_every, wait_until};

#[derive(Default)]
struct Told(Mutex<Vec<String>>);

impl Window for Told {
    fn show(&self, _: Option<&str>, _: &[RecentFolder]) {}
}

impl Screen for Told {
    fn choose_folder(&self) {
        self.0.lock().unwrap().push("choose".into());
    }

    fn open_link(&self, link: String) {
        self.0.lock().unwrap().push(link);
    }

    fn come_forward(&self) {}
}

struct NoWeb;

impl Transport for NoWeb {
    fn get(&self, _: &HttpRequest) -> Result<HttpResponse, TransportError> {
        Err(TransportError::Network("There is no network.".into()))
    }
}

fn desktop(temp: &Folder) -> (Desktop, Arc<Told>, Inbox) {
    let (inbox, told, home) = (Inbox::default(), Arc::new(Told::default()), temp.folder("home"));
    let desk = Desk::new(Made::default(), told.clone(), inbox.clone(), &home, looking_every(Duration::from_secs(5)));
    let host = Host { desk, preferences: Preferences::open(&home), links: Links::default(), screen: told.clone(), web: Arc::new(NoWeb), inbox: inbox.clone() };
    (Desktop::new(Arc::new(host)), told, inbox)
}

fn hear<T>(inbox: &Inbox, look: impl Fn(Inbound) -> Option<T>) -> T {
    wait_until("a message", || inbox.drain().into_iter().find_map(&look))
}

#[test]
fn a_chosen_folder_is_offered_and_opens_only_when_asked() {
    let temp = Folder::new();
    let (desktop, told, inbox) = desktop(&temp);
    desktop.host(HostRequest::ChooseFolder);
    assert_eq!(*told.0.lock().unwrap(), ["choose"]);
    let folder = temp.folder("a");
    desktop.host.choose(folder.clone());
    let chosen: PathBuf = hear(&inbox, |message| if let Inbound::Chosen(path) = message { Some(path) } else { None });
    assert_eq!(chosen, folder);
    std::thread::sleep(Duration::from_millis(20));
    assert!(inbox.is_empty());
    desktop.host(HostRequest::OpenFolder(folder.clone()));
    let open = hear(&inbox, |message| if let Inbound::Host(reply) = message { reply.open } else { None });
    assert_eq!(Some(open.as_str()), folder.to_str());
}

#[test]
fn links_are_checked_before_the_browser_sees_them() {
    let temp = Folder::new();
    let (desktop, told, inbox) = desktop(&temp);
    desktop.host(HostRequest::OpenLink("https://example.com".into()));
    desktop.host(HostRequest::OpenLink("file:///etc/passwd".into()));
    assert_eq!(*told.0.lock().unwrap(), ["https://example.com"]);
    let problem = hear(&inbox, |message| if let Inbound::Host(reply) = message { reply.problem } else { None });
    assert_eq!(problem, "Only http and https links are opened.");
}

#[test]
fn a_picture_is_always_answered_when_it_is_promised() {
    let temp = Folder::new();
    let (desktop, _, inbox) = desktop(&temp);
    assert!(!desktop.fetch_picture("http://example.com/a.png"));
    assert!(desktop.fetch_picture("https://example.com/a.png"));
    let (url, result) = hear(&inbox, |message| if let Inbound::Picture { url, result } = message { Some((url, result)) } else { None });
    assert_eq!((url.as_str(), result), ("https://example.com/a.png", Err("There is no network.".into())));
}

#[test]
fn preferences_are_kept() {
    let temp = Folder::new();
    let (desktop, ..) = desktop(&temp);
    desktop.host(HostRequest::StorePreference { key: "a".into(), value: "b".into() });
    assert_eq!(desktop.preference("a").as_deref(), Some("b"));
    desktop.host.close();
    assert_eq!(Preferences::open(&temp.path.join("home")).get("a").as_deref(), Some("b"));
}
