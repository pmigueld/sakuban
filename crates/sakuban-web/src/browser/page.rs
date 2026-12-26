use std::cell::{Cell, RefCell};

use js_sys::{Date, Math};
use sakuban_core::{ApiResult, Request};
use sakuban_ui::{HostReply, Inbound, Inbox, Opening, Ticket};
use wasm_bindgen::prelude::*;
use web_sys::BroadcastChannel;

use super::database::Folder;
use super::files::Read;
use super::js::window;
use crate::leaving::{Leftover, Unfinished, from_store, to_store};
use crate::queue::Queue;

pub const THIS_BROWSER: &str = "browser";
const OPEN_KEY: &str = "sakuban_open_document";
const UNFINISHED_KEY: &str = "sakuban_unfinished:";
const CHANNEL: &str = "sakuban";

pub enum Job {
    Answer(Opening, Ticket, Request),
    Look,
    Open(Option<Folder>),
    Import(Opening, Read),
    Export(Opening),
}

pub struct Page {
    pub inbox: Inbox,
    pub jobs: Queue<Job>,
    pub unsaved: Cell<bool>,
    pub folders: RefCell<Vec<Folder>>,
    pub opening: Cell<Opening>,
    pub displayed: Cell<Opening>,
    pub read_only: Cell<bool>,
    standing: RefCell<HostReply>,
    document: RefCell<Option<String>>,
    before: RefCell<Option<(Opening, String)>>,
    unfinished: RefCell<Unfinished>,
    leaving: Cell<bool>,
    channel: Option<BroadcastChannel>,
    note_key: String,
}

impl Page {
    pub fn new(inbox: Inbox) -> Self {
        Self {
            inbox,
            jobs: Queue::default(),
            unsaved: Cell::new(false),
            folders: RefCell::default(),
            opening: Cell::default(),
            displayed: Cell::default(),
            read_only: Cell::new(stored(sakuban_ui::store::preferences::READ_ONLY).as_deref() == Some("true")),
            standing: RefCell::default(),
            document: RefCell::default(),
            before: RefCell::default(),
            unfinished: RefCell::default(),
            leaving: Cell::new(false),
            channel: BroadcastChannel::new(CHANNEL).ok(),
            note_key: format!("{UNFINISHED_KEY}{:x}{:x}", Date::now() as u64, (Math::random() * f64::from(u32::MAX)) as u32),
        }
    }

    pub fn announce(&self, change: impl FnOnce(&mut HostReply)) {
        let reply = {
            let mut standing = self.standing.borrow_mut();
            let recent = std::mem::take(&mut standing.recent);
            *standing = HostReply { recent, ..HostReply::default() };
            change(&mut standing);
            standing.clone()
        };
        self.inbox.push(Inbound::Host(reply));
    }

    pub fn trouble(&self, text: impl Into<String>) {
        self.announce(|reply| reply.problem = Some(text.into()));
    }

    pub fn document_of(&self, opening: Opening) -> Option<String> {
        let before = self.before.borrow().clone().filter(|(before, _)| *before == opening).map(|(_, document)| document);
        before.or_else(|| self.document.borrow().clone().filter(|_| opening == self.opening.get()))
    }

    pub fn answers(&self, opening: Opening) -> bool {
        opening == self.opening.get() || self.document_of(opening).is_some()
    }

    pub fn shows_the_newest(&self) -> bool {
        self.displayed.get() == self.opening.get()
    }

    pub fn is_open(&self, document: &str) -> bool {
        self.document.borrow().as_deref() == Some(document)
    }

    pub fn opened(&self, document: &str) {
        if !self.is_open(document) {
            if self.shows_the_newest() {
                *self.before.borrow_mut() = self.document.borrow().clone().map(|document| (self.opening.get(), document));
            }
            self.opening.set(Opening(self.opening.get().0 + 1));
        }
        *self.document.borrow_mut() = Some(document.to_owned());
        store(OPEN_KEY, document);
    }

    pub fn last_document() -> Option<String> {
        stored(OPEN_KEY)
    }

    pub fn tell_other_tabs(&self, opening: Opening) {
        if let (Some(channel), Some(document)) = (&self.channel, self.document_of(opening)) {
            channel.post_message(&document.into()).ok();
        }
    }

    pub fn hear_other_tabs(&self, listener: &js_sys::Function) {
        if let Some(channel) = &self.channel {
            channel.set_onmessage(Some(listener));
        }
    }

    pub fn look_soon(&self) {
        if !self.jobs.holds(|job| matches!(job, Job::Look)) {
            self.jobs.push(Job::Look);
        }
    }

    pub fn begin(&self, opening: Opening, ticket: Ticket, request: &Request) {
        if let (Request::WriteFile { path, content, base_hash }, Some(document)) = (request, self.document_of(opening)) {
            let leftover = Leftover { document, path: path.clone(), content: content.clone(), base_hash: base_hash.clone() };
            self.unfinished.borrow_mut().begin(ticket.0, leftover);
            self.note();
        }
    }

    pub fn discard(&self, opening: Opening, path: &str) {
        if let Some(document) = self.document_of(opening) {
            self.unfinished.borrow_mut().discard(&document, path);
            self.note();
        }
    }

    pub fn finish(&self, ticket: Ticket, result: &ApiResult) {
        self.unfinished.borrow_mut().answered(ticket.0, result, self.leaving.get(), Date::now());
        self.note();
    }

    pub fn leave(&self) {
        self.leaving.set(true);
        self.note();
    }

    pub fn stay(&self) {
        self.leaving.set(false);
    }

    fn note(&self) {
        if !self.leaving.get() && stored(&self.note_key).is_none() {
            return;
        }
        let leftovers = self.unfinished.borrow().at(Date::now());
        if leftovers.is_empty() {
            forget(&self.note_key);
        } else {
            store(&self.note_key, &to_store(&leftovers));
        }
    }

    pub fn notes(&self) -> Vec<(String, String)> {
        keys().into_iter().filter(|key| key.starts_with(UNFINISHED_KEY) && *key != self.note_key).filter_map(|key| Some((key.clone(), stored(&key)?))).collect()
    }

    pub fn acknowledge(&self, notes: Vec<(String, String)>, document: &str, waiting: &[Leftover]) {
        for (key, original) in notes {
            let mut notes = from_store(&original);
            let count = notes.len();
            notes.retain(|note| note.document != document || waiting.contains(note));
            if notes.len() == count || stored(&key).as_deref() != Some(original.as_str()) {
                continue;
            }
            if notes.is_empty() {
                forget(&key);
            } else {
                store(&key, &to_store(&notes));
            }
        }
    }
}

pub fn stored(key: &str) -> Option<String> {
    window().local_storage().ok()??.get_item(key).ok()?
}

pub fn store(key: &str, value: &str) {
    if let Ok(Some(storage)) = window().local_storage() {
        storage.set_item(key, value).ok();
    }
}

fn forget(key: &str) {
    if let Ok(Some(storage)) = window().local_storage() {
        storage.remove_item(key).ok();
    }
}

fn keys() -> Vec<String> {
    let Ok(Some(storage)) = window().local_storage() else { return Vec::new() };
    (0..storage.length().unwrap_or(0)).filter_map(|at| storage.key(at).ok().flatten()).collect()
}

pub fn listen(target: &web_sys::EventTarget, name: &str, capture: bool, listener: impl Fn(web_sys::Event) + 'static) {
    let listener = Closure::<dyn Fn(web_sys::Event)>::new(listener).into_js_value();
    target.add_event_listener_with_callback_and_bool(name, listener.unchecked_ref(), capture).ok();
}
