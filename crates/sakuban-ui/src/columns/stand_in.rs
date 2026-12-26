use rune::El;

use crate::document::EditorPlace;
use crate::state::AppState;
use crate::theme::Look;

pub fn shortcut_key(id: &str) -> &'static str {
    match id {
        "edit" => "Enter",
        "run" => "R",
        "more" => "M",
        _ => "",
    }
}

pub fn shortcut_keys(id: &str) -> &'static str {
    match id {
        "add-subsection" => "⌘ →",
        _ => "",
    }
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
