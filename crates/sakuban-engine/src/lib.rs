pub mod agents;
pub mod cli;
pub mod context;
pub mod git;
pub mod history;
pub mod incoming;
pub mod isolation;
pub mod parsers;
pub mod places;
pub mod process;
pub mod runs;
pub mod serial;
pub mod watch;
pub mod workspace;

use std::path::PathBuf;
use std::sync::Arc;

use sakuban_core::{ApiError, ApiResult, Request, ServerEvent};

pub use context::Context;

pub type Fallible<T> = Result<T, ApiError>;

pub type EventSink = Arc<dyn Fn(ServerEvent) + Send + Sync>;

#[derive(Clone, Debug)]
pub struct EngineOptions {
    pub root: PathBuf,
    pub home: Option<PathBuf>,
    pub wrapper: Vec<String>,
}

pub struct Engine {
    _options: EngineOptions,
    _events: EventSink,
}

impl Engine {
    pub fn open(options: EngineOptions, events: EventSink) -> Fallible<Self> {
        Ok(Self { _options: options, _events: events })
    }

    pub fn handle(&self, _request: Request) -> ApiResult {
        Err(ApiError::Unsupported("Not built yet.".into()))
    }

    pub fn close(&self) {}
}

pub fn failed(error: impl std::fmt::Display) -> ApiError {
    ApiError::Failed(error.to_string())
}
