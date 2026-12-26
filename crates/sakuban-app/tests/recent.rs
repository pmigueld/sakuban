use std::fs;

use sakuban_app::recent::{MOST, Recents, name_of};

use super::support::Folder;

#[test]
fn remembers_folders_most_recent_first_without_repeats() {
    let temp = Folder::new();
    let (home, recents) = (temp.path.join("home"), Recents::new(&temp.path.join("home")));
    assert!(recents.paths().is_empty());
    for name in ["a", "b", "a"] {
        let path = temp.folder(name);
        recents.remember(&path, &path);
    }
    assert_eq!(recents.paths(), [temp.path.join("a"), temp.path.join("b")].map(|path| path.to_string_lossy().into_owned()));
    let written: serde_json::Value = serde_json::from_str(&fs::read_to_string(home.join("desktop.json")).unwrap()).unwrap();
    assert_eq!(written, serde_json::json!({ "recent": [temp.path.join("a"), temp.path.join("b")] }));
    assert_eq!(fs::read_dir(home).unwrap().count(), 1);
}

#[test]
fn the_list_stays_short_and_can_be_cleared() {
    let temp = Folder::new();
    let recents = Recents::new(&temp.path);
    for number in 0..MOST + 3 {
        let path = temp.folder(&format!("p{number}"));
        recents.remember(&path, &path);
    }
    assert_eq!(recents.paths().len(), MOST);
    recents.clear();
    assert!(recents.offered().is_empty());
}

#[test]
fn a_specification_folder_is_remembered_as_its_project() {
    let temp = Folder::new();
    let (recents, spec) = (Recents::new(&temp.path), temp.folder("project/spec"));
    recents.remember(&spec, &spec);
    recents.remember(spec.parent().unwrap(), &spec);
    assert_eq!(recents.paths(), [spec.parent().unwrap().to_string_lossy()]);
}

#[test]
fn a_damaged_list_reads_as_empty() {
    let temp = Folder::new();
    for text in ["{", "[]", r#"{"recent": 3}"#, "{}"] {
        temp.write("desktop.json", text);
        assert!(Recents::new(&temp.path).paths().is_empty(), "{text}");
    }
}

#[test]
fn only_folders_that_still_exist_are_offered() {
    let temp = Folder::new();
    let (recents, here, gone) = (Recents::new(&temp.path), temp.folder("here"), temp.folder("gone"));
    recents.remember(&here, &here);
    recents.remember(&gone, &gone);
    fs::remove_dir(&gone).unwrap();
    let offered = recents.offered();
    assert_eq!(offered.len(), 1);
    assert_eq!((offered[0].id.as_str(), offered[0].name.as_str(), offered[0].path.as_str()), (here.to_str().unwrap(), "here", here.to_str().unwrap()));
    assert_eq!(recents.paths().len(), 2);
    assert_eq!(name_of("/".as_ref()), "/");
}
