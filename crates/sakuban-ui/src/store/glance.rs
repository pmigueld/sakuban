use std::sync::Arc;

use sakuban_core::{GitState, IncomingEntry, Run, RunMode, RunScope, RunsAvailability, SpecWorkspace};

use super::edit_session::{EditPhase, Editing};
use crate::backend::HostReply;
use crate::state::{AgentDiscovery, AppState, Decisions, Layout, MarginTab, Overlay, Phase, RunRecord, View, WorkspaceInfo};

pub(crate) struct Glance {
    spec: Arc<SpecWorkspace>,
    runs: Vec<Arc<Run>>,
    incoming: Option<Arc<Vec<IncomingEntry>>>,
    decisions: Arc<Decisions>,
    page: Page,
}

#[derive(PartialEq)]
struct Page {
    phase: Phase,
    connected: bool,
    info: Option<WorkspaceInfo>,
    git: Option<GitState>,
    run_record: RunRecord,
    runs_available: RunsAvailability,
    run_mode: RunMode,
    agents: AgentDiscovery,
    host: HostReply,
    history: (usize, usize),
    view: View,
    layout: Layout,
    selected: Option<String>,
    scroll_nonce: u64,
    viewed: Option<String>,
    editing: Option<(Editing, EditPhase)>,
    read_only: bool,
    contents_open: bool,
    margin: (bool, MarginTab),
    scope: RunScope,
    context_highlight: bool,
    open_run: Option<String>,
    compare_ids: Vec<String>,
    overlay: Option<Overlay>,
    notices: Vec<u64>,
    followed_events: Vec<Option<u64>>,
}

impl Glance {
    pub fn at(state: &AppState) -> Self {
        let last_event = |id: &String| state.live_events.get(id).and_then(|events| events.last()).map(|event| event.seq);
        Self {
            spec: state.spec.clone(),
            runs: state.runs.clone(),
            incoming: state.incoming.clone(),
            decisions: state.incoming_decisions.clone(),
            page: Page {
                phase: state.phase.clone(),
                connected: state.connected,
                info: state.info.clone(),
                git: state.git.clone(),
                run_record: state.run_record.clone(),
                runs_available: state.runs_available.clone(),
                run_mode: state.run_mode,
                agents: state.agents.clone(),
                host: state.host.clone(),
                history: (state.history.undo_entries().len(), state.history.redo_entries().len()),
                view: state.view,
                layout: state.layout,
                selected: state.selected.clone(),
                scroll_nonce: state.scroll_nonce,
                viewed: state.viewed.clone(),
                editing: state.editing.as_ref().map(|session| (session.what().clone(), session.phase().clone())),
                read_only: state.read_only,
                contents_open: state.contents_open,
                margin: (state.margin_open, state.margin_tab),
                scope: state.scope,
                context_highlight: state.context_highlight,
                open_run: state.open_run.clone(),
                compare_ids: state.compare_ids.clone(),
                overlay: state.overlay,
                notices: state.notices.iter().map(|notice| notice.id).collect(),
                followed_events: state.open_run.iter().chain(&state.compare_ids).map(last_event).collect(),
            },
        }
    }

    pub fn differs(&self, now: &Self) -> bool {
        let same_incoming = match (&self.incoming, &now.incoming) {
            (Some(a), Some(b)) => Arc::ptr_eq(a, b),
            (a, b) => a.is_none() && b.is_none(),
        };
        let same_runs = self.runs.len() == now.runs.len() && self.runs.iter().zip(&now.runs).all(|(a, b)| Arc::ptr_eq(a, b));
        !(Arc::ptr_eq(&self.spec, &now.spec) && same_runs && same_incoming && Arc::ptr_eq(&self.decisions, &now.decisions) && self.page == now.page)
    }
}
