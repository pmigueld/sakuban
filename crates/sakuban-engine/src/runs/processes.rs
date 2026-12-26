use std::process::{Child, Command, Stdio};
#[cfg(unix)]
use std::sync::{Mutex, PoisonError};
#[cfg(unix)]
use std::{io, thread};

use super::store::plain;
#[cfg(unix)]
use crate::process;

pub fn start_time(pid: u32, fixed_wording: bool) -> Option<String> {
    let mut command = Command::new("ps");
    command.args(["-o", "lstart=", "-p", &pid.to_string()]).stdin(Stdio::null()).stderr(Stdio::null());
    if fixed_wording {
        command.envs([("LC_ALL", "C"), ("LANG", "C"), ("TZ", "UTC")]);
    }
    let output = command.output().ok().filter(|output| output.status.success())?;
    let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!text.is_empty()).then_some(text)
}

pub fn alive(pid: u32, started: Option<&str>) -> bool {
    if !exists(pid) {
        return false;
    }
    let Some(started) = started else { return true };
    match start_time(pid, true) {
        Some(now) if now != started => start_time(pid, false).as_deref() == Some(started),
        _ => true,
    }
}

#[cfg(unix)]
pub fn exists(pid: u32) -> bool {
    let Ok(pid) = i32::try_from(pid) else { return false };
    pid > 0 && (unsafe { libc::kill(pid, 0) } == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM))
}

#[cfg(not(unix))]
pub fn exists(_pid: u32) -> bool {
    false
}

#[cfg(unix)]
pub fn detach(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    unsafe {
        command.pre_exec(|| if libc::setsid() < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
    }
}

#[cfg(not(unix))]
pub fn detach(_command: &mut Command) {}

#[cfg(unix)]
pub(crate) fn hand_down(command: &mut Command, pipe: &std::io::PipeReader) -> i32 {
    use std::os::fd::AsRawFd;
    use std::os::unix::process::CommandExt;
    let fd = pipe.as_raw_fd();
    unsafe {
        command.pre_exec(move || if libc::fcntl(fd, libc::F_SETFD, 0) < 0 { Err(std::io::Error::last_os_error()) } else { Ok(()) });
    }
    fd
}

#[cfg(not(unix))]
pub(crate) fn hand_down(_command: &mut Command, _pipe: &std::io::PipeReader) -> i32 {
    0
}

#[cfg(unix)]
pub(crate) fn spawn_once_on_record(command: &mut Command, record: impl FnOnce(u32) -> Result<(), String> + Send) -> Result<Child, String> {
    use std::io::{Read, Write};
    use std::os::fd::AsRawFd;
    use std::os::unix::process::CommandExt;

    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());

    let told = |error: io::Error| plain(&error);
    let _turn = ONE_AT_A_TIME.lock().unwrap_or_else(PoisonError::into_inner);
    let (mut born, birth) = io::pipe().map_err(told)?;
    let (word, mut go) = io::pipe().map_err(told)?;
    let (tell, own_go, wait) = (birth.as_raw_fd(), go.as_raw_fd(), word.as_raw_fd());
    unsafe {
        command.pre_exec(move || {
            let pid = libc::getpid().to_ne_bytes();
            let mut byte = 0_u8;
            libc::close(own_go);
            if libc::write(tell, pid.as_ptr().cast(), pid.len()) < 0 {
                return Err(io::Error::last_os_error());
            }
            libc::close(tell);
            loop {
                match libc::read(wait, (&raw mut byte).cast(), 1) {
                    1 => return Ok(()),
                    0 => return Err(io::Error::from_raw_os_error(libc::ECANCELED)),
                    _ if io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) => {}
                    _ => return Err(io::Error::last_os_error()),
                }
            }
        });
    }
    thread::scope(|scope| {
        let recording = scope.spawn(move || {
            let mut pid = [0; size_of::<libc::pid_t>()];
            if born.read_exact(&mut pid).is_err() {
                return Ok(());
            }
            record(u32::try_from(libc::pid_t::from_ne_bytes(pid)).unwrap_or_default())?;
            go.write_all(b"g").map_err(|error| plain(&error))
        });
        let spawned = command.spawn();
        drop(birth);
        let recorded = recording.join().unwrap_or_else(|_| Err("Sakuban made a mistake".into()));
        match (recorded, spawned) {
            (Ok(()), spawned) => spawned.map_err(told),
            (Err(why), spawned) => {
                if let Ok(mut child) = spawned {
                    ask_group(child.id(), Ask::Kill);
                    let _ = child.wait();
                }
                Err(why)
            }
        }
    })
}

#[cfg(not(unix))]
pub(crate) fn spawn_once_on_record(command: &mut Command, record: impl FnOnce(u32) -> Result<(), String> + Send) -> Result<Child, String> {
    let mut child = command.spawn().map_err(|error| plain(&error))?;
    record(child.id()).inspect_err(|_| drop(child.kill())).map(|()| child)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ask {
    Stop,
    Kill,
}

#[cfg(unix)]
pub fn ask_group(pid: u32, ask: Ask) {
    process::signal_group(pid, if ask == Ask::Stop { libc::SIGTERM } else { libc::SIGKILL });
}

#[cfg(unix)]
pub fn group_alive(pid: u32) -> bool {
    process::group_alive(pid)
}

#[cfg(not(unix))]
pub fn ask_group(_pid: u32, _ask: Ask) {}

#[cfg(not(unix))]
pub fn group_alive(_pid: u32) -> bool {
    false
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mark(u64);

#[cfg(target_os = "macos")]
pub fn mark(pid: u32) -> Option<Mark> {
    let size = i32::try_from(size_of::<libc::proc_bsdinfo>()).ok()?;
    let mut info = std::mem::MaybeUninit::<libc::proc_bsdinfo>::zeroed();
    let read = unsafe { libc::proc_pidinfo(i32::try_from(pid).ok()?, libc::PROC_PIDTBSDINFO, 0, info.as_mut_ptr().cast(), size) };
    if read != size {
        return None;
    }
    let info = unsafe { info.assume_init() };
    Some(Mark(info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec))
}

#[cfg(target_os = "linux")]
pub fn mark(pid: u32) -> Option<Mark> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let after_name = &stat[stat.rfind(')')? + 1..];
    let fields = after_name.split_whitespace().collect::<Vec<_>>();
    if fields.first() == Some(&"Z") {
        return None;
    }
    fields.get(19)?.parse().ok().map(Mark)
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub fn mark(pid: u32) -> Option<Mark> {
    exists(pid).then_some(Mark(0))
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    mark: Mark,
}

impl Process {
    pub fn started_as(pid: u32, started: Option<&str>) -> Option<Self> {
        let before = mark(pid)?;
        if !alive(pid, started) {
            return None;
        }
        (mark(pid) == Some(before)).then_some(Self { pid, mark: before })
    }

    pub fn is_running(&self) -> bool {
        mark(self.pid) == Some(self.mark)
    }

    pub fn was_replaced(&self) -> bool {
        mark(self.pid).is_some_and(|now| now != self.mark)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_process_is_known_by_its_start_time_in_either_wording() {
        let own = std::process::id();
        let fixed = start_time(own, true).unwrap();
        assert!(alive(own, None) && alive(own, Some(&fixed)));
        assert!(alive(own, start_time(own, false).as_deref()));
        assert!(!alive(own, Some("Thu Jan  1 00:00:00 1970")));
        assert_eq!(fixed.split_whitespace().count(), 5);
    }

    #[test]
    fn a_process_that_ended_is_not_running_and_never_counts_as_another() {
        let mut child = Command::new("sleep").arg("30").spawn().unwrap();
        let process = Process::started_as(child.id(), start_time(child.id(), true).as_deref()).unwrap();
        assert!(process.is_running() && !process.was_replaced());
        assert_eq!(Process::started_as(child.id(), Some("Thu Jan  1 00:00:00 1970")), None);
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(!process.is_running() && !process.was_replaced());
    }
}
