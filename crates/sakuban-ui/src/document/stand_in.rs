use rune::El;

use super::EditorPlace;
use crate::state::AppState;
use crate::theme::Look;

pub fn section_badge(_state: &AppState, _look: &'static Look, _reference: &str, _place: EditorPlace) -> Option<El> {
    None
}

pub fn chapter_incoming(_state: &AppState, _look: &'static Look, _path: &str) -> Option<El> {
    None
}

pub fn new_chapters(_state: &AppState, _look: &'static Look, _place: EditorPlace) -> Option<El> {
    None
}
