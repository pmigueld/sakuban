use std::cell::Cell;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::Instant;

use rune_update::transport::Transport;
use sakuban_core::Request;
use sakuban_ui::{Backend, Capabilities, DraftCopy, HostRequest, Inbound, Inbox, Opening, PICTURE_BYTES, Ticket};

use crate::desk::{Desk, Window};
use crate::links::Links;
use crate::pace::Pace;
use crate::pictures::{self, LONGEST_FETCH};
use crate::preferences::Preferences;

pub trait Screen: Window {
    fn choose_folder(&self);
    fn open_link(&self, link: String);
    fn come_forward(&self);
}

pub struct Host {
    pub desk: Desk,
    pub preferences: Preferences,
    pub links: Links,
    pub screen: Arc<dyn Screen>,
    pub web: Arc<dyn Transport>,
    pub inbox: Inbox,
}

impl Host {
    pub fn choose(&self, folder: PathBuf) {
        self.inbox.push(Inbound::Chosen(folder));
    }

    pub fn close(&self) {
        self.preferences.flush();
        self.desk.close();
    }
}

pub struct Desktop {
    pub host: Arc<Host>,
    pace: Cell<Pace>,
}

impl Desktop {
    pub fn new(host: Arc<Host>) -> Self {
        Self { host, pace: Cell::default() }
    }
}

impl Backend for Desktop {
    fn capabilities(&self) -> Capabilities {
        Capabilities::DESKTOP
    }

    fn send(&self, opening: Opening, ticket: Ticket, request: Request) {
        self.host.desk.send(opening, ticket, request);
    }

    fn host(&self, request: HostRequest) {
        let host = &self.host;
        match request {
            HostRequest::ChooseFolder => host.screen.choose_folder(),
            HostRequest::OpenFolder(folder) => host.desk.open(folder),
            HostRequest::OpenRecent(id) => host.desk.open_recent(&id),
            HostRequest::OpenLink(link) => match host.links.check(&link, Instant::now()) {
                Ok(link) => host.screen.open_link(link),
                Err(problem) => host.desk.tell(&problem),
            },
            HostRequest::StorePreference { key, value } => host.preferences.keep(&key, &value),
            HostRequest::DiscardDraft { opening, draft: DraftCopy::Kept { id } } => host.desk.forget_draft(opening, &id),
            HostRequest::ImportFiles | HostRequest::ExportFiles | HostRequest::DiscardDraft { draft: DraftCopy::OfSave { .. }, .. } => {}
        }
    }

    fn preference(&self, key: &str) -> Option<String> {
        self.host.preferences.get(key)
    }

    fn fetch_picture(&self, url: &str) -> bool {
        if !pictures::may_fetch(url) {
            return false;
        }
        let (web, inbox, url) = (Arc::clone(&self.host.web), self.host.inbox.clone(), url.to_owned());
        thread::spawn(move || {
            let result = pictures::fetch(web.as_ref(), &url, PICTURE_BYTES, LONGEST_FETCH);
            if let (true, Err(problem)) = (crate::debugging(), &result) {
                eprintln!("[sakuban] {}", problem.for_the_log(&url));
            }
            inbox.push(Inbound::Picture { url, result: result.map_err(|problem| problem.to_string()) });
        });
        true
    }

    fn turn(&self) {
        let mut pace = self.pace.get();
        pace.turn(Instant::now, thread::sleep);
        self.pace.set(pace);
    }
}
