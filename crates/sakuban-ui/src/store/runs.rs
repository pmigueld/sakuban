use std::collections::BTreeMap;
use std::sync::Arc;

use sakuban_core::{Run, RunEndReason, RunStatus, ScriptResult, TokenCounts};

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

pub fn run_label(_run: &Run) -> String {
    todo!()
}

pub fn ending_label(_run: &Run) -> Option<&'static str> {
    todo!()
}

pub fn run_duration_ms(_run: &Run, _now_ms: i64) -> Option<i64> {
    todo!()
}

pub fn script_duration_ms(_script: &ScriptResult, _now_ms: i64) -> Option<i64> {
    todo!()
}

pub fn check_state(_run: &Run) -> CheckState {
    todo!()
}

pub fn can_resume(_run: &Run, _runs: &[Arc<Run>], _stale: Staleness) -> bool {
    todo!()
}

pub fn section_run_status(_runs: &[Arc<Run>]) -> Option<RunStatus> {
    todo!()
}

pub fn section_run_dots(_runs: &[Arc<Run>]) -> BTreeMap<String, SectionRunDots> {
    todo!()
}

pub fn group_runs_by_ref(_runs: &[Arc<Run>]) -> BTreeMap<String, Vec<Arc<Run>>> {
    todo!()
}

pub fn sum_tokens(_runs: &[Arc<Run>]) -> TokenCounts {
    todo!()
}

pub fn run_badges(_runs: &[Arc<Run>]) -> BTreeMap<String, RunBadge> {
    todo!()
}

pub fn active_run_menu(_runs: &[Arc<Run>]) -> Vec<ActiveRun> {
    todo!()
}

pub fn section_runs(_runs: &[Arc<Run>], _reference: &str) -> Vec<Arc<Run>> {
    todo!()
}
