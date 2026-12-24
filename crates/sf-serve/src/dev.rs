//! The Local Runtime: what `stackforge dev` runs. It serves one app from a folder Bundle (C1)
//! that the build worker rewrites on each change: the data host and the jobs on a Unix socket
//! (host-api/1), the app's code on the project's JavaScript runtime through the launcher, and the
//! front door on `http://127.0.0.1:<port>`. Data stays in the state folder between runs and
//! reloads. Nothing is printed: every event goes to the sink, and the CLI renders it.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::Value;
use sf_core::host::TicketIssuer;
use sf_host::{Clock, SignedTickets};
use sf_supervisor::{AppProcess, Launch, Stream};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle as Task;

use crate::app;
use crate::manifest::{self, AppBundle};
use crate::people::DevPeople;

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
    /// `--as`: a person of `.stackforge/people.json` every request acts for; the local
    /// developer, an admin, when `None`.
    pub as_person: Option<String>,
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
    /// A mail the app sent, kept instead of sent: `path` is its `.eml` file.
    Mail {
        message_id: String,
        to: Vec<String>,
        subject: String,
        path: Option<PathBuf>,
    },
    /// The app notified a person (`notification.send`).
    Notification {
        person: String,
        title: String,
        link: Option<String>,
    },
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
    People(#[from] crate::people::PeopleError),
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
    #[error("the system has no randomness for the ticket key: {0}")]
    Random(getrandom::Error),
}

pub(crate) type Sink = Arc<dyn Fn(DevEvent) + Send + Sync>;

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
        let sockets = app::socket_dir(&state);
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
    tickets: Arc<SignedTickets>,
    url: String,
    front: Task<()>,
    /// Counts the reloads: the pages open in the browser reload when it changes.
    reloads: tokio::sync::watch::Sender<u64>,
    /// The `x-stackforge-actor` the front sends, recomputed at each session.
    actor_header: Arc<RwLock<String>>,
    /// The pages' realtime sockets: they outlive a rebuild, which only changes the channels.
    realtime: Arc<sf_front::realtime::Hub>,
    /// The host of the running session, for the addresses of files and the log of its runs.
    files_host: Arc<RwLock<Option<Arc<sf_host::Host>>>>,
    session: Option<Session>,
    exited: mpsc::UnboundedReceiver<String>,
    exited_tx: mpsc::UnboundedSender<String>,
}

impl Runtime {
    async fn boot(config: DevConfig, sink: Sink) -> Result<Self, DevError> {
        let paths = Paths::prepare(&config)?;
        let bundle = AppBundle::read(&config.bundle_dir)?;
        let people = DevPeople::read(&config.project_root)?;
        let (actor, header) = people.actor(config.as_person.as_deref(), &bundle.access)?;
        let actor_header = Arc::new(RwLock::new(header));
        let tickets = Arc::new(
            SignedTickets::new(crate::LOCAL_HOST, bundle.id.clone(), Clock::System)
                .map_err(DevError::Random)?,
        );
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
        let files_host: Arc<RwLock<Option<Arc<sf_host::Host>>>> = Arc::new(RwLock::new(None));
        let (reloads, reloads_rx) = tokio::sync::watch::channel(0_u64);
        let realtime = Arc::new(sf_front::realtime::Hub::new(bundle.realtime.clone()));
        let front = Arc::new(sf_front::Front {
            upstream: Arc::new(paths.app_socket.clone()),
            // Always the folder, even before a first page: a rebuild may add it.
            assets: Some(config.bundle_dir.join("assets")),
            actor,
            gate: None,
            actor_header: Some({
                let header = Arc::clone(&actor_header);
                Box::new(move || {
                    Some(
                        header
                            .read()
                            .map_or_else(|e| e.into_inner().clone(), |h| h.clone()),
                    )
                })
            }),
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
            realtime: Some(Arc::clone(&realtime)),
            files: Some(Arc::new(crate::files::HostFiles::new({
                let current = Arc::clone(&files_host);
                move || current.read().ok().and_then(|h| h.clone())
            }))),
            runs: Some(Arc::new(crate::runs::HostRuns::new({
                let current = Arc::clone(&files_host);
                move || current.read().ok().and_then(|h| h.clone())
            }))),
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
            actor_header,
            realtime,
            files_host,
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
        let crons = bundle.crons.clone();
        // people.json and the app's levels may have changed since the last session.
        let people = DevPeople::read(&self.config.project_root)?;
        let (_, header) = people.actor(self.config.as_person.as_deref(), &bundle.access)?;
        match self.actor_header.write() {
            Ok(mut current) => *current = header,
            Err(poisoned) => *poisoned.into_inner() = header,
        }
        self.realtime.set_channels(bundle.realtime.clone());
        let opened = app::open_host(
            bundle.setup(&self.config.secrets, people.people()),
            None,
            &self.paths.data,
            &self.paths.host_socket,
            &self.tickets,
            &self.sink,
            app::Extras {
                mailer: None,
                admin: None,
                inbox: None,
                realtime: Some(Arc::clone(&self.realtime)),
                file_origin: Some(self.url.clone()),
                bridges: Some((
                    bundle.consumes.clone(),
                    Arc::new(crate::bridges::NoProviders) as Arc<dyn sf_host::Bridges>,
                )),
            },
        )?;
        if let Ok(mut current) = self.files_host.write() {
            *current = Some(Arc::clone(&opened.host));
        }
        let telemetry = Arc::clone(opened.host.telemetry());
        let host_server = opened.server;
        let jobs = opened.jobs;
        let env = app::app_env(
            &self.paths.host_socket,
            opened.token,
            &self.paths.app_socket,
            true,
        );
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

        let jobs_loop = tokio::spawn(app::jobs_loop(
            jobs,
            crons,
            Arc::new(self.paths.app_socket.clone()),
            Arc::clone(&self.tickets),
            telemetry,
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
