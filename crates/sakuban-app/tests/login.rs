use std::ffi::OsStr;
use std::path::Path;
use std::time::{Duration, Instant};

use sakuban_app::login::{Variables, is_from_a_terminal, parse, read};

use super::support::Folder;

const START: &str = "__SAKUBAN_ENV_START__";
const END: &str = "__SAKUBAN_ENV_END__";

fn value<'a>(variables: &'a Variables, name: &str) -> Option<&'a OsStr> {
    variables.iter().find(|(known, _)| known == name).map(|(_, value)| value.as_os_str())
}

#[test]
fn reads_variables_between_the_markers() {
    let output = format!("welcome banner\n{START}PATH=/opt/homebrew/bin:/usr/bin\0HOME=/Users/a\0MULTI=one\ntwo\0EMPTY=\0{END}bye\n");
    let variables = parse(output.as_bytes()).unwrap();
    for (name, expected) in [("PATH", "/opt/homebrew/bin:/usr/bin"), ("HOME", "/Users/a"), ("MULTI", "one\ntwo"), ("EMPTY", "")] {
        assert_eq!(value(&variables, name), Some(OsStr::new(expected)));
    }
    assert_eq!(variables.len(), 4);
}

#[test]
fn leaves_out_what_only_describes_the_shell() {
    let output = format!("{START}PWD=/tmp\0OLDPWD=/\0SHLVL=2\0_=/usr/bin/env\0EDITOR=vi\0{END}");
    let names = parse(output.as_bytes()).unwrap().into_iter().map(|(name, _)| name).collect::<Vec<_>>();
    assert_eq!(names, ["EDITOR"]);
}

#[test]
fn output_without_both_markers_is_not_trusted() {
    assert!(parse(b"PATH=/usr/bin\0").is_none());
    assert!(parse(format!("{START}PATH=/usr/bin\0").as_bytes()).is_none());
    assert!(parse(format!("{START}{END}").as_bytes()).is_none());
}

#[test]
fn a_terminal_already_has_the_environment() {
    assert!(is_from_a_terminal(Some(OsStr::new("xterm-256color"))));
    for other in [None, Some(""), Some("dumb"), Some("linux")] {
        assert!(!is_from_a_terminal(other.map(OsStr::new)), "{other:?}");
    }
}

#[cfg(unix)]
fn shell(temp: &Folder, name: &str, script: &str) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = temp.write(name, script);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    path
}

#[cfg(unix)]
#[test]
fn the_shell_supplies_its_environment_and_nothing_it_leaves_running_holds_us_up() {
    let temp = Folder::new();
    let path = shell(&temp, "sh", "#!/bin/sh\necho hello\nsleep 30 &\nexport FROM_LOGIN=yes\neval \"$4\"\nsleep 30\n");
    let clock = Instant::now();
    let variables = read(&path, Duration::from_secs(20)).unwrap();
    assert!(clock.elapsed() < Duration::from_secs(10));
    assert_eq!(value(&variables, "FROM_LOGIN"), Some(OsStr::new("yes")));
    assert!(value(&variables, "PATH").is_some() && value(&variables, "SHLVL").is_none());
}

#[cfg(unix)]
#[test]
fn a_shell_that_never_answers_is_given_up() {
    let temp = Folder::new();
    let path = shell(&temp, "zsh", "#!/bin/sh\nsleep 30\n");
    let clock = Instant::now();
    assert!(read(&path, Duration::from_millis(200)).is_none());
    assert!(clock.elapsed() < Duration::from_secs(10));
}

#[test]
fn only_known_shells_are_run() {
    for shell in ["/usr/bin/true", "zsh", "", "/"] {
        assert!(read(Path::new(shell), Duration::from_secs(5)).is_none(), "{shell}");
    }
}
