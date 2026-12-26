use std::rc::Rc;

use js_sys::futures::{JsFuture, spawn_local};
use js_sys::{Date, Math, Promise};
use rune::Tx;
use sakuban_core::{ApiError, Request, ServerEvent};
use sakuban_ui::store::{has_unsaved_text, settle_editing};
use sakuban_ui::{AppState, Backend, Capabilities, DraftCopy, HostRequest, Inbound, Inbox, Opening, Ticket};
use wasm_bindgen::prelude::*;
use web_sys::{DragEvent, DragEventInit, FileSystemDirectoryHandle, MessageEvent, PageTransitionEvent, VisibilityState};

mod database;
mod directory;
mod files;
mod js;
mod kept;
mod page;

use crate::desk::Desk;
use crate::links::web_link;
use crate::place::{DEFAULT_SPEC_DIR, Place, place_of};
use crate::recent::named_apart;
use crate::storage::StorageError;
use crate::{texts, zip};
use database::{Database, Folder};
use directory::{DirectoryStorage, facts_of};
use files::Read;
use js::{Permitted, Picker, Turn, has, object, settle, was_cancelled, window};
use kept::Kept;
use page::{Job, Page, THIS_BROWSER, listen, store, stored};

const READING: &str = "Turn off reading mode to import files.";
const LOOK_EVERY_MS: i32 = 4000;
const TURN: &str = "sakuban";
const RECENT_FOLDERS: usize = 8;

pub(crate) struct Browser {
    page: Rc<Page>,
}

impl Browser {
    pub fn open(inbox: Inbox) -> Self {
        let page = Rc::new(Page::new(inbox));
        watch_the_page(&page);
        spawn_local(work(Rc::clone(&page)));
        Self { page }
    }

    pub fn hold_unsaved_text(&self, unsaved: bool) {
        self.page.unsaved.set(unsaved);
    }
}

#[wasm_bindgen(module = "/src/browser/pictures.js")]
extern "C" {
    #[wasm_bindgen(catch)]
    fn picture(url: &str, limit: usize) -> Result<Promise, JsValue>;
}

impl Backend for Browser {
    fn fetch_picture(&self, url: &str) -> bool {
        let inbox = self.page.inbox.clone();
        let url = url.to_owned();
        spawn_local(async move {
            let result = match picture(&url, sakuban_ui::PICTURE_BYTES) {
                Ok(request) => JsFuture::from(request).await,
                Err(error) => Err(error),
            }
            .map(|bytes| bytes.unchecked_into::<js_sys::Uint8Array>().to_vec())
            .map_err(|error| js::message(&error));
            inbox.push(Inbound::Picture { url, result });
        });
        true
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities { open_folder: opens_folders(), ..Capabilities::BROWSER }
    }

    fn send(&self, opening: Opening, ticket: Ticket, request: Request) {
        self.page.displayed.set(opening);
        if !self.page.answers(opening) {
            let result = Err(ApiError::Refused(texts::ANOTHER_IS_OPEN.into()));
            return self.page.inbox.push(Inbound::Reply { ticket, result });
        }
        self.page.begin(opening, ticket, &request);
        self.page.jobs.push(Job::Answer(opening, ticket, request));
    }

    fn host(&self, request: HostRequest) {
        match request {
            HostRequest::DiscardDraft { opening, draft: DraftCopy::OfSave { path } } => self.page.discard(opening, &path),
            HostRequest::DiscardDraft { draft: DraftCopy::Kept { .. }, .. } => {}
            HostRequest::ChooseFolder => choose_folder(&self.page),
            HostRequest::OpenRecent(id) => open_recent(&self.page, &id),
            HostRequest::OpenFolder(_) => self.page.trouble(texts::NO_FOLDERS_HERE),
            HostRequest::OpenLink(url) => open_link(&self.page, &url),
            HostRequest::ImportFiles if self.page.read_only.get() => self.page.trouble(READING),
            HostRequest::ImportFiles => {
                let page = Rc::clone(&self.page);
                let opening = page.displayed.get();
                files::choose(move |files| {
                    let page = Rc::clone(&page);
                    spawn_local(async move { page.jobs.push(Job::Import(opening, files::read(files).await)) });
                });
            }
            HostRequest::ExportFiles => self.page.jobs.push(Job::Export(self.page.displayed.get())),
            HostRequest::StorePreference { key, value } => {
                if key == sakuban_ui::store::preferences::READ_ONLY {
                    self.page.read_only.set(value == "true");
                }
                store(&key, &value);
            }
        }
    }

    fn address(&self) -> Option<String> {
        let hash = window().location().hash().ok()?;
        let hash = js_sys::decode_uri_component(&hash).map(String::from).unwrap_or(hash);
        hash.strip_prefix("#/s/").map(str::to_owned)
    }

    fn show_address(&self, section: Option<&str>) {
        let hash = section.map_or_else(|| "#/".to_owned(), |reference| format!("#/s/{}", reference.replace('%', "%25")));
        if let Ok(history) = window().history() {
            history.replace_state_with_url(&JsValue::NULL, "", Some(&hash)).ok();
        }
    }

    fn preference(&self, key: &str) -> Option<String> {
        stored(key)
    }
}

pub fn start() {
    let inbox = Inbox::default();
    let browser = Rc::new(Browser::open(inbox.clone()));
    let backend = Rc::clone(&browser);
    sakuban_ui::app(backend, inbox)
        .on_quit(save_before_leaving)
        .on_frame_drawn(move |runtime| {
            browser.page.read_only.set(runtime.state.read_only);
            browser.hold_unsaved_text(has_unsaved_text(&runtime.state));
            show_as_drawn();
        })
        .run();
}

fn save_before_leaving(state: &mut AppState, tx: &mut Tx) {
    if has_unsaved_text(state) {
        settle_editing(state, tx, |_, _, _| {});
    }
}

pub(crate) fn show_as_drawn() {
    if let Some(root) = window().document().and_then(|document| document.document_element())
        && !root.has_attribute("data-drawn")
    {
        root.set_attribute("data-drawn", "").ok();
    }
}

fn opens_folders() -> bool {
    has(&window(), "showDirectoryPicker")
}

fn choose_folder(page: &Rc<Page>) {
    if !opens_folders() {
        return page.trouble(texts::NO_FOLDERS_HERE);
    }
    let options = object(&[("id", TURN.into()), ("mode", "readwrite".into())]);
    let asked = window().unchecked_ref::<Picker>().show_directory_picker(&options);
    let page = Rc::clone(page);
    spawn_local(async move {
        let chosen = match asked {
            Ok(asked) => JsFuture::from(asked).await,
            Err(error) => Err(error),
        };
        match chosen {
            Ok(handle) => {
                let handle: FileSystemDirectoryHandle = handle.unchecked_into();
                let allowed = ask(&handle, Permitted::query_permission).await || ask(&handle, Permitted::request_permission).await;
                if allowed {
                    let folder = known(&page, handle).await;
                    page.jobs.push(Job::Open(Some(folder)));
                } else {
                    page.trouble(texts::PERMISSION_REFUSED);
                }
            }
            Err(error) if was_cancelled(&error) => {}
            Err(error) => page.trouble(js::storage_error(&error).text()),
        }
    });
}

async fn known(page: &Page, handle: FileSystemDirectoryHandle) -> Folder {
    let folders = page.folders.borrow().clone();
    for folder in folders {
        let same = match handle.unchecked_ref::<Permitted>().is_same_entry(&folder.handle) {
            Ok(same) => settle(same).await.is_ok_and(|same| same.is_truthy()),
            Err(_) => false,
        };
        if same {
            return folder;
        }
    }
    let id = format!("folder-{:x}-{:x}", Date::now() as u64, (Math::random() * f64::from(u32::MAX)) as u32);
    Folder { id, handle, opened_at: 0.0 }
}

fn open_recent(page: &Rc<Page>, id: &str) {
    if id == THIS_BROWSER {
        return page.jobs.push(Job::Open(None));
    }
    let folder = page.folders.borrow().iter().find(|folder| folder.id == id).cloned();
    let Some(folder) = folder else { return page.trouble(texts::NO_LONGER_LISTED) };
    let asked = ask(&folder.handle, Permitted::request_permission);
    let page = Rc::clone(page);
    spawn_local(async move {
        if asked.await {
            page.jobs.push(Job::Open(Some(folder)));
        } else {
            page.trouble(texts::PERMISSION_REFUSED);
        }
    });
}

fn ask(handle: &FileSystemDirectoryHandle, question: fn(&Permitted, &JsValue) -> Result<Promise, JsValue>) -> impl Future<Output = bool> + use<> {
    let asked = question(handle.unchecked_ref(), &object(&[("mode", "readwrite".into())]));
    async move {
        match asked {
            Ok(answer) => settle(answer).await.is_ok_and(|answer| answer == "granted"),
            Err(_) => false,
        }
    }
}

fn open_link(page: &Page, url: &str) {
    match web_link(url) {
        Some(url) => {
            window().open_with_url_and_target_and_features(url, "_blank", "noopener,noreferrer").ok();
        }
        None => page.trouble(texts::NOT_A_LINK),
    }
}

fn is_visible() -> bool {
    window().document().is_some_and(|document| document.visibility_state() == VisibilityState::Visible)
}

fn watch_the_page(page: &Rc<Page>) {
    let window = window();
    let on = |target: &web_sys::EventTarget, name: &str, capture: bool, react: fn(&Rc<Page>, web_sys::Event)| {
        let page = Rc::clone(page);
        listen(target, name, capture, move |event| react(&page, event));
    };
    on(&window, "focus", false, |page, _| page.look_soon());
    on(&window, "pagehide", false, |page, _| page.leave());
    on(&window, "pageshow", false, |page, event| {
        if event.unchecked_ref::<PageTransitionEvent>().persisted() {
            page.stay();
            page.look_soon();
        }
    });
    on(&window, "beforeunload", false, |page, event| {
        if page.unsaved.get() {
            event.prevent_default();
        }
    });
    on(&window, "dragover", false, accept_files);
    on(&window, "drop", true, take_dropped_files);
    if let Some(document) = window.document() {
        on(&document, "visibilitychange", false, |page, _| {
            if is_visible() {
                page.look_soon();
            }
        });
    }
    let heard = Rc::clone(page);
    let listener = Closure::<dyn Fn(MessageEvent)>::new(move |event: MessageEvent| {
        if event.data().as_string().is_some_and(|document| heard.is_open(&document)) {
            heard.look_soon();
        }
    });
    page.hear_other_tabs(listener.into_js_value().unchecked_ref());
    let looking = Rc::clone(page);
    let tick = Closure::<dyn Fn()>::new(move || {
        if is_visible() && !looking.is_open(THIS_BROWSER) {
            looking.look_soon();
        }
    });
    window.set_interval_with_callback_and_timeout_and_arguments_0(tick.into_js_value().unchecked_ref(), LOOK_EVERY_MS).ok();
}

fn carries_files(event: &DragEvent) -> bool {
    event.data_transfer().is_some_and(|data| data.types().iter().any(|kind| kind == "Files"))
}

fn accept_files(_page: &Rc<Page>, event: web_sys::Event) {
    let event: DragEvent = event.unchecked_into();
    if carries_files(&event) {
        event.prevent_default();
        if let Some(data) = event.data_transfer() {
            data.set_drop_effect("copy");
        }
    }
}

fn take_dropped_files(page: &Rc<Page>, event: web_sys::Event) {
    let event: DragEvent = event.unchecked_into();
    let dropped = event.data_transfer().map(|data| files::dropped(&data)).unwrap_or_default();
    if dropped.is_empty() {
        if carries_files(&event) {
            event.prevent_default();
        }
        return;
    }
    event.prevent_default();
    event.stop_immediate_propagation();
    if page.read_only.get() {
        return page.trouble(READING);
    }
    if let Some(target) = event.target() {
        let options = DragEventInit::new();
        options.set_bubbles(true);
        if let Ok(over) = DragEvent::new_with_event_init_dict("dragleave", &options) {
            target.dispatch_event(&over).ok();
        }
    }
    let page = Rc::clone(page);
    let opening = page.displayed.get();
    spawn_local(async move { page.jobs.push(Job::Import(opening, files::read_dropped(dropped).await)) });
}

struct Worker {
    page: Rc<Page>,
    database: Option<Database>,
    desk: Option<Desk<Kept>>,
    before: Option<(Opening, Desk<Kept>)>,
    connected: bool,
}

async fn work(page: Rc<Page>) {
    let database = Database::open().await.ok();
    let mut worker = Worker { page: Rc::clone(&page), database, desk: None, before: None, connected: true };
    worker.begin().await;
    loop {
        let job = page.jobs.next().await;
        let _turn = Turn::take(TURN).await;
        worker.run(job).await;
    }
}

impl Worker {
    async fn begin(&mut self) {
        if let Some(database) = &self.database {
            *self.page.folders.borrow_mut() = database.folders().await.unwrap_or_default();
        }
        let last = Page::last_document();
        let folder = self.page.folders.borrow().iter().find(|folder| Some(&folder.id) == last.as_ref()).cloned();
        match folder {
            None => self.page.jobs.push(Job::Open(None)),
            Some(folder) if ask(&folder.handle, Permitted::query_permission).await => self.page.jobs.push(Job::Open(Some(folder))),
            Some(folder) => {
                let recent = self.recent();
                self.page.announce(|reply| {
                    reply.recent = Some(recent);
                    reply.notice = Some(texts::ask_again(&folder.handle.name()));
                });
            }
        }
    }

    async fn run(&mut self, job: Job) {
        match job {
            Job::Answer(opening, ticket, request) => self.answer(opening, ticket, request).await,
            Job::Look => self.look().await,
            Job::Open(folder) => self.open(folder).await,
            Job::Import(opening, read) => self.import(opening, read).await,
            Job::Export(opening) => self.export(opening).await,
        }
    }

    async fn answer(&mut self, opening: Opening, ticket: Ticket, request: Request) {
        let newest = opening == self.page.opening.get();
        self.before.take_if(|_| newest);
        let before = self.before.as_mut().filter(|(before, _)| *before == opening).map(|(_, desk)| desk);
        let desk = if newest { self.desk.as_mut() } else { before };
        let (result, event) = match desk {
            Some(desk) => {
                let answer = desk.answer(request).await;
                if let Some(error) = desk.refresh_error.take() {
                    self.page.trouble(format!("Saved, but could not refresh the chapter. {}", error.text()));
                }
                (answer.result, answer.event)
            }
            None if newest => (Err(ApiError::Failed(texts::NOTHING_IS_OPEN.into())), None),
            None => (Err(ApiError::Refused(texts::ANOTHER_IS_OPEN.into())), None),
        };
        self.page.finish(ticket, &result);
        self.publish(opening, event);
        self.page.inbox.push(Inbound::Reply { ticket, result });
    }

    fn publish(&self, opening: Opening, event: Option<ServerEvent>) {
        if let Some(event) = event {
            self.page.inbox.push(Inbound::Event { opening, event });
            self.page.tell_other_tabs(opening);
        }
    }

    async fn look(&mut self) {
        let Some(desk) = &mut self.desk else { return };
        match desk.look().await {
            Ok(event) => {
                if let Some(event) = event {
                    self.page.inbox.push(Inbound::Event { opening: self.page.opening.get(), event });
                }
                self.connect(true);
            }
            Err(error) => {
                if self.connected {
                    self.page.trouble(error.text());
                }
                self.connect(false);
            }
        }
    }

    fn connect(&mut self, connected: bool) {
        if self.connected != connected {
            self.connected = connected;
            self.page.inbox.push(Inbound::Connected(connected));
        }
    }

    async fn open(&mut self, folder: Option<Folder>) {
        let opened = match &folder {
            Some(folder) => desk_over(folder).await,
            None => Kept::in_this_browser(self.database.as_ref()).await.map(|storage| Desk::new(storage, in_this_browser())),
        };
        let mut desk = match opened {
            Ok(desk) => desk,
            Err(problem) => return self.refuse(problem),
        };
        if let Err(error) = desk.look().await {
            return self.refuse(error.text());
        }
        if folder.is_none()
            && let Err(problem) = desk.storage().remember_choice()
        {
            return self.refuse(problem);
        }
        let document = folder.as_ref().map_or(THIS_BROWSER, |folder| &folder.id);
        match self.desk.take() {
            Some(open) if self.page.is_open(document) => desk.carry_on(open),
            Some(shown) if self.page.shows_the_newest() => self.before = Some((self.page.opening.get(), shown)),
            _ => {}
        }
        let notes = self.page.notes();
        let leftovers = notes.iter().flat_map(|(_, value)| crate::leaving::from_store(value)).filter(|note| note.document == document).collect();
        let (done, event) = desk.put_back(leftovers).await;
        if desk.storage().lasts() {
            self.page.acknowledge(notes, document, &done.waiting);
        }
        self.page.opened(document);
        let warning = match (&folder, desk.storage().lasts()) {
            (Some(_), _) => None,
            (None, true) => Some(texts::ONLY_HERE),
            (None, false) => Some(texts::NOTHING_IS_KEPT),
        };
        if let Some(folder) = folder {
            self.remember(folder).await;
        }
        self.desk = Some(desk);
        self.connected = true;
        let (notice, problem) = texts::put_back(&done);
        let recent = self.recent();
        let opening = self.page.opening.get();
        let open = self.page.folders.borrow().iter().position(|folder| self.page.is_open(&folder.id)).unwrap_or(recent.len() - 1);
        let open = recent[open].path.clone();
        self.page.announce(|reply| {
            reply.open = Some(open);
            reply.opening = opening;
            reply.recent = Some(recent);
            reply.notice = texts::together(notice, warning.map(str::to_owned));
        });
        self.page.inbox.push(Inbound::Connected(true));
        self.publish(opening, event);
        if let Some(problem) = problem {
            self.page.trouble(problem);
        }
    }

    fn refuse(&self, problem: String) {
        let recent = self.recent();
        self.page.announce(|reply| {
            reply.recent = Some(recent);
            reply.problem = Some(problem);
        });
    }

    async fn remember(&self, mut folder: Folder) {
        folder.opened_at = Date::now();
        let forgotten = {
            let mut folders = self.page.folders.borrow_mut();
            folders.retain(|known| known.id != folder.id);
            folders.insert(0, folder.clone());
            let kept = folders.len().min(RECENT_FOLDERS);
            let mut forgotten = folders.split_off(kept);
            let drafts: Vec<_> = self.page.notes().iter().flat_map(|(_, data)| crate::leaving::from_store(data)).collect();
            forgotten.retain(|folder| {
                if drafts.iter().any(|draft| draft.document == folder.id) {
                    folders.push(folder.clone());
                    false
                } else {
                    true
                }
            });
            forgotten
        };
        if let Some(database) = &self.database {
            database.keep_folder(&folder).await.ok();
            for folder in forgotten {
                database.forget_folder(&folder.id).await.ok();
            }
        }
    }

    fn recent(&self) -> Vec<sakuban_ui::RecentFolder> {
        let mut names: Vec<_> = self.page.folders.borrow().iter().take(RECENT_FOLDERS).map(|folder| (folder.id.clone(), folder.handle.name())).collect();
        names.push((THIS_BROWSER.into(), texts::IN_THIS_BROWSER.into()));
        named_apart(names)
    }

    async fn import(&mut self, opening: Opening, read: Read) {
        if opening != self.page.opening.get() {
            return self.page.trouble(texts::ANOTHER_IS_OPEN);
        }
        if self.page.read_only.get() {
            return self.page.trouble(READING);
        }
        if self.desk.is_none() && !read.imports.is_empty() {
            self.open(None).await;
        }
        let Some(desk) = &mut self.desk else { return self.page.trouble(texts::NOTHING_IS_OPEN) };
        let (mut outcome, event) = desk.take_in_when(read.imports, || !self.page.read_only.get()).await;
        outcome.refused.extend(read.refused);
        self.publish(self.page.opening.get(), event);
        let (notice, problem) = texts::imported(&outcome);
        self.page.announce(|reply| {
            reply.notice = notice;
            reply.problem = problem;
        });
    }

    async fn export(&mut self, opening: Opening) {
        if opening != self.page.opening.get() {
            return self.page.trouble(texts::ANOTHER_IS_OPEN);
        }
        let Some(desk) = &mut self.desk else { return self.page.trouble(texts::NOTHING_IS_OPEN) };
        let files = match desk.files().await {
            Ok(files) => files,
            Err(error) => return self.page.trouble(error.text()),
        };
        let bundle = zip::bundle(&desk.place().name, &files);
        let sent = match &bundle {
            None => return self.page.trouble(texts::NOTHING_TO_EXPORT),
            Some(bundle) => files::download(&bundle.name, bundle.kind, &bundle.bytes),
        };
        if let Err(error) = sent {
            self.page.trouble(js::storage_error(&error).text());
        }
    }
}

fn in_this_browser() -> Place {
    Place { name: texts::IN_THIS_BROWSER.into(), spec_dir: DEFAULT_SPEC_DIR.into(), inside: Vec::new() }
}

async fn desk_over(folder: &Folder) -> Result<Desk<Kept>, String> {
    let facts = facts_of(&folder.handle).await.map_err(|error: StorageError| error.text())?;
    let place = place_of(&facts)?;
    let storage = DirectoryStorage::new(folder.handle.clone(), place.inside.clone());
    Ok(Desk::new(Kept::Directory(storage), place))
}
