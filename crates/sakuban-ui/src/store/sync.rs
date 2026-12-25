use rune::Tx;
use sakuban_core::ServerEvent;

use crate::backend::HostReply;
use crate::state::AppState;

pub fn receive_event(_state: &mut AppState, _tx: &mut Tx, _event: ServerEvent) {
    todo!()
}

pub fn handle_server_event(_state: &mut AppState, _tx: &mut Tx, _event: ServerEvent) {
    todo!()
}

pub fn set_connected(_state: &mut AppState, _tx: &mut Tx, _connected: bool) {
    todo!()
}

pub fn host_answered(_state: &mut AppState, _tx: &mut Tx, _reply: HostReply) {
    todo!()
}

pub fn load_workspace(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}

pub fn load_runs_and_agents(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}

pub fn load_incoming(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}
