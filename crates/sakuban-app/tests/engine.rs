use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::Duration;

use sakuban_app::desk::Desk;
use sakuban_app::project::{Engines, Projects};
use sakuban_core::{ApiError, Reply, Request, RunsBlocker, WorkspaceSnapshot};
use sakuban_ui::{Inbound, Inbox, Opening, Ticket};

use super::support::{Folder, Titles, looking_every, wait_until};

struct Sakuban {
    desk: Desk,
    inbox: Inbox,
    asked: u64,
}

impl Sakuban {
    fn new(home: &Path) -> Self {
        let inbox = Inbox::default();
        let desk = Desk::new(Engines { home: home.to_owned() }, Arc::new(Titles::default()), inbox.clone(), home, looking_every(Duration::from_millis(50)));
        Self { desk, inbox, asked: 0 }
    }

    fn hear<T>(&self, what: &str, look: impl Fn(Inbound) -> Option<T>) -> T {
        wait_until(what, || self.inbox.drain().into_iter().find_map(&look))
    }

    fn open(&self, folder: &Path) -> (Opening, PathBuf) {
        self.desk.open(folder.to_owned());
        let reply = self.hear("the folder to open", |message| if let Inbound::Host(reply) = message { Some(reply) } else { None });
        (reply.opening, reply.open.unwrap_or_else(|| panic!("{:?}", reply.problem)).into())
    }

    fn ask(&mut self, opening: Opening, request: Request) -> Result<Reply, ApiError> {
        self.asked += 1;
        let ticket = Ticket(self.asked);
        self.desk.send(opening, ticket, request);
        self.hear("an answer", |message| match message {
            Inbound::Reply { ticket: answered, result } if answered == ticket => Some(result),
            _ => None,
        })
    }

    fn workspace(&mut self, opening: Opening) -> WorkspaceSnapshot {
        match self.ask(opening, Request::Workspace) {
            Ok(Reply::Workspace(snapshot)) => *snapshot,
            other => panic!("not a workspace: {other:?}"),
        }
    }
}

fn project(temp: &Folder) -> PathBuf {
    temp.write("project/spec/01-intro.md", "# Intro\n\n## Goals\n\nBe useful.\n");
    temp.path.join("project")
}

#[test]
fn a_lock_that_never_answers_does_not_hold_up_the_one_who_stands_by() {
    let temp = Folder::new();
    let root = project(&temp);
    let project = Engines { home: temp.path.join("home") }.open(&root, Arc::new(|_| {})).unwrap_or_else(|why| panic!("{why}")).project;
    assert!(!project.is_free_to_manage());
    let lock = root.join(".sakuban/server.lock");
    fs::remove_file(&lock).unwrap();
    assert!(project.is_free_to_manage());
    let name = std::ffi::CString::new(lock.to_str().unwrap()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
    let (told, heard) = mpsc::channel();
    let asked = project.clone();
    thread::spawn(move || told.send(asked.is_free_to_manage()));
    assert_eq!(heard.recv_timeout(Duration::from_secs(5)), Ok(true));
}

#[test]
fn a_real_folder_opens_through_its_specification_and_is_written() {
    let temp = Folder::new();
    let (root, mut sakuban) = (project(&temp), Sakuban::new(&temp.path.join("home")));
    let (opening, open) = sakuban.open(&root.join("spec"));
    assert_eq!(open, root);
    let snapshot = sakuban.workspace(opening);
    assert_eq!((snapshot.name.as_str(), snapshot.files.len()), ("project", 1));
    let write = Request::WriteFile { path: "01-intro.md".into(), content: "# Intro\n".into(), base_hash: Some(snapshot.files[0].hash.clone()) };
    assert!(matches!(sakuban.ask(opening, write.clone()), Ok(Reply::File(_))));
    assert_eq!(fs::read_to_string(root.join("spec/01-intro.md")).unwrap(), "# Intro\n");
    assert!(matches!(sakuban.ask(opening, write), Err(ApiError::Conflict { .. })));
    fs::write(root.join("spec/02-more.md"), "# More\n").unwrap();
    let seen = sakuban.hear("the change on disk", |message| if let Inbound::Event { opening, .. } = message { Some(opening) } else { None });
    assert_eq!(seen, opening);
    assert!(root.join(".sakuban/server.lock").exists());
    sakuban.desk.close();
    assert!(!root.join(".sakuban/server.lock").exists());
}

#[test]
fn a_second_sakuban_takes_the_runs_over_when_the_first_one_leaves() {
    let temp = Folder::new();
    let (root, home) = (project(&temp), temp.path.join("home"));
    let (mut first, mut second) = (Sakuban::new(&home), Sakuban::new(&home));
    let (opening, _) = first.open(&root);
    assert!(first.workspace(opening).runs.blocker != Some(RunsBlocker::OtherServer));
    let (opening, _) = second.open(&root);
    assert_eq!(second.workspace(opening).runs.blocker, Some(RunsBlocker::OtherServer));
    first.desk.close();
    second.hear("the news that runs are free", |message| match message {
        Inbound::Event { event: sakuban_core::ServerEvent::Git { runs: Some(runs), .. }, .. } => (runs.blocker != Some(RunsBlocker::OtherServer)).then_some(()),
        _ => None,
    });
    assert!(second.workspace(opening).runs.blocker != Some(RunsBlocker::OtherServer));
}
