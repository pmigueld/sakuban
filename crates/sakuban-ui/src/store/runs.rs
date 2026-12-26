use std::collections::BTreeMap;
use std::sync::Arc;

use sakuban_core::{Run, RunEndReason, RunStatus, ScriptResult, TokenCounts};

use super::format::parse_time;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CheckState {
    None,
    Running,
    Passed,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Staleness {
    Current,
    Stale,
    Orphaned,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SectionRunDots {
    pub count: usize,
    pub status: Option<RunStatus>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RunBadge {
    pub count: usize,
    pub active: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ActiveRun {
    pub id: String,
    pub section_ref: String,
    pub section_title: String,
    pub label: String,
}

pub const fn run_status_label(status: RunStatus) -> &'static str {
    match status {
        RunStatus::Queued => "Queued",
        RunStatus::Running => "Running",
        RunStatus::Succeeded => "Succeeded",
        RunStatus::Failed => "Failed",
        RunStatus::Cancelled => "Cancelled",
    }
}

pub const fn end_reason_label(reason: RunEndReason) -> &'static str {
    match reason {
        RunEndReason::Completed => "Completed",
        RunEndReason::AgentError => "Agent error",
        RunEndReason::UsageLimit => "Usage limit",
        RunEndReason::SignIn => "Signed out",
        RunEndReason::ProviderError => "Provider error",
        RunEndReason::SetupFailed => "Setup failed",
        RunEndReason::Cancelled => "Cancelled",
        RunEndReason::Timeout => "Time limit",
        RunEndReason::Interrupted => "Interrupted",
        RunEndReason::SpawnFailed => "Could not start",
        RunEndReason::BringOutFailed => "Work not brought out",
    }
}

pub fn run_label(run: &Run) -> String {
    let parts = [Some(run.agent_label.as_str()), run.model.as_deref(), run.effort.as_deref()];
    parts.into_iter().flatten().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ")
}

pub fn ending_label(run: &Run) -> Option<&'static str> {
    run.end_reason.filter(|_| run.status == RunStatus::Failed).map(end_reason_label)
}

fn lasted(started: &str, ended: Option<&str>, now_ms: i64) -> Option<i64> {
    let ended = ended.map_or(Some(now_ms), parse_time)?;
    Some((ended - parse_time(started)?).max(0))
}

pub fn run_duration_ms(run: &Run, now_ms: i64) -> Option<i64> {
    lasted(run.started_at.as_deref()?, run.agent_exited_at.as_deref().or(run.finished_at.as_deref()), now_ms)
}

pub fn script_duration_ms(script: &ScriptResult, now_ms: i64) -> Option<i64> {
    lasted(&script.started_at, script.finished_at.as_deref(), now_ms)
}

pub fn check_state(run: &Run) -> CheckState {
    match &run.check {
        None => CheckState::None,
        Some(check) if check.finished_at.is_none() => CheckState::Running,
        Some(check) if check.passed => CheckState::Passed,
        Some(_) => CheckState::Failed,
    }
}

fn is_given(value: &Option<String>) -> bool {
    value.as_ref().is_some_and(|value| !value.is_empty())
}

pub fn can_resume(run: &Run, runs: &[Arc<Run>], stale: Staleness) -> bool {
    matches!(run.status, RunStatus::Failed | RunStatus::Cancelled)
        && !matches!(run.end_reason, Some(RunEndReason::SetupFailed | RunEndReason::SpawnFailed))
        && is_given(&run.started_at)
        && is_given(&run.session_id)
        && run.session_saved != Some(false)
        && is_given(&run.worktree_path)
        && !run.worktree_removed
        && !runs.iter().any(|other| other.parent_run_id.as_ref() == Some(&run.id))
        && stale == Staleness::Current
        && check_state(run) != CheckState::Running
}

pub fn section_run_status(runs: &[Arc<Run>]) -> Option<RunStatus> {
    let going = [RunStatus::Running, RunStatus::Queued].into_iter().find(|status| runs.iter().any(|run| run.status == *status));
    going.or_else(|| runs.first().map(|run| run.status))
}

pub fn section_run_dots(runs: &[Arc<Run>]) -> BTreeMap<String, SectionRunDots> {
    let dots = |runs: Vec<Arc<Run>>| SectionRunDots { count: runs.len(), status: section_run_status(&runs) };
    group_runs_by_ref(runs).into_iter().map(|(reference, runs)| (reference, dots(runs))).collect()
}

pub fn group_runs_by_ref(runs: &[Arc<Run>]) -> BTreeMap<String, Vec<Arc<Run>>> {
    let mut newest_first = runs.to_vec();
    newest_first.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let mut groups: BTreeMap<String, Vec<Arc<Run>>> = BTreeMap::new();
    for run in newest_first {
        groups.entry(run.section_ref.clone()).or_default().push(run);
    }
    groups
}

pub fn sum_tokens(runs: &[Arc<Run>]) -> TokenCounts {
    let count = |count: fn(&TokenCounts) -> Option<u64>| runs.iter().filter_map(|run| count(&run.usage.counts)).reduce(u64::saturating_add);
    TokenCounts {
        input_tokens: count(|counts| counts.input_tokens),
        output_tokens: count(|counts| counts.output_tokens),
        cache_read_tokens: count(|counts| counts.cache_read_tokens),
        cache_write_tokens: count(|counts| counts.cache_write_tokens),
        reasoning_tokens: count(|counts| counts.reasoning_tokens),
        cost_usd: runs.iter().filter_map(|run| run.usage.counts.cost_usd).reduce(|a, b| a + b).filter(|cost| cost.is_finite()),
    }
}

pub fn run_badges(runs: &[Arc<Run>]) -> BTreeMap<String, RunBadge> {
    let mut badges = BTreeMap::new();
    for run in runs {
        let badge = badges.entry(run.section_ref.clone()).or_insert(RunBadge { count: 0, active: false });
        badge.count += 1;
        badge.active |= run.is_active();
    }
    badges
}

pub fn active_run_menu(runs: &[Arc<Run>]) -> Vec<ActiveRun> {
    let item = |run: &Arc<Run>| ActiveRun {
        id: run.id.clone(),
        section_ref: run.section_ref.clone(),
        section_title: run.section_title.clone(),
        label: run_label(run),
    };
    runs.iter().filter(|run| run.is_active()).map(item).collect()
}

pub fn section_runs(runs: &[Arc<Run>], reference: &str) -> Vec<Arc<Run>> {
    let concerns = |run: &&Arc<Run>| run.section_ref == reference || run.covered_refs.iter().any(|covered| covered == reference);
    runs.iter().filter(concerns).cloned().collect()
}
