use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::time::Duration;

const START: &str = "__SAKUBAN_ENV_START__";
const END: &str = "__SAKUBAN_ENV_END__";
const KNOWN_SHELLS: [&str; 6] = ["zsh", "bash", "fish", "ksh", "sh", "dash"];
const ABOUT_THE_SHELL: [&str; 4] = ["PWD", "OLDPWD", "SHLVL", "_"];
const NOT_A_TERMINAL: [&str; 3] = ["", "dumb", "linux"];

pub const LONGEST_WAIT: Duration = Duration::from_secs(6);

pub type Variables = Vec<(OsString, OsString)>;

fn position(text: &[u8], sought: &[u8]) -> Option<usize> {
    text.windows(sought.len()).position(|part| part == sought)
}

pub fn parse(output: &[u8]) -> Option<Variables> {
    let start = position(output, START.as_bytes())? + START.len();
    let end = start + position(&output[start..], END.as_bytes())?;
    let variables = output[start..end]
        .split(|byte| *byte == 0)
        .filter_map(|entry| {
            let (name, value) = entry.split_at(entry.iter().position(|byte| *byte == b'=')?);
            let about_the_shell = ABOUT_THE_SHELL.iter().any(|skipped| skipped.as_bytes() == name);
            (!name.is_empty() && !about_the_shell).then(|| (text(name), text(&value[1..])))
        })
        .collect::<Variables>();
    (!variables.is_empty()).then_some(variables)
}

#[cfg(unix)]
fn text(bytes: &[u8]) -> OsString {
    use std::os::unix::ffi::OsStrExt;
    OsStr::from_bytes(bytes).to_owned()
}

#[cfg(not(unix))]
fn text(bytes: &[u8]) -> OsString {
    String::from_utf8_lossy(bytes).into_owned().into()
}

pub fn is_from_a_terminal(term: Option<&OsStr>) -> bool {
    term.is_some_and(|term| !NOT_A_TERMINAL.iter().any(|other| term == OsStr::new(other)))
}

#[cfg(unix)]
pub fn read(shell: &Path, longest: Duration) -> Option<Variables> {
    use std::io::Read;
    use std::os::fd::OwnedFd;
    use std::os::unix::net::UnixStream;
    use std::process::{Command, Stdio};
    use std::time::Instant;

    use sakuban_engine::runs::processes::{Ask, ask_group, detach};

    let name = shell.file_name()?.to_str()?;
    if !shell.is_absolute() || !KNOWN_SHELLS.contains(&name) {
        return None;
    }
    let until = Instant::now() + longest;
    let (mut told, tells) = UnixStream::pair().ok()?;
    let script = format!("printf '%s' '{START}'; /usr/bin/env -0; printf '%s' '{END}'");
    let mut command = Command::new(shell);
    command.args(["-i", "-l", "-c", &script]).stdin(Stdio::null()).stdout(Stdio::from(OwnedFd::from(tells))).stderr(Stdio::null());
    detach(&mut command);
    let mut child = command.spawn().ok()?;
    drop(command);
    let mut output = Vec::new();
    let mut part = [0; 16 * 1024];
    while position(&output, END.as_bytes()).is_none() {
        let left = until.saturating_duration_since(Instant::now());
        if left.is_zero() || told.set_read_timeout(Some(left)).is_err() {
            break;
        }
        match told.read(&mut part) {
            Ok(0) => break,
            Ok(count) => output.extend_from_slice(&part[..count]),
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
    ask_group(child.id(), Ask::Kill);
    let _ = child.wait();
    parse(&output)
}

#[cfg(not(unix))]
pub fn read(_shell: &Path, _longest: Duration) -> Option<Variables> {
    None
}

pub fn adopt() {
    let plain = std::env::var_os("SAKUBAN_DESKTOP_PLAIN_ENV").is_some();
    if plain || is_from_a_terminal(std::env::var_os("TERM").as_deref()) {
        return;
    }
    let clock = std::time::Instant::now();
    let Some(shell) = std::env::var_os("SHELL") else { return };
    let variables = read(Path::new(&shell), LONGEST_WAIT);
    if crate::debugging() {
        eprintln!("[sakuban] the login shell answered {} after {:?}", if variables.is_some() { "its environment" } else { "nothing" }, clock.elapsed());
    }
    for (name, value) in variables.unwrap_or_default() {
        set(&name, &value);
    }
}

#[allow(unsafe_code)]
fn set(name: &OsStr, value: &OsStr) {
    unsafe { std::env::set_var(name, value) }
}
