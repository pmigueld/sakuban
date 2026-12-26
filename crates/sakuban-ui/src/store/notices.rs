use rune::Tx;

use crate::state::{AppState, Notice, NoticeKind};

const ERROR_SECONDS: f64 = 10.0;
const INFO_SECONDS: f64 = 4.0;
const LETTERS_A_SECOND: f64 = 15.0;

pub fn notify(state: &mut AppState, tx: &mut Tx, kind: NoticeKind, text: impl Into<String>) {
    let text = text.into();
    let reading = f64::from(u32::try_from(text.chars().count()).unwrap_or(u32::MAX)) / LETTERS_A_SECOND;
    let shown = match kind {
        NoticeKind::Error => reading.max(ERROR_SECONDS),
        NoticeKind::Info => reading.max(INFO_SECONDS),
    };
    let until = tx.clock() + shown;
    state.next_notice += 1;
    state.notices.push(Notice { id: state.next_notice, kind, text, until });
    tx.wake_at(until);
}

pub fn dismiss_notice(state: &mut AppState, _tx: &mut Tx, id: u64) {
    state.notices.retain(|notice| notice.id != id);
}

pub fn expire_notices(state: &mut AppState, now: f64, _tx: &mut Tx) -> bool {
    let before = state.notices.len();
    state.notices.retain(|notice| notice.until > now);
    state.notices.len() != before
}
