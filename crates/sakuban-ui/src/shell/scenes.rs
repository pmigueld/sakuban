use crate::kit::gallery::Scene;

#[cfg(debug_assertions)]
pub const SCENES: &[Scene] = shown::SCENES;

#[cfg(not(debug_assertions))]
pub const SCENES: &[Scene] = &[];

#[cfg(debug_assertions)]
mod shown {
    use std::collections::BTreeMap;
    use std::sync::Arc;

    use rune::Tx;
    use sakuban_core::{GitState, Run, RunScope, RunStatus, RunUsage, SpecFile, SpecWorkspace, hash_text};

    use super::Scene;
    use crate::state::{AppState, Layout, MarginTab, Overlay, Phase, View, WorkspaceInfo};
    use crate::store;
    use crate::{HostReply, RecentFolder};

    const SPEC: &[(&str, &str)] = &[
        ("00-vision.md", include_str!("../../../../spec/00-vision.md")),
        ("01-document.md", include_str!("../../../../spec/01-document.md")),
        ("02-context.md", include_str!("../../../../spec/02-context.md")),
        ("03-execution.md", include_str!("../../../../spec/03-execution.md")),
        ("04-interface.md", include_str!("../../../../spec/04-interface.md")),
        ("05-server.md", include_str!("../../../../spec/05-server.md")),
    ];

    pub const SCENES: &[Scene] = &[
        ("columns", |state| open(state, Layout::Columns)),
        ("columns-with-runs", |state| {
            open(state, Layout::Columns);
            state.runs =
                [("r1", RunStatus::Running), ("r2", RunStatus::Succeeded), ("r3", RunStatus::Queued)].map(|(id, status)| Arc::new(run(id, status))).into();
        }),
        ("page", |state| open(state, Layout::Page)),
        ("compare", |state| {
            open(state, Layout::Columns);
            store::set_view(state, &mut Tx::default(), View::Compare);
        }),
        ("finder", |state| {
            open(state, Layout::Columns);
            store::set_switcher_open(state, &mut Tx::default(), true);
        }),
        ("shortcuts", |state| {
            open(state, Layout::Columns);
            state.overlay = Some(Overlay::Shortcuts);
        }),
        ("appearance", |state| {
            open(state, Layout::Columns);
            state.open_popup("appearance-menu");
        }),
        ("chapter-menu", |state| {
            open(state, Layout::Columns);
            state.open_popup("actions-menu-chapter:01-document");
        }),
        ("reading", |state| {
            open(state, Layout::Page);
            state.read_only = true;
            state.margin_open = false;
        }),
        ("loading", |state| {
            open(state, Layout::Columns);
            state.phase = Phase::Loading;
        }),
        ("failed", |state| {
            open(state, Layout::Columns);
            state.phase = Phase::Failed("The folder could not be read: permission denied.".into());
        }),
        ("welcome", |state| {
            let folder = |name: &str| RecentFolder { id: name.into(), name: name.into(), path: format!("/Users/sample/projects/{name}") };
            state.phase = Phase::Welcome;
            state.host = HostReply { recent: Some(["sakuban", "field-notes", "atlas"].map(folder).into()), ..HostReply::default() };
        }),
        ("welcome-problem", |state| {
            state.phase = Phase::Welcome;
            state.host = HostReply { problem: Some("/Users/sample/projects/gone is no longer there.".into()), ..HostReply::default() };
        }),
    ];

    fn open(state: &mut AppState, layout: Layout) {
        let file = |(path, content): &(&str, &str)| SpecFile { path: (*path).into(), content: (*content).into(), hash: hash_text(content), mtime_ms: 0.0 };
        state.phase = Phase::Ready;
        state.connected = true;
        state.info = Some(WorkspaceInfo { name: "sakuban".into(), root: "/Users/sample/projects/sakuban".into(), spec_dir: "spec".into() });
        state.git = Some(GitState { branch: Some("main".into()), head: Some("4be8a1c".into()), dirty_spec_files: vec!["01-document.md".into()] });
        state.files = SPEC.iter().map(file).collect();
        state.spec = Arc::new(SpecWorkspace::build(&state.files, None));
        state.layout = layout;
        state.margin_tab = MarginTab::Runs;
        state.selected = Some("03-execution#run-lifecycle".into());
        state.viewed = Some("01-document#sections".into());
    }

    fn run(id: &str, status: RunStatus) -> Run {
        Run {
            id: id.into(),
            section_ref: "03-execution#run-lifecycle".into(),
            section_title: "Run lifecycle".into(),
            scope: RunScope::Slice,
            covered_refs: vec!["03-execution#run-lifecycle".into()],
            agent_id: "claude".into(),
            agent_label: "Claude Code".into(),
            agent_version: None,
            model: None,
            resolved_model: None,
            effort: None,
            command: Vec::new(),
            session_id: None,
            session_saved: None,
            parent_run_id: None,
            continuation: None,
            revision: "rev".into(),
            context_chars: 0,
            context_tokens_estimate: 0,
            context_parts: Vec::new(),
            status,
            end_reason: None,
            agent_ending: None,
            created_at: "2026-11-15T00:00:00.000Z".into(),
            started_at: None,
            agent_exited_at: None,
            finished_at: None,
            resets_at: None,
            setup: None,
            check: None,
            start_commit: None,
            start_branch: None,
            base_commit: None,
            branch: None,
            worktree_path: None,
            worktree_removed: false,
            usage: RunUsage::default(),
            outcome: None,
            leftovers: None,
            undone: None,
            verdict: None,
            applied_at: None,
            proposal_decisions: BTreeMap::new(),
            isolation: None,
            error: None,
            exit_code: None,
        }
    }
}
