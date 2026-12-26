#![forbid(unsafe_code)]

pub mod backend;
pub mod columns;
pub mod compare;
pub mod contents;
pub mod document;
pub mod incoming;
pub mod kit;
pub mod margin;
pub mod runs;
pub mod shell;
pub mod state;
pub mod store;
pub mod theme;

use std::path::Path;
use std::rc::Rc;

use rune::{App, AppSpec, El};

pub use backend::{Backend, Capabilities, DraftCopy, HostReply, HostRequest, Inbound, Inbox, Opening, PICTURE_BYTES, RecentFolder, Ticket};
pub use state::AppState;

pub const WINDOW_SIZE: (f32, f32) = (1360.0, 860.0);

const SCENES: &[kit::gallery::Scene] = &{
    let (kit, shell) = (kit::gallery::SCENES, shell::SCENES);
    let mut all = [kit[0]; kit::gallery::SCENES.len() + shell::SCENES.len()];
    let mut at = 0;
    while at < all.len() {
        all[at] = if at < kit.len() { kit[at] } else { shell[at - kit.len()] };
        at += 1;
    }
    all
};

fn takes_folders(state: &AppState, root: El) -> El {
    if !state.capabilities.open_folder {
        return root;
    }
    root.accepts_files(Path::is_dir).on_drop_files(|state: &mut AppState, paths, tx| {
        if let Some(folder) = paths.first() {
            store::open_another(state, tx, HostRequest::OpenFolder(folder.clone()));
        }
    })
}

pub fn app(backend: Rc<dyn Backend>, inbox: Inbox) -> App<AppState> {
    let mut spec = AppSpec::new("Sakuban", WINDOW_SIZE, AppState::for_scene, |state, cx| {
        state.drawing();
        takes_folders(state, kit::root(state, cx, shell::view))
    });
    spec.min_size = Some((640.0, 420.0));
    spec.fonts = theme::fonts::FILES;
    spec.families = theme::fonts::FAMILIES;
    spec.scenes = SCENES;
    spec.on_key = Some(shell::on_key);
    spec.setup = Some(|state: &mut AppState, waker| {
        state.inbox.set_waker(waker.clone());
        state.waker = Some(waker);
    });
    spec.poll = Some(|state: &mut AppState, now, tx| state.poll(now, tx));
    App::new(spec).on_key_capture(shell::on_key_capture).init(move || AppState::new(backend, inbox))
}
