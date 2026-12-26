//! The Local Runtime: what `stackforge dev` runs. It serves one app from a folder Bundle (C1)
//! that the build worker rewrites on each change: the data host and the jobs on a Unix socket
//! (host-api/1), the app's code on the project's JavaScript runtime through the launcher, and the
//! front door on `http://127.0.0.1:<port>`. Data stays in the state folder between runs and
//! reloads. Nothing is printed: every event goes to the sink, and the CLI renders it.
//!
//! The app's process is supervised as on a server (sf-supervisor's [`Slot`]): one that exits
//! starts again at the next request or job, one whose event loop is blocked is killed. A reload
//! starts the new version beside the one that runs and switches once it is ready: when its
//! migration fails or it does not start, the last good one keeps answering.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{File, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::thread::JoinHandle;
use std::time::Duration;

use axum::extract::{Path as UrlPath, RawQuery};
use axum::routing::get;
use serde_json::Value;
use sf_core::host::{Actor, ResourceKind, TicketIssuer};
use sf_front::{BoxFuture, Lease, Upstream};
use sf_host::{Clock, SignedTickets};
use sf_supervisor::Launch;
use sf_supervisor::slot::{Policy, Slot, SlotEvent, StopReason};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle as Task;

use crate::accounts::{Accounts, CONNECTED_PATH, DevPlace};
use crate::app;
use crate::dev_control::{self, Control};
use crate::manifest::{self, AppBundle};
use crate::people::DevPeople;
use crate::settings::DevSettings;
use crate::sign_in::{connected_page, leave_for, not_connected_page, parse_form, safe_return};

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
    /// Starts from nothing: the data of earlier runs is deleted first.
    pub reset: bool,
}

/// Where the Local Runtime of a project keeps its state unless told otherwise.
#[must_use]
pub fn default_state_dir(project_root: &Path) -> PathBuf {
    project_root.join(".stackforge").join("dev")
}

/// When the app's process is killed: sooner than on a server, someone is waiting. It never
/// sleeps.
fn policy() -> Policy {
    Policy {
        idle_stop: None,
        ping_every: Duration::from_secs(1),
        ping_timeout: Duration::from_secs(2),
        misses: 5,
        stop_grace: Duration::from_secs(3),
        ..Policy::default()
    }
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
    /// The app's process exited by itself; the next request or job starts it again.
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
    /// The app posted in one of its chat channels (`chat.send`).
    Chat { channel: String, title: String },
    /// The app sent a text message to a number or a person (`sms.send`).
    Sms { to: String, text: String },
    /// The host called the app back: a queue delivery, a timer or a cron.
    Fired {
        source: &'static str,
        name: String,
        run_id: String,
        ok: bool,
        /// Why the app did not run it to its end, and whether it will be tried again.
        error: Option<String>,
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
    #[error("the Enclave fields of the project cannot be kept: {0}")]
    Enclave(Box<crate::vault::VaultError>),
    #[error("another `stackforge dev` runs on this project (it holds {0})")]
    AlreadyRunning(PathBuf),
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
    Secrets(BTreeMap<String, String>),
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

    /// Runs the app on the bundle (a new one when given), keeping its data: the manifest and
    /// `people.json` are read again and new migrations are applied. Returns once the new
    /// version answers; requests are never refused meanwhile.
    ///
    /// # Errors
    /// When the bundle cannot be read, a migration fails or the app does not start. The version
    /// that ran before keeps running, and the runtime waits for the next reload.
    pub fn reload(&self, bundle_dir: Option<PathBuf>) -> Result<(), DevError> {
        let (reply, answer) = oneshot::channel();
        self.commands
            .send(Command::Reload(bundle_dir, reply))
            .map_err(|_| DevError::Stopped)?;
        answer.blocking_recv().map_err(|_| DevError::Stopped)?
    }

    /// Replaces the app's secrets (`.env.local` changed); the next reload uses them.
    pub fn set_secrets(&self, secrets: BTreeMap<String, String>) {
        let _sent = self.commands.send(Command::Secrets(secrets));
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
    sockets: PathBuf,
    launcher: PathBuf,
    /// Held as long as the runtime runs: two of them on one state would take each other's
    /// sockets and jobs.
    _lock: File,
}

impl Paths {
    fn prepare(config: &DevConfig) -> Result<Self, DevError> {
        let state = config
            .state_dir
            .clone()
            .unwrap_or_else(|| default_state_dir(&config.project_root));
        let failed = |path: &Path| {
            let path = path.to_path_buf();
            move |source| DevError::State { path, source }
        };
        std::fs::create_dir_all(&state).map_err(failed(&state))?;
        let lock_path = state.join("lock");
        let lock = File::create(&lock_path).map_err(failed(&lock_path))?;
        match lock.try_lock() {
            Ok(()) => {}
            Err(TryLockError::WouldBlock) => return Err(DevError::AlreadyRunning(lock_path)),
            Err(TryLockError::Error(source)) => return Err(failed(&lock_path)(source)),
        }
        let data = state.join("data");
        if config.reset && data.exists() {
            std::fs::remove_dir_all(&data).map_err(failed(&data))?;
        }
        std::fs::create_dir_all(&data).map_err(failed(&data))?;
        let sockets = app::socket_dir(&state);
        std::fs::create_dir_all(&sockets).map_err(failed(&sockets))?;
        let launcher = sf_supervisor::write_launcher(&state)?;
        Ok(Self {
            data,
            sockets,
            launcher,
            _lock: lock,
        })
    }
}

/// The version of the app that answers: the front and the jobs reach it through here, whatever
/// reload it comes from.
#[derive(Default)]
pub(crate) struct Live(RwLock<Option<Arc<Slot>>>);

impl Live {
    /// Makes `slot` the one that answers; the one before.
    fn replace(&self, slot: Option<Arc<Slot>>) -> Option<Arc<Slot>> {
        let mut current = match self.0.write() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        std::mem::replace(&mut *current, slot)
    }

    fn current(&self) -> Option<Arc<Slot>> {
        match self.0.read() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }
}

impl Upstream for Live {
    fn acquire(&self) -> BoxFuture<'_, Result<Lease, String>> {
        Box::pin(async move {
            let slot = self.current().ok_or("the Local Runtime is stopping")?;
            let lease = slot.acquire().await.map_err(|e| e.to_string())?;
            Ok(Lease {
                socket: lease.socket().to_path_buf(),
                guard: Some(Box::new(lease)),
            })
        })
    }
}

/// One version of the app that runs: its host server, its process and its jobs loop.
struct Session {
    slot: Arc<Slot>,
    host_server: Task<()>,
    monitor: Task<()>,
    jobs_loop: Task<()>,
    host_socket: PathBuf,
}

impl Session {
    /// Lets the version finish what it is doing, for a few seconds, then stops it. `jobs_over`
    /// is told once it starts no more job.
    async fn retire(self, jobs_over: oneshot::Sender<()>) {
        let deadline = tokio::time::Instant::now() + policy().stop_grace;
        while self.slot.metrics().in_flight > 0 && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        self.jobs_loop.abort();
        let _ended = self.jobs_loop.await;
        let _told = jobs_over.send(());
        self.monitor.abort();
        self.slot.stop(StopReason::Shutdown).await;
        self.host_server.abort();
        let _removed = std::fs::remove_file(&self.host_socket);
    }
}

struct Runtime {
    config: DevConfig,
    sink: Sink,
    paths: Paths,
    tickets: Arc<SignedTickets>,
    url: String,
    front: Task<()>,
    control: Task<()>,
    controlled: Arc<Control>,
    /// Counts the reloads: the pages open in the browser reload when it changes.
    reloads: tokio::sync::watch::Sender<u64>,
    /// The `x-stackforge-actor` the front sends, recomputed at each session.
    actor_header: Arc<RwLock<String>>,
    /// The pages' realtime sockets: they outlive a rebuild, which only changes the channels.
    realtime: Arc<sf_front::realtime::Hub>,
    /// The host of the running session, for the addresses of files and the log of its runs.
    files_host: Arc<RwLock<Option<Arc<sf_host::Host>>>>,
    accounts: Arc<DevPlace>,
    live: Arc<Live>,
    session: Option<Session>,
    /// The versions replaced by a reload that still finish a request.
    retiring: Vec<Task<()>>,
    /// Counts the sessions: each has sockets of its own.
    sessions: u64,
    /// The secrets without a value the developer was told about.
    told: BTreeSet<String>,
}

fn set<T>(shared: &RwLock<T>, value: T) {
    match shared.write() {
        Ok(mut current) => *current = value,
        Err(poisoned) => *poisoned.into_inner() = value,
    }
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
                .map_err(DevError::Random)?
                .with_quick_proofs(),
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
        let live = Arc::new(Live::default());
        let controlled = Arc::new(Control::new(
            Arc::clone(&live) as Arc<dyn Upstream>,
            Arc::clone(&tickets),
            Arc::clone(&sink),
        ));
        let control_socket = dev_control::socket(&paths.sockets);
        let control =
            dev_control::serve(&control_socket, Arc::clone(&controlled)).map_err(|source| {
                DevError::Socket {
                    path: control_socket,
                    source,
                }
            })?;
        let front_sink = Arc::clone(&sink);
        let files_host: Arc<RwLock<Option<Arc<sf_host::Host>>>> = Arc::new(RwLock::new(None));
        let (reloads, reloads_rx) = tokio::sync::watch::channel(0_u64);
        let realtime = Arc::new(sf_front::realtime::Hub::new(bundle.realtime.clone()));
        let front = Arc::new(sf_front::Front {
            upstream: Arc::clone(&live) as Arc<dyn Upstream>,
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
            hooks: Some(Arc::new(crate::hooks::HostHooks::new({
                let current = Arc::clone(&files_host);
                move || current.read().ok().and_then(|h| h.clone())
            }))),
            guests: Some(Arc::new(crate::guests::HostGuests::new({
                let current = Arc::clone(&files_host);
                move || current.read().ok().and_then(|h| h.clone())
            }))),
            paused: None,
            runs: Some(Arc::new(crate::runs::HostRuns::new({
                let current = Arc::clone(&files_host);
                move || current.read().ok().and_then(|h| h.clone())
            }))),
        });
        // Services know a developer's machine as `localhost` only.
        let accounts = Arc::new(DevPlace::new(
            &paths.data,
            &bundle.id,
            &format!("http://localhost:{port}"),
        ));
        let router = connecting(&accounts, &front.actor).merge(sf_front::router(front));
        let front = tokio::spawn(async move {
            let _ended = axum::serve(listener, router).await;
        });
        let mut runtime = Self {
            config,
            sink,
            paths,
            tickets,
            url,
            front,
            control,
            controlled,
            reloads,
            actor_header,
            realtime,
            files_host,
            accounts,
            live,
            session: None,
            retiring: Vec::new(),
            sessions: 0,
            told: BTreeSet::new(),
        };
        if let Err(error) = runtime.switch_to(bundle).await {
            runtime.stop().await;
            return Err(error);
        }
        (runtime.sink)(DevEvent::Listening {
            url: runtime.url.clone(),
        });
        Ok(runtime)
    }

    async fn serve(&mut self, mut commands: mpsc::UnboundedReceiver<Command>) {
        loop {
            match commands.recv().await {
                Some(Command::Reload(dir, reply)) => {
                    if let Some(dir) = dir {
                        self.config.bundle_dir = dir;
                    }
                    let result = self.reload().await;
                    let _sent = reply.send(result);
                }
                Some(Command::Secrets(secrets)) => self.config.secrets = secrets,
                Some(Command::Shutdown(reply)) => {
                    self.stop().await;
                    let _sent = reply.send(());
                    return;
                }
                None => {
                    self.stop().await;
                    return;
                }
            }
        }
    }

    async fn reload(&mut self) -> Result<(), DevError> {
        let bundle = AppBundle::read(&self.config.bundle_dir)?;
        self.switch_to(bundle).await?;
        self.reloads.send_modify(|n| *n += 1);
        Ok(())
    }

    /// Stops everything: no new request, then the versions that run.
    async fn stop(&mut self) {
        self.front.abort();
        self.control.abort();
        let _removed = std::fs::remove_file(dev_control::socket(&self.paths.sockets));
        self.controlled.clear();
        let _stopping = self.live.replace(None);
        if let Some(session) = self.session.take() {
            let (over, _nobody) = oneshot::channel();
            session.retire(over).await;
        }
        for retiring in self.retiring.drain(..) {
            let _ended = retiring.await;
        }
    }

    /// Tells once about each secret the app declares and `.env.local` does not give.
    fn check_secrets(&mut self, bundle: &AppBundle) {
        for secret in &bundle.secrets {
            if self.config.secrets.contains_key(&secret.name) {
                self.told.remove(&secret.name);
            } else if self.told.insert(secret.name.clone()) {
                (self.sink)(DevEvent::Warning {
                    message: format!(
                        "The secret `{0}` has no value here: add `{0}=...` to .env.local.",
                        secret.name
                    ),
                });
            }
        }
    }

    /// Tells the developer of a name of `.stackforge/settings.json` the app does not declare.
    fn check_settings(&mut self, bundle: &AppBundle) {
        let message =
            match DevSettings::of(&self.config.project_root).unknown(bundle.settings.as_ref()) {
                Ok(names) if names.is_empty() => return,
                Ok(names) => format!(
                    "The app has no setting or flag named {}: see .stackforge/settings.json.",
                    names.into_iter().collect::<Vec<_>>().join(", ")
                ),
                Err(why) => format!(".stackforge/settings.json cannot be read: {why}."),
            };
        if self.told.insert(message.clone()) {
            (self.sink)(DevEvent::Warning { message });
        }
    }

    /// The same for each connector.
    fn check_connectors(&mut self, bundle: &AppBundle) {
        for connector in &bundle.connectors {
            let told = format!("connector/{}", connector.name);
            let Some(variable) = self.accounts.missing(connector) else {
                self.told.remove(&told);
                continue;
            };
            if self.told.insert(told) {
                (self.sink)(DevEvent::Warning {
                    message: format!(
                        "The connector `{}` leads nowhere here: add `{variable}=...` to .env.local.",
                        connector.name
                    ),
                });
            }
        }
    }

    /// Starts `bundle` beside the version that runs, switches to it once it is ready, then lets
    /// the old one finish. Until then nothing of the old one is touched.
    async fn switch_to(&mut self, bundle: AppBundle) -> Result<(), DevError> {
        // people.json and the app's levels may have changed since the last session.
        let people = DevPeople::read(&self.config.project_root)?;
        let (_, header) = people.actor(self.config.as_person.as_deref(), &bundle.access)?;
        self.sessions += 1;
        let host_socket = self
            .paths
            .sockets
            .join(format!("host-{}.sock", self.sessions));
        let app_socket = self
            .paths
            .sockets
            .join(format!("app-{}.sock", self.sessions));
        // Settings that lead nowhere do not stop the app: it is told, and has no AI.
        let ai = crate::ai::dev(&self.config.secrets, &bundle.id).unwrap_or_else(|why| {
            (self.sink)(DevEvent::Warning {
                message: format!("The AI of .env.local is not set up: {why}"),
            });
            None
        });
        self.accounts
            .follow(&self.config.secrets, &bundle.connectors);
        let enclave = crate::agreements::Keeper {
            key: crate::vault::dev_enclave_key(&self.paths.data, &bundle.id)
                .map_err(|e| DevError::Enclave(Box::new(e)))?,
            agreements: Arc::new(crate::agreements::AllAsked(sf_host::EnclaveUse::list(
                &bundle.data,
            ))),
        };
        let opened = app::open_host(
            bundle.setup(&self.config.secrets, people.people()),
            None,
            &self.paths.data,
            &host_socket,
            &self.tickets,
            &self.sink,
            app::Extras {
                mailer: None,
                connections: Some(crate::accounts::for_app(
                    &self.accounts,
                    self.accounts.app(),
                )),
                settings: Some(Arc::new(DevSettings::of(&self.config.project_root))),
                ai,
                chat: None,
                sms: None,
                webhooks: bundle.webhooks.clone(),
                computes: bundle.computes.clone(),
                leaving: bundle.leaving.clone(),
                webhooks_out: None,
                open: bundle.open.clone(),
                guests: crate::guests::dev_entry(&bundle, &self.url, &self.paths.data, &self.sink),
                mail_triggers: bundle.mail_triggers.clone(),
                mailboxes: Some(dev_mailboxes(&bundle.id)),
                enclave: Some((bundle.data.clone(), enclave)),
                faults: Some(self.controlled.faults()),
                admin: None,
                inbox: None,
                realtime: Some(Arc::clone(&self.realtime)),
                file_origin: Some({
                    let url = self.url.clone();
                    Arc::new(move || url.clone())
                }),
                bridges: Some((
                    bundle.bridges.clone(),
                    Arc::new(crate::bridges::NoProviders) as Arc<dyn sf_host::Bridges>,
                )),
            },
        )?;
        let env = app::app_env(
            &host_socket,
            opened.token,
            &app_socket,
            true,
            Some(self.url.clone()),
        );
        let launch = Launch {
            runtime: self.config.js_runtime.clone(),
            args: vec![
                self.paths.launcher.display().to_string(),
                bundle.entry.display().to_string(),
            ],
            cwd: self.config.project_root.clone(),
            env,
            inherit_env: true,
        };
        let ready = Arc::new(AtomicBool::new(false));
        let slot = Slot::new(
            launch,
            app_socket,
            policy(),
            slot_events(Arc::clone(&self.sink), Arc::clone(&ready)),
        );
        // Started now; the lease is let go at once, and the policy never stops it.
        if let Err(error) = slot.acquire().await {
            opened.server.abort();
            let _removed = std::fs::remove_file(&host_socket);
            return Err(error.into());
        }
        ready.store(true, Ordering::Relaxed);

        // The new version is ready: from here on it answers.
        self.check_secrets(&bundle);
        self.check_settings(&bundle);
        self.check_connectors(&bundle);
        set(&self.actor_header, header);
        self.realtime.set_channels(bundle.realtime.clone());
        set(&self.files_host, Some(Arc::clone(&opened.host)));
        self.controlled.set(
            Arc::clone(&opened.host),
            Arc::clone(&opened.jobs),
            bundle.crons.clone(),
            bundle
                .resources
                .iter()
                .filter(|r| r.kind == ResourceKind::Schedule)
                .map(|r| r.name.clone())
                .collect(),
        );
        let _before = self.live.replace(Some(Arc::clone(&slot)));
        // One version at a time takes the jobs: this one waits until the old one let go.
        let (over, jobs_over) = oneshot::channel();
        self.retiring.retain(|task| !task.is_finished());
        match self.session.take() {
            Some(old) => self.retiring.push(tokio::spawn(old.retire(over))),
            None => drop(over),
        }
        let jobs = app::jobs_loop(
            opened.host,
            opened.jobs,
            bundle.crons,
            Arc::clone(&self.live) as Arc<dyn Upstream>,
            Arc::clone(&self.tickets),
            Arc::clone(&self.sink),
            None,
        );
        self.session = Some(Session {
            monitor: slot.spawn_monitor(),
            slot,
            host_server: opened.server,
            jobs_loop: tokio::spawn(async move {
                let _over = jobs_over.await;
                jobs.await;
            }),
            host_socket,
        });
        Ok(())
    }
}

/// The addresses of the app here: nothing outside knows them.
fn dev_mailboxes(app: &str) -> sf_host::Mailboxes {
    let sender = sf_host::dev_sender(app);
    Arc::new(move |name| format!("{name}.{sender}"))
}

/// Where the developer connects the accounts of the connectors, theirs and the app's:
/// `/_sf/connect/<name>`, and back from the service.
fn connecting(accounts: &Arc<DevPlace>, actor: &Actor) -> axum::Router {
    let by = match actor {
        Actor::User(id) | Actor::Job(id) => id.clone(),
        Actor::App(_)
        | Actor::Anyone(_)
        | Actor::Guest(_)
        | Actor::Machine { .. }
        | Actor::None => crate::LOCAL_PERSON.to_owned(),
    };
    let (place, person) = (Arc::clone(accounts), by.clone());
    let start = move |UrlPath(name): UrlPath<String>, RawQuery(query): RawQuery| async move {
        let query = parse_form(&query.unwrap_or_default());
        let back = safe_return(query.get("return").map(String::as_str));
        Accounts(&*place)
            .start(place.app(), &name, &person, Some(back), false)
            .map_or_else(|why| not_connected_page(&why), |url| leave_for(&url))
    };
    let place = Arc::clone(accounts);
    let finish = move |RawQuery(query): RawQuery| async move {
        // It calls the service.
        let done = tokio::task::spawn_blocking(move || {
            let query = parse_form(&query.unwrap_or_default());
            Accounts(&*place).finish(&query, Some(&by))
        });
        connected_page(
            done.await
                .unwrap_or_else(|_| Err("Try again in a moment.".into())),
        )
    };
    axum::Router::new()
        .route(&format!("{}{{name}}", sf_host::CONNECT_PATH), get(start))
        .route(CONNECTED_PATH, get(finish))
}

/// What happens to the app's process, as the developer reads it. A start that fails before the
/// version was ever `ready` is the error of the reload itself.
fn slot_events(sink: Sink, ready: Arc<AtomicBool>) -> impl Fn(SlotEvent) + Send + Sync + 'static {
    move |event| match event {
        SlotEvent::Starting => {}
        SlotEvent::Ready { pid, ms } => {
            sink(DevEvent::AppStarted { pid });
            sink(DevEvent::AppReady { ms });
        }
        SlotEvent::StartFailed { error } => {
            if ready.load(Ordering::Relaxed) {
                sink(DevEvent::Warning {
                    message: format!("The app could not start again: {error}."),
                });
            }
        }
        SlotEvent::Stopped { reason } => match reason {
            StopReason::Exited(status) => sink(DevEvent::AppExited { status }),
            StopReason::Watchdog => sink(DevEvent::AppExited {
                status: "killed: its event loop was blocked, as by a loop that never ends".into(),
            }),
            StopReason::Idle | StopReason::Shutdown => {}
        },
        SlotEvent::Log { stream, line } => sink(DevEvent::AppLog { stream, line }),
    }
}
