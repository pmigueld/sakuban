use xtask::host::Repository;
use xtask::release::{MacFiles, complete, files, notes};

use crate::support::{Said, Scratch};

fn found(mac: MacFiles) -> Vec<(String, u64)> {
    files("1.2.3", mac).into_iter().map(|name| (name, 9)).collect()
}

#[test]
fn a_release_is_every_package_for_both_architectures_and_the_web_editor() {
    let names = files("1.2.3", MacFiles::Notarised);
    let expected = [
        "Sakuban-1.2.3-macos-aarch64.zip",
        "Sakuban-1.2.3-macos-aarch64.dmg",
        "Sakuban-1.2.3-linux-aarch64.tar.gz",
        "Sakuban-1.2.3-linux-aarch64.deb",
        "Sakuban-1.2.3-linux-aarch64.rpm",
        "Sakuban-1.2.3-linux-aarch64.AppImage",
        "Sakuban-1.2.3-macos-x86_64.zip",
        "Sakuban-1.2.3-macos-x86_64.dmg",
        "Sakuban-1.2.3-linux-x86_64.tar.gz",
        "Sakuban-1.2.3-linux-x86_64.deb",
        "Sakuban-1.2.3-linux-x86_64.rpm",
        "Sakuban-1.2.3-linux-x86_64.AppImage",
        "Sakuban-1.2.3-web.tar.gz",
    ];
    assert_eq!(names, expected);
    assert_eq!(files("1.2.3", MacFiles::Unsigned)[1], "Sakuban-1.2.3-macos-aarch64-unsigned.dmg");
    for mac in [MacFiles::Notarised, MacFiles::Unsigned] {
        assert_eq!(complete("1.2.3", &found(mac)), Ok(mac));
    }
}

#[test]
fn a_file_that_is_missing_empty_or_not_expected_stops_the_release() {
    for at in 0..13 {
        let mut some = found(MacFiles::Notarised);
        let (gone, _) = some.remove(at);
        assert_eq!(complete("1.2.3", &some), Err(format!("{gone} is missing")));
        some.push((gone.clone(), 0));
        assert_eq!(complete("1.2.3", &some), Err(format!("{gone} is empty")));
    }
    let mut more = found(MacFiles::Notarised);
    more.push(("Sakuban-1.2.2-web.tar.gz".into(), 9));
    assert_eq!(complete("1.2.3", &more), Err("Sakuban-1.2.2-web.tar.gz does not belong to 1.2.3".into()));
    let mut mixed = found(MacFiles::Notarised);
    mixed[0].0 = "Sakuban-1.2.3-macos-aarch64-unsigned.zip".into();
    assert!(complete("1.2.3", &mixed).is_err());
}

#[test]
fn the_notes_say_what_an_unsigned_app_means_for_whoever_opens_it() {
    let unsigned = notes(MacFiles::Unsigned);
    for part in ["-unsigned", "Apple has not checked", "Privacy & Security", "Open Anyway", "SHA256SUMS"] {
        assert!(unsigned.contains(part), "{part}");
    }
    assert!(!notes(MacFiles::Notarised).contains("unsigned"));
}

const GITHUB: &str = r#"state=$SCRATCH/state; assets=$SCRATCH/assets
case "$1 $2" in
  "release view")
    [ -f "$state" ] || exit 1
    case "$*" in
      *isDraft*) cat "$state" ;;
      *--json\ body*) cat "$SCRATCH/body" ;;
      *--json\ assets*) for file in "$assets"/*; do [ -e "$file" ] || continue; echo "$(basename "$file") $(($(wc -c < "$file")))"; done ;;
    esac ;;
  "release create") echo true > "$state"; mkdir -p "$assets"; for arg in "$@"; do [ "${last:-}" != --notes-file ] || { cat "$arg"; echo "Generated."; } > "$SCRATCH/body"; last=$arg; done ;;
  "release edit") for arg in "$@"; do [ "${last:-}" != --notes-file ] || cat "$arg" > "$SCRATCH/body"; last=$arg; done ;;
  "release delete-asset") rm "$assets/$4" ;;
  "release upload") shift 3; for file in "$@"; do case $file in --*) ;; "${LOST:-}") ;; *) cp "$file" "$assets/" ;; esac; done ;;
esac"#;

fn draft(github: &Scratch, settings: &[(&str, &str)]) -> Said {
    github.program("gh", GITHUB);
    let script = Repository::find().unwrap().packaging("draft.sh");
    github.run(&script, &["v1.2.3", "files"], settings)
}

fn prepared(files: &[(&str, &str)], notes: &str) -> Scratch {
    let github = Scratch::new();
    for (name, text) in files {
        github.write(&format!("files/{name}"), text);
    }
    github.write("files/NOTES.md", notes);
    sum(&github);
    github
}

fn sum(github: &Scratch) {
    let script = github.write("sum.sh", "cd files && shasum -a 256 Sakuban-* > SHA256SUMS\n");
    assert!(github.run(&script, &[], &[]).well);
}

fn attached(github: &Scratch) -> Vec<String> {
    let mut names = std::fs::read_dir(github.folder.join("assets")).unwrap().map(|file| file.unwrap().file_name().into_string().unwrap()).collect::<Vec<_>>();
    names.sort();
    names
}

#[test]
fn the_draft_holds_exactly_what_the_checksums_name() {
    let unsigned = notes(MacFiles::Unsigned);
    let github = prepared(&[("Sakuban-1-a", "one"), ("Sakuban-1-b", "two")], &unsigned);
    let said = draft(&github, &[]);
    assert!(said.well, "{}", said.err);
    assert_eq!(attached(&github), ["SHA256SUMS", "Sakuban-1-a", "Sakuban-1-b"]);
    assert_eq!(github.read("body"), format!("{unsigned}Generated.\n"));

    std::fs::remove_file(github.folder.join("files/Sakuban-1-b")).unwrap();
    github.write("files/Sakuban-1-c", "three");
    github.write("files/NOTES.md", &notes(MacFiles::Notarised));
    github.write("body", &format!("A word from the author.\r\n\r\n{}Generated.\n", unsigned.replace('\n', "\r\n")));
    sum(&github);
    let said = draft(&github, &[]);
    assert!(said.well, "{}", said.err);
    assert_eq!(attached(&github), ["SHA256SUMS", "Sakuban-1-a", "Sakuban-1-c"]);
    let body = github.read("body");
    assert!(body.contains("A word from the author.") && body.contains("Generated.") && !body.contains("unsigned"), "{body}");
    assert_eq!(body.matches(notes(MacFiles::Notarised).trim()).count(), 1, "{body}");
}

#[test]
fn a_published_release_a_changed_file_and_a_lost_upload_are_refused() {
    let github = prepared(&[("Sakuban-1-a", "one")], &notes(MacFiles::Notarised));
    github.write("state", "false\n");
    github.write("assets/Sakuban-0-old", "old");
    let said = draft(&github, &[]);
    assert!(!said.well && said.err.contains("already published") && attached(&github) == ["Sakuban-0-old"], "{}", said.err);

    let github = prepared(&[("Sakuban-1-a", "one")], &notes(MacFiles::Notarised));
    github.write("files/Sakuban-1-a", "two");
    assert!(!draft(&github, &[]).well && !github.read("calls").contains("gh"));

    let github = prepared(&[("Sakuban-1-a", "one"), ("Sakuban-1-b", "two")], &notes(MacFiles::Notarised));
    let said = draft(&github, &[("LOST", "Sakuban-1-b")]);
    assert!(!said.well && said.err.contains("Sakuban-1-b"), "{}", said.err);
}
