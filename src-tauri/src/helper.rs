//! The helper process: Sakuban's own local server, started by this shell for one workspace.
//!
//! The shell is the only thing that can reach it. It listens on a socket file in a folder only the
//! author can enter (a loopback port where socket files are not available), and it refuses any
//! request that does not carry a secret made up here for this launch. The secret goes to the
//! helper on standard input and stays in memory on both sides: it is never in a file, an argument
//! or the environment, which agents inherit.
//!
//! The helper stops when its standard input closes, so it cannot outlive the shell by accident.

use std::collections::HashMap;
use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Bytes, Incoming};
use hyper::client::conn::http1::{self, SendRequest};
use hyper::header::{CONTENT_TYPE, HOST};
use hyper::{Method, Request, Response};
use hyper_util::rt::TokioIo;
use serde::Deserialize;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, Command};
use tokio::sync::{oneshot, watch};

const TOKEN_HEADER: &str = "x-sakuban-token";
const START_TIMEOUT: Duration = Duration::from_secs(20);
const STOP_GRACE: Duration = Duration::from_millis(2000);
/// The largest answer the shell will hand to the page. A diff of a big change is the largest thing asked for.
const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

/// Where the helper listens.
#[derive(Clone, Debug, PartialEq)]
pub enum Endpoint {
    #[cfg(unix)]
    Unix(PathBuf),
    Tcp(u16),
}

/// Everything needed to send the helper a request. Cheap to clone; holds the secret.
#[derive(Clone)]
pub struct Link {
    endpoint: Endpoint,
    token: Arc<str>,
}

/// What the helper said about the workspace it opened.
#[derive(Clone, Debug)]
pub struct Ready {
    pub name: String,
    pub root: String,
}

pub struct Helper {
    /// Tells one helper from the next, so a late report about an old one is not mistaken for news.
    pub id: u64,
    link: Link,
    /// Held open for as long as the helper should live.
    stdin: Option<ChildStdin>,
    kill: Option<oneshot::Sender<()>>,
    exited: watch::Receiver<bool>,
    socket: Option<PathBuf>,
}

#[derive(Deserialize)]
struct Hello {
    sakuban: String,
    event: String,
    message: Option<String>,
    endpoint: Option<HelloEndpoint>,
    root: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum HelloEndpoint {
    Unix { path: String },
    Tcp { port: u16 },
}

/// A fresh secret: 32 bytes from the system, as 64 hex characters.
fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| format!("The system gave no random bytes: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// A folder only this user can enter, for the socket file.
#[cfg(unix)]
fn socket_dir() -> Result<PathBuf, String> {
    use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};

    let uid = unsafe { libc::geteuid() };
    let dir = match std::env::var_os("XDG_RUNTIME_DIR").filter(|value| !value.is_empty()) {
        Some(runtime) => PathBuf::from(runtime).join("sakuban"),
        None => std::env::temp_dir().join(format!("sakuban-{uid}")),
    };
    match std::fs::DirBuilder::new().mode(0o700).create(&dir) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(format!("Could not create {}: {error}", dir.display())),
    }
    // The folder may have been there already. It is only safe if it is really ours and closed to
    // everyone else: a shared temporary folder lets anyone put a folder or a link in our place.
    let meta = std::fs::symlink_metadata(&dir).map_err(|error| format!("Could not inspect {}: {error}", dir.display()))?;
    if !meta.file_type().is_dir() || meta.uid() != uid {
        return Err(format!("{} is not a folder owned by this user", dir.display()));
    }
    if meta.permissions().mode() & 0o077 != 0 {
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|error| format!("Could not close {} to other users: {error}", dir.display()))?;
    }
    Ok(dir)
}

#[cfg(unix)]
fn new_socket_path(id: u64) -> Result<PathBuf, String> {
    let path = socket_dir()?.join(format!("h-{}-{id}.sock", std::process::id()));
    // The system limit on a socket path is about a hundred bytes.
    if path.as_os_str().len() > 100 {
        return Err(format!("The path for the helper's socket is too long: {}", path.display()));
    }
    Ok(path)
}

impl Helper {
    /// Starts the helper for `root` and waits until it is listening.
    pub async fn start(binary: &Path, root: &Path, env: &HashMap<String, String>) -> Result<(Helper, Ready), String> {
        if !binary.is_file() {
            return Err(format!("The Sakuban helper is missing from this installation ({})", binary.display()));
        }
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let token = new_token()?;

        let mut command = Command::new(binary);
        command.arg("serve").arg("--root").arg(root);
        #[cfg(unix)]
        let socket = Some(new_socket_path(id)?);
        #[cfg(not(unix))]
        let socket: Option<PathBuf> = None;
        if let Some(path) = &socket {
            command.arg("--socket").arg(path);
        }
        // The helper is told its workspace by argument and is never started inside it. A runtime
        // looks for settings in the folder it starts in, and a workspace can be somebody else's
        // repository: nothing in it may be read as configuration for the helper itself.
        let neutral = socket.as_deref().and_then(Path::parent).map(Path::to_path_buf).unwrap_or_else(std::env::temp_dir);
        command
            .current_dir(neutral)
            .env_clear()
            .envs(env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // no console window

        let mut child = command.spawn().map_err(|error| format!("The Sakuban helper could not be started: {error}"))?;
        let mut stdin = child.stdin.take().ok_or("The helper has no standard input")?;
        let stdout = child.stdout.take().ok_or("The helper has no standard output")?;
        let stderr = child.stderr.take().ok_or("The helper has no standard error")?;

        stdin
            .write_all(format!("{token}\n").as_bytes())
            .await
            .map_err(|error| format!("The helper did not take its secret: {error}"))?;
        stdin.flush().await.map_err(|error| format!("The helper did not take its secret: {error}"))?;

        let mut lines = BufReader::new(stdout).lines();
        let hello = tokio::time::timeout(START_TIMEOUT, async {
            loop {
                match lines.next_line().await {
                    Ok(Some(line)) => {
                        if let Ok(hello) = serde_json::from_str::<Hello>(&line) {
                            if hello.sakuban == "helper" {
                                return Ok(hello);
                            }
                        }
                        eprintln!("[helper] {line}");
                    }
                    Ok(None) => return Err("The Sakuban helper stopped before it was ready".to_string()),
                    Err(error) => return Err(format!("The Sakuban helper could not be read: {error}")),
                }
            }
        })
        .await
        .unwrap_or_else(|_| Err("The Sakuban helper took too long to start".to_string()));

        let hello = match hello {
            Ok(hello) if hello.event == "ready" => hello,
            Ok(hello) => {
                let _ = child.kill().await;
                return Err(hello.message.unwrap_or_else(|| "The Sakuban helper could not start".to_string()));
            }
            Err(error) => {
                let _ = child.kill().await;
                return Err(error);
            }
        };

        // The helper says where it listens, but only the place this shell chose is believed.
        let endpoint = match (hello.endpoint, &socket) {
            #[cfg(unix)]
            (Some(HelloEndpoint::Unix { path }), Some(asked)) if Path::new(&path) == asked => Endpoint::Unix(asked.clone()),
            (Some(HelloEndpoint::Tcp { port }), None) if port != 0 => Endpoint::Tcp(port),
            _ => {
                let _ = child.kill().await;
                return Err("The Sakuban helper is not listening where it was told to".to_string());
            }
        };

        // Whatever else the helper prints is its log.
        tokio::spawn(async move {
            while let Ok(Some(line)) = lines.next_line().await {
                eprintln!("[helper] {line}");
            }
        });
        tokio::spawn(async move {
            let mut lines = BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                eprintln!("[helper] {line}");
            }
        });

        let (kill, kill_requested) = oneshot::channel::<()>();
        let (exit, exited) = watch::channel(false);
        let leftover = socket.clone();
        tokio::spawn(async move {
            tokio::select! {
                _ = child.wait() => {}
                _ = kill_requested => {
                    let _ = child.kill().await;
                }
            }
            // A helper that stops by itself removes its socket file. One that was killed could not.
            if let Some(socket) = leftover {
                let _ = std::fs::remove_file(socket);
            }
            let _ = exit.send(true);
        });

        let ready = Ready {
            name: hello.name.unwrap_or_else(|| root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()),
            root: hello.root.unwrap_or_else(|| root.to_string_lossy().into_owned()),
        };
        let helper = Helper { id, link: Link { endpoint, token: token.into() }, stdin: Some(stdin), kill: Some(kill), exited, socket };
        Ok((helper, ready))
    }

    pub fn link(&self) -> Link {
        self.link.clone()
    }

    /// Resolves when the helper process has ended, however that happened.
    pub fn exited(&self) -> watch::Receiver<bool> {
        self.exited.clone()
    }

    /// Asks the helper to stop by closing its standard input, and kills it if it does not. Agents it
    /// started are not touched: they run apart from it and the next helper picks them up.
    pub async fn stop(mut self) {
        drop(self.stdin.take());
        let mut exited = self.exited.clone();
        let graceful = tokio::time::timeout(STOP_GRACE, exited.wait_for(|done| *done)).await.is_ok();
        if !graceful {
            if let Some(kill) = self.kill.take() {
                let _ = kill.send(());
            }
            let _ = tokio::time::timeout(STOP_GRACE, exited.wait_for(|done| *done)).await;
        }
        if let Some(socket) = self.socket.take() {
            let _ = std::fs::remove_file(socket);
        }
    }
}

// ───────────────────────────── Requests ─────────────────────────────

async fn handshake<S>(stream: S) -> Result<SendRequest<Full<Bytes>>, String>
where
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let (sender, connection) = http1::handshake(TokioIo::new(stream)).await.map_err(|error| error.to_string())?;
    tokio::spawn(async move {
        let _ = connection.await;
    });
    Ok(sender)
}

async fn connect(link: &Link) -> Result<SendRequest<Full<Bytes>>, String> {
    match &link.endpoint {
        #[cfg(unix)]
        Endpoint::Unix(path) => handshake(tokio::net::UnixStream::connect(path).await.map_err(|error| error.to_string())?).await,
        Endpoint::Tcp(port) => {
            handshake(tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, *port)).await.map_err(|error| error.to_string())?).await
        }
    }
}

/// Sends one request to the helper. `path` is the path and query, already checked by the caller.
pub async fn send(link: &Link, method: Method, path: &str, body: Option<String>) -> Result<Response<Incoming>, String> {
    let mut sender = connect(link).await?;
    let mut request = Request::builder().method(method).uri(path).header(HOST, "localhost").header(TOKEN_HEADER, &*link.token);
    if body.is_some() {
        request = request.header(CONTENT_TYPE, "application/json");
    }
    let request = request.body(Full::new(Bytes::from(body.unwrap_or_default()))).map_err(|error| error.to_string())?;
    sender.send_request(request).await.map_err(|error| error.to_string())
}

/// Sends a request and reads the whole answer as text.
pub async fn fetch(link: &Link, method: Method, path: &str, body: Option<String>) -> Result<(u16, String), String> {
    let response = send(link, method, path, body).await?;
    let status = response.status().as_u16();
    let collected = Limited::new(response.into_body(), MAX_RESPONSE_BYTES)
        .collect()
        .await
        .map_err(|error| format!("The answer could not be read: {error}"))?;
    Ok((status, String::from_utf8_lossy(&collected.to_bytes()).into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_long_and_differ() {
        let a = new_token().unwrap();
        let b = new_token().unwrap();
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }

    #[cfg(unix)]
    #[test]
    fn the_socket_folder_is_closed_to_other_users() {
        use std::os::unix::fs::PermissionsExt;
        let dir = socket_dir().unwrap();
        let mode = std::fs::metadata(&dir).unwrap().permissions().mode();
        assert_eq!(mode & 0o077, 0, "{} is open to others", dir.display());
        let path = new_socket_path(7).unwrap();
        assert!(path.starts_with(&dir));
        assert!(path.as_os_str().len() <= 100);
    }
}
