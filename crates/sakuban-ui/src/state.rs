use std::collections::BTreeMap;
use std::rc::Rc;
use std::sync::Arc;

use rune::{Cx, El, TextEdit, Tx, Waker};
use sakuban_core::{
    AgentInfo, ApiError, ApiResult, GitState, IncomingEntry, ProposalDecision, Reply, Request, Run, RunEvent, RunMode, RunScope, RunsAvailability, SpecFile,
    SpecWorkspace,
};

use crate::backend::{Backend, Capabilities, HostReply, HostRequest, Inbound, Inbox, Ticket};
use crate::store::edit_queue::EditQueue;
use crate::store::edit_session::{EditSession, Editing};
use crate::store::history::EditHistory;
use crate::store::session::Session;
use crate::{columns, compare, contents, document, incoming, kit, margin, shell, store, theme};

pub type Then<T> = Box<dyn FnOnce(&mut AppState, &mut Tx, T)>;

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

#[derive(Clone, Debug, PartialEq)]
pub struct Notice {
    pub id: u64,
    pub kind: NoticeKind,
    pub text: String,
    pub until: f64,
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

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum DraftField {
    Title,
    #[default]
    Body,
}

impl DraftField {
    pub const fn key(self) -> &'static str {
        match self {
            Self::Title => "draft-title",
            Self::Body => "draft-body",
        }
    }
}

#[derive(Default)]
pub struct DraftFields {
    pub title: TextEdit,
    pub body: TextEdit,
    pub last: DraftField,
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
    pub backlinks: Arc<BTreeMap<String, Vec<String>>>,
    pub git: Option<GitState>,
    pub runs: Vec<Arc<Run>>,
    pub runs_read: u64,
    pub run_record: RunRecord,
    pub live_events: BTreeMap<String, Vec<RunEvent>>,
    pub runs_available: RunsAvailability,
    pub run_mode: RunMode,
    pub agents: AgentDiscovery,
    pub incoming: Option<Arc<Vec<IncomingEntry>>>,
    pub incoming_decisions: Arc<BTreeMap<String, BTreeMap<String, ProposalDecision>>>,
    pub history: EditHistory,
    pub host: HostReply,

    pub view: View,
    pub layout: Layout,
    pub selected: Option<String>,
    pub scroll_nonce: u64,
    pub viewed: Option<String>,
    pub editing: Option<EditSession>,
    pub draft: DraftFields,
    pub read_only: bool,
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
    pub kit_ui: kit::State,
    pub shell_ui: shell::State,
    pub contents_ui: contents::State,
    pub columns_ui: columns::State,
    pub document_ui: document::State,
    pub margin_ui: margin::State,
    pub compare_ui: compare::State,
    pub incoming_ui: incoming::State,

    pub(crate) session: Session,
    pub(crate) edits: EditQueue,
    pub(crate) derived: store::derived::Derived,
    pub(crate) next_notice: u64,
    pub(crate) next_edit: u64,
    waiting: BTreeMap<Ticket, Then<ApiResult>>,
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
        let kept = store::preferences::Kept::read(backend.as_ref());
        let theme = theme::State::read(backend.as_ref());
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
            backlinks: Arc::default(),
            git: None,
            runs: Vec::new(),
            runs_read: 0,
            run_record: RunRecord::default(),
            live_events: BTreeMap::new(),
            runs_available: RunsAvailability::default(),
            run_mode: RunMode::default(),
            agents: AgentDiscovery::default(),
            incoming: None,
            incoming_decisions: Arc::default(),
            history: EditHistory::default(),
            host: HostReply::default(),
            view: View::default(),
            layout: kept.layout,
            selected: None,
            scroll_nonce: 0,
            viewed: None,
            editing: None,
            draft: DraftFields::default(),
            read_only: kept.read_only,
            contents_open: kept.contents_open,
            margin_open: kept.margin_open,
            margin_tab: MarginTab::default(),
            scope: RunScope::Slice,
            context_highlight: false,
            open_run: None,
            compare_ids: Vec::new(),
            overlay: None,
            notices: Vec::new(),
            theme,
            kit_ui: kit::State::default(),
            shell_ui: shell::State::default(),
            contents_ui: contents::State::default(),
            columns_ui: columns::State::default(),
            document_ui: document::State::default(),
            margin_ui: margin::State::default(),
            compare_ui: compare::State::default(),
            incoming_ui: incoming::State::default(),
            session: Session::new(capabilities.agents),
            edits: EditQueue::default(),
            derived: store::derived::Derived::default(),
            next_notice: 0,
            next_edit: 0,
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
        if self.capabilities.answers(&request) {
            self.backend.send(ticket, request);
        } else {
            let refusal = ApiError::Unsupported("This copy of Sakuban cannot do that.".into());
            self.inbox.push(Inbound::Reply { ticket, result: Err(refusal) });
        }
    }

    pub fn waits_for_a_reply(&self) -> bool {
        !self.waiting.is_empty()
    }

    pub fn poll(&mut self, now: f64, tx: &mut Tx) -> bool {
        let mut changed = self.receive(tx);
        changed |= store::expire_notices(self, now, tx);
        for follow in
            [kit::follow, theme::follow, shell::follow, contents::follow, columns::follow, document::follow, margin::follow, compare::follow, incoming::follow]
        {
            changed |= follow(self, now, tx);
        }
        changed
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
                Inbound::Event(event) => store::receive_event(self, tx, event),
                Inbound::Connected(connected) => store::set_connected(self, tx, connected),
                Inbound::Host(reply) => store::host_answered(self, tx, reply),
            }
        }
        changed
    }

    pub fn editing_ref(&self) -> Option<&str> {
        match self.editing.as_ref().map(EditSession::what) {
            Some(Editing::Section { reference }) => Some(reference),
            _ => None,
        }
    }

    pub fn raw_chapter_key(&self) -> Option<&str> {
        match self.editing.as_ref().map(EditSession::what) {
            Some(Editing::Chapter { key, .. }) => Some(key),
            _ => None,
        }
    }
}

pub type ViewFn = fn(&AppState, &mut Cx<AppState>) -> El;
