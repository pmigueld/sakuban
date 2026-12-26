use xtask::linux::{date, newest_glibc};
#[cfg(unix)]
use {crate::support::Scratch, xtask::bundle::Plan, xtask::host::Repository, xtask::linux::tree};

#[test]
fn the_newest_glibc_a_program_names_is_the_one_it_needs() {
    assert_eq!(newest_glibc(b"\0GLIBC_2.17\0x\0GLIBC_2.34\0GLIBC_2.4\0GLIBC_2.9"), Some((2, 34)));
    assert_eq!(newest_glibc(b"nothing"), None);
}

#[test]
fn a_date_is_written_as_the_software_centres_read_it() {
    for (seconds, expected) in [(0, "1970-01-01"), (951_782_400, "2000-02-29"), (1_798_243_200, "2026-12-26"), (1_798_761_599, "2026-12-31")] {
        assert_eq!(date(seconds), expected);
    }
}

#[cfg(unix)]
#[test]
fn every_installed_file_is_named_by_the_rpm_and_the_licences_are_among_them() {
    fn walk(folder: &std::path::Path, found: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(folder).unwrap().flatten() {
            if entry.path().is_dir() { walk(&entry.path(), found) } else { found.push(entry.path()) }
        }
    }
    let linux = Scratch::new();
    let repository = Repository::find().unwrap();
    let (binary, stage) = (linux.write("sakuban", "program"), linux.folder.join("stage"));
    let plan = Plan { repository: &repository, version: "1.2.3".into(), arch: "aarch64".into(), binary, stage, notices: "Theirs.".into() };
    let root = linux.folder.join("tree");
    tree(&plan, &root).unwrap();
    assert_eq!(linux.read("tree/usr/share/doc/sakuban/third-party.txt"), "Theirs.");

    let spec =
        std::fs::read_to_string(repository.packaging("linux/sakuban.spec")).unwrap().replace("%{_bindir}", "usr/bin").replace("%{_datadir}", "usr/share");
    let named = spec.split("%files\n").nth(1).unwrap().lines().collect::<Vec<_>>();
    let mut files = Vec::new();
    walk(&root, &mut files);
    for file in files {
        let file = file.strip_prefix(&root).unwrap().to_str().unwrap();
        let covers = |pattern: &&str| {
            let parts = pattern.split('*').collect::<Vec<_>>();
            file.starts_with(parts[0]) && parts.iter().all(|part| file.contains(part))
        };
        assert!(named.iter().any(covers), "{file} is not in the spec");
    }
}
