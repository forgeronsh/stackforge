//! The Local Runtime: what `stackforge dev` runs. It serves one app from a folder Bundle (C1)
//! that the build worker rewrites on each change: the data host and the jobs on a Unix socket
//! (host-api/1), the app's code on the project's JavaScript runtime through the launcher, and the
//! front door on `http://127.0.0.1:<port>`. Data stays in the state folder between runs and
//! reloads. Nothing is printed: every event goes to the sink, and the CLI renders it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sf_core::host::{Actor, TicketIssuer};
use sf_host::{Clock, Host, HostEvent, Storage, TicketBook};
use sf_jobs::{CronJob, Jobs};
use sf_supervisor::{AppProcess, Launch, Stream};
use tokio::net::{TcpListener, UnixListener};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle as Task;

use crate::host_http::{self, HostHttp};
use crate::manifest::{self, AppBundle};

/// What `stackforge dev` gives the Local Runtime.
#[derive(Debug, Clone)]
pub struct DevConfig {
    /// The project's root: the app's process runs there.
    pub project_root: PathBuf,
    /// The folder Bundle (`bundle.json`, `manifest.json`, `worker/`, `assets/`, `migrations/`).
    pub bundle_dir: PathBuf,
    /// Where data and sockets live; `<project_root>/.stackforge/dev` when `None`.
    pub state_dir: Option<PathBuf>,
    /// The front door's port on 127.0.0.1; 0 picks a free one.
    pub port: u16,
    /// The project's JavaScript runtime (`bun`, or `node` 22.18 and later), resolved by the CLI.
    pub js_runtime: PathBuf,
    /// The app's secrets, by name (from the project's local files).
    pub secrets: BTreeMap<String, String>,
}

/// The default port of the front door.
pub const DEFAULT_PORT: u16 = 4400;

/// Which stream a line of the app came on.
pub use sf_supervisor::Stream as LogStream;

/// What happened, for the CLI to render.
#[derive(Debug, Clone)]
pub enum DevEvent {
    /// The front door listens.
    Listening { url: String },
    /// The app's process started.
    AppStarted { pid: Option<u32> },
    /// The app accepts requests.
    AppReady { ms: f64 },
    /// The app's process exited by itself.
    AppExited { status: String },
    /// A line the app wrote.
    AppLog { stream: LogStream, line: String },
    /// A request the front door answered.
    Served {
        method: String,
        path: String,
        status: u16,
        ms: f64,
    },
    /// A host-api call the host answered; `code` is the error code on a refusal.
    HostCall {
        op: String,
        resource: Option<String>,
        code: Option<&'static str>,
        ms: f64,
    },
    /// A Trust decision written to the audit log (the event as C4 writes it).
    Audit { event: Value },
    /// A migration applied to a database.
    Migrated { database: String, name: String },
    /// The host called the app back: a queue delivery, a timer or a cron.
    Fired {
        source: &'static str,
        name: String,
        run_id: String,
        ok: bool,
    },
    /// Something the developer should know that does not stop the runtime.
    Warning { message: String },
}

/// Why the Local Runtime could not start or reload.
#[derive(Debug, thiserror::Error)]
pub enum DevError {
    #[error(transparent)]
    Bundle(#[from] manifest::BundleError),
    #[error("cannot prepare the state folder {path}: {source}")]
    State {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("cannot listen on 127.0.0.1:{port}: {source}")]
    Port { port: u16, source: std::io::Error },
    #[error("cannot listen on the host socket {path}: {source}")]
    Socket {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error(transparent)]
    Host(#[from] sf_host::OpenError),
    #[error(transparent)]
    Jobs(#[from] sf_jobs::JobsError),
    #[error(transparent)]
    App(#[from] sf_supervisor::StartError),
    #[error("cannot start the runtime: {0}")]
    Runtime(std::io::Error),
    #[error("the Local Runtime has stopped")]
    Stopped,
}

type Sink = Arc<dyn Fn(DevEvent) + Send + Sync>;

enum Command {
    Reload(Option<PathBuf>, oneshot::Sender<Result<(), DevError>>),
    Shutdown(oneshot::Sender<()>),
}

/// A running Local Runtime.
pub struct DevHandle {
    url: String,
    commands: mpsc::UnboundedSender<Command>,
    thread: Option<JoinHandle<()>>,
}

impl DevHandle {
    /// The front door, `http://127.0.0.1:<port>`.
    #[must_use]
    pub fn url(&self) -> &str {
        &self.url
    }

    /// Restarts the app on the bundle (a new one when given), keeping its data: the manifest is
    /// read again and new migrations are applied. Returns once the app is ready.
    ///
    /// # Errors
    /// When the bundle cannot be read, a migration fails or the app does not start. The
    /// runtime keeps running and waits for the next reload.
    pub fn reload(&self, bundle_dir: Option<PathBuf>) -> Result<(), DevError> {
        let (reply, answer) = oneshot::channel();
        self.commands
            .send(Command::Reload(bundle_dir, reply))
            .map_err(|_| DevError::Stopped)?;
        answer.blocking_recv().map_err(|_| DevError::Stopped)?
    }

    /// Stops the app and the servers.
    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        let (reply, answer) = oneshot::channel();
        if self.commands.send(Command::Shutdown(reply)).is_ok() {
            let _stopped = answer.blocking_recv();
        }
        if let Some(thread) = self.thread.take() {
            let _joined = thread.join();
        }
    }
}

impl Drop for DevHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Starts the Local Runtime and returns once the app is ready.
///
/// # Errors
/// When the bundle, the state folder, the port or the app fails.
pub fn start(
    config: DevConfig,
    sink: impl Fn(DevEvent) + Send + Sync + 'static,
) -> Result<DevHandle, DevError> {
    let sink: Sink = Arc::new(sink);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .thread_name("stackforge-dev")
        .build()
        .map_err(DevError::Runtime)?;
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (commands, receiver) = mpsc::unbounded_channel();
    let thread = std::thread::Builder::new()
        .name("stackforge-dev".into())
        .spawn(move || {
            runtime.block_on(async move {
                match Runtime::boot(config, Arc::clone(&sink)).await {
                    Ok(mut runtime) => {
                        let _sent = started_tx.send(Ok(runtime.url.clone()));
                        runtime.serve(receiver).await;
                    }
                    Err(error) => {
                        let _sent = started_tx.send(Err(error));
                    }
                }
            });
        })
        .map_err(DevError::Runtime)?;
    match started_rx.recv() {
        Ok(Ok(url)) => Ok(DevHandle {
            url,
            commands,
            thread: Some(thread),
        }),
        Ok(Err(error)) => {
            let _joined = thread.join();
            Err(error)
        }
        Err(_) => Err(DevError::Stopped),
    }
}

/// The paths of the runtime's state.
struct Paths {
    data: PathBuf,
    host_socket: PathBuf,
    app_socket: PathBuf,
    launcher: PathBuf,
}

impl Paths {
    fn prepare(config: &DevConfig) -> Result<Self, DevError> {
        let state = config
            .state_dir
            .clone()
            .unwrap_or_else(|| config.project_root.join(".stackforge").join("dev"));
        let data = state.join("data");
        let mkdir = |path: &Path| {
            std::fs::create_dir_all(path).map_err(|source| DevError::State {
                path: path.to_path_buf(),
                source,
            })
        };
        mkdir(&data)?;
        // A Unix socket path holds about 100 bytes: a deep project gets its sockets in the
        // temporary folder, under a name of its own.
        let mut sockets = state.join("run");
        if sockets.as_os_str().len() > 80 {
            let digest = sockets
                .as_os_str()
                .to_string_lossy()
                .bytes()
                .fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
                    (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
                });
            sockets = std::env::temp_dir().join(format!("stackforge-{digest:016x}"));
        }
        mkdir(&sockets)?;
        let launcher = sf_supervisor::write_launcher(&state)?;
        Ok(Self {
            data,
            host_socket: sockets.join("host.sock"),
            app_socket: sockets.join("app.sock"),
            launcher,
        })
    }
}

/// One run of the app: its host server, its process and its jobs loop.
struct Session {
    host_server: Task<()>,
    jobs_loop: Task<()>,
    watcher: Task<()>,
    app: Option<AppProcess>,
}

struct Runtime {
    config: DevConfig,
    sink: Sink,
    paths: Paths,
    tickets: Arc<TicketBook>,
    url: String,
    front: Task<()>,
    /// Counts the reloads: the pages open in the browser reload when it changes.
    reloads: tokio::sync::watch::Sender<u64>,
    session: Option<Session>,
    exited: mpsc::UnboundedReceiver<String>,
    exited_tx: mpsc::UnboundedSender<String>,
}

impl Runtime {
    async fn boot(config: DevConfig, sink: Sink) -> Result<Self, DevError> {
        let paths = Paths::prepare(&config)?;
        let bundle = AppBundle::read(&config.bundle_dir)?;
        let tickets = Arc::new(TicketBook::new());
        let listener = TcpListener::bind(("127.0.0.1", config.port))
            .await
            .map_err(|source| DevError::Port {
                port: config.port,
                source,
            })?;
        let port = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(config.port);
        let url = format!("http://127.0.0.1:{port}");
        let front_sink = Arc::clone(&sink);
        let (reloads, reloads_rx) = tokio::sync::watch::channel(0_u64);
        let front = Arc::new(sf_front::Front {
            upstream: paths.app_socket.clone(),
            // Always the folder, even before a first page: a rebuild may add it.
            assets: Some(config.bundle_dir.join("assets")),
            actor: Actor::User("local-developer".into()),
            tickets: Arc::clone(&tickets) as Arc<dyn TicketIssuer>,
            on_served: Box::new(move |s| {
                front_sink(DevEvent::Served {
                    method: s.method,
                    path: s.path,
                    status: s.status,
                    ms: s.ms,
                });
            }),
            live_reload: Some(reloads_rx),
        });
        let front = tokio::spawn(async move {
            let _ended = axum::serve(listener, sf_front::router(front)).await;
        });
        let (exited_tx, exited) = mpsc::unbounded_channel();
        let mut runtime = Self {
            config,
            sink,
            paths,
            tickets,
            url,
            front,
            reloads,
            session: None,
            exited,
            exited_tx,
        };
        runtime.start_session(bundle).await?;
        (runtime.sink)(DevEvent::Listening {
            url: runtime.url.clone(),
        });
        Ok(runtime)
    }

    async fn serve(&mut self, mut commands: mpsc::UnboundedReceiver<Command>) {
        loop {
            tokio::select! {
                command = commands.recv() => match command {
                    Some(Command::Reload(dir, reply)) => {
                        if let Some(dir) = dir {
                            self.config.bundle_dir = dir;
                        }
                        let result = self.reload().await;
                        let _sent = reply.send(result);
                    }
                    Some(Command::Shutdown(reply)) => {
                        self.stop_session().await;
                        self.front.abort();
                        let _sent = reply.send(());
                        return;
                    }
                    None => {
                        self.stop_session().await;
                        self.front.abort();
                        return;
                    }
                },
                Some(status) = self.exited.recv() => {
                    (self.sink)(DevEvent::AppExited { status });
                }
            }
        }
    }

    async fn reload(&mut self) -> Result<(), DevError> {
        let bundle = AppBundle::read(&self.config.bundle_dir)?;
        self.stop_session().await;
        self.start_session(bundle).await?;
        self.reloads.send_modify(|n| *n += 1);
        Ok(())
    }

    async fn stop_session(&mut self) {
        if let Some(mut session) = self.session.take() {
            session.watcher.abort();
            session.jobs_loop.abort();
            if let Some(app) = session.app.take() {
                app.stop(Duration::from_secs(3)).await;
            }
            session.host_server.abort();
            let _removed = std::fs::remove_file(&self.paths.host_socket);
            let _removed = std::fs::remove_file(&self.paths.app_socket);
        }
    }

    async fn start_session(&mut self, bundle: AppBundle) -> Result<(), DevError> {
        let setup = bundle.setup(&self.config.secrets);
        let crons = bundle.crons.clone();
        let jobs = Arc::new(tokio::task::block_in_place(|| {
            Jobs::file(&self.paths.data.join("jobs.sqlite"))
        })?);
        let (mut host, events) = tokio::task::block_in_place(|| {
            Host::open(
                setup,
                &Storage::Folder(self.paths.data.clone()),
                Arc::clone(&self.tickets) as Arc<dyn sf_core::host::Tickets>,
                Some(Arc::clone(&jobs) as Arc<dyn sf_core::host::OpHandler>),
            )
        })?;
        for event in events {
            if let HostEvent::Migrated { database, name } = event {
                (self.sink)(DevEvent::Migrated { database, name });
            }
        }
        let audit_sink = Arc::clone(&self.sink);
        host.on_event(move |event| {
            if let HostEvent::Audit(event) = event {
                audit_sink(DevEvent::Audit { event: event.0 });
            }
        });
        let host = Arc::new(host);
        let token = TicketBook::new()
            .issue(Actor::None)
            .unwrap_or_else(|_| "tkt_dev".into())
            .replacen("tkt_", "sfh_", 1);

        let _removed = std::fs::remove_file(&self.paths.host_socket);
        let listener =
            UnixListener::bind(&self.paths.host_socket).map_err(|source| DevError::Socket {
                path: self.paths.host_socket.clone(),
                source,
            })?;
        restrict(&self.paths.host_socket);
        let call_sink = Arc::clone(&self.sink);
        let state = Arc::new(HostHttp {
            host: Arc::clone(&host),
            token: token.clone(),
            on_call: Box::new(move |a| {
                call_sink(DevEvent::HostCall {
                    op: a.op,
                    resource: a.resource,
                    code: a.code,
                    ms: a.ms,
                });
            }),
        });
        let host_server = tokio::spawn(async move {
            let _ended = axum::serve(listener, host_http::router(state)).await;
        });

        let mut env = BTreeMap::new();
        env.insert(
            "STACKFORGE_HOST_URL".into(),
            format!("unix:{}", self.paths.host_socket.display()),
        );
        env.insert("STACKFORGE_HOST_TOKEN".into(), token);
        env.insert(
            "STACKFORGE_APP_URL".into(),
            format!("unix:{}", self.paths.app_socket.display()),
        );
        env.insert("STACKFORGE_DEV".into(), "1".into());
        let launch = Launch {
            runtime: self.config.js_runtime.clone(),
            args: vec![
                self.paths.launcher.display().to_string(),
                bundle.entry.display().to_string(),
            ],
            cwd: self.config.project_root.clone(),
            env,
        };
        let log_sink = Arc::clone(&self.sink);
        let started = Instant::now();
        let mut app = match AppProcess::start(&launch, move |stream: Stream, line| {
            log_sink(DevEvent::AppLog { stream, line });
        }) {
            Ok(app) => app,
            Err(error) => {
                host_server.abort();
                return Err(error.into());
            }
        };
        (self.sink)(DevEvent::AppStarted { pid: app.pid() });
        if let Err(error) = app
            .wait_ready(&self.paths.app_socket, Duration::from_secs(15))
            .await
        {
            app.stop(Duration::from_millis(500)).await;
            host_server.abort();
            return Err(error.into());
        }
        (self.sink)(DevEvent::AppReady {
            ms: started.elapsed().as_secs_f64() * 1000.0,
        });

        let jobs_loop = tokio::spawn(jobs_loop(
            jobs,
            crons,
            self.paths.app_socket.clone(),
            Arc::clone(&self.tickets),
            Arc::clone(&self.sink),
        ));
        // Watches for the app's own exit: the process handle stays here, a pid is enough.
        let exited = self.exited_tx.clone();
        let socket = self.paths.app_socket.clone();
        let watcher = tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_millis(500)).await;
                if tokio::net::UnixStream::connect(&socket).await.is_err() {
                    let _sent = exited.send("the app stopped answering".into());
                    return;
                }
            }
        });
        self.session = Some(Session {
            host_server,
            jobs_loop,
            watcher,
            app: Some(app),
        });
        Ok(())
    }
}

#[cfg(unix)]
fn restrict(path: &Path) {
    use std::os::unix::fs::PermissionsExt as _;
    let _set = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict(_path: &Path) {}

/// Calls the app back for what is due: queue deliveries, timers and crons, each with a ticket
/// of its own, so that the calls the app makes while handling it act for the job.
async fn jobs_loop(
    jobs: Arc<Jobs>,
    crons: Vec<CronJob>,
    socket: PathBuf,
    tickets: Arc<TicketBook>,
    sink: Sink,
) {
    let clock = Clock::System;
    let mut cron_error_told = false;
    loop {
        tokio::time::sleep(Duration::from_millis(250)).await;
        let now = clock.now();
        match tokio::task::block_in_place(|| jobs.lease_messages(&now, 100)) {
            Ok(batches) => {
                for (queue, messages) in batches {
                    deliver(&jobs, &socket, &tickets, &sink, &queue, messages, &now).await;
                }
            }
            Err(error) => sink(DevEvent::Warning {
                message: error.to_string(),
            }),
        }
        match tokio::task::block_in_place(|| jobs.due_timers(&now)) {
            Ok(timers) => {
                for timer in timers {
                    let body = json!({
                        "type": "schedule.fire",
                        "schedule": timer.schedule,
                        "source": "timer",
                        "timer_id": timer.id,
                        "run_id": timer.id,
                        "scheduled_at": timer.run_at,
                        "payload": timer.payload,
                    });
                    let ok = fire(&socket, &tickets, &timer.schedule, body).await;
                    if ok {
                        let _done = tokio::task::block_in_place(|| jobs.timer_done(&timer.id));
                    }
                    sink(DevEvent::Fired {
                        source: "timer",
                        name: timer.schedule,
                        run_id: timer.id,
                        ok,
                    });
                }
            }
            Err(error) => sink(DevEvent::Warning {
                message: error.to_string(),
            }),
        }
        match tokio::task::block_in_place(|| jobs.due_crons(&now, &crons)) {
            Ok(fires) => {
                for cron in fires {
                    let run_id = format!("{}@{}", cron.name, cron.scheduled_at);
                    let body = json!({
                        "type": "schedule.fire",
                        "schedule": cron.name,
                        "source": "cron",
                        "timer_id": null,
                        "run_id": run_id,
                        "scheduled_at": cron.scheduled_at,
                        "payload": null,
                    });
                    let ok = fire(&socket, &tickets, &cron.name, body).await;
                    sink(DevEvent::Fired {
                        source: "cron",
                        name: cron.name,
                        run_id,
                        ok,
                    });
                }
            }
            Err(error) if !cron_error_told => {
                cron_error_told = true;
                sink(DevEvent::Warning {
                    message: error.to_string(),
                });
            }
            Err(_) => {}
        }
    }
}

async fn fire(socket: &Path, tickets: &TicketBook, name: &str, mut body: Value) -> bool {
    let Ok(ticket) = tickets.issue(Actor::Job(name.to_owned())) else {
        return false;
    };
    if let Some(map) = body.as_object_mut() {
        map.insert("ticket".into(), json!(ticket));
    }
    let reply = sf_front::post_json(socket, "/__stackforge/host/schedule", &body).await;
    tickets.revoke(&ticket);
    matches!(reply, Ok((200, ref value)) if value.get("ok") == Some(&json!(true)))
}

async fn deliver(
    jobs: &Jobs,
    socket: &Path,
    tickets: &TicketBook,
    sink: &Sink,
    queue: &str,
    messages: Vec<sf_jobs::Message>,
    now: &str,
) {
    let Ok(ticket) = tickets.issue(Actor::Job(format!("queue:{queue}"))) else {
        return;
    };
    let ids: Vec<String> = messages.iter().map(|m| m.id.clone()).collect();
    let body = json!({
        "type": "queue.deliver",
        "queue": queue,
        "ticket": ticket,
        "messages": messages.iter().map(|m| json!({
            "id": m.id, "body": m.body, "attempts": m.attempts, "enqueued_at": m.enqueued_at,
        })).collect::<Vec<_>>(),
    });
    let reply = sf_front::post_json(socket, "/__stackforge/host/queue", &body).await;
    tickets.revoke(&ticket);
    let (acked, retried) = match reply {
        Ok((200, value)) => {
            let acked: Vec<String> = value
                .get("ack")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let retried: Vec<(String, i64)> = value
                .get("retry")
                .and_then(Value::as_array)
                .map(|r| {
                    r.iter()
                        .filter_map(|e| {
                            Some((
                                e.get("id")?.as_str()?.to_owned(),
                                e.get("delay_seconds").and_then(Value::as_i64).unwrap_or(0),
                            ))
                        })
                        .collect()
                })
                .unwrap_or_default();
            (acked, retried)
        }
        _ => (Vec::new(), Vec::new()),
    };
    let _acked = tokio::task::block_in_place(|| jobs.ack(&acked));
    for (id, delay) in &retried {
        let _retried = tokio::task::block_in_place(|| jobs.retry(id, *delay, now));
    }
    for id in ids {
        let ok = acked.contains(&id);
        sink(DevEvent::Fired {
            source: "queue",
            name: queue.to_owned(),
            run_id: id,
            ok,
        });
    }
}
