use std::fs;

use sakuban_app::preferences::Preferences;

use super::support::Folder;

#[test]
fn preferences_are_there_at_the_next_start() {
    let temp = Folder::new();
    let home = temp.path.join("home");
    let preferences = Preferences::open(&home);
    assert_eq!(preferences.get("layout"), None);
    preferences.keep("layout", "wide");
    preferences.keep("layout", "narrow");
    preferences.keep("theme", "dark");
    assert_eq!(preferences.get("layout").as_deref(), Some("narrow"));
    preferences.flush();
    let again = Preferences::open(&home);
    assert_eq!((again.get("layout").as_deref(), again.get("theme").as_deref()), (Some("narrow"), Some("dark")));
    assert_eq!(fs::read_dir(&home).unwrap().count(), 1);
}

#[test]
fn two_windows_keep_each_others_preferences() {
    let temp = Folder::new();
    let (one, other) = (Preferences::open(&temp.path), Preferences::open(&temp.path));
    one.keep("a", "1");
    one.flush();
    other.keep("b", "2");
    other.flush();
    let again = Preferences::open(&temp.path);
    assert_eq!((again.get("a").as_deref(), again.get("b").as_deref()), (Some("1"), Some("2")));
}

#[test]
fn a_damaged_file_reads_as_no_preferences() {
    let temp = Folder::new();
    temp.write("preferences.json", "{ not json");
    let preferences = Preferences::open(&temp.path);
    assert_eq!(preferences.get("a"), None);
    preferences.keep("a", "1");
    preferences.flush();
    assert_eq!(Preferences::open(&temp.path).get("a").as_deref(), Some("1"));
}
