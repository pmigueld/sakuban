use rune::Tx;

use super::edit_session::has_unsaved_text;
use super::editing::settle_editing;
use super::notices::notify;
use crate::backend::HostRequest;
use crate::state::{AppState, NoticeKind};

const NOT_SETTLED: &str = "The text being edited could not be saved, so no other folder was opened. The editor says why.";

pub fn open_another(state: &mut AppState, tx: &mut Tx, request: HostRequest) {
    settle_editing(state, tx, move |state, tx, closed| {
        if closed {
            state.leaving = Some(request);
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
    let Some(request) = state.leaving.take() else { return };
    if has_unsaved_text(state) {
        open_another(state, tx, request);
    } else {
        state.backend.host(request);
    }
}

pub(crate) fn say_what_is_lost(state: &mut AppState, tx: &mut Tx) {
    if has_unsaved_text(state) || state.is_writing() {
        let name = state.info.as_ref().map_or("the folder that was open", |info| &info.name);
        let text = format!("Another folder opened before the last change to {name} was saved. Look at it there again.");
        notify(state, tx, NoticeKind::Error, text);
    }
}
