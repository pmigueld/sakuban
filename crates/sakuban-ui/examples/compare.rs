use std::rc::Rc;
use std::sync::Arc;

use rune::{App, AppSpec, Tx};
use sakuban_core::{IncomingEntry, Reply, Request, Run, RunMode, SpecFile, SpecWorkspace, hash_text};
use sakuban_ui::kit::gallery::Scene;
use sakuban_ui::state::{Layout, Phase, View, WorkspaceInfo};
use sakuban_ui::theme::{Mode, PreferenceEvent};
use sakuban_ui::{AppState, Backend, Capabilities, HostRequest, Inbound, Inbox, Opening, Ticket, WINDOW_SIZE, kit, shell, store, theme};

const FILES: [(&str, &str); 7] = [
    ("00-vision.md", include_str!("../../../spec/00-vision.md")),
    ("01-document.md", include_str!("../../../spec/01-document.md")),
    ("02-context.md", include_str!("../../../spec/02-context.md")),
    ("03-execution.md", include_str!("../../../spec/03-execution.md")),
    ("04-interface.md", include_str!("../../../spec/04-interface.md")),
    ("05-server.md", include_str!("../../../spec/05-server.md")),
    ("06-desktop.md", include_str!("../../../spec/06-desktop.md")),
];
const SELECTED: &str = "03-execution#lifecycle";
const DIFF: &str = "diff --git a/notes.txt b/notes.txt\nnew file mode 100644\n--- /dev/null\n+++ b/notes.txt\n@@ -1,3 +1,3 @@ fn main\n a line that stays\n-a line that goes\n+left uncommitted\n a last line that is a good deal longer than the column it is shown in, so that it has to be scrolled sideways to be read";

struct Answers(Inbox);

impl Backend for Answers {
    fn capabilities(&self) -> Capabilities {
        Capabilities::DESKTOP
    }

    fn send(&self, _opening: Opening, ticket: Ticket, request: Request) {
        if matches!(request, Request::RunDiff { .. }) {
            self.0.push(Inbound::Reply { ticket, result: Ok(Reply::Diff { diff: DIFF.into(), files: Vec::new() }) });
        }
    }

    fn host(&self, _request: HostRequest) {}

    fn preference(&self, _key: &str) -> Option<String> {
        None
    }
}

fn open(state: &mut AppState, files: &[(&str, &str)]) {
    let files: Vec<SpecFile> =
        files.iter().map(|(path, content)| SpecFile { path: (*path).into(), content: (*content).into(), hash: hash_text(content), mtime_ms: 0.0 }).collect();
    state.info = Some(WorkspaceInfo { name: "ref-ws".into(), root: "/ref-ws".into(), spec_dir: "spec".into() });
    state.spec = Arc::new(SpecWorkspace::build(&files, None));
    state.files = files;
    state.phase = Phase::Ready;
    state.read_only = false;
    state.connected = true;
    state.run_mode = RunMode::Execute;
}

fn on(state: &mut AppState, reference: &str) {
    open(state, &FILES);
    let runs = std::env::var("SAKUBAN_SCENE_RUNS").ok().and_then(|path| std::fs::read_to_string(path).ok());
    let runs: Vec<Run> = runs.and_then(|runs| serde_json::from_str(&runs).ok()).unwrap_or_default();
    state.runs = runs.into_iter().map(Arc::new).collect();
    store::select(state, &mut Tx::default(), Some(reference), true);
}

fn comparing(state: &mut AppState) {
    on(state, SELECTED);
    state.compare_ids =
        state.runs.iter().filter(|run| run.outcome.as_ref().is_some_and(|outcome| !outcome.files.is_empty())).map(|run| run.id.clone()).collect();
    store::set_view(state, &mut Tx::default(), View::Compare);
}

fn queued(state: &mut AppState, layout: Layout) {
    on(state, SELECTED);
    state.layout = layout;
    let source = FILES[3].1;
    let entry = |id: &str, path: &str, base: Option<&str>, proposed: String| IncomingEntry {
        id: id.into(),
        path: path.into(),
        base: base.map(Into::into),
        proposed: Some(proposed),
        who: "agent-x".into(),
        when: "2026-12-25T01:00:00.000Z".into(),
    };
    let changed = source.replace("A run is `queued`, then `running`", "A run is `waiting`, then `running`");
    state.incoming = Some(
        vec![
            entry("one", FILES[3].0, Some(source), format!("Opening words.\n\n{changed}")),
            entry("two", "07-new.md", None, "# New\n\nMade by a program.\n".into()),
        ]
        .into(),
    );
}

const SCENES: &[Scene] = &[
    ("compare", comparing),
    ("between", |state| {
        comparing(state);
        state.compare_ui.show_between();
    }),
    ("too-few", |state| {
        comparing(state);
        state.compare_ids.truncate(1);
    }),
    ("queued-columns", |state| queued(state, Layout::Columns)),
    ("queued-page", |state| queued(state, Layout::Page)),
    ("queued-review", |state| {
        queued(state, Layout::Columns);
        state.open_popup("queued-03-execution.md");
    }),
];

fn state() -> AppState {
    let inbox = Inbox::default();
    let mut state = AppState::new(Rc::new(Answers(inbox.clone())), inbox);
    let dark = std::env::var("SAKUBAN_SCENE_MODE").is_ok_and(|mode| mode == "dark");
    state.prefer(PreferenceEvent::SetMode(if dark { Mode::Dark } else { Mode::Light }));
    state
}

fn main() {
    let mut spec = AppSpec::new("Sakuban compare", WINDOW_SIZE, state, |state, cx| {
        state.drawing();
        kit::root(state, cx, shell::view)
    });
    spec.fonts = theme::fonts::FILES;
    spec.families = theme::fonts::FAMILIES;
    spec.scenes = SCENES;
    spec.on_key = Some(shell::on_key);
    spec.poll = Some(|state: &mut AppState, now, tx| state.poll(now, tx));
    App::new(spec).run();
}
