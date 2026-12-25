use rune::Tx;

use crate::state::{AppState, Then};

pub fn suggest_chapter_path(_state: &AppState, _title: &str) -> String {
    todo!()
}

pub fn create_chapter(_state: &mut AppState, _tx: &mut Tx, _title: &str, _content: Option<String>, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}

pub fn import_legacy(_state: &mut AppState, _tx: &mut Tx, _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static) {
    todo!()
}

pub fn dismiss_legacy(_state: &mut AppState, _tx: &mut Tx) {
    todo!()
}

pub fn rename_chapter(_state: &mut AppState, _tx: &mut Tx, _key: &str, _new_path: &str) {
    todo!()
}

pub fn ask_about_chapter(
    _state: &mut AppState,
    _tx: &mut Tx,
    _key: &str,
    _ask: impl FnOnce(&mut AppState, &mut Tx, Then<bool>),
    _then: impl FnOnce(&mut AppState, &mut Tx, bool) + 'static,
) {
    todo!()
}

pub fn delete_chapter(_state: &mut AppState, _tx: &mut Tx, _key: &str) {
    todo!()
}
