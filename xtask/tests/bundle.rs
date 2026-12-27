use xtask::bundle::{Format, Wish, wish};
use xtask::host::{Repository, locked_version};
use xtask::run::filled;

fn args(args: &[&str]) -> Vec<String> {
    args.iter().map(|arg| (*arg).into()).collect()
}

#[test]
fn everything_this_system_can_make_is_made_unless_less_is_asked_for() {
    assert_eq!(wish(&[], &Format::MACOS).unwrap().formats, Format::MACOS);
    let asked = args(&["--format", "deb,appimage", "--target", "x86_64-unknown-linux-gnu", "--binary", "/a"]);
    let expected = Wish { formats: vec![Format::Deb, Format::AppImage], target: Some("x86_64-unknown-linux-gnu".into()), binary: Some("/a".into()) };
    assert_eq!(wish(&asked, &Format::LINUX), Ok(expected));
    assert_eq!(wish(&args(&["--format", "deb"]), &Format::MACOS), Err("deb cannot be made here; this system makes app, zip, dmg".into()));
    assert!(wish(&args(&["--format"]), &Format::LINUX).is_err());
    assert!(wish(&args(&["--sign", "a"]), &Format::LINUX).is_err());
}

#[test]
fn every_blank_in_the_packaging_files_is_filled() {
    let repository = Repository::find().unwrap();
    let values = ["VERSION", "MACOS", "DATE", "ARCH", "SIZE", "GLIBC", "TREE"].map(|name| (name, "1"));
    for name in ["macos/Info.plist", "linux/control", "linux/sakuban.spec", "linux/app.sakuban.desktop.metainfo.xml"] {
        let text = std::fs::read_to_string(repository.packaging(name)).unwrap();
        let after = filled(&text, &values);
        assert!(after != text && !after.contains('@') || after.matches('@').count() == after.matches("pmigueld@users").count(), "{name}");
    }
}

#[test]
fn a_locked_version_is_read_from_the_lock_file() {
    let lock = "[[package]]\nname = \"wasm-bindgen-macro\"\nversion = \"9\"\n\n[[package]]\nname = \"wasm-bindgen\"\nversion = \"0.2.1\"\n";
    assert_eq!(locked_version(lock, "wasm-bindgen").as_deref(), Some("0.2.1"));
    assert_eq!(locked_version(lock, "other"), None);
}
