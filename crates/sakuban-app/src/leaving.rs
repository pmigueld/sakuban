use std::cell::RefCell;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use rune::{App, AppHandle, MessageButton, MessageDialog, MessageResult, QuitReason, QuitResponse, Tx};
use sakuban_ui::AppState;
use sakuban_ui::state::NoticeKind;
use sakuban_ui::store::{EditEvent, edit, has_unsaved_text, notify, settle_editing, unsaved_draft};

use crate::desk::Desk;

const LOOK_AGAIN: Duration = Duration::from_millis(25);
const UNSAVED: &str = "The text you are writing could not be saved.";
const UNSAVED_HOW: &str = "The editor says why. If you quit now, what you wrote there is lost.";

type Then = Box<dyn FnOnce(&mut AppState, &mut Tx, Saved)>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Saved {
    Everything,
    NotTheText,
}

thread_local! {
    static APP: RefCell<Option<AppHandle<AppState>>> = const { RefCell::new(None) };
    static WAITING: RefCell<Option<Then>> = const { RefCell::new(None) };
}

pub fn saves_before_quitting(app: App<AppState>) -> App<AppState> {
    APP.set(Some(app.handle()));
    app.on_quit_request_with_reason(quit_requested)
}

fn quit_requested(state: &mut AppState, reason: QuitReason, tx: &mut Tx) -> QuitResponse {
    if reason == QuitReason::SessionEnd || (!has_unsaved_text(state) && !state.is_writing()) {
        return QuitResponse::Quit;
    }
    save_then(state, tx, |state, tx, saved| match saved {
        Saved::Everything => tx.quit(),
        Saved::NotTheText => ask_to_lose_the_text(state, tx),
    });
    QuitResponse::Defer
}

pub fn save_then(state: &mut AppState, tx: &mut Tx, then: impl FnOnce(&mut AppState, &mut Tx, Saved) + 'static) {
    settle_editing(state, tx, move |state, tx, closed| {
        if !closed {
            then(state, tx, Saved::NotTheText);
        } else if state.is_writing() {
            WAITING.set(Some(Box::new(then)));
            if let Some(app) = APP.with_borrow(Clone::clone) {
                thread::spawn(move || look_until_written(&app));
            }
        } else {
            then(state, tx, Saved::Everything);
        }
    });
}

pub fn leave_at_once(state: &mut AppState, tx: &mut Tx, desk: &Desk, longest: Duration) -> Saved {
    let clock = Instant::now();
    settle_editing(state, tx, |_, _, _| {});
    while state.is_writing() && clock.elapsed() < longest {
        thread::sleep(Duration::from_millis(2));
        state.poll(0.0, tx);
    }
    if let Some((unsaved, replaces)) = unsaved_draft(state) {
        desk.keep_draft(state.host.opening, &unsaved, replaces);
    }
    if state.is_writing() || has_unsaved_text(state) { Saved::NotTheText } else { Saved::Everything }
}

fn look_until_written(app: &AppHandle<AppState>) {
    let (tell, told) = mpsc::channel();
    loop {
        thread::sleep(LOOK_AGAIN);
        let tell = tell.clone();
        app.update_if(move |state, tx| {
            let written = !state.is_writing();
            if written && let Some(then) = WAITING.take() {
                then(state, tx, if has_unsaved_text(state) { Saved::NotTheText } else { Saved::Everything });
            }
            let _ = tell.send(written);
            written
        });
        if told.recv_timeout(Duration::from_secs(1)) == Ok(true) {
            return;
        }
    }
}

fn ask_to_lose_the_text(state: &mut AppState, tx: &mut Tx) {
    let (keep, lose) = (MessageButton::cancel("Keep Writing"), MessageButton::destructive("Quit Without Saving"));
    match MessageDialog::warning(UNSAVED).detail(UNSAVED_HOW).button(keep).button(lose).try_show() {
        MessageResult::Clicked(1) => {
            edit(state, tx, EditEvent::Close);
            tx.quit();
        }
        MessageResult::Unsupported => {
            notify(state, tx, NoticeKind::Error, format!("{UNSAVED} Save it or discard it, then quit."));
        }
        _ => {}
    }
}
