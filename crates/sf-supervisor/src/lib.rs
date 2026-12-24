//! Runs the app's code, one process per app. In the Local Runtime (`stackforge dev`) that is the
//! project's own JavaScript runtime (Bun, or Node 22.18 and later) running the embedded
//! launcher, which serves the bundle's entry module on a Unix socket. The output of the process
//! comes back line by line; nothing is printed here.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};

/// The launcher, written into the host's state folder before the app starts.
pub const LAUNCHER: &str = include_str!("launcher.mjs");

/// Which stream a line of the app came on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stream {
    Stdout,
    Stderr,
}

/// How to start the app's process.
#[derive(Debug, Clone)]
pub struct Launch {
    /// The JavaScript runtime of the project (`bun` or `node`), as a path or a name on the PATH.
    pub runtime: PathBuf,
    /// The launcher file, then its arguments (the entry module).
    pub args: Vec<String>,
    pub cwd: PathBuf,
    pub env: BTreeMap<String, String>,
    /// Whether it gets the environment of this process too: on a computer, never on a server,
    /// where it may hold secrets.
    pub inherit_env: bool,
}

/// What a process gets of this one's environment in any case: where programs are, and the words
/// and the time of the machine.
const KEPT: [&str; 5] = ["PATH", "LANG", "LC_ALL", "TZ", "TMPDIR"];

/// Why the app could not start.
#[derive(Debug, thiserror::Error)]
pub enum StartError {
    #[error("cannot write the launcher to {path}: {source}")]
    Launcher {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("cannot start `{runtime}`: {source}")]
    Spawn {
        runtime: String,
        source: std::io::Error,
    },
    #[error("this version of the app is being replaced")]
    Retired,
    #[error("the app exited before it was ready ({0})")]
    Exited(String),
    #[error("the app did not listen on {0} within {1:?}")]
    NotReady(PathBuf, Duration),
}

/// Writes the launcher into `dir` and gives its path.
///
/// # Errors
/// When the file cannot be written.
pub fn write_launcher(dir: &Path) -> Result<PathBuf, StartError> {
    let path = dir.join("launcher.mjs");
    std::fs::write(&path, LAUNCHER).map_err(|source| StartError::Launcher {
        path: path.clone(),
        source,
    })?;
    Ok(path)
}

/// A running app process.
pub struct AppProcess {
    child: Child,
    /// Nothing is written there: it closes when this process dies, however it dies, and the
    /// launcher then exits. Kept apart from `child`, whose `wait` would close it.
    alive: Option<ChildStdin>,
}

impl AppProcess {
    /// Starts the process and forwards each line it writes to `on_line`.
    ///
    /// # Errors
    /// When the runtime cannot be started.
    pub fn start(
        launch: &Launch,
        on_line: impl Fn(Stream, String) + Send + Sync + Clone + 'static,
    ) -> Result<Self, StartError> {
        let mut command = Command::new(&launch.runtime);
        command
            .args(&launch.args)
            .current_dir(&launch.cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        if !launch.inherit_env {
            command.env_clear();
            command.envs(KEPT.iter().filter_map(|k| Some((k, std::env::var_os(k)?))));
        }
        command.envs(&launch.env).env("STACKFORGE_PARENT_PIPE", "1");
        let mut child = command.spawn().map_err(|source| StartError::Spawn {
            runtime: launch.runtime.display().to_string(),
            source,
        })?;
        let alive = child.stdin.take();
        if let Some(out) = child.stdout.take() {
            let on_line = on_line.clone();
            tokio::spawn(async move {
                let mut lines = BufReader::new(out).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    on_line(Stream::Stdout, line);
                }
            });
        }
        if let Some(err) = child.stderr.take() {
            tokio::spawn(async move {
                let mut lines = BufReader::new(err).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    on_line(Stream::Stderr, line);
                }
            });
        }
        Ok(Self { child, alive })
    }

    #[must_use]
    pub fn pid(&self) -> Option<u32> {
        self.child.id()
    }

    /// The exit status as text when the process has exited by itself, `None` while it runs.
    pub fn exited(&mut self) -> Option<String> {
        match self.child.try_wait() {
            Ok(Some(status)) => Some(status.to_string()),
            Ok(None) => None,
            Err(error) => Some(error.to_string()),
        }
    }

    /// Waits until the app accepts connections on `socket`, or exits, or `timeout` passes.
    ///
    /// # Errors
    /// When the process exits first or the time is up.
    pub async fn wait_ready(&mut self, socket: &Path, timeout: Duration) -> Result<(), StartError> {
        let deadline = tokio::time::Instant::now() + timeout;
        loop {
            if let Ok(Some(status)) = self.child.try_wait() {
                return Err(StartError::Exited(status.to_string()));
            }
            if connect(socket).await {
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(StartError::NotReady(socket.to_path_buf(), timeout));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }

    /// Waits for the process to exit, and gives its status as text.
    pub async fn wait(&mut self) -> String {
        match self.child.wait().await {
            Ok(status) => status.to_string(),
            Err(error) => error.to_string(),
        }
    }

    /// Stops the process: its input closes, which the launcher takes as the end (no signal, which
    /// needs a program that a small container lacks), then a kill after `grace`.
    pub async fn stop(mut self, grace: Duration) {
        drop(self.alive.take());
        if tokio::time::timeout(grace, self.child.wait()).await.is_ok() {
            return;
        }
        let _killed = self.child.kill().await;
    }
}

/// The path the launcher answers itself, before the app's code: the watchdog's probe. A blocked
/// event loop leaves it unanswered.
pub const PING_PATH: &str = "/__stackforge/ping";

/// Asks the launcher on `socket` whether its event loop still turns: `true` when it answers
/// `200` within `timeout`.
pub async fn ping(socket: &Path, timeout: Duration) -> bool {
    tokio::time::timeout(timeout, ping_once(socket))
        .await
        .unwrap_or(false)
}

#[cfg(unix)]
async fn ping_once(socket: &Path) -> bool {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let Ok(mut stream) = tokio::net::UnixStream::connect(socket).await else {
        return false;
    };
    let request =
        format!("GET {PING_PATH} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
    if stream.write_all(request.as_bytes()).await.is_err() {
        return false;
    }
    let mut head = [0_u8; 12];
    stream.read_exact(&mut head).await.is_ok() && head.ends_with(b" 200")
}

#[cfg(not(unix))]
async fn ping_once(_socket: &Path) -> bool {
    false
}

#[cfg(unix)]
async fn connect(socket: &Path) -> bool {
    tokio::net::UnixStream::connect(socket).await.is_ok()
}

#[cfg(not(unix))]
async fn connect(_socket: &Path) -> bool {
    false
}

pub mod slot;
