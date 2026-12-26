use std::collections::BTreeMap;

use sakuban_core::*;

pub const WORDS_FOR_AWKWARD_TITLES: [&str; 12] =
    ["Runs", " ", "  ", "<!--", "-->", "section:id=\"x\"", "#", "`code`", "\n", "\t", "é", "<!-- section:id=\"hijacked\" -->"];

pub fn file(path: &str, content: &str) -> SpecFile {
    SpecFile { path: path.into(), content: content.into(), hash: hash_text(content), mtime_ms: 0.0 }
}

pub fn run(id: &str) -> Run {
    Run {
        id: id.into(),
        section_ref: "01-engine#runs".into(),
        section_title: "Runs".into(),
        scope: RunScope::Slice,
        covered_refs: vec!["01-engine#runs".into()],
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
        status: RunStatus::Running,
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

pub fn finished_run(id: &str) -> Run {
    Run { status: RunStatus::Succeeded, end_reason: Some(RunEndReason::Completed), ..run(id) }
}

pub fn script(finished: Option<&str>, passed: bool) -> ScriptResult {
    ScriptResult {
        command: vec!["npm".into(), "test".into()],
        started_at: "2026-11-14T01:05:00.000Z".into(),
        finished_at: finished.map(Into::into),
        exit_code: finished.map(|_| i32::from(!passed)),
        signal: None,
        passed,
        error: None,
        output_tail: "ok".into(),
    }
}

pub fn agent(id: &str, label: &str) -> AgentInfo {
    AgentInfo {
        id: id.into(),
        label: label.into(),
        available: true,
        version: Some("2.1.322".into()),
        reason: None,
        models: vec![AgentModel { id: "fable".into(), label: "Fable".into() }],
        efforts: Vec::new(),
        default_model: None,
        isolation: IsolationMode::Off,
        isolation_modes: vec![IsolationMode::Off],
        billing_note: None,
    }
}

pub fn run_event(seq: u64, text: &str) -> RunEvent {
    RunEvent { seq, at: "2026-11-15T00:00:01.000Z".into(), kind: RunEventKind::Text, text: text.into(), tool: None, detail: None, is_error: None }
}
