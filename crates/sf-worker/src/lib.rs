//! Starts the TypeScript build worker and talks to it in JSON lines (C5, `worker/1`).
//!
//! The worker is `packages/build` run on the project's own Bun: one JSON object per line on its
//! stdin and stdout, one terminal reply (`result` or `error`) per request, events in between.
//! [`Session`] speaks the protocol over any [`Transport`]: [`Process`] for a real worker, a
//! recording in the tests (`fixtures/worker/*.jsonl`, replayed from the shell's side).

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::thread;
use std::time::Duration;

use serde_json::{Map, Value, json};

/// The protocol this shell speaks.
pub const PROTOCOL: &str = "worker/1";
/// The name of the worker's bin in `@stackforge/build`'s package.json.
pub const WORKER_BIN: &str = "stackforge-build";

/// A line channel to a worker.
pub trait Transport {
    /// Writes one line (without its `\n`).
    ///
    /// # Errors
    /// When the worker no longer reads.
    fn send(&mut self, line: &str) -> std::io::Result<()>;
    /// The next line from the worker; `None` when it closed its stdout.
    ///
    /// # Errors
    /// When nothing came within `timeout`.
    fn recv(&mut self, timeout: Duration) -> std::io::Result<Option<String>>;
}

/// Why a request did not give a result.
#[derive(Debug, thiserror::Error)]
pub enum WorkerError {
    /// The worker answered with an `error` (SF5xxx, or SF5009 with the app's diagnostics).
    #[error("{code} {message}")]
    Refused {
        kind: String,
        code: String,
        message: String,
        diagnostics: Vec<Value>,
    },
    /// The worker closed its output before the reply.
    #[error("the build worker stopped before answering")]
    Exited,
    /// No reply in time.
    #[error("the build worker did not answer within {0:?}")]
    Timeout(Duration),
    /// A line that is not a worker/1 message.
    #[error("the build worker wrote a line that is not worker/1: {0}")]
    Malformed(String),
    #[error("cannot talk to the build worker: {0}")]
    Io(#[from] std::io::Error),
}

/// What the worker reports while it works.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Progress {
        phase: String,
        message: String,
        done: Option<u64>,
        total: Option<u64>,
    },
    /// A diagnostic, C6 (or its worker/1 subset).
    Diagnostic(Value),
}

/// A message from the worker, read leniently: unknown fields are ignored.
#[derive(Clone, Debug, PartialEq)]
pub enum Incoming {
    Result {
        id: u64,
        result: Value,
    },
    Error {
        id: Option<u64>,
        kind: String,
        code: String,
        message: String,
        diagnostics: Vec<Value>,
    },
    Event {
        id: Option<u64>,
        event: Event,
    },
}

impl Incoming {
    /// Parses one line from the worker.
    ///
    /// # Errors
    /// When the line is not JSON or not a worker/1 message.
    pub fn parse(line: &str) -> Result<Self, WorkerError> {
        let value: Value =
            serde_json::from_str(line).map_err(|_| WorkerError::Malformed(line.to_owned()))?;
        Self::from_value(&value).ok_or_else(|| WorkerError::Malformed(line.to_owned()))
    }

    #[must_use]
    pub fn from_value(value: &Value) -> Option<Self> {
        let text = |v: Option<&Value>| v.and_then(Value::as_str).map(str::to_owned);
        match value.get("type")?.as_str()? {
            "result" => Some(Self::Result {
                id: value.get("id")?.as_u64()?,
                result: value.get("result")?.clone(),
            }),
            "error" => {
                let error = value.get("error")?;
                Some(Self::Error {
                    id: value.get("id").and_then(Value::as_u64),
                    kind: text(error.get("kind"))?,
                    code: text(error.get("code"))?,
                    message: text(error.get("message"))?,
                    diagnostics: error
                        .get("diagnostics")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default(),
                })
            }
            "event" => {
                let event = value.get("event")?;
                let parsed = match event.get("kind")?.as_str()? {
                    "progress" => Event::Progress {
                        phase: text(event.get("phase")).unwrap_or_default(),
                        message: text(event.get("message")).unwrap_or_default(),
                        done: event.get("done").and_then(Value::as_u64),
                        total: event.get("total").and_then(Value::as_u64),
                    },
                    "diagnostic" => Event::Diagnostic(event.get("diagnostic")?.clone()),
                    _ => return None,
                };
                Some(Self::Event {
                    id: value.get("id").and_then(Value::as_u64),
                    event: parsed,
                })
            }
            _ => None,
        }
    }
}

/// The mode of a session, as `hello` says it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Mode {
    Dev,
    Build,
    Check,
}

impl Mode {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Dev => "dev",
            Self::Build => "build",
            Self::Check => "check",
        }
    }
}

/// A worker/1 session: ids, one request at a time, events to a callback.
pub struct Session<T: Transport> {
    transport: T,
    next_id: u64,
    timeout: Duration,
}

impl<T: Transport> Session<T> {
    pub const fn new(transport: T) -> Self {
        Self {
            transport,
            next_id: 1,
            timeout: Duration::from_secs(120),
        }
    }

    /// How long a request may take before [`WorkerError::Timeout`].
    #[must_use]
    pub const fn with_timeout(mut self, timeout: Duration) -> Self {
        self.timeout = timeout;
        self
    }

    pub const fn transport_mut(&mut self) -> &mut T {
        &mut self.transport
    }

    /// Sends a request of `kind` with `fields` and waits for its terminal reply.
    ///
    /// # Errors
    /// The worker's `error`, or a broken channel.
    pub fn request(
        &mut self,
        kind: &str,
        fields: Map<String, Value>,
        on_event: &mut dyn FnMut(Event),
    ) -> Result<Value, WorkerError> {
        let id = self.next_id;
        self.next_id += 1;
        let mut message = Map::new();
        message.insert("type".to_owned(), json!(kind));
        message.insert("id".to_owned(), json!(id));
        message.extend(fields);
        self.transport.send(&Value::Object(message).to_string())?;
        loop {
            let line = match self.transport.recv(self.timeout) {
                Ok(Some(line)) => line,
                Ok(None) => return Err(WorkerError::Exited),
                Err(e) if e.kind() == std::io::ErrorKind::TimedOut => {
                    return Err(WorkerError::Timeout(self.timeout));
                }
                Err(e) => return Err(e.into()),
            };
            if line.trim().is_empty() {
                continue;
            }
            match Incoming::parse(&line)? {
                Incoming::Event { event, .. } => on_event(event),
                Incoming::Result { id: got, result } if got == id => return Ok(result),
                Incoming::Error {
                    id: got,
                    kind,
                    code,
                    message,
                    diagnostics,
                } if got == Some(id) || got.is_none() => {
                    return Err(WorkerError::Refused {
                        kind,
                        code,
                        message,
                        diagnostics,
                    });
                }
                // A late reply to a cancelled request: not ours.
                Incoming::Result { .. } | Incoming::Error { .. } => {}
            }
        }
    }

    /// Sends a notification (`cancel`, `invalidate`): no reply.
    ///
    /// # Errors
    /// When the worker no longer reads.
    pub fn notify(&mut self, kind: &str, fields: Map<String, Value>) -> Result<(), WorkerError> {
        let mut message = Map::new();
        message.insert("type".to_owned(), json!(kind));
        message.extend(fields);
        Ok(self.transport.send(&Value::Object(message).to_string())?)
    }

    /// `hello`: checks the protocol and returns the worker's answer.
    ///
    /// # Errors
    /// See [`Session::request`].
    pub fn hello(
        &mut self,
        shell_version: &str,
        project_root: &str,
        mode: Mode,
    ) -> Result<Value, WorkerError> {
        let fields = object(json!({
            "protocol": PROTOCOL,
            "shell_version": shell_version,
            "project_root": project_root,
            "mode": mode.as_str(),
        }));
        self.request("hello", fields, &mut |_| {})
    }

    /// `load`: the worker runs the definitions and compares them with the skeleton.
    ///
    /// # Errors
    /// See [`Session::request`].
    pub fn load(
        &mut self,
        entry: &str,
        skeleton: &Value,
        on_event: &mut dyn FnMut(Event),
    ) -> Result<Value, WorkerError> {
        let fields = object(json!({ "entry": entry, "skeleton": skeleton }));
        self.request("load", fields, on_event)
    }

    /// `bundle`: the worker writes the bundle folder under `out_dir`.
    ///
    /// # Errors
    /// See [`Session::request`].
    pub fn bundle(
        &mut self,
        out_dir: &str,
        production: bool,
        sourcemap: bool,
        on_event: &mut dyn FnMut(Event),
    ) -> Result<Value, WorkerError> {
        let mode = if production {
            "production"
        } else {
            "development"
        };
        let fields = object(json!({ "out_dir": out_dir, "mode": mode, "sourcemap": sourcemap }));
        self.request("bundle", fields, on_event)
    }

    /// `invalidate`: files changed; a new `load` is needed.
    ///
    /// # Errors
    /// When the worker no longer reads.
    pub fn invalidate(&mut self, paths: &[String]) -> Result<(), WorkerError> {
        self.notify("invalidate", object(json!({ "paths": paths })))
    }

    /// `shutdown`: the worker answers, then stops.
    ///
    /// # Errors
    /// See [`Session::request`].
    pub fn shutdown(&mut self) -> Result<Value, WorkerError> {
        self.request("shutdown", Map::new(), &mut |_| {})
    }
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// A worker process: stdin and stdout piped, stderr to a log file (or dropped).
pub struct Process {
    child: Child,
    stdin: Option<ChildStdin>,
    lines: Receiver<std::io::Result<String>>,
}

impl Process {
    /// Starts `program args…` in `cwd`.
    ///
    /// # Errors
    /// When the program cannot start.
    pub fn spawn(
        program: &Path,
        args: &[String],
        cwd: &Path,
        stderr_log: Option<&Path>,
    ) -> std::io::Result<Self> {
        let stderr = match stderr_log {
            Some(path) => {
                if let Some(parent) = path.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                Stdio::from(std::fs::File::create(path)?)
            }
            None => Stdio::null(),
        };
        let mut child = Command::new(program)
            .args(args)
            .current_dir(cwd)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr)
            .spawn()?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| std::io::Error::other("no stdout"))?;
        let (tx, rx) = channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let end = line.is_err();
                if tx.send(line).is_err() || end {
                    break;
                }
            }
        });
        let stdin = child.stdin.take();
        Ok(Self {
            child,
            stdin,
            lines: rx,
        })
    }

    /// Stops the process if it still runs.
    pub fn kill(&mut self) {
        self.stdin = None;
        if matches!(self.child.try_wait(), Ok(None)) {
            // Best effort: it may have exited since.
            let _killed = self.child.kill();
        }
        let _status = self.child.wait();
    }
}

impl Transport for Process {
    fn send(&mut self, line: &str) -> std::io::Result<()> {
        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::BrokenPipe))?;
        stdin.write_all(line.as_bytes())?;
        stdin.write_all(b"\n")?;
        stdin.flush()
    }

    fn recv(&mut self, timeout: Duration) -> std::io::Result<Option<String>> {
        match self.lines.recv_timeout(timeout) {
            Ok(line) => line.map(Some),
            Err(RecvTimeoutError::Disconnected) => Ok(None),
            Err(RecvTimeoutError::Timeout) => Err(std::io::ErrorKind::TimedOut.into()),
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.kill();
    }
}

/// Where the worker's entry is in a project: the `stackforge-build` bin of the installed
/// `@stackforge/build`. `None` when the package is not installed.
#[must_use]
pub fn locate_entry(project_root: &Path) -> Option<PathBuf> {
    let package = project_root.join("node_modules/@stackforge/build");
    let text = std::fs::read_to_string(package.join("package.json")).ok()?;
    let json: Value = serde_json::from_str(&text).ok()?;
    let bin = match json.get("bin")? {
        Value::String(path) => path.clone(),
        bins => bins.get(WORKER_BIN)?.as_str()?.to_owned(),
    };
    let entry = package.join(bin);
    entry.is_file().then_some(entry)
}

#[cfg(test)]
mod tests {
    use super::{Event, Incoming, Mode, Session, Transport, WorkerError};
    use serde_json::Value;
    use std::collections::VecDeque;
    use std::time::Duration;

    /// A worker played from a recording: checks each line the shell sends against the next
    /// `to_worker`, then gives back the `from_worker` lines that follow it.
    struct Replay {
        name: String,
        steps: VecDeque<Value>,
        pending: VecDeque<String>,
    }

    impl Replay {
        fn open(name: &str) -> Self {
            let path = format!(
                "{}/../../fixtures/worker/valid/{name}.jsonl",
                env!("CARGO_MANIFEST_DIR")
            );
            let text = std::fs::read_to_string(path).unwrap();
            let steps = text
                .lines()
                .skip(1)
                .map(|l| serde_json::from_str(l).unwrap())
                .collect();
            Self {
                name: name.to_owned(),
                steps,
                pending: VecDeque::new(),
            }
        }

        fn done(&self) -> bool {
            self.steps.is_empty() && self.pending.is_empty()
        }
    }

    impl Transport for Replay {
        fn send(&mut self, line: &str) -> std::io::Result<()> {
            let step = self.steps.pop_front().expect("nothing more was recorded");
            let expected: Value =
                serde_json::from_str(step["to_worker"].as_str().expect("a to_worker step"))
                    .unwrap();
            let sent: Value = serde_json::from_str(line).unwrap();
            assert_eq!(sent, expected, "{}", self.name);
            while let Some(next) = self.steps.front() {
                let Some(reply) = next.get("from_worker") else {
                    break;
                };
                self.pending.push_back(reply.to_string());
                self.steps.pop_front();
            }
            Ok(())
        }

        fn recv(&mut self, _: Duration) -> std::io::Result<Option<String>> {
            Ok(self.pending.pop_front())
        }
    }

    #[test]
    fn every_recorded_message_from_the_worker_parses() {
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/worker/valid");
        let mut count = 0;
        for entry in std::fs::read_dir(dir).unwrap() {
            let text = std::fs::read_to_string(entry.unwrap().path()).unwrap();
            for line in text.lines().skip(1) {
                let step: Value = serde_json::from_str(line).unwrap();
                if let Some(message) = step.get("from_worker") {
                    assert!(Incoming::from_value(message).is_some(), "{message}");
                    count += 1;
                }
            }
        }
        assert!(count > 20);
    }

    fn recorded_request(name: &str, index: usize) -> Value {
        let replay = Replay::open(name);
        let step = replay
            .steps
            .iter()
            .filter_map(|s| s.get("to_worker"))
            .nth(index)
            .unwrap()
            .clone();
        serde_json::from_str(step.as_str().unwrap()).unwrap()
    }

    #[test]
    fn replays_a_full_build_from_the_shell_side() {
        let load = recorded_request("full-build", 1);
        let bundle = recorded_request("full-build", 2);
        let mut session = Session::new(Replay::open("full-build"));
        let hello = session
            .hello("0.1.0", "/work/moreau-tasks", Mode::Build)
            .unwrap();
        assert_eq!(hello["protocol"], "worker/1");
        let mut events = Vec::new();
        let loaded = session
            .load(
                load["entry"].as_str().unwrap(),
                &load["skeleton"],
                &mut |e| events.push(e),
            )
            .unwrap();
        assert!(loaded["comparison"]["matched"].as_u64().is_some());
        let built = session
            .bundle(
                bundle["out_dir"].as_str().unwrap(),
                bundle["mode"] == "production",
                bundle["sourcemap"].as_bool().unwrap_or(true),
                &mut |e| events.push(e),
            )
            .unwrap();
        assert!(built["digest"].as_str().unwrap().starts_with("sha256:"));
        assert!(events.iter().any(|e| matches!(e, Event::Progress { .. })));
        session.shutdown().unwrap();
        assert!(session.transport_mut().done());
    }

    #[test]
    fn a_failed_load_gives_the_app_diagnostics() {
        let load = recorded_request("load-failure", 1);
        let mut session = Session::new(Replay::open("load-failure"));
        session
            .hello("0.1.0", "/work/moreau-tasks", Mode::Build)
            .ok();
        let error = session
            .load(
                load["entry"].as_str().unwrap(),
                &load["skeleton"],
                &mut |_| {},
            )
            .unwrap_err();
        let WorkerError::Refused {
            code, diagnostics, ..
        } = error
        else {
            panic!("expected a refusal, got {error}");
        };
        assert_eq!(code, "SF5009");
        assert!(!diagnostics.is_empty());
    }

    #[test]
    fn a_closed_worker_is_exited() {
        struct Closed;
        impl Transport for Closed {
            fn send(&mut self, _: &str) -> std::io::Result<()> {
                Ok(())
            }
            fn recv(&mut self, _: Duration) -> std::io::Result<Option<String>> {
                Ok(None)
            }
        }
        let error = Session::new(Closed).shutdown().unwrap_err();
        assert!(matches!(error, WorkerError::Exited));
    }
}
