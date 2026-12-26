use std::path::PathBuf;

use sakuban_core::ScriptResult;

use super::desk::{Landing, Link, complain};
use super::lifecycle::Event;
use super::scripts::{ScriptHandle, ScriptOptions, start_script};
use super::store::{ScriptKind, ScriptProcInfo};
use super::work::{self, Checked};
use super::{clock, processes};
use crate::agents::agent_env;
use crate::context::ScriptConfig;

fn took(ms: i64) -> String {
    let seconds = (ms.max(0) + 500) / 1000;
    if seconds < 120 { format!("{seconds} s") } else { format!("{} min", (seconds + 30) / 60) }
}

pub fn describe_script(label: &str, result: &ScriptResult) -> String {
    let times = result.finished_at.as_deref().and_then(clock::parse).zip(clock::parse(&result.started_at));
    let took = times.map(|(end, start)| format!(" in {}", took(end - start))).unwrap_or_default();
    if result.passed {
        return format!("{label} passed{took}");
    }
    match (&result.error, &result.signal, result.exit_code) {
        (Some(error), ..) => format!("{label} failed: {error}"),
        (None, Some(signal), _) => format!("{label} failed{took}: it exited with signal {signal}"),
        (None, None, Some(code)) => format!("{label} failed{took}: it exited with code {code}"),
        (None, None, None) => format!("{label} failed{took}: it exited with code null"),
    }
}

pub fn start(link: &Link, id: &str, kind: ScriptKind, config: ScriptConfig, cwd: PathBuf, log_file: PathBuf, landing: Landing) -> ScriptHandle {
    let options = ScriptOptions { env: agent_env(id, &cwd), config, cwd, log_file, grace: link.shared.grace };
    let on_spawn = {
        let (link, id) = (link.clone(), id.to_owned());
        move |pid| {
            let info = ScriptProcInfo { kind, pid, start_time: processes::start_time(pid, true) };
            let run = id.clone();
            if let Err(error) = link.ask(move |desk| desk.store.write_script_proc(&run, &info)) {
                complain(&id, "what is known of its command could not be kept", &error);
            }
        }
    };
    let (link, id) = (link.clone(), id.to_owned());
    start_script(options, on_spawn, move |mut result| {
        let run = id.clone();
        let _ = link.ask(move |desk| desk.store.remove_script_proc(&run));
        if kind == ScriptKind::Check
            && let Ok(Some(run)) = link.run(&id)
        {
            result = work::with_what_is_left(result, work::undo_check(&link, &run, Checked::AsNoted));
        }
        let told = describe_script(kind.label(), &result);
        let passed = result.passed;
        let error = if passed { None } else { Some(result.error.clone().unwrap_or_else(|| told.clone())) };
        let run = id;
        let _ = link.look(move |desk| {
            desk.record_script(&run, kind, result);
            desk.status(&run, told, !passed);
            desk.land(landing);
            desk.advance(&run, Event::ScriptDone { passed, error });
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn result(ms: i64) -> ScriptResult {
        ScriptResult {
            command: vec!["make".into()],
            started_at: clock::iso(0),
            finished_at: Some(clock::iso(ms)),
            exit_code: Some(0),
            signal: None,
            passed: true,
            error: None,
            output_tail: String::new(),
        }
    }

    #[test]
    fn a_command_is_described_with_its_time_and_why_it_failed() {
        assert_eq!(describe_script("Check", &result(1400)), "Check passed in 1 s");
        assert_eq!(describe_script("Check", &result(119_400)), "Check passed in 119 s");
        assert_eq!(describe_script("Check", &result(150_000)), "Check passed in 3 min");
        let failed = ScriptResult { passed: false, exit_code: Some(3), ..result(2000) };
        assert_eq!(describe_script("Setup", &failed), "Setup failed in 2 s: it exited with code 3");
        let killed = ScriptResult { exit_code: None, signal: Some("SIGKILL".into()), ..failed.clone() };
        assert_eq!(describe_script("Setup", &killed), "Setup failed in 2 s: it exited with signal SIGKILL");
        let stopped = ScriptResult { error: Some("Stopped".into()), ..failed };
        assert_eq!(describe_script("Setup", &stopped), "Setup failed: Stopped");
    }
}
