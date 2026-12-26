use std::path::Path;

use sakuban_app::running::{bundle_of, claim, handed_over};

use super::support::Folder;

#[test]
fn a_second_start_with_the_same_settings_folder_is_noticed() {
    let temp = Folder::new();
    let (home, other) = (temp.path.join("home"), temp.path.join("other"));
    let (first, second, elsewhere) = (claim(&home), claim(&home), claim(&other));
    assert!(!first.taken && second.taken && !elsewhere.taken);
    drop((first, second));
    assert!(!claim(&home).taken);
}

#[test]
fn a_program_outside_a_bundle_starts_by_itself() {
    let temp = Folder::new();
    let first = claim(&temp.path);
    let second = claim(&temp.path);
    assert!(!handed_over(&first, None) && !handed_over(&second, None));
}

#[test]
fn the_bundle_is_found_from_the_program_in_it() {
    let bundle = |program: &str| bundle_of(Path::new(program));
    assert_eq!(bundle("/Applications/Sakuban.app/Contents/MacOS/sakuban").as_deref(), Some(Path::new("/Applications/Sakuban.app")));
    for outside in ["/work/target/debug/sakuban", "/work/Contents/MacOS/sakuban", "sakuban"] {
        assert_eq!(bundle(outside), None, "{outside}");
    }
}
