use std::ffi::OsString;
use std::path::{Path, PathBuf};

use sakuban_app::args::{Asked, asked, folder};

fn given(args: &[&str]) -> Vec<OsString> {
    args.iter().map(Into::into).collect()
}

fn texts(args: &[&str]) -> Vec<String> {
    args.iter().map(|arg| (*arg).into()).collect()
}

#[test]
fn the_first_argument_says_what_to_do() {
    assert_eq!(asked(&given(&["--agent-wrapper", "run", "--snap"])), Asked::Wrapper(given(&["run", "--snap"])));
    assert_eq!(asked(&given(&["context", "intro#goals", "--chain"])), Asked::Context(texts(&["intro#goals", "--chain"])));
    assert_eq!(asked(&given(&["propose", "01.md"])), Asked::Propose(texts(&["01.md"])));
    assert_eq!(asked(&given(&["--help"])), Asked::Help);
    assert_eq!(asked(&given(&["--version"])), Asked::Version);
    assert_eq!(asked(&given(&["--snap", "a.png"])), Asked::Picture);
    for window in [&[][..], &["/work/context"], &["./propose"], &["project"], &["-psn_0_1"]] {
        assert_eq!(asked(&given(window)), Asked::Window, "{window:?}");
    }
}

#[test]
fn a_folder_is_read_from_where_the_program_was_started() {
    let cwd = Path::new("/work");
    assert_eq!(folder(&given(&["project"]), cwd), Some(PathBuf::from("/work/project")));
    assert_eq!(folder(&given(&["/other"]), cwd), Some(PathBuf::from("/other")));
    assert_eq!(folder(&given(&["-psn_0_1", "", "a"]), cwd), Some(PathBuf::from("/work/a")));
    assert_eq!(folder(&given(&["-psn_0_1"]), cwd), None);
}
