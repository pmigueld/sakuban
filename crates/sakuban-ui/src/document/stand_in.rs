use rune::El;

use super::EditorPlace;
use crate::state::AppState;
use crate::theme::Look;

pub fn shortcut_key(id: &str) -> String {
    match id {
        "edit" => "Enter",
        "run" => "r",
        "more" => "m",
        _ => "",
    }
    .into()
}

pub fn shortcut_keys(id: &str) -> String {
    match id {
        "add-above" => "⌘ ⇧ Enter",
        "add-below" => "⌘ Enter",
        "add-subsection" => "⌘ →",
        "move-up" => "⌥ ↑",
        "move-down" => "⌥ ↓",
        _ => "",
    }
    .into()
}

pub fn section_badge(_state: &AppState, _look: &'static Look, _reference: &str, _place: EditorPlace) -> Option<El> {
    None
}

pub fn chapter_incoming(_state: &AppState, _look: &'static Look, _path: &str) -> Option<El> {
    None
}

pub fn new_chapters(_state: &AppState, _look: &'static Look, _place: EditorPlace) -> Option<El> {
    None
}
