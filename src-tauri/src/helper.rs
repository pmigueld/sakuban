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
const MAX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, PartialEq)]
pub enum Endpoint {
    #[cfg(unix)]
    Unix(PathBuf),
    Tcp(u16),
}

#[derive(Clone)]
pub struct Link {
    endpoint: Endpoint,
    token: Arc<str>,
}

#[derive(Clone, Debug)]
pub struct Ready {
    pub name: String,
    pub root: String,
}

pub struct Helper {
    pub id: u64,
    link: Link,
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

fn new_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|error| format!("The system gave no random bytes: {error}"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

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
    if path.as_os_str().len() > 100 {
        return Err(format!("The path for the helper's socket is too long: {}", path.display()));
    }
    Ok(path)
}

impl Helper {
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
        command.creation_flags(CREATE_NO_WINDOW);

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

        let endpoint = match (hello.endpoint, &socket) {
            #[cfg(unix)]
            (Some(HelloEndpoint::Unix { path }), Some(asked)) if Path::new(&path) == asked => Endpoint::Unix(asked.clone()),
            (Some(HelloEndpoint::Tcp { port }), None) if port != 0 => Endpoint::Tcp(port),
            _ => {
                let _ = child.kill().await;
                return Err("The Sakuban helper is not listening where it was told to".to_string());
            }
        };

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

    pub fn exited(&self) -> watch::Receiver<bool> {
        self.exited.clone()
    }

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

pub async fn send(link: &Link, method: Method, path: &str, body: Option<String>) -> Result<Response<Incoming>, String> {
    let mut sender = connect(link).await?;
    let mut request = Request::builder().method(method).uri(path).header(HOST, "localhost").header(TOKEN_HEADER, &*link.token);
    if body.is_some() {
        request = request.header(CONTENT_TYPE, "application/json");
    }
    let request = request.body(Full::new(Bytes::from(body.unwrap_or_default()))).map_err(|error| error.to_string())?;
    sender.send_request(request).await.map_err(|error| error.to_string())
}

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
