use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitStatus};
use std::{env, fs, io};

use super::clock;
use super::store::{ExitInfo, plain};

pub(crate) const GO: &str = "SAKUBAN_GO";

const NEVER_TOLD_TO_START: &str = "Sakuban stopped before the agent could be started";

pub const USAGE: &str = "usage: wrapper <exit-file> <program> [args...]";

pub fn main(args: Vec<OsString>) -> i32 {
    let mut args = args.into_iter();
    let (Some(exit_file), Some(program)) = (args.next().filter(|file| !file.is_empty()), args.next().filter(|program| !program.is_empty())) else {
        eprintln!("{USAGE}");
        return 2;
    };
    let exit_file = env::current_dir().map_or_else(|_| PathBuf::from(&exit_file), |cwd| cwd.join(&exit_file));
    let go = env::var(GO).ok().and_then(|fd| fd.parse::<i32>().ok()).filter(|fd| *fd > 2);
    unix::close_inherited(go);
    if go.is_some_and(|go| !unix::told_to_start(go)) {
        record(&exit_file, ExitInfo { error: Some(NEVER_TOLD_TO_START.into()), ..ExitInfo::default() });
        return 1;
    }
    unix::pass_signals_on();
    match Command::new(&program).args(args).env_remove(GO).spawn() {
        Ok(mut child) => {
            unix::now_running(child.id());
            unix::let_go();
            let ended = unix::wait_before_reaping(child.id()).and_then(|()| child.wait());
            let (code, signal) = ended.map_or((None, None), |status| outcome(&status));
            record(&exit_file, ExitInfo { code, signal, error: None, at: None });
            code.unwrap_or(1)
        }
        Err(error) => {
            record(&exit_file, ExitInfo { error: Some(format!("{}: {}", program.to_string_lossy(), plain(&error))), ..ExitInfo::default() });
            127
        }
    }
}

fn record(file: &Path, ended: ExitInfo) {
    let mut temp = file.as_os_str().to_owned();
    temp.push(".tmp");
    let Ok(text) = serde_json::to_vec(&ExitInfo { at: Some(clock::now()), ..ended }) else { return };
    let _: io::Result<()> = fs::write(&temp, text).and_then(|()| fs::rename(&temp, file));
}

#[cfg(unix)]
pub fn outcome(status: &ExitStatus) -> (Option<i32>, Option<String>) {
    use std::os::unix::process::ExitStatusExt;
    (status.code(), status.signal().map(signal_name))
}

#[cfg(not(unix))]
pub fn outcome(status: &ExitStatus) -> (Option<i32>, Option<String>) {
    (status.code(), None)
}

#[cfg(unix)]
pub fn signal_name(signal: i32) -> String {
    let name = match signal {
        libc::SIGHUP => "SIGHUP",
        libc::SIGINT => "SIGINT",
        libc::SIGQUIT => "SIGQUIT",
        libc::SIGILL => "SIGILL",
        libc::SIGTRAP => "SIGTRAP",
        libc::SIGABRT => "SIGABRT",
        libc::SIGBUS => "SIGBUS",
        libc::SIGFPE => "SIGFPE",
        libc::SIGKILL => "SIGKILL",
        libc::SIGUSR1 => "SIGUSR1",
        libc::SIGSEGV => "SIGSEGV",
        libc::SIGUSR2 => "SIGUSR2",
        libc::SIGPIPE => "SIGPIPE",
        libc::SIGALRM => "SIGALRM",
        libc::SIGTERM => "SIGTERM",
        libc::SIGXCPU => "SIGXCPU",
        libc::SIGXFSZ => "SIGXFSZ",
        libc::SIGVTALRM => "SIGVTALRM",
        libc::SIGPROF => "SIGPROF",
        libc::SIGSYS => "SIGSYS",
        other => return format!("signal {other}"),
    };
    name.to_owned()
}

#[cfg(unix)]
mod unix {
    use std::sync::atomic::{AtomicI32, Ordering};
    use std::{env, fs, io};

    const NONE: i32 = 0;

    static CHILD: AtomicI32 = AtomicI32::new(NONE);
    static EARLY: AtomicI32 = AtomicI32::new(NONE);

    extern "C" fn pass_on(signal: i32) {
        let child = CHILD.load(Ordering::SeqCst);
        if child == NONE {
            EARLY.store(signal, Ordering::SeqCst);
        } else {
            unsafe { libc::kill(child, signal) };
        }
    }

    pub fn pass_signals_on() {
        let handler = pass_on as extern "C" fn(i32);
        for signal in [libc::SIGTERM, libc::SIGINT, libc::SIGHUP] {
            unsafe {
                let mut action = std::mem::zeroed::<libc::sigaction>();
                action.sa_sigaction = handler as usize;
                action.sa_flags = libc::SA_RESTART;
                libc::sigemptyset(&raw mut action.sa_mask);
                libc::sigaction(signal, &raw const action, std::ptr::null_mut());
            }
        }
    }

    pub fn now_running(pid: u32) {
        let pid = i32::try_from(pid).unwrap_or(NONE);
        CHILD.store(pid, Ordering::SeqCst);
        let early = EARLY.swap(NONE, Ordering::SeqCst);
        if early != NONE && pid != NONE {
            unsafe { libc::kill(pid, early) };
        }
    }

    pub fn told_to_start(go: i32) -> bool {
        let mut word = 0_u8;
        let read = loop {
            let read = unsafe { libc::read(go, (&raw mut word).cast(), 1) };
            if read >= 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                break read;
            }
        };
        unsafe { libc::close(go) };
        read == 1
    }

    pub fn close_inherited(kept: Option<i32>) {
        let Ok(open) = fs::read_dir("/dev/fd") else { return };
        let extra =
            open.flatten().filter_map(|entry| entry.file_name().to_str()?.parse::<i32>().ok()).filter(|fd| *fd > 2 && Some(*fd) != kept).collect::<Vec<_>>();
        for fd in extra {
            unsafe { libc::close(fd) };
        }
    }

    pub fn let_go() {
        let _ = env::set_current_dir("/");
        let null = unsafe { libc::open(c"/dev/null".as_ptr(), libc::O_RDWR) };
        if null < 0 {
            return;
        }
        for fd in 0..=2 {
            unsafe { libc::dup2(null, fd) };
        }
        if null > 2 {
            unsafe { libc::close(null) };
        }
    }

    pub fn wait_before_reaping(pid: u32) -> io::Result<()> {
        loop {
            let mut info = std::mem::MaybeUninit::<libc::siginfo_t>::zeroed();
            if unsafe { libc::waitid(libc::P_PID, pid, info.as_mut_ptr(), libc::WEXITED | libc::WNOWAIT) } == 0 {
                CHILD.store(NONE, Ordering::SeqCst);
                return Ok(());
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                CHILD.store(NONE, Ordering::SeqCst);
                return Err(error);
            }
        }
    }
}

#[cfg(not(unix))]
mod unix {
    pub fn pass_signals_on() {}
    pub fn now_running(_pid: u32) {}
    pub fn told_to_start(_go: i32) -> bool {
        true
    }
    pub fn close_inherited(_kept: Option<i32>) {}
    pub fn let_go() {}
    pub fn wait_before_reaping(_pid: u32) -> std::io::Result<()> {
        Ok(())
    }
}
