use rune::El;
use sakuban_core::Placement;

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

pub fn placement_at(x: f32, y: f32, width: f32, height: f32) -> Placement {
    let zone = 72.0_f32.min(width * 0.28);
    if x >= width - zone {
        Placement::Child
    } else if y < height / 2.0 {
        Placement::Before
    } else {
        Placement::After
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
