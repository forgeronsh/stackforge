//! The serve profile: the Forgeron Runtime of a self-hosted server (a VPS, an Organization's own
//! machine), the same host as `stackforge dev` with several apps. Forgeron Cloud runs apps on
//! its own platform instead; the conformance suite holds every runtime to the same host-api/1.
//!
//! Each app keeps its own data, host socket, tickets and jobs, always open; its process starts
//! on the first request (or job), stops once idle and is killed by the watchdog when it stops
//! answering (sf-supervisor's [`Slot`]). The front door routes each request by
//! its address: `notes.<base domain>` to `notes`.
//!
//! With [`InstallConfig`], apps run the versions installed from sealed bundles through the admin
//! socket ([`crate::install`]) instead of a fixed folder.
//!
//! With [`ServeConfig::sign_in`], members sign in at `sign-in.<base domain>` and every request
//! acts for its person, with their levels in the app ([`crate::sign_in`]); without it, requests
//! act for no one. With it too, `mcp.<base domain>/mcp` is the Organization's one MCP address
//! for the tools of every app, each acting for the member ([`crate::mcp`]).
//!
//! With [`ServeConfig::server`], it is a server in production: HTTPS, mail that leaves, metrics
//! ([`crate::server`]). Apps run on the server's Bun or Node.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as _;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::thread::JoinHandle;
use std::time::Duration;

use sf_core::host::{Actor, TicketIssuer};
use sf_front::{BoxFuture, ByLabel, Front, Lease, Sites, Upstream};
use sf_host::{Clock, SignedTickets};
use sf_supervisor::slot::{Policy, Slot, SlotEvent, SlotMetrics, StopReason};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle as Task;

use crate::McpTools;
use crate::acme::{Challenges, Keeper};
use crate::admin::{AdminApp, OrgAdmin};
use crate::app;
use crate::backup::Backups;
use crate::bridges::{BridgeApp, ServerBridges};
use crate::chat::{ChatError, ChatQueue};
use crate::codemode::CodeMode;
use crate::dev::{DevError, DevEvent, Sink};
use crate::door::{self, Certs, Plain, Tls};
use crate::floor::{Floor, Known};
use crate::install::{self, Ground, InstallConfig, LiveApp};
use crate::mail_server::{Apps, MailServer};
use crate::manifest::AppBundle;
use crate::mcp::{MCP_LABEL, McpApp, McpSite};
use crate::peers::{Peers, Side};
use crate::revoke::Revoker;
use crate::server::{Gauges, ServerConfig, ServerEvent, StateLock, Traffic};
use crate::sign_in::{AppGate, AppInfo, Org, SIGN_IN_LABEL, SentMail, SignInConfig, SignInSite};
use crate::sms::{SmsError, SmsQueue};
use crate::smtp::MailQueue;
use crate::trust::ServerTrust;

/// One app of the server.
#[derive(Debug, Clone)]
pub struct AppConfig {
    /// The first label of its address (`notes` for `notes.<base domain>`): lowercase letters,
    /// digits and `-`.
    pub name: String,
    /// Its folder Bundle (C1). Not read on a server with [`ServeConfig::install`]: versions come
    /// through the admin socket.
    pub bundle_dir: PathBuf,
    pub secrets: BTreeMap<String, String>,
    /// Started with the server and never stopped for idleness.
    pub always_on: bool,
}

/// What a server runs.
#[derive(Debug, Clone)]
pub struct ServeConfig {
    pub apps: Vec<AppConfig>,
    /// Data (`apps/<name>/data`), sockets and the launcher.
    pub state_dir: PathBuf,
    /// The front door's address; port 0 picks a free one.
    pub listen: SocketAddr,
    /// The domain the apps live under; `None` routes on the first label of any address.
    pub base_domain: Option<String>,
    /// The JavaScript runtime that runs the apps (`bun`, or `node` 22.18 and later).
    pub js_runtime: PathBuf,
    /// When apps start, sleep and are killed: `idle_stop: None` keeps them running, for a
    /// server with memory to spare.
    pub policy: Policy,
    /// The trust root and the official release the runtime checks itself against (Integrity
    /// v1); `None`: a runtime built from source, "community".
    pub trust: Option<TrustFiles>,
    /// Apps installed from sealed bundles, with the admin socket; `None` runs each app's
    /// `bundle_dir` as it is.
    pub install: Option<InstallConfig>,
    /// Members sign in (C10); needs `base_domain`. `None`: requests act for no one.
    pub sign_in: Option<SignInConfig>,
    /// What a server in production adds; `None`: plain HTTP on a computer.
    pub server: Option<ServerConfig>,
}

impl ServeConfig {
    fn fence(&self) -> app::Fence {
        app::Fence(self.server.as_ref().and_then(|s| s.sandbox.clone()))
    }
}

/// Where the runtime finds what its self-check believes (C9).
#[derive(Debug, Clone)]
pub struct TrustFiles {
    /// The trust root (`stackforge.trust-root/1`).
    pub root: PathBuf,
    /// The official release, a TrustEnvelope of a `runtime-release` signed by the runtime key.
    pub runtime_release: PathBuf,
}

/// The runtime's integrity, shared by every host it opens: a host opened later (an update, a
/// rollback) starts with the current verdict, and a new verdict reaches every host still open.
#[derive(Clone)]
pub(crate) struct IntegrityWatch {
    status: Arc<Mutex<sf_host::Integrity>>,
    hosts: Arc<Mutex<Vec<Weak<sf_host::Host>>>>,
}

impl IntegrityWatch {
    pub(crate) fn new(status: sf_host::Integrity) -> Self {
        Self {
            status: Arc::new(Mutex::new(status)),
            hosts: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub(crate) fn current(&self) -> sf_host::Integrity {
        match self.status.lock() {
            Ok(status) => *status,
            Err(poisoned) => *poisoned.into_inner(),
        }
    }

    /// Follows `host` until it closes.
    pub(crate) fn adopt(&self, host: &Arc<sf_host::Host>) {
        if let Ok(mut hosts) = self.hosts.lock() {
            hosts.retain(|h| h.strong_count() > 0);
            hosts.push(Arc::downgrade(host));
        }
    }

    fn set(&self, status: sf_host::Integrity) {
        match self.status.lock() {
            Ok(mut current) => *current = status,
            Err(poisoned) => *poisoned.into_inner() = status,
        }
        if let Ok(mut hosts) = self.hosts.lock() {
            hosts.retain(|h| h.strong_count() > 0);
            for host in hosts.iter().filter_map(Weak::upgrade) {
                host.set_integrity(status);
            }
        }
    }
}

/// How often the runtime checks itself again.
pub const SELF_CHECK_EVERY: Duration = Duration::from_secs(60 * 60);

/// The runtime's self-check: its own executable against the official release (C9).
#[must_use]
pub fn self_check(trust: Option<&TrustFiles>) -> sf_host::integrity::SelfCheck {
    let read = |path: &Path| {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
    };
    let root = trust.and_then(|t| read(&t.root));
    let release = trust.and_then(|t| read(&t.runtime_release));
    let exe = std::env::current_exe().unwrap_or_default();
    sf_host::integrity::check_runtime(
        &exe,
        release.as_ref(),
        root.as_ref(),
        sf_host::integrity::platform(),
        &sf_host::Clock::System.now(),
    )
}

/// What happened, for the server's logs.
#[derive(Debug, Clone)]
pub enum ServeEvent {
    /// The front door listens.
    Listening { url: String },
    /// Something about one app; the same events as the Local Runtime.
    App { app: String, event: DevEvent },
    /// An app's process stopped: idle, killed by the watchdog, exited or shut down.
    AppStopped { app: String, reason: StopReason },
    /// The runtime checked itself (at start, then every hour when the verdict changes):
    /// `official`, `community` or `modified`, with the codes that say why.
    Integrity {
        status: String,
        reasons: Vec<String>,
        banner: Option<String>,
    },
    /// The sign-in mailed a code or an invitation (kept in `outbox/` for now).
    Mail(SentMail),
    /// What the production side of the server did.
    Server(ServerEvent),
}

/// Why the server could not start.
#[derive(Debug, thiserror::Error)]
pub enum ServeError {
    #[error("invalid configuration: {0}")]
    Config(String),
    #[error("app `{app}`: {source}")]
    App { app: String, source: Box<DevError> },
    #[error("cannot prepare the state folder {path}: {source}")]
    State {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("cannot listen on {address}: {source}")]
    Listen {
        address: SocketAddr,
        source: std::io::Error,
    },
    #[error("cannot open the members: {0}")]
    Members(#[from] crate::sign_in::SignInError),
    #[error("cannot start the runtime: {0}")]
    Runtime(std::io::Error),
    #[error("the server has stopped")]
    Stopped,
    #[error("the mail provider cannot be used: {0}")]
    Mail(#[from] crate::smtp::MailError),
    #[error(transparent)]
    Chat(#[from] ChatError),
    #[error(transparent)]
    Sms(#[from] SmsError),
    #[error("HTTPS cannot start: {0}")]
    Certificate(#[from] crate::door::CertError),
}

/// The counters of one app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppMetrics {
    pub app: String,
    pub slot: SlotMetrics,
}

/// A running server.
pub struct ServeHandle {
    url: String,
    slots: ByLabel<AppSlot>,
    org: Option<Arc<Org>>,
    shutdown: Option<oneshot::Sender<oneshot::Sender<()>>>,
    thread: Option<JoinHandle<()>>,
}

impl ServeHandle {
    /// The front door, `http://<address>:<port>`.
    #[must_use]
    pub fn url(&self) -> &str {
        &self.url
    }

    /// The members of the Organization, when they sign in.
    #[must_use]
    pub fn org(&self) -> Option<&Arc<Org>> {
        self.org.as_ref()
    }

    /// The counters of every app, by name.
    #[must_use]
    pub fn metrics(&self) -> Vec<AppMetrics> {
        metrics_of(&self.slots.all())
    }

    /// The same counters in the Prometheus text format, for a scraper.
    #[must_use]
    pub fn metrics_text(&self) -> String {
        metrics_text(&self.metrics())
    }

    /// Stops every app and the front door.
    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let (reply, done) = oneshot::channel();
            if shutdown.send(reply).is_ok() {
                let _stopped = done.blocking_recv();
            }
        }
        if let Some(thread) = self.thread.take() {
            let _joined = thread.join();
        }
    }
}

impl Drop for ServeHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Renders counters in the Prometheus text format.
#[must_use]
pub fn metrics_text(apps: &[AppMetrics]) -> String {
    type Read = fn(&SlotMetrics) -> u64;
    let series: [(&str, &str, &str, Read); 9] = [
        (
            "stackforge_app_running",
            "gauge",
            "1 while the app's process runs",
            |m| u64::from(m.running),
        ),
        (
            "stackforge_app_starts_total",
            "counter",
            "Processes started",
            |m| m.starts,
        ),
        (
            "stackforge_app_start_failures_total",
            "counter",
            "Starts that failed",
            |m| m.start_failures,
        ),
        (
            "stackforge_app_idle_stops_total",
            "counter",
            "Stops for idleness",
            |m| m.idle_stops,
        ),
        (
            "stackforge_app_watchdog_kills_total",
            "counter",
            "Kills by the watchdog",
            |m| m.watchdog_kills,
        ),
        (
            "stackforge_app_exits_total",
            "counter",
            "Processes that exited by themselves",
            |m| m.exits,
        ),
        (
            "stackforge_app_leases_total",
            "counter",
            "Requests and job wake-ups",
            |m| m.leases,
        ),
        (
            "stackforge_app_in_flight",
            "gauge",
            "Requests and jobs in progress",
            |m| m.in_flight as u64,
        ),
        (
            "stackforge_app_last_start_ms",
            "gauge",
            "Duration of the last start",
            |m| m.last_start_ms,
        ),
    ];
    let mut text = String::new();
    for (name, kind, help, read) in series {
        let _ok = writeln!(text, "# HELP {name} {help}.\n# TYPE {name} {kind}");
        for app in apps {
            let _ok = writeln!(text, "{name}{{app=\"{}\"}} {}", app.app, read(&app.slot));
        }
    }
    text
}

/// Sends a request to a [`Slot`], starting the app when it sleeps.
struct SlotUpstream(Arc<Slot>);

impl Upstream for SlotUpstream {
    fn acquire(&self) -> BoxFuture<'_, Result<Lease, String>> {
        Box::pin(async move {
            let lease = self.0.acquire().await.map_err(|e| e.to_string())?;
            Ok(Lease {
                socket: lease.socket().to_path_buf(),
                guard: Some(Box::new(lease)),
            })
        })
    }
}

/// Whether an app can answer at `<label>.<domain>`.
pub(crate) fn check_label(label: &str) -> Result<(), ServeError> {
    let valid = !label.is_empty()
        && label.len() <= 63
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !valid {
        return Err(ServeError::Config(format!(
            "`{label}` is not an address label (lowercase letters, digits and `-`)"
        )));
    }
    if label == SIGN_IN_LABEL || label == MCP_LABEL {
        return Err(ServeError::Config(format!(
            "`{label}` is an address of the server (sign-in, MCP), not of an app"
        )));
    }
    Ok(())
}

fn check(config: &ServeConfig) -> Result<(), ServeError> {
    if config.apps.is_empty() && config.install.is_none() {
        return Err(ServeError::Config("no app to serve".into()));
    }
    let mut seen = BTreeSet::new();
    for app in &config.apps {
        check_label(&app.name)?;
        if !seen.insert(app.name.as_str()) {
            return Err(ServeError::Config(format!(
                "two apps are named `{}`",
                app.name
            )));
        }
    }
    if config.sign_in.is_some() && config.base_domain.is_none() {
        return Err(ServeError::Config(
            "sign-in needs a base domain (sign-in.<domain>)".into(),
        ));
    }
    Ok(())
}

/// The members store, with the access of every app.
fn open_org(
    config: &ServeConfig,
    sink: &Arc<dyn Fn(ServeEvent) + Send + Sync>,
) -> Result<Option<Arc<Org>>, ServeError> {
    let (Some(sign_in), Some(domain)) = (&config.sign_in, &config.base_domain) else {
        return Ok(None);
    };
    let mut apps = BTreeMap::new();
    // Installed apps tell their access when a version starts (`Org::register_app`).
    for spec in config.apps.iter().filter(|_| config.install.is_none()) {
        let bundle = AppBundle::read(&spec.bundle_dir).map_err(|source| ServeError::App {
            app: spec.name.clone(),
            source: Box::new(DevError::Bundle(source)),
        })?;
        apps.insert(spec.name.clone(), AppInfo::of(&bundle));
    }
    let sink = Arc::clone(sink);
    let org = Org::open(
        &config.state_dir,
        domain,
        sign_in.clone(),
        apps,
        move |mail| {
            sink(ServeEvent::Mail(mail));
        },
    )?;
    Ok(Some(Arc::new(org)))
}

/// Starts the server and returns once the front door listens; the apps start on demand
/// (`always_on` ones before it returns).
///
/// # Errors
/// When the configuration, a bundle, the state folder or the address fails.
pub fn serve(
    config: ServeConfig,
    sink: impl Fn(ServeEvent) + Send + Sync + 'static,
) -> Result<ServeHandle, ServeError> {
    check(&config)?;
    std::fs::create_dir_all(&config.state_dir).map_err(|source| ServeError::State {
        path: config.state_dir.clone(),
        source,
    })?;
    let lock = StateLock::take(&config.state_dir).map_err(|source| ServeError::State {
        path: config.state_dir.clone(),
        source,
    })?;
    crate::backup::settled(&config.state_dir).map_err(|source| ServeError::State {
        path: config.state_dir.clone(),
        source,
    })?;
    let traffic = Arc::new(Traffic::default());
    let seen = Arc::clone(&traffic);
    let sink: Arc<dyn Fn(ServeEvent) + Send + Sync> = Arc::new(move |event| {
        seen.see(&event);
        sink(event);
    });
    let org = open_org(&config, &sink)?;
    let booted_org = org.clone();
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .thread_name("stackforge-serve")
        .build()
        .map_err(ServeError::Runtime)?;
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let (shutdown_tx, shutdown_rx) = oneshot::channel::<oneshot::Sender<()>>();
    let thread = std::thread::Builder::new()
        .name("stackforge-serve".into())
        .spawn(move || {
            // Held until every app has stopped.
            let _lock = lock;
            runtime.block_on(async move {
                match Server::boot(config, booted_org, traffic, Arc::clone(&sink)).await {
                    Ok(server) => {
                        let slots = server.known.slots.clone();
                        let _sent = started_tx.send(Ok((server.url.clone(), slots)));
                        if let Ok(reply) = shutdown_rx.await {
                            server.shutdown().await;
                            let _sent = reply.send(());
                        } else {
                            server.shutdown().await;
                        }
                    }
                    Err(error) => {
                        let _sent = started_tx.send(Err(error));
                    }
                }
            });
        })
        .map_err(ServeError::Runtime)?;
    match started_rx.recv() {
        Ok(Ok((url, slots))) => Ok(ServeHandle {
            url,
            slots,
            org,
            shutdown: Some(shutdown_tx),
            thread: Some(thread),
        }),
        Ok(Err(error)) => {
            let _joined = thread.join();
            Err(error)
        }
        Err(_) => Err(ServeError::Stopped),
    }
}

/// The host of an app, as it is now.
type AppHost = Arc<dyn Fn() -> Option<Arc<sf_host::Host>> + Send + Sync>;

/// The process of an app: fixed, or the version an installer made live (it changes).
#[derive(Clone)]
pub(crate) enum AppSlot {
    Fixed(Arc<Slot>),
    Installed(Arc<LiveApp>),
}

impl AppSlot {
    fn metrics(&self) -> SlotMetrics {
        match self {
            Self::Fixed(slot) => slot.metrics(),
            Self::Installed(app) => app.metrics(),
        }
    }
}

/// An app that runs a fixed folder.
struct RunningApp {
    slot: Arc<Slot>,
    tasks: Vec<Task<()>>,
}

struct Server {
    url: String,
    /// The fixed apps; the installed ones are in `known`.
    apps: Vec<RunningApp>,
    known: Known,
    /// The doors: they end by themselves once `stop` is set, the requests in progress first.
    fronts: Vec<Task<()>>,
    stop: watch::Sender<bool>,
    /// What runs beside the apps until the end: self-check, admin socket, mail, certificates.
    beside: Vec<Task<()>>,
}

/// The app's way to its chat channels.
pub(crate) fn chat(
    queue: &Arc<ChatQueue>,
    org: Option<&Arc<Org>>,
    app: &str,
) -> Arc<dyn sf_host::Chat> {
    Arc::new(crate::chat::AppChat {
        app: app.to_owned(),
        queue: Arc::clone(queue),
        origin: org.map(|org| org.own_origin(app)),
    })
}

/// The app's way to the provider of text messages.
pub(crate) fn sms(
    queue: &Arc<SmsQueue>,
    org: Option<&Arc<Org>>,
    app: &str,
) -> Arc<dyn sf_host::Sms> {
    Arc::new(crate::sms::AppSms {
        app: app.to_owned(),
        queue: Arc::clone(queue),
        org: org.map(Arc::clone),
    })
}

/// The app's way out for its mails, when the server has a provider.
pub(crate) fn mailer(mail: Option<&Arc<MailQueue>>, app: &str) -> Option<Arc<dyn sf_host::Mailer>> {
    mail.map(|queue| {
        Arc::new(crate::smtp::AppMailer {
            app: app.to_owned(),
            queue: Arc::clone(queue),
        }) as Arc<dyn sf_host::Mailer>
    })
}

async fn bind(address: SocketAddr) -> Result<TcpListener, ServeError> {
    let bound = TcpListener::bind(address).await;
    let source = match bound {
        Ok(listener) => return Ok(listener),
        Err(e) => e,
    };
    // `[::]` means every address: on a machine without IPv6, those of IPv4.
    let every = address.ip() == std::net::Ipv6Addr::UNSPECIFIED;
    let taken = matches!(
        source.kind(),
        std::io::ErrorKind::AddrInUse | std::io::ErrorKind::PermissionDenied
    );
    if every && !taken {
        let plain = SocketAddr::from((std::net::Ipv4Addr::UNSPECIFIED, address.port()));
        if let Ok(listener) = TcpListener::bind(plain).await {
            return Ok(listener);
        }
    }
    Err(ServeError::Listen { address, source })
}

impl Server {
    async fn boot(
        config: ServeConfig,
        org: Option<Arc<Org>>,
        traffic: Arc<Traffic>,
        sink: Arc<dyn Fn(ServeEvent) + Send + Sync>,
    ) -> Result<Self, ServeError> {
        let production = config.server.clone().unwrap_or_default();
        // What can be wrong in the operator's settings is told before any app starts.
        let listener = bind(config.listen).await?;
        // Before any app starts: each is told its own address.
        if let (Some(org), Ok(address)) = (&org, listener.local_addr()) {
            org.listening_on(address.port());
        }
        let plain_listener = match production
            .plain_listen
            .filter(|_| production.tls.is_https())
        {
            Some(address) => Some(bind(address).await?),
            None => None,
        };
        let metrics_listener = match production.metrics_listen {
            Some(address) => Some(bind(address).await?),
            None => None,
        };
        let mail_listener = match &production.receive {
            Some(receive) => Some((bind(receive.listen).await?, receive)),
            None => None,
        };
        let certs = Arc::new(Certs::default());
        if let Tls::Files { cert, key } = &production.tls {
            certs.put_every(door::load_files(cert, key)?);
        }
        let mail = match &production.mail {
            Some(smtp) => {
                let hello = config.base_domain.as_deref().unwrap_or("localhost");
                let queue = tokio::task::block_in_place(|| {
                    MailQueue::open(&config.state_dir, smtp, hello)
                })?;
                Some(Arc::new(queue))
            }
            None => None,
        };
        let (chat, sms) = tokio::task::block_in_place(|| {
            let vault =
                crate::vault::Vault::shared(&config.state_dir).map_err(|e| ServeError::State {
                    path: config.state_dir.clone(),
                    source: std::io::Error::other(e.to_string()),
                })?;
            Ok::<_, ServeError>((
                Arc::new(ChatQueue::open(&config.state_dir, Arc::clone(&vault))?),
                Arc::new(SmsQueue::open(&config.state_dir, vault)?),
            ))
        })?;
        if let (Some(org), Some(mail)) = (&org, &mail) {
            org.send_through(Arc::clone(mail));
        }
        let mkdir = |path: &Path| {
            std::fs::create_dir_all(path).map_err(|source| ServeError::State {
                path: path.to_path_buf(),
                source,
            })
        };
        let sockets = app::socket_dir(&config.state_dir);
        // What another run left, however it ended.
        let _absent = std::fs::remove_dir_all(&sockets);
        mkdir(&sockets)?;
        // In a folder of its own: Bun reads the folder of the file it runs, and a confined app
        // must not see the state folder.
        let launcher_dir = config.state_dir.join("launcher");
        mkdir(&launcher_dir)?;
        let launcher =
            sf_supervisor::write_launcher(&launcher_dir).map_err(|e| ServeError::State {
                path: config.state_dir.clone(),
                source: std::io::Error::other(e.to_string()),
            })?;
        let check = tokio::task::block_in_place(|| self_check(config.trust.as_ref()));
        report_integrity(&sink, &check);
        let watch = IntegrityWatch::new(check.status);
        let known = Known::default();
        // The Administration ops reach the members and the other apps through it.
        let admin = org.as_ref().map(|org| {
            OrgAdmin::new(
                Arc::clone(org),
                &config.state_dir,
                config
                    .apps
                    .iter()
                    .filter(|_| config.install.is_none())
                    .map(|spec| AdminApp {
                        label: spec.name.clone(),
                        bundle_dir: spec.bundle_dir.clone(),
                    })
                    .collect(),
                known.installed.clone(),
            )
        });
        // The apps reach each other through it.
        let peers = config.state_dir.join("bridge-peers.json");
        let peers = Peers::open(peers.clone()).map_err(|source| ServeError::App {
            app: "bridges".into(),
            source: Box::new(DevError::State {
                path: peers,
                source,
            }),
        })?;
        let bridges = Arc::new(ServerBridges::new(org.clone(), peers));
        let mut apps = Vec::new();
        let mut beside = Vec::new();
        let mut floor = None;
        if let Some(install) = &config.install {
            let trust = ServerTrust::open(install.policy.clone(), &config.state_dir)
                .map(Arc::new)
                .map_err(|source| ServeError::App {
                    app: "admin".into(),
                    source: Box::new(DevError::State {
                        path: config.state_dir.join("trust.json"),
                        source,
                    }),
                })?;
            if let Some(admin) = &admin {
                admin.set_trust(Arc::clone(&trust));
            }
            let always_on = config.apps.iter().filter(|a| a.always_on);
            let opened = Arc::new(Floor::new(
                Ground {
                    instance: production
                        .instance
                        .clone()
                        .unwrap_or_else(|| crate::LOCAL_HOST.to_owned()),
                    state_dir: config.state_dir.clone(),
                    sockets: sockets.clone(),
                    launcher: launcher.clone(),
                    js_runtime: config.js_runtime.clone(),
                    fence: config.fence(),
                    slot_policy: config.policy.clone(),
                    integrity: watch.clone(),
                    trust: Arc::clone(&trust),
                    sink: Arc::clone(&sink),
                    org: org.clone(),
                    admin: admin.clone(),
                    bridges: Arc::clone(&bridges),
                    mail: mail.clone(),
                    chat: Arc::clone(&chat),
                    sms: Arc::clone(&sms),
                    mail_domain: production.receive.as_ref().map(|r| r.domain.clone()),
                },
                known.clone(),
                always_on.map(|a| a.name.clone()).collect(),
            ));
            tokio::task::block_in_place(|| open_installed(&opened, &config, &sink));
            floor = Some((opened, install, trust));
        } else {
            for spec in &config.apps {
                let booted = boot_app(
                    &config,
                    spec,
                    org.as_ref(),
                    admin.as_ref(),
                    &bridges,
                    mail.as_ref(),
                    (&chat, &sms),
                    &sockets,
                    &launcher,
                    &watch,
                    &sink,
                );
                match booted {
                    Ok((running, front, host)) => {
                        known.mcp.insert(
                            spec.name.as_str(),
                            McpApp {
                                front: Arc::clone(&front),
                                host,
                            },
                        );
                        known.fronts.insert(spec.name.as_str(), front);
                        known.slots.insert(
                            spec.name.as_str(),
                            AppSlot::Fixed(Arc::clone(&running.slot)),
                        );
                        apps.push(running);
                    }
                    Err(source) => {
                        for app in apps {
                            stop_app(app).await;
                        }
                        return Err(ServeError::App {
                            app: spec.name.clone(),
                            source: Box::new(source),
                        });
                    }
                }
            }
        }
        let backups = production
            .backup
            .clone()
            .map(|backup| Arc::new(Backups::new(backup, config.state_dir.clone())));
        let slots = known.slots.clone();
        let gauges = Arc::new(Gauges {
            instance: production.instance.clone(),
            started: crate::sign_in::now(),
            apps: Box::new(move || metrics_of(&slots.all())),
            traffic,
            mail: mail.clone(),
            certs: production.tls.is_https().then(|| Arc::clone(&certs)),
            backups: backups.clone(),
            integrity: watch.clone(),
        });
        if let Some((floor, install, trust)) = floor {
            let socket = install
                .admin_socket
                .clone()
                .unwrap_or_else(|| sockets.join("admin.sock"));
            let told = Arc::clone(&sink);
            let revoker = Arc::new(Revoker::new(
                Arc::clone(&trust),
                Arc::clone(&floor),
                org.clone(),
                production.revocations.clone(),
                move |event| told(ServeEvent::Server(ServerEvent::Revocations(event))),
            ));
            beside.push(tokio::spawn(Arc::clone(&floor).erase_removed()));
            beside.push(tokio::spawn(Arc::clone(&revoker).run()));
            beside.push(tokio::spawn(Arc::clone(&revoker).watch_pauses()));
            let served =
                install::serve_admin(&socket, floor, install, trust, revoker, Arc::clone(&gauges));
            match served {
                Ok(task) => beside.push(task),
                Err(source) => {
                    stop_installed(&known).await;
                    return Err(ServeError::App {
                        app: "admin".into(),
                        source: Box::new(source),
                    });
                }
            }
        }
        let address = listener.local_addr().unwrap_or(config.listen);
        let scheme = if production.tls.is_https() {
            "https"
        } else {
            "http"
        };
        let url = format!("{scheme}://{address}");
        let mut sites = BTreeMap::new();
        if let Some(org) = &org {
            if matches!(production.tls, Tls::Acme(_)) {
                // A domain whose DNS does not lead here gets no certificate, and moves nobody.
                let certs = Arc::clone(&certs);
                org.answers_when(move |name| {
                    let now = crate::sign_in::now();
                    certs.validity(name).is_some_and(|(_, until)| until > now)
                });
            }
            let site: Arc<dyn sf_front::Site> = Arc::new(SignInSite(Arc::clone(org)));
            sites.insert(SIGN_IN_LABEL.to_owned(), site);
            let code_mode = match config.sign_in.as_ref().map(|s| s.mcp_tools) {
                Some(McpTools::Classic) => None,
                _ => Some(Arc::new(CodeMode::new(
                    config.fence(),
                    config.js_runtime.clone(),
                    config.state_dir.join("codemode"),
                ))),
            };
            let mcp: Arc<dyn sf_front::Site> = Arc::new(McpSite {
                org: Arc::clone(org),
                apps: known.mcp.clone(),
                code_mode,
            });
            sites.insert(MCP_LABEL.to_owned(), mcp);
        }
        let sites = Arc::new(Sites {
            base_domain: config.base_domain.clone(),
            domains: org.as_ref().map(|org| org.domains()).unwrap_or_default(),
            apps: known.fronts.clone(),
            sites,
        });
        let (stop, stopped) = watch::channel(false);
        let mut fronts = Vec::new();
        if production.tls.is_https() {
            beside.extend(keep_certificates(
                &config,
                &production,
                &sites,
                &certs,
                plain_listener,
                address.port(),
                &known.changed,
                &stopped,
                &mut fronts,
                &sink,
            ));
        }
        let acceptor = if production.tls.is_https() {
            Some(door::acceptor(Arc::clone(&certs))?)
        } else {
            None
        };
        fronts.push(tokio::spawn(door::listen(
            listener,
            sf_front::sites_router(sites),
            acceptor,
            matches!(production.tls, Tls::Proxy),
            stopped.clone(),
        )));
        if let Some(queue) = &mail {
            let mail_sink = Arc::clone(&sink);
            let hosts = known.mcp.clone();
            let news_sink = Arc::clone(&sink);
            beside.push(tokio::spawn(Arc::clone(queue).run(
                move |event| mail_sink(ServeEvent::Server(ServerEvent::Mail(event))),
                move |app, mail, news| {
                    // An app that left the server is told nothing.
                    let Some(app_known) = hosts.get(app) else {
                        return true;
                    };
                    let Some(host) = (app_known.host)() else {
                        return false;
                    };
                    let told = host.mail_news(mail, news);
                    if let Err(error) = &told {
                        let text = format!("{app}: what became of a mail is not noted ({error})");
                        news_sink(ServeEvent::Server(ServerEvent::Warning(text)));
                    }
                    told.is_ok()
                },
            )));
        }
        beside.push(tokio::spawn(Arc::clone(&chat).run()));
        beside.push(tokio::spawn(Arc::clone(&sms).run()));
        if let Some(org) = &org {
            let push_sink = Arc::clone(&sink);
            let warn = move |text| push_sink(ServeEvent::Server(ServerEvent::Warning(text)));
            beside.push(tokio::spawn(crate::push::run(Arc::clone(org), warn)));
        }
        if let Some((listener, receive)) = mail_listener {
            let (names, hosts) = (known.mcp.clone(), known.mcp.clone());
            let mail_sink = Arc::clone(&sink);
            let server = MailServer::new(
                receive,
                Arc::clone(&certs),
                Apps {
                    names: Box::new(move || names.labels()),
                    get: Box::new(move |app| hosts.get(app).map(|known| known.host)),
                },
                move |event| mail_sink(ServeEvent::Server(ServerEvent::Mail(event))),
            )?;
            beside.push(tokio::spawn(Arc::new(server).run(listener)));
        }
        if let Some(backups) = backups {
            let backup_sink = Arc::clone(&sink);
            beside.push(tokio::spawn(backups.run(move |event| {
                backup_sink(ServeEvent::Server(ServerEvent::Backup(event)));
            })));
        }
        if let Some(listener) = metrics_listener {
            fronts.push(tokio::spawn(door::listen(
                listener,
                crate::server::router(gauges),
                None,
                false,
                stopped.clone(),
            )));
        }
        for (spec, app) in config.apps.iter().zip(&apps) {
            if spec.always_on {
                // Started now; the lease is let go at once, and the policy never stops it.
                let _started = app.slot.acquire().await;
            }
        }
        sink(ServeEvent::Listening { url: url.clone() });
        beside.push(tokio::spawn(recheck(
            config.trust.clone(),
            watch.clone(),
            Arc::clone(&sink),
        )));
        Ok(Self {
            url,
            apps,
            known,
            fronts,
            stop,
            beside,
        })
    }

    async fn shutdown(self) {
        // The doors first: the requests in progress end while their apps still run.
        let _told = self.stop.send(true);
        for front in self.fronts {
            let _ended = front.await;
        }
        for task in self.beside {
            task.abort();
        }
        for app in self.apps {
            stop_app(app).await;
        }
        stop_installed(&self.known).await;
    }
}

/// Opens every installed app: those of the configuration, and those the state folder keeps. One
/// that cannot open is told and left out: the others serve.
fn open_installed(
    floor: &Floor,
    config: &ServeConfig,
    sink: &Arc<dyn Fn(ServeEvent) + Send + Sync>,
) {
    let mut specs: BTreeMap<String, AppConfig> = floor
        .found()
        .into_iter()
        .map(|label| {
            let spec = AppConfig {
                name: label.clone(),
                bundle_dir: PathBuf::new(),
                secrets: BTreeMap::new(),
                always_on: false,
            };
            (label, spec)
        })
        .collect();
    for spec in &config.apps {
        specs.insert(spec.name.clone(), spec.clone());
    }
    for spec in specs.values() {
        if let Err(error) = floor.boot(spec) {
            sink(ServeEvent::App {
                app: spec.name.clone(),
                event: DevEvent::Warning {
                    message: format!("The app cannot open: {error}"),
                },
            });
        }
    }
}

async fn stop_installed(known: &Known) {
    // Together: a job that does not end holds the server once, not once per app.
    let mut stopping = tokio::task::JoinSet::new();
    for (_, live) in known.installed.all() {
        stopping.spawn(async move { live.stop(Duration::from_secs(3)).await });
    }
    while stopping.join_next().await.is_some() {}
}

/// Starts what HTTPS needs beside the door: the plain port, and the certificates' upkeep.
#[expect(clippy::too_many_arguments, reason = "the parts of the server it ties")]
fn keep_certificates(
    config: &ServeConfig,
    production: &ServerConfig,
    sites: &Arc<Sites>,
    certs: &Arc<Certs>,
    plain: Option<TcpListener>,
    port: u16,
    changed: &Arc<tokio::sync::Notify>,
    stopped: &watch::Receiver<bool>,
    fronts: &mut Vec<Task<()>>,
    sink: &Arc<dyn Fn(ServeEvent) + Send + Sync>,
) -> Vec<Task<()>> {
    let domain = config
        .base_domain
        .as_deref()
        .unwrap_or_default()
        .trim_end_matches('.')
        .to_ascii_lowercase();
    let public = config.sign_in.as_ref().and_then(|s| s.port).unwrap_or(port);
    let challenges = Arc::new(Challenges::default());
    if let Some(listener) = plain {
        let router = door::plain_router(Plain {
            domain: domain.clone(),
            others: Arc::new(sites.domains.keys().cloned().collect()),
            challenges: Arc::clone(&challenges),
            port: (public != 443).then_some(public),
        });
        fronts.push(tokio::spawn(door::listen(
            listener,
            router,
            None,
            false,
            stopped.clone(),
        )));
    }
    let sink = Arc::clone(sink);
    match &production.tls {
        Tls::Off | Tls::Proxy => Vec::new(),
        Tls::Files { cert, key } => vec![tokio::spawn(door::reload_files(
            cert.clone(),
            key.clone(),
            Arc::clone(certs),
            move |why| sink(ServeEvent::Server(ServerEvent::Warning(why))),
        ))],
        Tls::Acme(acme) => {
            let sites = Arc::clone(sites);
            let keeper = Keeper {
                config: acme.clone(),
                dir: config.state_dir.join("tls"),
                certs: Arc::clone(certs),
                challenges,
                names: Box::new(move || {
                    sites
                        .labels()
                        .into_iter()
                        .map(|label| format!("{label}.{domain}"))
                        // Only those the admin gave: a stranger's name costs no certificate.
                        .chain(sites.domains.keys().cloned())
                        .collect()
                }),
                wake: Arc::clone(changed),
            };
            tokio::task::block_in_place(|| {
                let _made = crate::private::folder(&keeper.dir);
                keeper.restore();
            });
            vec![tokio::spawn(keeper.run(move |event| {
                sink(ServeEvent::Server(ServerEvent::Certificate(event)));
            }))]
        }
    }
}

fn metrics_of(slots: &BTreeMap<String, AppSlot>) -> Vec<AppMetrics> {
    slots
        .iter()
        .map(|(app, slot)| AppMetrics {
            app: app.clone(),
            slot: slot.metrics(),
        })
        .collect()
}

fn report_integrity(
    sink: &Arc<dyn Fn(ServeEvent) + Send + Sync>,
    check: &sf_host::integrity::SelfCheck,
) {
    sink(ServeEvent::Integrity {
        status: check.status.as_str().to_owned(),
        reasons: check.reasons.iter().map(|r| (*r).to_owned()).collect(),
        banner: check.status.banner().map(str::to_owned),
    });
}

/// Checks the runtime again every hour; a new verdict reaches every host at once.
async fn recheck(
    trust: Option<TrustFiles>,
    watch: IntegrityWatch,
    sink: Arc<dyn Fn(ServeEvent) + Send + Sync>,
) {
    let mut every = tokio::time::interval(SELF_CHECK_EVERY);
    every.tick().await;
    loop {
        every.tick().await;
        let trust = trust.clone();
        let Ok(check) = tokio::task::spawn_blocking(move || self_check(trust.as_ref())).await
        else {
            continue;
        };
        if check.status != watch.current() {
            watch.set(check.status);
            report_integrity(&sink, &check);
        }
    }
}

async fn stop_app(app: RunningApp) {
    for task in &app.tasks {
        task.abort();
    }
    app.slot.stop(StopReason::Shutdown).await;
}

#[expect(
    clippy::too_many_arguments,
    reason = "the parts of the server one app is booted with"
)]
fn boot_app(
    config: &ServeConfig,
    spec: &AppConfig,
    org: Option<&Arc<Org>>,
    admin: Option<&Arc<OrgAdmin>>,
    bridges: &Arc<ServerBridges>,
    mail: Option<&Arc<MailQueue>>,
    (chats, texts): (&Arc<ChatQueue>, &Arc<SmsQueue>),
    sockets: &Path,
    launcher: &Path,
    integrity: &IntegrityWatch,
    sink: &Arc<dyn Fn(ServeEvent) + Send + Sync>,
) -> Result<(RunningApp, Arc<Front>, AppHost), DevError> {
    let bundle = AppBundle::read(&spec.bundle_dir)?;
    let data = config.state_dir.join("apps").join(&spec.name).join("data");
    std::fs::create_dir_all(&data).map_err(|source| DevError::State {
        path: data.clone(),
        source,
    })?;
    let (host_socket, app_socket) =
        app::app_sockets(sockets, &spec.name).map_err(|source| DevError::State {
            path: sockets.to_path_buf(),
            source,
        })?;
    let name = spec.name.clone();
    let outer = Arc::clone(sink);
    let app_sink: Sink = Arc::new(move |event| {
        outer(ServeEvent::App {
            app: name.clone(),
            event,
        });
    });
    // Tickets of one app are worth nothing in another.
    let tickets = Arc::new(
        SignedTickets::new(crate::LOCAL_HOST, bundle.id.clone(), Clock::System)
            .map_err(DevError::Random)?
            .with_quick_proofs(),
    );
    let people = org.map_or(sf_host::People::Local, |org| {
        let org = Arc::clone(org);
        sf_host::People::Live(Arc::new(move || org.directory()))
    });
    let mut setup = bundle.setup(&spec.secrets, people);
    setup.integrity = integrity.current();
    let vault = crate::vault::Vault::shared(&config.state_dir).map_err(|e| DevError::State {
        path: config.state_dir.clone(),
        source: std::io::Error::other(e.to_string()),
    })?;
    setup.vault = Some(vault.for_app(&spec.name));
    let agreements: Arc<dyn sf_host::Agreements> = if config.server.is_some() {
        Arc::new(crate::agreements::OfApp {
            state: config.state_dir.clone(),
            app: spec.name.clone(),
        })
    } else {
        Arc::new(crate::agreements::AllAsked(sf_host::EnclaveUse::list(
            &bundle.data,
        )))
    };
    let enclave = crate::agreements::Keeper {
        key: vault
            .enclave_key(&spec.name)
            .map_err(|e| DevError::Enclave(Box::new(e)))?,
        agreements,
    };
    let book = crate::ai::shared(&config.state_dir).map_err(|e| DevError::State {
        path: config.state_dir.clone(),
        source: std::io::Error::other(e.to_string()),
    })?;
    let realtime = Arc::new(sf_front::realtime::Hub::new(bundle.realtime.clone()));
    let opened = app::open_host(
        setup,
        None,
        &data,
        &host_socket,
        &tickets,
        &app_sink,
        app::Extras {
            admin: admin.map(|a| a.for_app(&spec.name)),
            ai: Some(crate::ai::for_app(book, &spec.name)),
            inbox: org.map(|org| crate::hub::inbox_for(org, &spec.name)),
            settings: org.map(|org| crate::settings::for_app(org, &spec.name)),
            connections: org.map(|org| crate::accounts::for_app(org, &spec.name)),
            realtime: Some(Arc::clone(&realtime)),
            file_origin: org.map(|org| Org::origin_now(org, &spec.name)),
            bridges: Some((
                bundle.bridges.clone(),
                Arc::clone(bridges) as Arc<dyn sf_host::Bridges>,
            )),
            mailer: mailer(mail, &spec.name),
            chat: Some(chat(chats, org, &spec.name)),
            sms: Some(sms(texts, org, &spec.name)),
            webhooks: bundle.webhooks.clone(),
            computes: bundle.computes.clone(),
            leaving: bundle.leaving.clone(),
            webhooks_out: org.map(|org| crate::webhooks_out::for_app(org, &spec.name)),
            open: bundle.open.clone(),
            guests: org.and_then(|org| crate::guests::entry(org, &spec.name, &bundle)),
            mail_triggers: bundle.mail_triggers.clone(),
            mailboxes: crate::mail_server::mailboxes(
                config
                    .server
                    .as_ref()
                    .and_then(|s| s.receive.as_ref())
                    .map(|r| &r.domain),
                &spec.name,
            ),
            enclave: Some((bundle.data.clone(), enclave)),
            faults: None,
        },
    )?;
    integrity.adopt(&opened.host);
    if let Some(org) = org {
        org.serve_host(&spec.name, &opened.host, &tickets);
    }
    let launch = app::launch(
        &config.fence(),
        &config.js_runtime,
        launcher,
        (&spec.bundle_dir, &bundle.entry),
        (&host_socket, &app_socket),
        opened.token,
        org.map(|org| org.own_origin(&spec.name)),
    )
    .map_err(|source| DevError::State {
        path: app_socket.clone(),
        source,
    })?;
    let mut policy = config.policy.clone();
    if spec.always_on {
        policy.idle_stop = None;
    }
    let slot_sink = Arc::clone(&app_sink);
    let stopped_sink = Arc::clone(sink);
    let name = spec.name.clone();
    let slot = Slot::new(launch, app_socket, policy, move |event| match event {
        SlotEvent::Starting => {}
        SlotEvent::Ready { pid, ms } => {
            slot_sink(DevEvent::AppStarted { pid });
            slot_sink(DevEvent::AppReady { ms });
        }
        SlotEvent::StartFailed { error } => slot_sink(DevEvent::Warning {
            message: format!("The app could not start: {error}"),
        }),
        SlotEvent::Stopped { reason } => stopped_sink(ServeEvent::AppStopped {
            app: name.clone(),
            reason,
        }),
        SlotEvent::Log { stream, line } => slot_sink(DevEvent::AppLog { stream, line }),
    });
    let upstream: Arc<dyn Upstream> = Arc::new(SlotUpstream(Arc::clone(&slot)));
    let served_sink = Arc::clone(&app_sink);
    let front = Arc::new(Front {
        upstream: Arc::clone(&upstream),
        assets: bundle.assets.clone(),
        actor: Actor::None,
        gate: org.map(|org| {
            Arc::new(AppGate {
                app: spec.name.clone(),
                org: Arc::clone(org),
            }) as Arc<dyn sf_front::Gate>
        }),
        actor_header: None,
        tickets: Arc::clone(&tickets) as Arc<dyn TicketIssuer>,
        on_served: Box::new(move |s| {
            served_sink(DevEvent::Served {
                method: s.method,
                path: s.path,
                status: s.status,
                ms: s.ms,
            });
        }),
        // A server's pages do not reload themselves: only `stackforge dev` rebuilds.
        live_reload: None,
        realtime: Some(realtime),
        files: org.is_some().then(|| {
            let host = Arc::clone(&opened.host);
            Arc::new(crate::files::HostFiles::new(move || {
                Some(Arc::clone(&host))
            })) as Arc<dyn sf_front::OwnRight>
        }),
        hooks: Some(Arc::new(crate::hooks::HostHooks::new({
            let host = Arc::clone(&opened.host);
            move || Some(Arc::clone(&host))
        }))),
        guests: Some(Arc::new(crate::guests::HostGuests::new({
            let host = Arc::clone(&opened.host);
            move || Some(Arc::clone(&host))
        }))),
        paused: None,
        runs: Some(Arc::new(crate::runs::HostRuns::new({
            let host = Arc::clone(&opened.host);
            move || Some(Arc::clone(&host))
        }))),
    });
    let jobs = tokio::spawn(app::jobs_loop(
        Arc::clone(&opened.host),
        opened.jobs,
        bundle.crons.clone(),
        upstream,
        tickets,
        app_sink,
        None,
    ));
    let monitor = slot.spawn_monitor();
    let dir = spec.bundle_dir.clone();
    bridges.add(
        bundle.id.clone(),
        BridgeApp {
            label: spec.name.clone(),
            front: Arc::clone(&front),
            bundle_dir: Arc::new(move || dir.clone()),
            host: Arc::new({
                let host = Arc::clone(&opened.host);
                move || Some(Arc::clone(&host))
            }),
            // An app run from its folder: no seal says whose it is.
            side: Side::default(),
        },
    );
    let host = Arc::clone(&opened.host);
    Ok((
        RunningApp {
            slot,
            tasks: vec![opened.server, jobs, monitor],
        },
        front,
        Arc::new(move || Some(Arc::clone(&host))),
    ))
}

/// A policy for tests and benches: short timers.
#[must_use]
pub fn quick_policy(idle_stop: Option<Duration>) -> Policy {
    Policy {
        idle_stop,
        start_timeout: Duration::from_secs(15),
        ping_every: Duration::from_millis(200),
        ping_timeout: Duration::from_millis(300),
        misses: 2,
        stop_grace: Duration::from_millis(500),
    }
}
