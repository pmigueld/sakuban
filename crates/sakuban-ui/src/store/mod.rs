pub mod edit_session;
pub mod history;

use rune::Tx;
use sakuban_core::ServerEvent;

use crate::state::AppState;

pub fn handle_event(_state: &mut AppState, _tx: &mut Tx, _event: ServerEvent) {}
