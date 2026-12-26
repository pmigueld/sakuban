pub use crate::incoming::{chapter_incoming, new_chapters, section_badge};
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
