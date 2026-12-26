use std::sync::Arc;

use rune::{App, AppSpec, Tx};
use sakuban_core::{SpecFile, SpecWorkspace, hash_text};
use sakuban_ui::document::{self, EditorPlace, draft_editor};
use sakuban_ui::state::{Layout, Phase, WorkspaceInfo};
use sakuban_ui::store::{self, EditEvent};
use sakuban_ui::{AppState, WINDOW_SIZE, kit, shell, theme};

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
const CARD: &str = "card";

fn open(state: &mut AppState, files: &[(&str, &str)]) {
    let files: Vec<SpecFile> =
        files.iter().map(|(path, content)| SpecFile { path: (*path).into(), content: (*content).into(), hash: hash_text(content), mtime_ms: 0.0 }).collect();
    state.info = Some(WorkspaceInfo { name: "ref-ws".into(), root: "/ref-ws".into(), spec_dir: "spec".into() });
    state.spec = Arc::new(SpecWorkspace::build(&files, None));
    state.files = files;
    state.phase = Phase::Ready;
    state.layout = Layout::Page;
    state.read_only = false;
}

fn on(state: &mut AppState, reference: &str) {
    open(state, &FILES);
    store::select(state, &mut Tx::default(), Some(reference), true);
}

fn writing(state: &mut AppState, body: &str) {
    on(state, EDITED);
    let tx = &mut Tx::default();
    store::start_editing(state, tx, EDITED);
    state.draft.body.focused = true;
    state.draft.body.replace_text(format!("{}{body}", state.draft.body.text));
    store::draft_changed(state, tx);
}

fn raw(state: &mut AppState, hash: Option<&str>) {
    open(state, &FILES);
    let tx = &mut Tx::default();
    store::open_raw_chapter(state, tx, Some("02-context"));
    state.draft.body.replace_text(format!("{}\nMore.", state.draft.body.text));
    store::draft_changed(state, tx);
    if let Some(hash) = hash {
        let mut files = state.files.clone();
        files[2].hash = hash.into();
        state.spec = Arc::new(SpecWorkspace::build(&files, None));
    }
}

fn lost(state: &mut AppState, layout: Layout) {
    writing(state, "\n\nMore.");
    lose(state, layout);
}

fn lose(state: &mut AppState, layout: Layout) {
    let left: Vec<(&str, &str)> = FILES.into_iter().filter(|(path, _)| *path != "02-context.md").collect();
    open(state, &left);
    state.layout = layout;
    state.selected = Some(SELECTED.into());
    state.scroll_nonce += 1;
}

type Scene = (&'static str, fn(&mut AppState));

const SCENES: &[Scene] = &[
    ("page", |state| on(state, SELECTED)),
    ("top", |state| open(state, &FILES)),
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
    ("links", |state| writing(state, "\n\nSee [[wor")),
    ("discard", |state| {
        writing(state, "\n\nMore.");
        store::edit(state, &mut Tx::default(), EditEvent::Escape);
    }),
    ("untitled", |state| {
        writing(state, "");
        state.draft.title.replace_text("");
        store::draft_changed(state, &mut Tx::default());
        store::edit(state, &mut Tx::default(), EditEvent::Save);
    }),
    ("raw", |state| raw(state, None)),
    ("raw-changed", |state| raw(state, Some("another"))),
    ("empty", |state| open(state, &[("01-notes.md", "Only a few words.\n"), ("02-later.md", "")])),
    ("lost", |state| lost(state, Layout::Page)),
    ("lost-columns", |state| lost(state, Layout::Columns)),
    ("lost-raw", |state| {
        raw(state, None);
        lose(state, Layout::Page);
    }),
    ("lost-refused", |state| {
        lost(state, Layout::Page);
        store::edit(state, &mut Tx::default(), EditEvent::Save);
    }),
    ("lost-question", |state| {
        lost(state, Layout::Columns);
        store::edit(state, &mut Tx::default(), EditEvent::Escape);
    }),
    (CARD, |state| {
        writing(state, "\n\nMore.");
        state.layout = Layout::Columns;
    }),
];

fn main() {
    let mut spec = AppSpec::new("Sakuban document", WINDOW_SIZE, AppState::for_scene, |state, cx| {
        kit::root(state, cx, |state, cx| {
            if state.orphaned_draft().is_some() {
                return shell::view(state, cx);
            }
            if state.layout == Layout::Page {
                return document::view(state, cx);
            }
            let look = state.look(cx);
            let editor = draft_editor(state, cx, EditorPlace::Card);
            rune::col().w_full().h_full().center().child(kit::card(look).w(330.0).px(16.0).py(14.0).child(editor))
        })
    });
    spec.fonts = theme::fonts::FILES;
    spec.families = theme::fonts::FAMILIES;
    spec.scenes = SCENES;
    spec.poll = Some(|state: &mut AppState, now, tx| state.poll(now, tx));
    App::new(spec).run();
}
