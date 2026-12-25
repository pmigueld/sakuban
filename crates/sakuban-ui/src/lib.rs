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

use std::rc::Rc;

use rune::{App, AppSpec};

pub use backend::{Backend, Capabilities, HostReply, HostRequest, Inbound, Inbox, Opening, PICTURE_BYTES, RecentFolder, Ticket};
pub use state::AppState;

pub const WINDOW_SIZE: (f32, f32) = (1360.0, 860.0);

pub fn app(backend: Rc<dyn Backend>, inbox: Inbox) -> App<AppState> {
    let mut spec = AppSpec::new("Sakuban", WINDOW_SIZE, AppState::for_scene, |state, cx| {
        state.drawing();
        kit::root(state, cx, shell::view)
    });
    spec.min_size = Some((640.0, 420.0));
    spec.fonts = theme::fonts::FILES;
    spec.families = theme::fonts::FAMILIES;
    spec.scenes = kit::gallery::SCENES;
    spec.setup = Some(|state: &mut AppState, waker| {
        state.inbox.set_waker(waker.clone());
        state.waker = Some(waker);
    });
    spec.poll = Some(|state: &mut AppState, now, tx| state.poll(now, tx));
    App::new(spec).init(move || AppState::new(backend, inbox))
}
