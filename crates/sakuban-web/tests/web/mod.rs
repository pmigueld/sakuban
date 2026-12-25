use std::future::Future;
use std::pin::pin;
use std::task::{Context, Poll, Waker};

use sakuban_core::{ApiError, ApiResult, Reply, Request, ServerEvent, SpecFile, WorkspaceSnapshot};
use sakuban_web::desk::{Answer, Desk};
use sakuban_web::place::Place;
use sakuban_web::storage::MemoryStorage;

mod changes;
mod imports;
mod leaving;
mod links;
mod names;
mod places;
mod queue;
mod requests;
mod zips;

pub const INTRO: &str = "---\ntitle: Introduction\n---\n\n# Intro <!-- section:id=\"intro\" -->\n\nThe product in one line.\n\n## Goals <!-- section:id=\"goals\" -->\n\nBuild a feature. See [[02-other#detail]].\n\n## Non-goals\n\nNothing else.\n";
pub const OTHER: &str = "# Other <!-- section:id=\"other\" -->\n\nOther chapter.\n\n## Detail <!-- section:id=\"detail\" -->\n\nDetails.\n";

pub fn wait<F: Future>(future: F) -> F::Output {
    let mut future = pin!(future);
    let mut cx = Context::from_waker(Waker::noop());
    for _ in 0..1000 {
        if let Poll::Ready(output) = future.as_mut().poll(&mut cx) {
            return output;
        }
    }
    panic!("the future never finished");
}

pub struct Bench {
    pub storage: MemoryStorage,
    pub desk: Desk<MemoryStorage>,
}

impl Bench {
    pub fn new(files: &[(&str, &str)]) -> Self {
        let storage = MemoryStorage::new(files);
        let place = Place { name: "project".into(), spec_dir: "spec".into(), inside: vec!["spec".into()] };
        Self { desk: Desk::new(storage.clone(), place), storage }
    }

    pub fn usual() -> Self {
        Self::new(&[("01-intro.md", INTRO), ("02-other.md", OTHER)])
    }

    pub fn ask(&mut self, request: Request) -> Answer {
        wait(self.desk.answer(request))
    }

    pub fn result(&mut self, request: Request) -> ApiResult {
        self.ask(request).result
    }

    pub fn open(&mut self) -> WorkspaceSnapshot {
        match self.result(Request::Workspace) {
            Ok(Reply::Workspace(snapshot)) => *snapshot,
            other => panic!("expected a workspace, got {other:?}"),
        }
    }

    pub fn write(&mut self, path: &str, content: &str, base_hash: Option<&str>) -> Result<SpecFile, ApiError> {
        match self.result(write(path, content, base_hash))? {
            Reply::File(file) => Ok(file),
            other => panic!("expected a chapter, got {other:?}"),
        }
    }

    pub fn rename(&mut self, from: &str, to: &str) -> Result<(SpecFile, Vec<SpecFile>, Vec<String>), ApiError> {
        match self.result(Request::RenameFile { from: from.into(), to: to.into() })? {
            Reply::Renamed { file, rewritten, skipped } => Ok((file, rewritten, skipped)),
            other => panic!("expected a renamed chapter, got {other:?}"),
        }
    }

    pub fn delete(&mut self, path: &str, base_hash: &str) -> ApiResult {
        self.result(Request::DeleteFile { path: path.into(), base_hash: base_hash.into() })
    }
}

pub fn write(path: &str, content: &str, base_hash: Option<&str>) -> Request {
    Request::WriteFile { path: path.into(), content: content.into(), base_hash: base_hash.map(str::to_owned) }
}

pub fn changed(event: &Option<ServerEvent>) -> (Vec<String>, Vec<String>) {
    match event {
        Some(ServerEvent::Files { changed, removed, .. }) => (changed.iter().map(|file| file.path.clone()).collect(), removed.clone()),
        Some(other) => panic!("expected changed chapters, got {other:?}"),
        None => (Vec::new(), Vec::new()),
    }
}
