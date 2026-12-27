use std::path::Path;

use rune::Tx;

use super::edit_session::has_unsaved_text;
use super::editing::settle_editing;
use super::kept_draft::take_in;
use super::notices::notify;
use super::sync::open_session;
use crate::backend::{HostReply, HostRequest};
use crate::state::{AppState, NoticeKind};

const NOT_SETTLED: &str = "The text being edited could not be saved, so no other folder was opened. The editor says why.";

#[derive(Debug, Default)]
pub(crate) enum Leaving {
    #[default]
    Nowhere,
    Asking(HostRequest),
    Entering(Ready),
    Held(Ready),
}

#[derive(Debug)]
pub(crate) struct Ready {
    folder: HostReply,
    next: Option<HostRequest>,
}

impl Ready {
    fn name(&self) -> String {
        let root = self.folder.open.as_deref().unwrap_or_default();
        Path::new(root).file_name().map_or_else(|| root.into(), |name| name.to_string_lossy().into_owned())
    }
}

pub fn open_another(state: &mut AppState, tx: &mut Tx, request: HostRequest) {
    settle_editing(state, tx, move |state, tx, closed| {
        if closed {
            state.leaving = match std::mem::take(&mut state.leaving) {
                Leaving::Nowhere | Leaving::Asking(_) => Leaving::Asking(request),
                Leaving::Entering(ready) | Leaving::Held(ready) => Leaving::Entering(Ready { next: Some(request), ..ready }),
            };
            leave_when_saved(state, tx);
        } else {
            notify(state, tx, NoticeKind::Error, NOT_SETTLED);
        }
    });
}

pub(crate) fn leave_when_saved(state: &mut AppState, tx: &mut Tx) {
    if state.is_writing() {
        return;
    }
    let unsaved = has_unsaved_text(state);
    match std::mem::take(&mut state.leaving) {
        Leaving::Nowhere => {}
        Leaving::Asking(request) if unsaved => open_another(state, tx, request),
        Leaving::Asking(request) => state.backend.host(request),
        Leaving::Entering(ready) if unsaved => save_and_enter(state, tx, ready),
        Leaving::Held(ready) if unsaved => state.leaving = Leaving::Held(ready),
        Leaving::Entering(ready) | Leaving::Held(ready) => enter(state, tx, ready),
    }
}

pub(crate) fn folder_is_ready(state: &mut AppState, tx: &mut Tx, folder: HostReply) {
    let next = match std::mem::take(&mut state.leaving) {
        Leaving::Nowhere => None,
        Leaving::Asking(request) => Some(request),
        Leaving::Entering(before) | Leaving::Held(before) => before.next,
    };
    let ready = Ready { folder, next };
    if state.host.open.is_some() { save_and_enter(state, tx, ready) } else { enter(state, tx, ready) }
}

pub(crate) fn stay_here(state: &mut AppState) {
    state.leaving = match std::mem::take(&mut state.leaving) {
        Leaving::Entering(Ready { next: Some(request), .. }) | Leaving::Held(Ready { next: Some(request), .. }) => Leaving::Asking(request),
        Leaving::Entering(_) | Leaving::Held(_) => Leaving::Nowhere,
        asked => asked,
    };
}

fn save_and_enter(state: &mut AppState, tx: &mut Tx, ready: Ready) {
    state.leaving = Leaving::Entering(ready);
    settle_editing(state, tx, |state, tx, closed| {
        if closed {
            leave_when_saved(state, tx);
            return;
        }
        state.leaving = match std::mem::take(&mut state.leaving) {
            Leaving::Entering(ready) => {
                let name = ready.name();
                let text =
                    format!("{name} is ready, but the text being edited could not be saved. Save it or discard it, and {name} opens. The editor says why.");
                notify(state, tx, NoticeKind::Error, text);
                Leaving::Held(ready)
            }
            leaving => leaving,
        };
    });
}

fn enter(state: &mut AppState, tx: &mut Tx, ready: Ready) {
    let Ready { folder: HostReply { open, opening, problem, notice, drafts, .. }, next } = ready;
    if state.host.open.is_some() {
        state.leave_workspace();
    }
    if let Some(text) = notice {
        notify(state, tx, NoticeKind::Info, text);
    }
    take_in(state, tx, drafts);
    state.host = HostReply { open, opening, problem, recent: std::mem::take(&mut state.host.recent), ..HostReply::default() };
    open_session(state, tx);
    if let Some(request) = next {
        state.backend.host(request);
    }
}
