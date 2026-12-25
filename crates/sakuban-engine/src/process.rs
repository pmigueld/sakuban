use std::ffi::OsStr;
use std::fs::File;
use std::io;
#[cfg(unix)]
use std::io::{Read, Write};
#[cfg(unix)]
use std::os::fd::{AsRawFd, OwnedFd};
use std::path::Path;
#[cfg(unix)]
use std::process::Stdio;
use std::process::{Child, Command};
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;

pub const MAX_OUTPUT: usize = 256 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Finished {
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub timed_out: bool,
    pub overflowed: bool,
}

impl Finished {
    pub fn success(&self) -> bool {
        self.code == Some(0) && !self.timed_out && !self.overflowed
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn error_text(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }
}

pub struct Run<'a> {
    pub command: Command,
    pub input: Option<&'a [u8]>,
    pub from: Option<File>,
    pub into: Option<File>,
    pub timeout: Option<Duration>,
    pub max_output: usize,
}

impl<'a> Run<'a> {
    pub fn new(program: impl AsRef<OsStr>, cwd: &Path) -> Self {
        let mut command = Command::new(program);
        command.current_dir(cwd);
        Self { command, input: None, from: None, into: None, timeout: None, max_output: MAX_OUTPUT }
    }

    pub fn args<S: AsRef<OsStr>>(mut self, args: impl IntoIterator<Item = S>) -> Self {
        self.command.args(args);
        self
    }

    pub fn env(mut self, key: &str, value: Option<&str>) -> Self {
        match value {
            Some(value) => self.command.env(key, value),
            None => self.command.env_remove(key),
        };
        self
    }

    pub fn input(mut self, input: &'a [u8]) -> Self {
        self.input = Some(input);
        self
    }

    pub fn reading(mut self, file: File) -> Self {
        self.from = Some(file);
        self
    }

    pub fn writing(mut self, file: File) -> Self {
        self.into = Some(file);
        self
    }

    pub fn timeout(mut self, timeout: Duration) -> Self {
        self.timeout = Some(timeout);
        self
    }

    #[cfg(unix)]
    pub fn finish(mut self) -> io::Result<Finished> {
        own_group(&mut self.command);
        let given = if self.input.is_some() { Stdio::piped() } else { Stdio::null() };
        let reads = self.from.take().map_or(given, Stdio::from);
        let writes = self.into.take().map_or_else(Stdio::piped, Stdio::from);
        let mut child = self.command.stdin(reads).stdout(writes).stderr(Stdio::piped()).spawn()?;
        let mut pipes = Pipes {
            stdin: child.stdin.take().map(|end| File::from(OwnedFd::from(end))),
            input: self.input.unwrap_or_default(),
            stdout: Outlet::from(child.stdout.take().map(OwnedFd::from)),
            stderr: Outlet::from(child.stderr.take().map(OwnedFd::from)),
        };
        let ending = pipes.converse(&mut child, self.max_output, self.timeout.map(|timeout| Instant::now() + timeout));
        let Pipes { stdin, stdout, stderr, .. } = pipes;
        drop(stdin);
        if !matches!(ending, Ok(Ending::Finished)) {
            kill_group(&mut child);
        }
        let status = child.wait()?;
        let ending = ending?;
        Ok(Finished {
            code: status.code(),
            stdout: stdout.kept,
            stderr: stderr.kept,
            timed_out: ending == Ending::TimedOut,
            overflowed: ending == Ending::Overflowed,
        })
    }

    #[cfg(not(unix))]
    pub fn finish(self) -> io::Result<Finished> {
        Err(io::ErrorKind::Unsupported.into())
    }
}

#[cfg(unix)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ending {
    Finished,
    TimedOut,
    Overflowed,
}

#[cfg(unix)]
struct Outlet {
    end: Option<File>,
    kept: Vec<u8>,
}

#[cfg(unix)]
impl Outlet {
    fn from(end: Option<OwnedFd>) -> Self {
        Self { end: end.map(File::from), kept: Vec::new() }
    }

    fn read_some(&mut self, limit: usize) -> io::Result<bool> {
        let Some(end) = &mut self.end else { return Ok(true) };
        let mut chunk = [0_u8; 64 * 1024];
        match end.read(&mut chunk) {
            Ok(0) => self.end = None,
            Ok(read) if self.kept.len() + read > limit => return Ok(false),
            Ok(read) => self.kept.extend_from_slice(&chunk[..read]),
            Err(error) if would_wait(&error) => {}
            Err(error) => return Err(error),
        }
        Ok(true)
    }
}

#[cfg(unix)]
struct Pipes<'a> {
    stdin: Option<File>,
    input: &'a [u8],
    stdout: Outlet,
    stderr: Outlet,
}

#[cfg(unix)]
impl Pipes<'_> {
    fn converse(&mut self, child: &mut Child, limit: usize, deadline: Option<Instant>) -> io::Result<Ending> {
        for end in [&self.stdin, &self.stdout.end, &self.stderr.end].into_iter().flatten() {
            never_wait(end)?;
        }
        let mut pause = Duration::from_millis(1);
        loop {
            self.stdin.take_if(|_| self.input.is_empty());
            let told = self.stdout.end.is_none() && self.stderr.end.is_none();
            if told && (child.try_wait()?.is_some() || deadline.is_none() && self.stdin.is_none() && child.wait().is_ok()) {
                return Ok(Ending::Finished);
            }
            let left = deadline.map(|deadline| deadline.saturating_duration_since(Instant::now()));
            if left == Some(Duration::ZERO) {
                return Ok(Ending::TimedOut);
            }
            let patience = if told { Some(left.map_or(pause, |left| left.min(pause))) } else { left };
            if told {
                pause = (pause * 2).min(Duration::from_millis(50));
            }
            let [stdin, stdout, stderr] = ready([(&self.stdin, libc::POLLOUT), (&self.stdout.end, libc::POLLIN), (&self.stderr.end, libc::POLLIN)], patience)?;
            if stdin {
                self.write_some()?;
            }
            if stdout && !self.stdout.read_some(limit)? || stderr && !self.stderr.read_some(limit)? {
                return Ok(Ending::Overflowed);
            }
        }
    }

    fn write_some(&mut self) -> io::Result<()> {
        let Some(stdin) = &mut self.stdin else { return Ok(()) };
        match stdin.write(self.input) {
            Ok(written) => self.input = &self.input[written..],
            Err(error) if would_wait(&error) => {}
            Err(error) if error.kind() == io::ErrorKind::BrokenPipe => self.stdin = None,
            Err(error) => return Err(error),
        }
        Ok(())
    }
}

#[cfg(unix)]
fn would_wait(error: &io::Error) -> bool {
    matches!(error.kind(), io::ErrorKind::WouldBlock | io::ErrorKind::Interrupted)
}

#[cfg(unix)]
fn never_wait(end: &File) -> io::Result<()> {
    let flags = unsafe { libc::fcntl(end.as_raw_fd(), libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(end.as_raw_fd(), libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(unix)]
fn ready<const N: usize>(ends: [(&Option<File>, i16); N], patience: Option<Duration>) -> io::Result<[bool; N]> {
    let mut asked = ends.map(|(end, events)| libc::pollfd { fd: end.as_ref().map_or(-1, AsRawFd::as_raw_fd), events, revents: 0 });
    let patience = patience.map_or(-1, |patience| i32::try_from(patience.as_millis() + 1).unwrap_or(i32::MAX));
    if unsafe { libc::poll(asked.as_mut_ptr(), N as libc::nfds_t, patience) } < 0 {
        let error = io::Error::last_os_error();
        return if would_wait(&error) { Ok([false; N]) } else { Err(error) };
    }
    Ok(asked.map(|end| end.revents != 0))
}

#[cfg(unix)]
pub fn own_group(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
}

#[cfg(not(unix))]
pub fn own_group(_command: &mut Command) {}

#[cfg(unix)]
pub fn signal_group(pid: u32, signal: i32) -> bool {
    let Ok(pid) = i32::try_from(pid) else { return false };
    if pid <= 1 {
        return false;
    }
    unsafe { libc::kill(-pid, signal) == 0 }
}

#[cfg(unix)]
pub fn group_alive(pid: u32) -> bool {
    let Ok(pid) = i32::try_from(pid) else { return false };
    pid > 1 && (unsafe { libc::kill(-pid, 0) } == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM))
}

fn kill_group(child: &mut Child) {
    #[cfg(unix)]
    signal_group(child.id(), libc::SIGKILL);
    let _ = child.kill();
}

#[cfg(all(test, unix))]
mod tests {
    use std::thread;

    use super::*;

    fn sh<'a>(script: &str) -> Run<'a> {
        Run::new("sh", Path::new("/")).args(["-c", script])
    }

    #[test]
    fn output_errors_and_the_exit_code_are_kept_apart() {
        let done = sh("printf out; printf err >&2; exit 3").finish().unwrap();
        assert_eq!((done.text().as_str(), done.error_text().as_str(), done.code, done.success()), ("out", "err", Some(3), false));
    }

    #[test]
    fn input_larger_than_a_pipe_comes_back_whole() {
        let input = vec![b'x'; 300_000];
        let done = sh("cat").input(&input).finish().unwrap();
        assert_eq!(done.stdout, input);
    }

    #[test]
    fn a_command_can_read_one_file_and_write_another() {
        let folder = std::env::temp_dir().join(format!("sakuban-process-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let (from, into) = (folder.join("from"), folder.join("into"));
        std::fs::write(&from, vec![b'x'; 300_000]).unwrap();
        let done = sh("tr x y; echo done >&2").reading(File::open(&from).unwrap()).writing(File::create(&into).unwrap()).finish().unwrap();
        let written = std::fs::read(&into).unwrap();
        std::fs::remove_dir_all(&folder).unwrap();
        assert_eq!((done.stdout.len(), done.error_text().as_str(), done.success()), (0, "done\n", true));
        assert!(written == vec![b'y'; 300_000]);
    }

    #[test]
    fn a_timeout_stops_everything_the_command_started() {
        let started = Instant::now();
        let done = sh("sleep 30 & echo $!; wait").timeout(Duration::from_millis(200)).finish().unwrap();
        assert!(done.timed_out && started.elapsed() < Duration::from_secs(5));
        let left = done.text().trim().parse::<i32>().unwrap();
        let gone = (0..100).any(|_| {
            thread::sleep(Duration::from_millis(10));
            unsafe { libc::kill(left, 0) != 0 }
        });
        assert!(gone);
    }

    #[test]
    fn a_command_that_closes_its_output_and_lingers_still_meets_the_timeout() {
        let done = sh("exec >&- 2>&-; sleep 30").timeout(Duration::from_millis(200)).finish().unwrap();
        assert!(done.timed_out);
    }

    #[test]
    fn output_past_the_limit_ends_the_command() {
        let mut run = sh("yes");
        run.max_output = 100_000;
        let done = run.finish().unwrap();
        assert!(done.overflowed && done.stdout.len() <= 100_000 && !done.success());
    }

    const ESCAPING: &str = "perl -e 'setpgrp(0, 0); exec \"sleep\", \"8\"'";

    fn end(done: &Finished) {
        let left = done.text().trim().parse::<i32>().unwrap();
        unsafe { libc::kill(left, libc::SIGKILL) };
    }

    #[test]
    fn a_timeout_holds_although_a_process_that_left_the_group_keeps_the_output_open() {
        let started = Instant::now();
        let done = sh(&format!("{ESCAPING} & echo $!")).timeout(Duration::from_millis(300)).finish().unwrap();
        end(&done);
        assert!(done.timed_out && started.elapsed() < Duration::from_secs(6), "{:?}", started.elapsed());
    }

    #[test]
    fn a_command_ends_although_something_it_started_keeps_its_input_open_unread() {
        let (started, input) = (Instant::now(), vec![b'x'; 1_000_000]);
        let done = sh(&format!("exec 3<&0; {ESCAPING} <&3 >/dev/null 2>&1 & echo $!")).input(&input).finish().unwrap();
        end(&done);
        assert!(done.success() && started.elapsed() < Duration::from_secs(6), "{:?}", started.elapsed());
    }

    #[test]
    fn a_timeout_holds_while_input_is_not_read() {
        let (started, input) = (Instant::now(), vec![b'x'; 1_000_000]);
        let done =
            sh(&format!("exec 3<&0; {ESCAPING} <&3 >/dev/null 2>&1 & echo $!; sleep 30")).input(&input).timeout(Duration::from_millis(500)).finish().unwrap();
        end(&done);
        assert!(done.timed_out && started.elapsed() < Duration::from_secs(6), "{:?}", started.elapsed());
    }

    #[test]
    fn input_reaches_a_command_that_closed_its_output_first() {
        let file = std::env::temp_dir().join(format!("sakuban-late-{}", std::process::id()));
        let input = vec![b'x'; 1_000_000];
        let done = sh(&format!("exec >&- 2>&-; sleep 0.2; cat > '{}'", file.display())).input(&input).finish().unwrap();
        let read = std::fs::read(&file).unwrap();
        std::fs::remove_file(&file).unwrap();
        assert!(done.success() && read == input);
    }

    #[test]
    fn input_a_command_does_not_want_is_no_error() {
        let done = sh("exec <&-; sleep 0.2; echo fine").input(&vec![b'x'; 1_000_000]).finish().unwrap();
        assert_eq!((done.text().as_str(), done.success()), ("fine\n", true));
    }

    #[test]
    fn a_pipe_that_fails_is_an_error_and_not_the_end_of_the_output() {
        let mut child = Command::new("true").stdin(Stdio::null()).spawn().unwrap();
        let broken = || Outlet { end: Some(File::open("/").unwrap()), kept: Vec::new() };
        let whole = || Outlet { end: None, kept: Vec::new() };
        for (stdout, stderr) in [(broken(), whole()), (whole(), broken())] {
            Pipes { stdin: None, input: &[], stdout, stderr }.converse(&mut child, 100, None).unwrap_err();
        }
        let unwritable = Pipes { stdin: Some(File::open("/dev/null").unwrap()), input: b"x", stdout: broken(), stderr: whole() }.write_some();
        unwritable.unwrap_err();
        child.wait().unwrap();
    }

    #[test]
    fn output_and_errors_larger_than_a_pipe_arrive_whole_while_input_is_still_being_read() {
        let input: Vec<u8> = (0..1_000_000_u32).map(|index| (index % 251) as u8).collect();
        let done = sh("tee /dev/stderr").input(&input).finish().unwrap();
        assert!(done.success() && done.stdout == input && done.stderr == input);
    }

    #[test]
    fn a_missing_program_is_an_error_and_not_an_exit_code() {
        assert!(Run::new("/no/such/program", Path::new("/")).finish().is_err());
    }
}
