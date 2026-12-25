use std::ffi::OsStr;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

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

    pub fn finish(mut self) -> io::Result<Finished> {
        own_group(&mut self.command);
        let given = if self.input.is_some() { Stdio::piped() } else { Stdio::null() };
        let reads = self.from.take().map_or(given, Stdio::from);
        let writes = self.into.take().map_or_else(Stdio::piped, Stdio::from);
        let mut child = self.command.stdin(reads).stdout(writes).stderr(Stdio::piped()).spawn()?;
        let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let (input, limit, deadline) = (self.input, self.max_output, self.timeout.map(|timeout| Instant::now() + timeout));
        thread::scope(|scope| {
            if let (Some(mut stdin), Some(input)) = (stdin, input) {
                scope.spawn(move || {
                    let _ = stdin.write_all(input);
                });
            }
            let (done, ended) = mpsc::channel();
            let (out_done, err_done) = (done.clone(), done);
            let out = scope.spawn(move || collect(stdout, limit, &out_done));
            let err = scope.spawn(move || collect(stderr, limit, &err_done));
            let (mut timed_out, mut overflowed) = (false, false);
            for _ in 0..2 {
                let message = match deadline {
                    Some(at) => ended.recv_timeout(at.saturating_duration_since(Instant::now())).map_err(|_| ()),
                    None => ended.recv().map_err(|_| ()),
                };
                match message {
                    Ok(true) => {}
                    Ok(false) => overflowed = true,
                    Err(()) => timed_out = true,
                }
                if timed_out || overflowed {
                    kill_group(&mut child);
                    break;
                }
            }
            if !timed_out && !overflowed {
                timed_out = !wait_until(&mut child, deadline)?;
                if timed_out {
                    kill_group(&mut child);
                }
            }
            let status = child.wait()?;
            Ok(Finished { code: status.code(), stdout: out.join().unwrap_or_default(), stderr: err.join().unwrap_or_default(), timed_out, overflowed })
        })
    }
}

fn collect(from: Option<impl Read>, limit: usize, done: &mpsc::Sender<bool>) -> Vec<u8> {
    let mut kept = Vec::new();
    let Some(mut from) = from else {
        let _ = done.send(true);
        return kept;
    };
    let mut chunk = [0_u8; 16 * 1024];
    loop {
        match from.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) if kept.len() + read > limit => {
                let _ = done.send(false);
                return kept;
            }
            Ok(read) => kept.extend_from_slice(&chunk[..read]),
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
    let _ = done.send(true);
    kept
}

fn wait_until(child: &mut Child, deadline: Option<Instant>) -> io::Result<bool> {
    let Some(deadline) = deadline else {
        child.wait()?;
        return Ok(true);
    };
    let mut pause = Duration::from_millis(1);
    loop {
        if child.try_wait()?.is_some() {
            return Ok(true);
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Ok(false);
        }
        thread::sleep(pause.min(left));
        pause = (pause * 2).min(Duration::from_millis(50));
    }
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
    use super::*;

    fn sh(script: &str) -> Run<'static> {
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

    #[test]
    fn a_missing_program_is_an_error_and_not_an_exit_code() {
        assert!(Run::new("/no/such/program", Path::new("/")).finish().is_err());
    }
}
