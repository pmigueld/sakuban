use std::fs::{self, File};
use std::io::{self, BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::Duration;

use sakuban_core::IsolationMode;

use super::Remembered;
use super::{
    AgentAdapter, AgentCapabilities, AgentSpec, LaunchInput, LaunchPlan, MODELS_LAST, ReadBackInput, ReadBackOutcome, RunExecutable, push_choice,
    reported_version, tool_not_installed,
};
use crate::context::ParserKind;
use crate::parsers::json::{Json, Lookup};
use crate::parsers::{SessionRecord, codex_counts};
use crate::{Fallible, failed};

pub const EFFORTS: [&str; 5] = ["low", "medium", "high", "xhigh", "max"];

const FOLDERS_READ: usize = 4096;
const DATE_FOLDERS: [usize; 3] = [4, 2, 2];

static LISTED: Remembered<PathBuf, Vec<String>> = Remembered::new(MODELS_LAST);

pub(super) struct Codex;

fn visible_models(output: &str) -> Vec<String> {
    let catalogue = Json::parse(output);
    let models = catalogue.as_ref().field("models").items().iter().map(Some);
    let listed = models.filter(|model| model.field("visibility").text() == Some("list"));
    listed.filter_map(|model| model.field("slug").text()).filter(|slug| !slug.is_empty()).map(str::to_owned).collect()
}

fn is_thread_id(id: &str) -> bool {
    let parts: Vec<&str> = id.split('-').collect();
    parts.iter().map(|part| part.len()).eq([8, 4, 4, 4, 12]) && parts.iter().all(|part| part.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

struct Search<'a> {
    ending: &'a str,
    remaining: usize,
}

impl Search<'_> {
    fn look(&mut self, folder: &Path, depth: usize) -> Option<PathBuf> {
        self.remaining = self.remaining.saturating_sub(1);
        let entries: Vec<fs::DirEntry> = fs::read_dir(folder).into_iter().flatten().flatten().collect();
        let is = |entry: &fs::DirEntry, wanted: fn(&fs::FileType) -> bool| entry.file_type().is_ok_and(|kind| wanted(&kind));
        let Some(&digits) = DATE_FOLDERS.get(depth) else {
            let file = entries.iter().find(|entry| is(entry, fs::FileType::is_file) && entry.file_name().to_string_lossy().ends_with(self.ending))?;
            return Some(file.path());
        };
        let dated = |name: &str| name.len() == digits && name.bytes().all(|byte| byte.is_ascii_digit());
        let folders = entries.iter().filter(|entry| is(entry, fs::FileType::is_dir)).map(|entry| entry.file_name().to_string_lossy().into_owned());
        let mut dates: Vec<String> = folders.filter(|name| dated(name)).collect();
        dates.sort_unstable_by(|a, b| b.cmp(a));
        for date in dates {
            let found = self.look(&folder.join(date), depth + 1);
            if found.is_some() || self.remaining == 0 {
                return found;
            }
        }
        None
    }
}

fn session_file(home: &Path, id: &str) -> Option<PathBuf> {
    let mut search = Search { ending: &format!("-{id}.jsonl"), remaining: FOLDERS_READ };
    search.look(&home.join("sessions"), 0).or_else(|| search.look(&home.join("archived_sessions"), DATE_FOLDERS.len()))
}

#[derive(Default)]
struct Totals {
    baseline: Option<Json>,
    last: Option<Json>,
    model: Option<String>,
    turns: u64,
}

impl Totals {
    fn read(&mut self, entry: Option<&Json>) {
        let payload = entry.field("payload");
        match (entry.field("type").text(), payload.field("type").text()) {
            (Some("event_msg"), Some("task_started")) => {
                let baseline = self.last.take().or(self.baseline.take());
                *self = Self { baseline, ..Self::default() };
            }
            (Some("turn_context"), _) => {
                if let Some(model) = payload.field("model").text() {
                    self.model = Some(model.to_owned());
                }
            }
            (Some("event_msg"), Some("token_count")) => {
                let counts = payload.field("info").field("total_token_usage");
                let Some(total) = counts.field("total_tokens").number() else { return };
                let known = self.last.as_ref().or(self.baseline.as_ref()).field("total_tokens").number();
                if total > known.unwrap_or(0.0) {
                    self.turns += 1;
                }
                self.last = counts.cloned();
            }
            _ => {}
        }
    }

    fn record(self) -> Option<SessionRecord> {
        if self.last.is_none() && self.model.as_deref().is_none_or(str::is_empty) {
            return None;
        }
        let counts = self.last.as_ref().map(|last| codex_counts(Some(last), self.baseline.as_ref()));
        Some(SessionRecord { counts, turns: self.turns, model: self.model })
    }
}

fn session_record(file: &Path) -> io::Result<Option<SessionRecord>> {
    let mut lines = BufReader::new(File::open(file)?);
    let mut totals = Totals::default();
    let mut line = Vec::new();
    while lines.read_until(b'\n', &mut line)? > 0 {
        totals.read(Json::parse(&String::from_utf8_lossy(&line)).as_ref());
        line.clear();
    }
    Ok(totals.record())
}

impl AgentAdapter for Codex {
    fn parser(&self) -> ParserKind {
        ParserKind::Codex
    }

    fn capabilities(&self) -> AgentCapabilities {
        AgentCapabilities { resume_session: true, preset_session_id: false, reports_usage: true, read_back: true, isolation: &[IsolationMode::Off] }
    }

    fn default_isolation(&self) -> IsolationMode {
        IsolationMode::Off
    }

    fn build_launch(&self, spec: &AgentSpec, input: &LaunchInput) -> Fallible<LaunchPlan> {
        let configured = spec.config.sandbox.as_deref().filter(|mode| matches!(*mode, "read-only" | "danger-full-access"));
        let mode = configured.unwrap_or("workspace-write");
        let session = input.session_id.as_deref().filter(|id| input.resume && !id.is_empty());
        let mut argv: Vec<String> = [&spec.program, "exec"].map(str::to_owned).into();
        if input.resume {
            if session.is_none() {
                return Err(failed("Continuing a Codex run needs a session id"));
            }
            argv.extend(["resume", "--json", "-c", &format!("sandbox_mode=\"{mode}\"")].map(str::to_owned));
        } else {
            argv.extend(["--json", "--sandbox", mode].map(str::to_owned));
        }
        argv.extend(["-c", "approval_policy=\"never\""].map(str::to_owned));
        if mode == "workspace-write" {
            argv.extend(["-c", "sandbox_workspace_write.network_access=false"].map(str::to_owned));
        }
        push_choice(&mut argv, "-m", input.model.as_deref());
        let effort = input.effort.as_deref().filter(|effort| !effort.is_empty()).map(|effort| format!("model_reasoning_effort=\"{effort}\""));
        push_choice(&mut argv, "-c", effort.as_deref());
        argv.extend(spec.config.extra_args.iter().flatten().cloned());
        argv.extend(session.map(str::to_owned));
        argv.push("-".into());
        Ok(LaunchPlan::on_stdin(argv))
    }

    fn default_model(&self, _spec: &AgentSpec) -> Option<String> {
        None
    }

    fn not_found(&self, program: &str) -> String {
        tool_not_installed(program)
    }

    fn version(&self, run: RunExecutable<'_>) -> Option<String> {
        reported_version(run)
    }

    fn list_models(&self, executable: &Path, run: RunExecutable<'_>) -> Option<Vec<String>> {
        let list = || run(&["debug", "models", "--bundled"], Duration::from_secs(30)).map(|output| visible_models(&output)).unwrap_or_default();
        Some(LISTED.answer(executable.to_path_buf(), |models| !models.is_empty(), list))
    }

    fn read_back(&self, input: ReadBackInput<'_>) -> ReadBackOutcome {
        let session = input.session_id.filter(|id| is_thread_id(id));
        let (ParserKind::Codex, Some(session)) = (input.parser.kind(), session) else { return ReadBackOutcome::Skipped };
        let named = input.env.get("CODEX_HOME").filter(|home| !home.is_empty()).map(PathBuf::from);
        let home = named.unwrap_or_else(|| std::env::home_dir().unwrap_or_default().join(".codex"));
        let record = session_file(&home, session).and_then(|file| session_record(&file).ok());
        if let Some(Some(record)) = record {
            input.parser.apply_session_record(&record);
            return ReadBackOutcome::Read;
        }
        if input.since_ms.is_some() {
            input.parser.forget_usage();
        }
        if record.is_some() { ReadBackOutcome::Unparsable } else { ReadBackOutcome::Unreadable }
    }
}
