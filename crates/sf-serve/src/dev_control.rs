//! What the developer asks a running `stackforge dev` for, from another terminal: its jobs, to
//! run one now instead of waiting for its time, to make calls of the app fail, and to hand it a
//! webhook or a mail. It listens on a Unix socket of the state folder,
//! so that only this user reaches it and no page of the browser does; [`ask`] is the client.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use axum::extract::{DefaultBodyLimit, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::{Value, json};
use sf_core::host::ErrorKind;
use sf_front::Upstream;
use sf_host::{Clock, Fault, Faults, Host, Received, SignedTickets, WaitingTimer};
use sf_jobs::{CronJob, Jobs};
use tokio::net::UnixListener;
use tokio::task::JoinHandle;

use crate::app::{self, App};
use crate::dev::Sink;
use crate::dev_mail;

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
    /// Kept from one version of the app to the next.
    faults: Arc<Faults>,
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
            faults: Arc::default(),
        }
    }

    pub(crate) fn faults(&self) -> Arc<Faults> {
        Arc::clone(&self.faults)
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

    pub(crate) fn host(&self) -> Result<Arc<Host>, Refusal> {
        Ok(self.current()?.host)
    }

    fn current(&self) -> Result<Current, Refusal> {
        self.current
            .read()
            .ok()
            .and_then(|c| c.clone())
            .ok_or_else(|| refuse(StatusCode::SERVICE_UNAVAILABLE, "no app runs yet"))
    }
}

pub(crate) type Refusal = (StatusCode, Json<Value>);

pub(crate) fn refuse(status: StatusCode, error: impl std::fmt::Display) -> Refusal {
    (status, Json(json!({ "error": error.to_string() })))
}

pub(crate) fn store(error: impl std::fmt::Display) -> Refusal {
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
        .route("/faults", post(faults))
        .route("/faults/add", post(add_fault))
        .route("/faults/clear", post(clear_faults))
        .route("/webhooks", post(webhooks))
        .route("/webhooks/send", post(send_webhook))
        .route("/mail", post(dev_mail::addresses))
        .route(
            "/mail/receive",
            // The files of a mail come with it, and only this user writes here.
            post(dev_mail::receive).layer(DefaultBodyLimit::disable()),
        )
        .route("/mail/news", post(dev_mail::news))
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
        older: None,
    };
    let error = app::advance(&app, &lease.socket, &run).await.err();
    Ok(Json(json!({
        "kind": "cron", "run_id": run.id, "ok": error.is_none(), "error": error,
    })))
}

fn fault_json((fault, hits): &(Fault, u64)) -> Value {
    json!({
        "call": fault.op,
        "error": fault.error.as_str(),
        "times": fault.times,
        "after": fault.after,
        "on": fault.on,
        "retry_after": fault.retry_after,
        "answer_lost": fault.answer_lost,
        "hits": hits,
    })
}

async fn faults(State(control): State<Arc<Control>>) -> Json<Value> {
    let list: Vec<Value> = control.faults.list().iter().map(fault_json).collect();
    Json(json!({ "faults": list }))
}

/// Makes a call of the app fail, as `stackforge simulate fail` describes it.
async fn add_fault(
    State(control): State<Arc<Control>>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, Refusal> {
    let text = |key: &str| body.get(key).and_then(Value::as_str);
    let number = |key: &str| body.get(key).and_then(Value::as_u64);
    let error = text("error").unwrap_or("unavailable");
    let fault = Fault {
        op: text("call").unwrap_or_default().to_owned(),
        error: ErrorKind::parse(error).ok_or_else(|| {
            refuse(
                StatusCode::BAD_REQUEST,
                format!("the host has no error `{error}`"),
            )
        })?,
        times: number("times"),
        after: number("after").unwrap_or_default(),
        on: text("on").map(str::to_owned),
        retry_after: number("retry_after"),
        answer_lost: body
            .get("answer_lost")
            .and_then(Value::as_bool)
            .unwrap_or_default(),
    };
    let added = fault_json(&(fault.clone(), 0));
    control
        .faults
        .add(fault)
        .map_err(|e| refuse(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(added))
}

async fn clear_faults(State(control): State<Arc<Control>>) -> Json<Value> {
    Json(json!({ "cleared": control.faults.clear() }))
}

async fn webhooks(State(control): State<Arc<Control>>) -> Result<Json<Value>, Refusal> {
    let host = control.current()?.host;
    let list: Vec<Value> = host
        .webhooks()
        .iter()
        .map(|(name, w)| json!({ "name": name, "provider": w.provider, "events": w.events }))
        .collect();
    Ok(Json(json!({ "webhooks": list })))
}

/// Hands the app a webhook, as `stackforge simulate webhook` describes it.
async fn send_webhook(
    State(control): State<Arc<Control>>,
    Json(mut body): Json<Value>,
) -> Result<Json<Value>, Refusal> {
    let host = control.current()?.host;
    let text = |key: &str| body.get(key).and_then(Value::as_str).map(str::to_owned);
    let name = text("name").unwrap_or_default();
    let (id, event) = (text("id"), text("event"));
    let data = body.get_mut("data").map_or(Value::Null, Value::take);
    let event = host
        .simulate_webhook(&name, Received { id, event, data })
        .map_err(|e| refuse(StatusCode::BAD_REQUEST, e))?;
    Ok(Json(json!({ "name": name, "event": event })))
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

/// Asks the Local Runtime that runs on `state_dir`: `/jobs`, `/jobs/run` with a `name`, or the
/// failures (`/faults`, `/faults/add`, `/faults/clear`), or the webhooks (`/webhooks`,
/// `/webhooks/send`), or the mails (`/mail`, `/mail/receive`, `/mail/news`).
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
