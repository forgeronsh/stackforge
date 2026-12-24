//! What the developer asks a running `stackforge dev` for, from another terminal: its jobs, and to
//! run one now instead of waiting for its time. It listens on a Unix socket of the state folder,
//! so that only this user reaches it and no page of the browser does; [`ask`] is the client.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use axum::extract::State;
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use sf_front::Upstream;
use sf_host::{Clock, Host, SignedTickets, WaitingTimer};
use sf_jobs::{CronJob, Jobs};
use tokio::net::UnixListener;
use tokio::task::JoinHandle;

use crate::app::{self, App};
use crate::dev::Sink;

/// The control socket, among the sockets of the state folder.
pub(crate) fn socket(sockets: &Path) -> PathBuf {
    sockets.join("dev.sock")
}

/// The jobs of the version that runs.
#[derive(Clone)]
struct Current {
    host: Arc<Host>,
    jobs: Arc<Jobs>,
    crons: Vec<CronJob>,
    /// The schedules the app declares, whose timers it sets itself.
    schedules: Vec<String>,
}

/// What the control socket acts on.
pub(crate) struct Control {
    current: RwLock<Option<Current>>,
    upstream: Arc<dyn Upstream>,
    tickets: Arc<SignedTickets>,
    sink: Sink,
}

impl Control {
    pub(crate) fn new(
        upstream: Arc<dyn Upstream>,
        tickets: Arc<SignedTickets>,
        sink: Sink,
    ) -> Self {
        Self {
            current: RwLock::new(None),
            upstream,
            tickets,
            sink,
        }
    }

    fn put(&self, value: Option<Current>) {
        match self.current.write() {
            Ok(mut current) => *current = value,
            Err(poisoned) => *poisoned.into_inner() = value,
        }
    }

    pub(crate) fn set(
        &self,
        host: Arc<Host>,
        jobs: Arc<Jobs>,
        crons: Vec<CronJob>,
        schedules: Vec<String>,
    ) {
        self.put(Some(Current {
            host,
            jobs,
            crons,
            schedules,
        }));
    }

    pub(crate) fn clear(&self) {
        self.put(None);
    }

    fn current(&self) -> Result<Current, Refusal> {
        self.current
            .read()
            .ok()
            .and_then(|c| c.clone())
            .ok_or_else(|| refuse(StatusCode::SERVICE_UNAVAILABLE, "no app runs yet"))
    }
}

type Refusal = (StatusCode, Json<Value>);

fn refuse(status: StatusCode, error: impl std::fmt::Display) -> Refusal {
    (status, Json(json!({ "error": error.to_string() })))
}

fn store(error: impl std::fmt::Display) -> Refusal {
    refuse(StatusCode::INTERNAL_SERVER_ERROR, error)
}

/// Serves the control socket.
pub(crate) fn serve(path: &Path, control: Arc<Control>) -> io::Result<JoinHandle<()>> {
    let _removed = std::fs::remove_file(path);
    let listener = UnixListener::bind(path)?;
    app::restrict(path);
    let router = Router::new()
        .route("/jobs", get(list).post(list))
        .route("/jobs/run", post(run))
        .with_state(control);
    Ok(tokio::spawn(async move {
        let _ended = axum::serve(listener, router).await;
    }))
}

async fn list(State(control): State<Arc<Control>>) -> Result<Json<Value>, Refusal> {
    let current = control.current()?;
    let next = current.jobs.next_crons().map_err(store)?;
    // The timers of the app's runs, then those of an app built before runs.
    let mut waiting = current.host.waiting_timers().map_err(store)?;
    let older = current.jobs.waiting().map_err(store)?;
    waiting.extend(older.into_iter().map(|t| WaitingTimer {
        schedule: t.schedule,
        id: t.id,
        run_at: t.run_at,
        attempts: t.attempts,
    }));
    let crons: Vec<Value> = current
        .crons
        .iter()
        .map(|c| {
            let at = next.iter().find(|(n, _)| *n == c.name).map(|(_, at)| at);
            json!({ "name": c.name, "cron": c.expression, "timezone": c.timezone, "next_at": at })
        })
        .collect();
    let schedules: Vec<Value> = current
        .schedules
        .iter()
        .map(|name| {
            let timers: Vec<Value> = waiting
                .iter()
                .filter(|t| t.schedule == *name)
                .map(|t| json!({ "id": t.id, "run_at": t.run_at, "attempts": t.attempts }))
                .collect();
            json!({ "name": name, "timers": timers })
        })
        .collect();
    Ok(Json(json!({ "crons": crons, "schedules": schedules })))
}

/// Runs a cron job once now, as its time would, or makes the waiting timers of a schedule due.
async fn run(
    State(control): State<Arc<Control>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, Refusal> {
    let current = control.current()?;
    let name = body.get("name").and_then(Value::as_str).unwrap_or_default();
    if current.schedules.iter().any(|s| s == name) {
        let timers = current.host.hurry_timers(name).map_err(store)?
            + current
                .jobs
                .hurry(name, &Clock::System.now())
                .map_err(store)?;
        return Ok(Json(json!({ "kind": "schedule", "timers": timers })));
    }
    if !current.crons.iter().any(|c| c.name == name) {
        return Err(refuse(
            StatusCode::NOT_FOUND,
            format!("the app declares no job named `{name}`"),
        ));
    }
    let lease = control
        .upstream
        .acquire()
        .await
        .map_err(|e| refuse(StatusCode::BAD_GATEWAY, e))?;
    let run = current.host.lease_cron(name).map_err(store)?;
    let run = run.ok_or_else(|| refuse(StatusCode::CONFLICT, format!("`{name}` runs already")))?;
    let app = App {
        host: Arc::clone(&current.host),
        tickets: Arc::clone(&control.tickets),
        sink: Arc::clone(&control.sink),
    };
    let error = app::advance(&app, &lease.socket, &run).await.err();
    Ok(Json(json!({
        "kind": "cron", "run_id": run.id, "ok": error.is_none(), "error": error,
    })))
}

/// Why the running `stackforge dev` did not answer.
#[derive(Debug, thiserror::Error)]
pub enum AskError {
    #[error("no `stackforge dev` runs on this project")]
    NotRunning,
    #[error("{0}")]
    Refused(String),
    #[error("cannot reach `stackforge dev`: {0}")]
    Failed(String),
}

/// Asks the Local Runtime that runs on `state_dir`: `/jobs`, or `/jobs/run` with a `name`.
///
/// # Errors
/// When none runs, or it refuses.
pub fn ask(state_dir: &Path, path: &str, body: &Value) -> Result<Value, AskError> {
    let socket = socket(&app::socket_dir(state_dir));
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|e| AskError::Failed(e.to_string()))?;
    match runtime.block_on(sf_front::post_json(
        &socket,
        path,
        body,
        &sf_front::request_id(),
    )) {
        Ok((200, value)) => Ok(value),
        Ok((status, value)) => Err(AskError::Refused(
            value
                .get("error")
                .and_then(Value::as_str)
                .map_or_else(|| format!("it answered {status}"), str::to_owned),
        )),
        Err(sf_front::SendError::Connect(..)) => Err(AskError::NotRunning),
        Err(error) => Err(AskError::Failed(error.to_string())),
    }
}
