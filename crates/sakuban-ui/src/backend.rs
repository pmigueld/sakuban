use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use rune::Waker;
use sakuban_core::{ApiResult, Request, ServerEvent};

use crate::store::KeptDraft;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Ticket(pub u64);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Opening(pub u64);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Capabilities {
    pub agents: bool,
    pub git: bool,
    pub queue: bool,
    pub open_folder: bool,
    pub browser_files: bool,
}

impl Capabilities {
    pub const DESKTOP: Self = Self { agents: true, git: true, queue: true, open_folder: true, browser_files: false };
    pub const BROWSER: Self = Self { agents: false, git: false, queue: false, open_folder: false, browser_files: true };

    pub const fn answers(self, request: &Request) -> bool {
        match request {
            Request::Workspace | Request::WriteFile { .. } | Request::RenameFile { .. } | Request::DeleteFile { .. } => true,
            Request::Incoming | Request::DecideIncoming { .. } => self.queue,
            Request::History { .. } | Request::SectionHistory { .. } | Request::Checkpoint { .. } => self.git,
            Request::Agents
            | Request::Runs
            | Request::StartRuns { .. }
            | Request::RunContext { .. }
            | Request::RunEvents { .. }
            | Request::RunDiff { .. }
            | Request::CancelRun { .. }
            | Request::ContinueRun { .. }
            | Request::ResumeRun { .. }
            | Request::BringOutRun { .. }
            | Request::SetVerdict { .. }
            | Request::ApplyRun { .. }
            | Request::RunProposals { .. }
            | Request::DecideProposal { .. }
            | Request::RemoveWorktree { .. }
            | Request::DeleteRun { .. } => self.agents,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HostRequest {
    ChooseFolder,
    OpenFolder(PathBuf),
    OpenRecent(String),
    OpenLink(String),
    ImportFiles,
    ExportFiles,
    DiscardDraft { opening: Opening, draft: DraftCopy },
    StorePreference { key: String, value: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DraftCopy {
    OfSave { path: String },
    Kept { id: String },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RecentFolder {
    pub id: String,
    pub name: String,
    pub path: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct HostReply {
    pub open: Option<String>,
    pub opening: Opening,
    pub recent: Option<Vec<RecentFolder>>,
    pub problem: Option<String>,
    pub notice: Option<String>,
    pub drafts: Vec<KeptDraft>,
}

impl HostReply {
    pub fn recent(&self) -> &[RecentFolder] {
        self.recent.as_deref().unwrap_or_default()
    }
}

pub const PICTURE_BYTES: usize = 16 * 1024 * 1024;

#[derive(Debug)]
pub enum Inbound {
    Reply { ticket: Ticket, result: ApiResult },
    Event { opening: Opening, event: ServerEvent },
    Connected(bool),
    Host(HostReply),
    Chosen(PathBuf),
    Picture { url: String, result: Result<Vec<u8>, String> },
}

pub trait Backend {
    fn capabilities(&self) -> Capabilities;
    fn send(&self, opening: Opening, ticket: Ticket, request: Request);
    fn host(&self, request: HostRequest);
    fn preference(&self, key: &str) -> Option<String>;

    fn address(&self) -> Option<String> {
        None
    }

    fn show_address(&self, _section: Option<&str>) {}

    fn fetch_picture(&self, _url: &str) -> bool {
        false
    }

    fn turn(&self) {}
}

#[derive(Clone, Default)]
pub struct Inbox {
    queue: Arc<Mutex<VecDeque<Inbound>>>,
    waker: Arc<Mutex<Option<Waker>>>,
}

impl Inbox {
    pub fn push(&self, message: Inbound) {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner).push_back(message);
        let waker = self.waker.lock().unwrap_or_else(PoisonError::into_inner).clone();
        if let Some(waker) = waker {
            waker();
        }
    }

    pub fn set_waker(&self, waker: Waker) {
        *self.waker.lock().unwrap_or_else(PoisonError::into_inner) = Some(waker);
    }

    pub fn is_empty(&self) -> bool {
        self.queue.lock().unwrap_or_else(PoisonError::into_inner).is_empty()
    }

    pub fn drain(&self) -> VecDeque<Inbound> {
        std::mem::take(&mut *self.queue.lock().unwrap_or_else(PoisonError::into_inner))
    }
}
