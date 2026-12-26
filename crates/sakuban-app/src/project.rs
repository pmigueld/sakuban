use std::path::{Path, PathBuf};
use std::sync::Arc;

use sakuban_core::{ApiResult, Request};
use sakuban_engine::runs::lock::LockFile;
use sakuban_engine::runs::processes;
use sakuban_engine::{Engine, EngineOptions, EventSink};

use crate::args::WRAPPER;
use crate::recent::name_of;

pub trait Project: Send + Sync {
    fn handle(&self, request: Request) -> ApiResult;
    fn close(&self);
    fn is_free_to_manage(&self) -> bool;
}

pub struct Opened {
    pub project: Arc<dyn Project>,
    pub root: PathBuf,
    pub name: String,
}

pub trait Projects: Send + Sync {
    fn root_of(&self, folder: &Path) -> PathBuf;
    fn open(&self, root: &Path, events: EventSink) -> Result<Opened, String>;
}

pub struct Engines {
    pub home: PathBuf,
}

struct Managed {
    engine: Engine,
    lock: PathBuf,
}

impl Project for Managed {
    fn handle(&self, request: Request) -> ApiResult {
        self.engine.handle(request)
    }

    fn close(&self) {
        self.engine.close();
    }

    fn is_free_to_manage(&self) -> bool {
        let held = std::fs::read(&self.lock).ok().and_then(|text| serde_json::from_slice::<LockFile>(&text).ok());
        held.is_none_or(|held| !processes::alive(held.pid, held.start_time.as_deref()))
    }
}

fn wrapper() -> Vec<String> {
    let program = std::env::current_exe().map_or_else(|_| "sakuban".into(), |program| program.to_string_lossy().into_owned());
    vec![program, WRAPPER.into()]
}

impl Projects for Engines {
    fn root_of(&self, folder: &Path) -> PathBuf {
        sakuban_engine::context::workspace_for(folder)
    }

    fn open(&self, root: &Path, events: EventSink) -> Result<Opened, String> {
        let options = EngineOptions { root: root.to_owned(), home: Some(self.home.clone()), wrapper: wrapper() };
        let engine = Engine::open(options, events).map_err(|error| error.to_string())?;
        let lock = root.join(".sakuban").join("server.lock");
        Ok(Opened { project: Arc::new(Managed { engine, lock }), root: root.to_owned(), name: name_of(root) })
    }
}
