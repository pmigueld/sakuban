use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::Arc;

use rune::{Cx, El, Tx, Waker};
use sakuban_core::{
    AgentInfo, ApiError, ApiResult, GitState, IncomingEntry, ProposalDecision, Reply, Request, Run, RunEvent, RunScope, RunsAvailability, SpecFile,
    SpecWorkspace,
};

use crate::backend::{Backend, Capabilities, HostReply, HostRequest, Inbound, Inbox, Ticket};
use crate::store::edit_session::EditSession;
use crate::store::history::EditHistory;
use crate::{columns, compare, contents, document, incoming, margin, shell, theme};

type Continuation = Box<dyn FnOnce(&mut AppState, &mut Tx, ApiResult)>;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Phase {
    #[default]
    Welcome,
    Loading,
    Ready,
    Failed(String),
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum View {
    #[default]
    Document,
    Compare,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Layout {
    Page,
    #[default]
    Columns,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum MarginTab {
    #[default]
    Runs,
    Context,
    History,
    Links,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NoticeKind {
    Error,
    Info,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Notice {
    pub id: u64,
    pub kind: NoticeKind,
    pub text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum RunRecord {
    #[default]
    Pending,
    Read,
    Unread(String),
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum AgentDiscovery {
    #[default]
    Loading,
    Empty,
    Failed(String),
    Ready(Vec<AgentInfo>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct WorkspaceInfo {
    pub name: String,
    pub root: String,
    pub spec_dir: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Overlay {
    Switcher,
    Shortcuts,
}

pub struct AppState {
    pub backend: Rc<dyn Backend>,
    pub inbox: Inbox,
    pub waker: Option<Waker>,
    pub capabilities: Capabilities,

    pub phase: Phase,
    pub connected: bool,
    pub info: Option<WorkspaceInfo>,
    pub files: Vec<SpecFile>,
    pub spec: Arc<SpecWorkspace>,
    pub backlinks: BTreeMap<String, Vec<String>>,
    pub git: Option<GitState>,
    pub runs: Vec<Arc<Run>>,
    pub run_record: RunRecord,
    pub live_events: BTreeMap<String, Vec<RunEvent>>,
    pub runs_available: RunsAvailability,
    pub agents: AgentDiscovery,
    pub incoming: Option<Vec<IncomingEntry>>,
    pub incoming_decisions: BTreeMap<String, BTreeMap<String, ProposalDecision>>,
    pub history: EditHistory,
    pub host: HostReply,

    pub view: View,
    pub layout: Layout,
    pub selected: Option<String>,
    pub viewed: Option<String>,
    pub editing: Option<EditSession>,
    pub contents_open: bool,
    pub margin_open: bool,
    pub margin_tab: MarginTab,
    pub scope: RunScope,
    pub context_highlight: bool,
    pub open_run: Option<String>,
    pub compare_ids: Vec<String>,
    pub overlay: Option<Overlay>,
    pub notices: Vec<Notice>,

    pub theme: theme::State,
    pub shell_ui: shell::State,
    pub contents_ui: contents::State,
    pub columns_ui: columns::State,
    pub document_ui: document::State,
    pub margin_ui: margin::State,
    pub compare_ui: compare::State,
    pub incoming_ui: incoming::State,

    waiting: BTreeMap<Ticket, Continuation>,
    next_ticket: u64,
}

struct NoBackend;

impl Backend for NoBackend {
    fn capabilities(&self) -> Capabilities {
        Capabilities::DESKTOP
    }

    fn send(&self, _ticket: Ticket, _request: Request) {}

    fn host(&self, _request: HostRequest) {}

    fn preference(&self, _key: &str) -> Option<String> {
        None
    }
}

impl AppState {
    pub fn new(backend: Rc<dyn Backend>, inbox: Inbox) -> Self {
        let capabilities = backend.capabilities();
        Self {
            backend,
            inbox,
            waker: None,
            capabilities,
            phase: Phase::default(),
            connected: false,
            info: None,
            files: Vec::new(),
            spec: Arc::default(),
            backlinks: BTreeMap::new(),
            git: None,
            runs: Vec::new(),
            run_record: RunRecord::default(),
            live_events: BTreeMap::new(),
            runs_available: RunsAvailability { available: false, reason: None, blocker: None },
            agents: AgentDiscovery::default(),
            incoming: None,
            incoming_decisions: BTreeMap::new(),
            history: EditHistory::default(),
            host: HostReply::default(),
            view: View::default(),
            layout: Layout::default(),
            selected: None,
            viewed: None,
            editing: None,
            contents_open: true,
            margin_open: true,
            margin_tab: MarginTab::default(),
            scope: RunScope::Slice,
            context_highlight: false,
            open_run: None,
            compare_ids: Vec::new(),
            overlay: None,
            notices: Vec::new(),
            theme: theme::State::default(),
            shell_ui: shell::State::default(),
            contents_ui: contents::State::default(),
            columns_ui: columns::State::default(),
            document_ui: document::State::default(),
            margin_ui: margin::State::default(),
            compare_ui: compare::State::default(),
            incoming_ui: incoming::State::default(),
            waiting: BTreeMap::new(),
            next_ticket: 0,
        }
    }

    pub fn for_scene() -> Self {
        Self::new(Rc::new(NoBackend), Inbox::default())
    }

    pub fn call(&mut self, request: Request, then: impl FnOnce(&mut Self, &mut Tx, Result<Reply, ApiError>) + 'static) {
        self.next_ticket += 1;
        let ticket = Ticket(self.next_ticket);
        self.waiting.insert(ticket, Box::new(then));
        self.backend.send(ticket, request);
    }

    pub fn receive(&mut self, tx: &mut Tx) -> bool {
        let messages = self.inbox.drain();
        let changed = !messages.is_empty();
        for message in messages {
            match message {
                Inbound::Reply { ticket, result } => {
                    if let Some(then) = self.waiting.remove(&ticket) {
                        then(self, tx, result);
                    }
                }
                Inbound::Event(event) => crate::store::handle_event(self, tx, event),
                Inbound::Connected(connected) => self.connected = connected,
                Inbound::Host(reply) => self.host = reply,
            }
        }
        changed
    }

    pub fn waits_for_a_reply(&self) -> bool {
        !self.waiting.is_empty()
    }
}

pub type ViewFn = fn(&AppState, &mut Cx<AppState>) -> El;
