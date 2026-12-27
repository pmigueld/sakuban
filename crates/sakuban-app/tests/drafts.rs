use std::fs;
use std::path::PathBuf;

use sakuban_app::drafts::Drafts;
use sakuban_ui::store::{Editing, SectionDraft, UnsavedDraft};

use super::support::Folder;

fn typed(what: Editing, source: &str, body: &str) -> UnsavedDraft {
    UnsavedDraft { what, source: source.into(), draft: SectionDraft { title: "Goals — \u{201c}ours\u{201d}".into(), body: body.into() } }
}

fn section(body: &str) -> UnsavedDraft {
    typed(Editing::Section { reference: "01-intro#goals".into() }, "## Goals\r\n\r\nBe useful.", body)
}

fn chapter(base_hash: &str) -> UnsavedDraft {
    typed(Editing::Chapter { key: "part/01-intro".into(), base_hash: base_hash.into() }, "", "# All\n")
}

fn files(temp: &Folder) -> Vec<PathBuf> {
    let workspaces = fs::read_dir(temp.path.join("home/state")).into_iter().flatten().flatten();
    workspaces.flat_map(|workspace| fs::read_dir(workspace.path().join("drafts")).unwrap().flatten()).map(|file| file.path()).collect()
}

fn unsaved(drafts: &Drafts, root: &str) -> Vec<UnsavedDraft> {
    drafts.of(root.as_ref()).into_iter().map(|kept| kept.unsaved).collect()
}

#[test]
fn every_kind_of_text_comes_back_as_it_was_to_its_own_workspace() {
    let temp = Folder::new();
    let drafts = Drafts::new(&temp.path.join("home"));
    let kinds = [section("Be kind.\n\n\u{1f3b4}"), chapter("one"), chapter("two"), typed(Editing::FirstCard, "", "Begin.")];
    for draft in &kinds {
        drafts.keep("/work/a".as_ref(), draft, None).unwrap();
    }
    let kept = unsaved(&drafts, "/work/a");
    assert!(kept.len() == kinds.len() && kinds.iter().all(|draft| kept.contains(draft)), "{kept:?}");
    assert!(unsaved(&drafts, "/work/b").is_empty() && unsaved(&drafts, "/else/a").is_empty());
}

#[test]
fn a_second_text_for_the_same_place_is_kept_beside_the_first() {
    let temp = Folder::new();
    let drafts = Drafts::new(&temp.path.join("home"));
    let root = "/work/a".as_ref();
    for body in ["one", "two", "one", "two"] {
        drafts.keep(root, &section(body), None).unwrap();
    }
    assert_eq!(unsaved(&drafts, "/work/a"), [section("one"), section("two")]);

    let second = drafts.of(root).pop().unwrap().id;
    drafts.keep(root, &section("three"), Some(&second)).unwrap();
    assert_eq!(unsaved(&drafts, "/work/a"), [section("one"), section("three")]);

    let first = drafts.of(root).swap_remove(0).id;
    drafts.keep(root, &chapter("one"), Some(&first)).unwrap();
    let kept = unsaved(&drafts, "/work/a");
    assert!(kept.len() == 2 && kept.contains(&chapter("one")) && kept.contains(&section("three")), "{kept:?}");
}

#[test]
fn a_copy_is_forgotten_by_its_id_and_nothing_else_is_touched() {
    let temp = Folder::new();
    let drafts = Drafts::new(&temp.path.join("home"));
    let root = "/work/a".as_ref();
    drafts.keep(root, &section("one"), None).unwrap();
    let folder = files(&temp)[0].parent().unwrap().to_owned();
    let outside = folder.with_file_name("runs.json");
    fs::write(&outside, "{}").unwrap();
    fs::write(folder.join("broken.json"), "{").unwrap();
    for id in ["../runs", "", "..", outside.with_extension("").to_str().unwrap()] {
        drafts.forget(root, id);
    }
    assert!(outside.is_file() && drafts.of(root).len() == 1);
    drafts.forget(root, &drafts.of(root)[0].id);
    assert!(drafts.of(root).is_empty() && folder.join("broken.json").is_file());
}

#[cfg(unix)]
#[test]
fn only_the_author_can_read_a_copy() {
    use std::os::unix::fs::PermissionsExt;

    let temp = Folder::new();
    Drafts::new(&temp.path.join("home")).keep("/work/a".as_ref(), &section("one"), None).unwrap();
    let [file] = &files(&temp)[..] else { panic!("one file") };
    let mode = |path: &std::path::Path| fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode(file), mode(file.parent().unwrap())), (0o600, 0o700));
}
