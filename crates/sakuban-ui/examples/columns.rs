use std::sync::Arc;

use rune::{App, AppSpec, Tx};
use sakuban_core::{Run, SpecFile, SpecWorkspace, hash_text};
use sakuban_ui::kit::gallery::Scene;
use sakuban_ui::state::{Phase, WorkspaceInfo};
use sakuban_ui::store::{self, EditEvent};
use sakuban_ui::{AppState, WINDOW_SIZE, document, kit, shell, theme};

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
const EDITED: &str = "02-context#scope";

fn open(state: &mut AppState, files: &[(&str, &str)]) {
    let files: Vec<SpecFile> =
        files.iter().map(|(path, content)| SpecFile { path: (*path).into(), content: (*content).into(), hash: hash_text(content), mtime_ms: 0.0 }).collect();
    state.info = Some(WorkspaceInfo { name: "ref-ws".into(), root: "/ref-ws".into(), spec_dir: "spec".into() });
    state.spec = Arc::new(SpecWorkspace::build(&files, None));
    state.files = files;
    state.phase = Phase::Ready;
    state.read_only = false;
}

fn on(state: &mut AppState, reference: &str) {
    open(state, &FILES);
    let runs = std::env::var("SAKUBAN_SCENE_RUNS").ok().and_then(|path| std::fs::read_to_string(path).ok());
    let runs: Vec<Run> = runs.and_then(|runs| serde_json::from_str(&runs).ok()).unwrap_or_default();
    state.runs = runs.into_iter().map(Arc::new).collect();
    store::select(state, &mut Tx::default(), Some(reference), true);
}

fn writing(state: &mut AppState, more: &str) {
    on(state, EDITED);
    let tx = &mut Tx::default();
    store::start_editing(state, tx, EDITED);
    state.draft.body.focused = true;
    state.draft.body.replace_text(format!("{}{more}", state.draft.body.text));
    store::draft_changed(state, tx);
}

const SCENES: &[Scene] = &[
    ("first", |state| open(state, &FILES)),
    ("selected", |state| on(state, SELECTED)),
    ("reading", |state| {
        on(state, SELECTED);
        state.read_only = true;
    }),
    ("context", |state| {
        on(state, SELECTED);
        state.context_highlight = true;
    }),
    ("menu", |state| {
        on(state, SELECTED);
        state.open_popup(document::SECTION_ACTIONS);
    }),
    ("editing", |state| writing(state, "")),
    ("discard", |state| {
        writing(state, "\n\nMore.");
        store::edit(state, &mut Tx::default(), EditEvent::Escape);
    }),
    ("opening", |state| {
        open(state, &[("01-notes.md", "Only a *few* words.\n"), ("02-later.md", ""), ("03-one.md", "Before it.\n\n# One\n\nWords.\n\n## Two\n\nMore.\n")])
    }),
    ("waiting", |state| open(state, &[])),
    ("waiting-reading", |state| {
        open(state, &[]);
        state.read_only = true;
    }),
];

fn main() {
    let mut spec = AppSpec::new("Sakuban columns", WINDOW_SIZE, AppState::for_scene, |state, cx| {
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
