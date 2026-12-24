//! Code mode for the Organization's MCP address: two tools, `search` and `execute`, in place of
//! one tool per operation of every app. A script that a model writes runs in QuickJS, in the
//! code mode runner (`packages/codemode`, bundled into `codemode-runner.mjs`), a process of the
//! server's JavaScript runtime that talks JSON lines on its standard streams. The runner has no
//! door out but this server: each call of a script comes back here, and the MCP address sends it
//! to the app's `/mcp` with the member's ticket and levels, as for any tool call.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};
use sf_front::BoxFuture;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::mpsc;
use tokio::task::JoinSet;

use crate::app::Fence;

/// The runner, bundled with QuickJS by `bun run codemode-runner`.
const RUNNER: &str = include_str!("codemode-runner.mjs");
/// How long the runner may take to load QuickJS and say it is ready.
const READY_WITHIN: Duration = Duration::from_secs(15);
/// The runner stops a script after 30 s; this is the server's own limit on top.
const RUN_WITHIN: Duration = Duration::from_secs(45);
/// The largest line the runner may write (a script's answer, a call's input).
const LINE_BYTES: usize = 8 * 1024 * 1024;

/// What the address offers to MCP clients.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum McpTools {
    /// Two tools, `search` and `execute`, over every app the member may open.
    #[default]
    Code,
    /// One tool per operation, named `<app>_<tool>`: for clients that cannot write code.
    Classic,
}

/// How a call of a script reaches an app: the app's label, its tool, the input; the MCP tool
/// result (`content`, `structuredContent`, `isError`).
pub(crate) type Bridge =
    Arc<dyn Fn(String, String, Value) -> BoxFuture<'static, Value> + Send + Sync>;

/// The code mode of one server: the runner, started on the first script and again if it dies.
pub(crate) struct CodeMode {
    fence: Fence,
    js_runtime: PathBuf,
    dir: PathBuf,
    runner: tokio::sync::Mutex<Option<Arc<Runner>>>,
}

/// The scripts waiting on the runner, by id.
type Runs = Arc<Mutex<HashMap<u64, mpsc::UnboundedSender<Event>>>>;

enum Event {
    Call {
        seq: Value,
        app: String,
        tool: String,
        arguments: Value,
    },
    /// The script ended: the tool result for the client.
    Done(Value),
}

struct Runner {
    /// The process; killed when the runner is dropped.
    _child: Child,
    stdin: tokio::sync::Mutex<ChildStdin>,
    runs: Runs,
    next: AtomicU64,
    alive: Arc<AtomicBool>,
    tools: Value,
    /// The tools of the views and the two loaders, as the runner defines them.
    views: Value,
}

impl CodeMode {
    pub(crate) fn new(fence: Fence, js_runtime: PathBuf, dir: PathBuf) -> Self {
        Self {
            fence,
            js_runtime,
            dir,
            runner: tokio::sync::Mutex::new(None),
        }
    }

    /// The two tools, as the runner defines them.
    pub(crate) async fn tools(&self) -> Result<Value, String> {
        Ok(self.runner().await?.tools.clone())
    }

    /// The views' tools and loaders (`{ tools, mime, card, panel }`), as the runner defines them.
    pub(crate) async fn views(&self) -> Result<Value, String> {
        Ok(self.runner().await?.views.clone())
    }

    /// Runs a `search` or `execute` script for one member: `apps` are the tool lists of the
    /// apps they may open (`[{ app, name, tools }]`); each call goes through `bridge`. The MCP
    /// tool result for the client.
    pub(crate) async fn run(
        &self,
        tool: &str,
        code: &Value,
        apps: Value,
        bridge: Bridge,
    ) -> Result<Value, String> {
        let runner = self.runner().await?;
        let id = runner.next.fetch_add(1, Ordering::Relaxed);
        let (tx, mut rx) = mpsc::unbounded_channel();
        runner
            .runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(id, tx);
        let ended = tokio::time::timeout(RUN_WITHIN, async {
            runner
                .send(&json!({ "op": "run", "id": id, "tool": tool, "code": code, "apps": apps }))
                .await?;
            let mut calls = JoinSet::new();
            loop {
                tokio::select! {
                    event = rx.recv() => match event {
                        Some(Event::Call { seq, app, tool, arguments }) => {
                            let bridge = Arc::clone(&bridge);
                            calls.spawn(async move { (seq, bridge(app, tool, arguments).await) });
                        }
                        Some(Event::Done(result)) => return Ok(result),
                        None => return Err("the code mode runner stopped".to_owned()),
                    },
                    Some(answered) = calls.join_next(), if !calls.is_empty() => {
                        if let Ok((seq, result)) = answered {
                            runner
                                .send(&json!({ "op": "answer", "id": id, "seq": seq, "result": result }))
                                .await?;
                        }
                    }
                }
            }
        })
        .await;
        runner
            .runs
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(&id);
        ended.unwrap_or_else(|_| Err("the script took too long".to_owned()))
    }

    async fn runner(&self) -> Result<Arc<Runner>, String> {
        let mut slot = self.runner.lock().await;
        if let Some(runner) = slot.as_ref()
            && runner.alive.load(Ordering::Relaxed)
        {
            return Ok(Arc::clone(runner));
        }
        let runner = Arc::new(self.start().await?);
        *slot = Some(Arc::clone(&runner));
        Ok(runner)
    }

    async fn start(&self) -> Result<Runner, String> {
        let path = self.dir.join("codemode-runner.mjs");
        std::fs::create_dir_all(&self.dir)
            .and_then(|()| std::fs::write(&path, RUNNER))
            .map_err(|e| format!("cannot write the code mode runner: {e}"))?;
        let (program, args) = self.fence.around(
            &self.js_runtime,
            vec![path.display().to_string()],
            &[&self.dir],
            &[],
        );
        let mut child = Command::new(program)
            .args(args)
            .current_dir(&self.dir)
            .env_clear()
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|e| {
                format!(
                    "cannot start the code mode runner with {}: {e}",
                    self.js_runtime.display()
                )
            })?;
        let stdin = child.stdin.take().ok_or("the runner has no input")?;
        let stdout = child.stdout.take().ok_or("the runner has no output")?;
        let mut lines = BufReader::new(stdout).lines();
        let ready = tokio::time::timeout(READY_WITHIN, lines.next_line())
            .await
            .map_err(|_| "the code mode runner did not start in time".to_owned())?
            .map_err(|e| e.to_string())?
            .ok_or("the code mode runner exited at start")?;
        let ready: Value = serde_json::from_str(&ready).map_err(|e| e.to_string())?;
        if ready.get("op").and_then(Value::as_str) != Some("ready") {
            return Err("the code mode runner did not say it was ready".to_owned());
        }
        let tools = ready.get("tools").cloned().unwrap_or_else(|| json!([]));
        let views = ready.get("views").cloned().unwrap_or(Value::Null);
        let alive = Arc::new(AtomicBool::new(true));
        let runs: Runs = Arc::new(Mutex::new(HashMap::new()));
        listen(lines, Arc::clone(&runs), Arc::clone(&alive));
        Ok(Runner {
            _child: child,
            stdin: tokio::sync::Mutex::new(stdin),
            runs,
            next: AtomicU64::new(1),
            alive,
            tools,
            views,
        })
    }
}

impl Runner {
    async fn send(&self, message: &Value) -> Result<(), String> {
        let mut line = message.to_string();
        line.push('\n');
        let mut stdin = self.stdin.lock().await;
        let written = async {
            stdin.write_all(line.as_bytes()).await?;
            stdin.flush().await
        }
        .await;
        written.map_err(|e| {
            self.alive.store(false, Ordering::Relaxed);
            format!("the code mode runner stopped: {e}")
        })
    }
}

/// Reads the runner's lines in the background and hands each to its run. When the runner ends,
/// every run waiting on it learns so: its channel closes.
fn listen(
    mut lines: tokio::io::Lines<BufReader<tokio::process::ChildStdout>>,
    runs: Runs,
    alive: Arc<AtomicBool>,
) {
    tokio::spawn(async move {
        while let Ok(Some(line)) = lines.next_line().await {
            if line.len() > LINE_BYTES {
                continue;
            }
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let Some(id) = message.get("id").and_then(Value::as_u64) else {
                continue;
            };
            let event = match message.get("op").and_then(Value::as_str) {
                Some("call") => Event::Call {
                    seq: message.get("seq").cloned().unwrap_or(Value::Null),
                    app: string(&message, "app"),
                    tool: string(&message, "tool"),
                    arguments: message
                        .get("arguments")
                        .cloned()
                        .unwrap_or_else(|| json!({})),
                },
                Some("done") => Event::Done(message.get("result").cloned().unwrap_or(Value::Null)),
                _ => continue,
            };
            let target = runs
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&id)
                .cloned();
            if let Some(target) = target {
                let _delivered = target.send(event);
            }
        }
        alive.store(false, Ordering::Relaxed);
        runs.lock().unwrap_or_else(PoisonError::into_inner).clear();
    });
}

fn string(message: &Value, key: &str) -> String {
    message
        .get(key)
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_owned()
}
