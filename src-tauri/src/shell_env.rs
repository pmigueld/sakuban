//! The environment agents are started with.
//!
//! An app opened from the Dock or a launcher gets a bare environment: no `PATH` entries for
//! Homebrew, npm or Bun, and none of what the author's shell profile sets. `claude` or `opencode`
//! would not be found, or would find different settings than in a terminal. So the helper is
//! started with what the author's login shell would have, which makes a run from the app behave
//! like a run from `sakuban` in a terminal. Nothing is stored: the values are read once, held in
//! memory and passed on.

use std::collections::HashMap;
use std::time::Duration;

const START: &str = "__SAKUBAN_ENV_START__";
const END: &str = "__SAKUBAN_ENV_END__";
const TIMEOUT: Duration = Duration::from_secs(6);
/// Shells known to take `-i -l -c`. Anything else keeps the app's own environment.
const KNOWN_SHELLS: [&str; 6] = ["zsh", "bash", "fish", "ksh", "sh", "dash"];
/// Describe the shell that printed them, not the author's setup.
const SKIPPED: [&str; 4] = ["PWD", "OLDPWD", "SHLVL", "_"];

/// Picks the variables out of what the shell printed: `NAME=value` entries separated by NUL bytes,
/// between two markers. Anything the profile itself printed lies outside the markers.
pub fn parse(output: &[u8]) -> Option<HashMap<String, String>> {
    let text = String::from_utf8_lossy(output);
    let start = text.find(START)? + START.len();
    let end = text[start..].rfind(END)? + start;
    let mut vars = HashMap::new();
    for entry in text[start..end].split('\0') {
        let Some((name, value)) = entry.split_once('=') else { continue };
        if name.is_empty() || SKIPPED.contains(&name) {
            continue;
        }
        vars.insert(name.to_string(), value.to_string());
    }
    if vars.is_empty() {
        None
    } else {
        Some(vars)
    }
}

#[cfg(unix)]
async fn from_login_shell() -> Option<HashMap<String, String>> {
    use std::process::Stdio;

    let shell = std::env::var("SHELL").ok().filter(|shell| shell.starts_with('/'))?;
    let name = std::path::Path::new(&shell).file_name()?.to_str()?;
    if !KNOWN_SHELLS.contains(&name) {
        return None;
    }
    let script = format!("printf '%s' '{START}'; /usr/bin/env -0; printf '%s' '{END}'");
    let child = tokio::process::Command::new(&shell)
        .args(["-i", "-l", "-c", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    // A profile that waits for an answer, or simply takes too long, must not hold the app up.
    let output = tokio::time::timeout(TIMEOUT, child.wait_with_output()).await.ok()?.ok()?;
    parse(&output.stdout)
}

#[cfg(not(unix))]
async fn from_login_shell() -> Option<HashMap<String, String>> {
    None // an app on Windows already gets the user's full environment
}

/// The app's own environment, overlaid with the login shell's.
pub async fn load() -> HashMap<String, String> {
    let mut env: HashMap<String, String> = std::env::vars().collect();
    if std::env::var_os("SAKUBAN_DESKTOP_PLAIN_ENV").is_none() {
        if let Some(shell) = from_login_shell().await {
            env.extend(shell);
        }
    }
    env
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_variables_between_the_markers() {
        let output = format!("welcome banner\n{START}PATH=/opt/homebrew/bin:/usr/bin\0HOME=/Users/a\0MULTI=one\ntwo\0EMPTY=\0{END}bye\n");
        let vars = parse(output.as_bytes()).unwrap();
        assert_eq!(vars["PATH"], "/opt/homebrew/bin:/usr/bin");
        assert_eq!(vars["HOME"], "/Users/a");
        assert_eq!(vars["MULTI"], "one\ntwo");
        assert_eq!(vars["EMPTY"], "");
        assert_eq!(vars.len(), 4);
    }

    #[test]
    fn leaves_out_what_only_describes_the_shell() {
        let output = format!("{START}PWD=/tmp\0OLDPWD=/\0SHLVL=2\0_=/usr/bin/env\0EDITOR=vi\0{END}");
        let vars = parse(output.as_bytes()).unwrap();
        assert_eq!(vars.keys().collect::<Vec<_>>(), vec!["EDITOR"]);
    }

    #[test]
    fn output_without_both_markers_is_not_trusted() {
        assert!(parse(b"PATH=/usr/bin\0").is_none());
        assert!(parse(format!("{START}PATH=/usr/bin\0").as_bytes()).is_none());
        assert!(parse(format!("{START}{END}").as_bytes()).is_none());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_login_shell_supplies_a_path() {
        // Skipped where there is no usable shell, as on a bare build machine.
        if let Some(vars) = from_login_shell().await {
            assert!(vars.contains_key("PATH"));
            assert!(!vars.contains_key("SHLVL"));
        }
    }
}
