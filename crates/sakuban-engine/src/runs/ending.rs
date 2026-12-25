use sakuban_core::{RunEndReason, RunEnding, RunStatus};

use super::lifecycle::StopReason;
use super::store::ExitInfo;
use crate::parsers::{FailureKind, ParsedFailure, Terminal};

#[derive(Clone, Copy, Debug)]
pub struct Facts<'a> {
    pub exit: Option<&'a ExitInfo>,
    pub stop: Option<StopReason>,
    pub expects_terminal: bool,
    pub terminal: Option<&'a Terminal>,
    pub failure: Option<&'a ParsedFailure>,
    pub timeout_minutes: f64,
}

const fn reason_of(kind: FailureKind) -> RunEndReason {
    match kind {
        FailureKind::UsageLimit => RunEndReason::UsageLimit,
        FailureKind::SignIn => RunEndReason::SignIn,
        FailureKind::ProviderError => RunEndReason::ProviderError,
    }
}

pub fn judge(facts: Facts<'_>, stderr_tail: impl FnOnce() -> String) -> RunEnding {
    let Facts { exit, stop, expects_terminal, terminal, failure, timeout_minutes } = facts;
    let failed = |reason, error: String| RunEnding { status: RunStatus::Failed, end_reason: Some(reason), error: Some(error), resets_at: None, summary: None };
    let without_error = |status, reason| RunEnding { status, end_reason: Some(reason), error: None, resets_at: None, summary: None };
    let limit = failure.filter(|failure| failure.kind == FailureKind::UsageLimit);
    match (stop, limit, exit) {
        (Some(StopReason::Cancelled), ..) => without_error(RunStatus::Cancelled, RunEndReason::Cancelled),
        (Some(StopReason::Timeout), Some(limit), _) => RunEnding {
            resets_at: limit.resets_at.clone(),
            ..failed(RunEndReason::UsageLimit, format!("{} Stopped after {timeout_minutes} minutes while waiting for it to reset.", limit.message))
        },
        (Some(StopReason::Timeout), None, _) => failed(RunEndReason::Timeout, format!("Stopped after {timeout_minutes} minutes")),
        (None, _, None) => {
            failed(RunEndReason::Interrupted, "The agent stopped without recording how it ended (it was killed, or the machine restarted)".into())
        }
        (None, _, Some(ExitInfo { error: Some(error), .. })) => failed(RunEndReason::SpawnFailed, format!("The agent could not be started: {error}")),
        (None, _, Some(exit)) => {
            let reported = terminal.map(|terminal| terminal.ok);
            if exit.code == Some(0) && reported != Some(false) && (!expects_terminal || reported == Some(true)) {
                return without_error(RunStatus::Succeeded, RunEndReason::Completed);
            }
            if let Some(failure) = failure {
                let resets_at = limit.and_then(|limit| limit.resets_at.clone());
                return RunEnding { resets_at, ..failed(reason_of(failure.kind), failure.message.clone()) };
            }
            failed(RunEndReason::AgentError, agent_error(exit, terminal.and_then(|terminal| terminal.message.as_deref()), stderr_tail))
        }
    }
}

fn agent_error(exit: &ExitInfo, message: Option<&str>, stderr_tail: impl FnOnce() -> String) -> String {
    let error = match (message, exit.code, &exit.signal) {
        (Some(message), ..) => message.to_owned(),
        (None, Some(0), _) => "The agent exited without reporting a result".into(),
        (None, _, Some(signal)) => format!("The agent exited with signal {signal}"),
        (None, Some(code), None) => format!("The agent exited with code {code}"),
        (None, None, None) => "The agent exited with code null".into(),
    };
    if exit.code == Some(0) || message.is_some_and(|message| !message.is_empty()) {
        return error;
    }
    let tail = stderr_tail();
    if tail.is_empty() { error } else { format!("{error}: {tail}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn exit(code: i32) -> ExitInfo {
        ExitInfo { code: Some(code), ..ExitInfo::default() }
    }

    fn limit() -> ParsedFailure {
        ParsedFailure { kind: FailureKind::UsageLimit, message: "Out of credit.".into(), resets_at: Some("2026-12-26T10:00:00.000Z".into()) }
    }

    fn facts(exit: Option<&ExitInfo>) -> Facts<'_> {
        Facts { exit, stop: None, expects_terminal: true, terminal: None, failure: None, timeout_minutes: 60.0 }
    }

    fn told(facts: Facts<'_>) -> (RunStatus, RunEndReason, Option<String>, Option<String>) {
        let ending = judge(facts, || "last words".into());
        (ending.status, ending.end_reason.unwrap(), ending.error, ending.resets_at)
    }

    #[test]
    fn success_needs_a_clean_exit_and_the_report_the_agent_owes() {
        let (clean, good, bad) = (exit(0), Terminal { ok: true, message: None }, Terminal { ok: false, message: Some("Gave up".into()) });
        let done = (RunStatus::Succeeded, RunEndReason::Completed, None, None);
        assert_eq!(told(Facts { terminal: Some(&good), ..facts(Some(&clean)) }), done);
        assert_eq!(told(Facts { expects_terminal: false, ..facts(Some(&clean)) }), done);
        let failed = |error: &str| (RunStatus::Failed, RunEndReason::AgentError, Some(error.to_owned()), None);
        assert_eq!(told(facts(Some(&clean))), failed("The agent exited without reporting a result"));
        assert_eq!(told(Facts { terminal: Some(&bad), ..facts(Some(&clean)) }), failed("Gave up"));
        assert_eq!(told(Facts { terminal: Some(&good), ..facts(Some(&exit(3))) }), failed("The agent exited with code 3: last words"));
    }

    #[test]
    fn what_stopped_the_agent_goes_before_what_it_said() {
        let (clean, good, limit) = (exit(0), Terminal { ok: true, message: None }, limit());
        let all = Facts { terminal: Some(&good), failure: Some(&limit), ..facts(Some(&clean)) };
        assert_eq!(told(Facts { stop: Some(StopReason::Cancelled), ..all }), (RunStatus::Cancelled, RunEndReason::Cancelled, None, None));
        assert_eq!(
            told(Facts { stop: Some(StopReason::Timeout), ..all }),
            (
                RunStatus::Failed,
                RunEndReason::UsageLimit,
                Some("Out of credit. Stopped after 60 minutes while waiting for it to reset.".into()),
                limit.resets_at.clone()
            )
        );
        assert_eq!(told(Facts { stop: Some(StopReason::Timeout), failure: None, ..all }).2.as_deref(), Some("Stopped after 60 minutes"));
    }

    #[test]
    fn an_agent_that_left_no_record_was_interrupted_and_one_that_never_ran_says_why() {
        assert_eq!(told(facts(None)).1, RunEndReason::Interrupted);
        let unstarted = ExitInfo { error: Some("claude: No such file or directory".into()), ..ExitInfo::default() };
        let (_, reason, error, _) = told(facts(Some(&unstarted)));
        assert_eq!((reason, error.as_deref()), (RunEndReason::SpawnFailed, Some("The agent could not be started: claude: No such file or directory")));
        let killed = ExitInfo { signal: Some("SIGKILL".into()), ..ExitInfo::default() };
        assert_eq!(told(facts(Some(&killed))).2.as_deref(), Some("The agent exited with signal SIGKILL: last words"));
    }

    #[test]
    fn a_failure_the_agent_reported_names_the_reason_and_only_a_limit_has_a_reset() {
        let (broken, limit) = (exit(1), limit());
        assert_eq!(told(Facts { failure: Some(&limit), ..facts(Some(&broken)) }).3, limit.resets_at);
        let sign_in = ParsedFailure { kind: FailureKind::SignIn, ..limit };
        assert_eq!(
            told(Facts { failure: Some(&sign_in), ..facts(Some(&broken)) }),
            (RunStatus::Failed, RunEndReason::SignIn, Some("Out of credit.".into()), None)
        );
    }
}
