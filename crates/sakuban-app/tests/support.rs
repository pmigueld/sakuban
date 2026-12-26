use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use sakuban_app::desk::{Desk, Waits, Window};
use sakuban_app::project::{Opened, Project, Projects};
use sakuban_core::{ApiResult, Reply, Request};
use sakuban_engine::EventSink;
use sakuban_ui::{HostReply, Inbound, Inbox, Opening, RecentFolder, Ticket};

pub const PATIENCE: Duration = Duration::from_secs(20);

pub fn looking_every(look_again: Duration) -> Waits {
    Waits { look_again, closing: PATIENCE }
}

pub struct Folder {
    pub path: PathBuf,
}

impl Folder {
    pub fn new() -> Self {
        static MADE: AtomicU64 = AtomicU64::new(0);
        let name = format!("sakuban-app-{}-{}", std::process::id(), MADE.fetch_add(1, Ordering::Relaxed));
        let path = fs::canonicalize(std::env::temp_dir()).unwrap().join(name);
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    pub fn folder(&self, name: &str) -> PathBuf {
        let path = self.path.join(name);
        fs::create_dir_all(&path).unwrap();
        path
    }

    pub fn write(&self, name: &str, text: &str) -> PathBuf {
        let path = self.path.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, text).unwrap();
        path
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

pub fn wait_until<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
    let until = Instant::now() + PATIENCE;
    loop {
        if let Some(found) = look() {
            return found;
        }
        assert!(Instant::now() < until, "waited too long for {what}");
        thread::sleep(Duration::from_millis(2));
    }
}

#[derive(Default)]
pub struct Gate {
    open: Mutex<bool>,
    changed: Condvar,
    reached: AtomicBool,
}

impl Gate {
    pub fn is_reached(&self) -> bool {
        self.reached.load(Ordering::Relaxed)
    }

    pub fn pass(&self) {
        self.reached.store(true, Ordering::Relaxed);
        let open = self.open.lock().unwrap();
        let (open, waited) = self.changed.wait_timeout_while(open, PATIENCE, |open| !*open).unwrap();
        assert!(*open && !waited.timed_out(), "the gate stayed shut");
    }

    pub fn open(&self) {
        *self.open.lock().unwrap() = true;
        self.changed.notify_all();
    }
}

type Opens = Arc<dyn Fn(&Path) -> Result<(), String> + Send + Sync>;
type Answers = Arc<dyn Fn(&Path, &Request) -> ApiResult + Send + Sync>;
pub type Log = Arc<Mutex<Vec<String>>>;

#[derive(Clone)]
pub struct Made {
    pub answers: Answers,
    pub opening: Opens,
    pub closing: Arc<dyn Fn(&Path) + Send + Sync>,
    pub free: Arc<AtomicBool>,
    pub log: Log,
    pub sinks: Arc<Mutex<Vec<EventSink>>>,
}

impl Default for Made {
    fn default() -> Self {
        Self {
            answers: Arc::new(|_, _| Ok(Reply::Done)),
            opening: Arc::new(|_| Ok(())),
            closing: Arc::new(|_| {}),
            free: Arc::default(),
            log: Arc::default(),
            sinks: Arc::default(),
        }
    }
}

impl Made {
    pub fn answering(answers: impl Fn(&Path, &Request) -> ApiResult + Send + Sync + 'static) -> Self {
        Self { answers: Arc::new(answers), ..Self::default() }
    }

    pub fn logged(&self) -> Vec<String> {
        self.log.lock().unwrap().clone()
    }
}

struct Fake {
    root: PathBuf,
    made: Made,
}

fn short(path: &Path) -> String {
    path.file_name().unwrap().to_string_lossy().into_owned()
}

impl Fake {
    fn note(&self, what: &str) {
        self.made.log.lock().unwrap().push(format!("{} {what}", short(&self.root)));
    }
}

impl Project for Fake {
    fn handle(&self, request: Request) -> ApiResult {
        let result = (self.made.answers)(&self.root, &request);
        self.note(match &request {
            Request::WriteFile { content, .. } => content,
            Request::Workspace => "workspace",
            _ => "other",
        });
        result
    }

    fn close(&self) {
        (self.made.closing)(&self.root);
        self.note("closed");
    }

    fn is_free_to_manage(&self) -> bool {
        self.made.free.load(Ordering::Relaxed)
    }
}

impl Projects for Made {
    fn root_of(&self, folder: &Path) -> PathBuf {
        if folder.ends_with("spec") { folder.parent().unwrap().to_owned() } else { folder.to_owned() }
    }

    fn open(&self, root: &Path, events: EventSink) -> Result<Opened, String> {
        (self.opening)(root)?;
        self.sinks.lock().unwrap().push(events);
        let project = Arc::new(Fake { root: root.to_owned(), made: self.clone() });
        project.note("opened");
        Ok(Opened { project, root: root.to_owned(), name: short(root) })
    }
}

#[derive(Default)]
pub struct Titles(pub Mutex<Vec<(Option<String>, usize)>>);

impl Window for Titles {
    fn show(&self, name: Option<&str>, recent: &[RecentFolder]) {
        self.0.lock().unwrap().push((name.map(Into::into), recent.len()));
    }
}

pub struct Bench {
    pub desk: Desk,
    pub inbox: Inbox,
    pub made: Made,
    pub titles: Arc<Titles>,
    pub heard: Vec<Inbound>,
    pub temp: Folder,
}

impl Bench {
    pub fn new(made: Made) -> Self {
        Self::waiting(made, looking_every(Duration::from_millis(10)))
    }

    pub fn waiting(made: Made, waits: Waits) -> Self {
        let (inbox, titles, temp) = (Inbox::default(), Arc::new(Titles::default()), Folder::new());
        let desk = Desk::new(made.clone(), titles.clone(), inbox.clone(), &temp.folder("home"), waits);
        Self { desk, inbox, made, titles, heard: Vec::new(), temp }
    }

    pub fn hear<T>(&mut self, what: &str, look: impl Fn(&Inbound) -> Option<T>) -> T {
        let (inbox, heard) = (&self.inbox, &mut self.heard);
        wait_until(what, || {
            heard.extend(inbox.drain());
            let at = heard.iter().position(|message| look(message).is_some())?;
            look(&heard.remove(at))
        })
    }

    pub fn host(&mut self) -> HostReply {
        self.hear("the host to answer", |message| if let Inbound::Host(reply) = message { Some(reply.clone()) } else { None })
    }

    pub fn answer(&mut self, ticket: Ticket) -> ApiResult {
        self.hear("an answer", |message| match message {
            Inbound::Reply { ticket: answered, result } if *answered == ticket => Some(result.clone()),
            _ => None,
        })
    }

    pub fn open(&mut self, folder: &Path) -> Opening {
        self.desk.open(folder.to_owned());
        let reply = self.host();
        assert_eq!(reply.open.as_deref(), folder.to_str(), "{:?}", reply.problem);
        reply.opening
    }
}

pub fn write(content: &str) -> Request {
    Request::WriteFile { path: "a.md".into(), content: content.into(), base_hash: None }
}
