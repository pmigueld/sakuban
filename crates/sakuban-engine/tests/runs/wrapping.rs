use std::fs::{self, File};
use std::io::Read;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Command, Stdio};

use sakuban_engine::runs::processes::{Ask, ask_group, exists, group_alive};
use serde_json::Value;

use super::bench::{STAND_IN, read_json, wait, wait_until};
use crate::files::support::{Folder, names_in};

fn wrapped(folder: &Folder, program: &[&str]) -> Command {
    let mut command = Command::new(STAND_IN);
    command.arg("wrapper").arg(folder.join("exit.json")).args(program).current_dir(folder.path());
    command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0);
    command
}

fn recorded(folder: &Folder) -> Value {
    wait("the exit to be recorded", || read_json(&folder.join("exit.json")))
}

fn pid_in(file: &Path) -> u32 {
    wait("a pid", || fs::read_to_string(file).ok()?.trim().parse().ok())
}

fn signal(pid: u32, signal: i32) {
    unsafe { libc::kill(i32::try_from(pid).unwrap(), signal) };
}

#[test]
fn how_a_program_ended_is_recorded_with_when() {
    for (script, code, name) in [("exit 0", Some(0), None), ("exit 7", Some(7), None), ("kill -KILL $$", None, Some("SIGKILL"))] {
        let folder = Folder::new();
        let status = wrapped(&folder, &["/bin/sh", "-c", script]).status().unwrap();
        assert_eq!(status.code(), Some(code.unwrap_or(1)));
        let exit = recorded(&folder);
        assert_eq!((exit["code"].as_i64(), exit["signal"].as_str(), exit.get("error")), (code.map(i64::from), name, None));
        assert!(sakuban_engine::runs::clock::parse(exit["at"].as_str().unwrap()).is_some());
        assert_eq!(names_in(folder.path()), ["exit.json"]);
    }
    let folder = Folder::new();
    assert_eq!(wrapped(&folder, &["/no/such/program"]).status().unwrap().code(), Some(127));
    assert!(recorded(&folder)["error"].as_str().unwrap().starts_with("/no/such/program: "));
}

#[test]
fn signals_are_passed_on_and_the_ending_the_program_chose_is_recorded() {
    for (name, number) in [("TERM", libc::SIGTERM), ("INT", libc::SIGINT), ("HUP", libc::SIGHUP)] {
        let folder = Folder::new();
        let script = format!("trap 'exit 5' {name}; echo $$ > pid.tmp; mv pid.tmp pid; while :; do sleep 0.02; done");
        let mut wrapper = wrapped(&folder, &["/bin/sh", "-c", &script]).spawn().unwrap();
        let program = pid_in(&folder.join("pid"));
        signal(wrapper.id(), number);
        assert_eq!(wrapper.wait().unwrap().code(), Some(5), "{name}");
        assert_eq!(recorded(&folder)["code"], 5);
        assert!(!exists(program));
    }
}

#[test]
fn a_signal_at_any_moment_of_the_start_leaves_nothing_running() {
    for round in 0..40 {
        let folder = Folder::new();
        let mut wrapper = wrapped(&folder, &["/bin/sh", "-c", "exec sleep 60"]).spawn().unwrap();
        let pid = wrapper.id();
        std::thread::sleep(std::time::Duration::from_micros(round * 250));
        signal(pid, libc::SIGTERM);
        assert!(!wrapper.wait().unwrap().success());
        wait_until("the program to be gone too", || !group_alive(pid));
    }
}

#[test]
fn neither_files_nor_folders_of_the_app_are_held_open() {
    let folder = Folder::new();
    let (mut inherited, given) = std::io::pipe().unwrap();
    let fd = std::os::fd::AsRawFd::as_raw_fd(&given);
    let mut command = wrapped(&folder, &["/bin/sh", "-c", "exec > /dev/null 2>&1; echo $$ > pid.tmp; mv pid.tmp pid; exec sleep 60"]);
    unsafe { command.pre_exec(move || if libc::fcntl(fd, libc::F_SETFD, 0) < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }) };
    let mut wrapper = command.stdout(Stdio::piped()).spawn().unwrap();
    drop((command, given));
    let mut rest = Vec::new();
    inherited.read_to_end(&mut rest).unwrap();
    wrapper.stdout.take().unwrap().read_to_end(&mut rest).unwrap();
    assert!(rest.is_empty());
    pid_in(&folder.join("pid"));
    assert!(exists(wrapper.id()));
    #[cfg(target_os = "macos")]
    {
        let listed = Command::new("/usr/sbin/lsof").args(["-a", "-p", &wrapper.id().to_string(), "-d", "cwd,0-255", "-Fn"]).output().unwrap();
        let listed = String::from_utf8_lossy(&listed.stdout).into_owned();
        let names = listed.lines().filter_map(|line| line.strip_prefix('n')).collect::<Vec<_>>();
        assert!(!names.is_empty() && names.iter().all(|name| ["/", "/dev/null"].contains(name)), "{names:?}");
    }
    #[cfg(target_os = "linux")]
    assert_eq!(fs::read_link(format!("/proc/{}/cwd", wrapper.id())).unwrap(), Path::new("/"));
    ask_group(wrapper.id(), Ask::Kill);
    wrapper.wait().unwrap();
}

#[test]
fn nothing_starts_when_the_app_is_gone_before_it_gave_the_word() {
    for word in [false, true] {
        let folder = Folder::new();
        let (waits, mut go) = std::io::pipe().unwrap();
        let fd = std::os::fd::AsRawFd::as_raw_fd(&waits);
        let mut command = wrapped(&folder, &["/bin/sh", "-c", "echo \"${SAKUBAN_GO:-unset}\" > started"]);
        command.env("SAKUBAN_GO", fd.to_string());
        unsafe { command.pre_exec(move || if libc::fcntl(fd, libc::F_SETFD, 0) < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) }) };
        let mut wrapper = command.spawn().unwrap();
        assert!(!folder.join("started").exists() && wrapper.try_wait().unwrap().is_none());
        if word {
            std::io::Write::write_all(&mut go, b"g").unwrap();
        }
        drop(go);
        assert_eq!(wrapper.wait().unwrap().success(), word);
        assert_eq!(fs::read_to_string(folder.join("started")).ok().as_deref(), word.then_some("unset\n"));
        assert_eq!(recorded(&folder).get("error").is_some(), !word);
    }
    drop(File::open("/dev/null"));
}
