use rune::Tx;

use crate::state::{AppState, Notice, NoticeKind};

const ERROR_SECONDS: f64 = 10.0;
const INFO_SECONDS: f64 = 4.0;

pub fn notify(state: &mut AppState, tx: &mut Tx, kind: NoticeKind, text: impl Into<String>) {
    state.next_notice += 1;
    let until = tx.clock()
        + match kind {
            NoticeKind::Error => ERROR_SECONDS,
            NoticeKind::Info => INFO_SECONDS,
        };
    state.notices.push(Notice { id: state.next_notice, kind, text: text.into(), until });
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
