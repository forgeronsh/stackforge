//! Installed apps: on a server with [`InstallConfig`], an app runs the version its installer
//! made live (sf-install), and versions arrive through the admin socket. Switching versions
//! stops the app, opens its data on the new version (migrations applied), points `live` at it
//! and starts it again; requests meanwhile wait, then reach the new version.
//!
//! The admin socket is a Unix socket (`run/admin.sock`, owner only), the server side of C7 for a
//! self-hosted server: `stackforge deploy --seal-with` or the server's own agent talks to it.
//!
//! - `GET /v1/server`, `GET /v1/apps`: the server as a whole, and its apps.
//! - `GET /v1/apps/{app}`: the versions (live, kept, waiting) and the history.
//! - `POST /v1/apps/{app}/installs`: multipart, a `bundle` part (the `.sfb`) and an optional
//!   `package` part (the `install-package` JSON: seq, signature, Clearances, approval,
//!   confirmed migrations). Without a package, the bundle stands alone (the operator's own
//!   install), with an optional `options` part (`{ "confirmed", "clearances" }`). A new address becomes an app of the server at once, without a restart.
//! - `DELETE /v1/apps/{app}?days=30`: the app leaves, its data is set aside in `removed/` for that
//!   many days, then erased; `0` erases it now, and without `days` it waits until asked.
//! - `GET /v1/removed`: the apps that wait there. `POST /v1/removed/{app}` puts one back.
//! - `POST /v1/invitations` with `{ "email", "teams" }`: the link of the invitation.
//! - `POST /v1/apps/{app}/approve` and `/decline` with `{ "by": "<account>" }`.
//! - `POST /v1/apps/{app}/rollbacks` with a `rollback-request` (`{ to, restore }`).
//! - `GET /v1/apps/{app}/pause`, and `POST` with `{ "paused", "message" }` to pause the app or let
//!   it run again, or `{ "mails": "send" | "drop" }` for those that waited (C9).
//! - `POST /v1/revocations` with Forgeron's signed list (what `GET /v1/revocations` of Forgeron
//!   Cloud gives): kept when it is newer. What it takes down no longer installs or comes back;
//!   the live versions it names come back in `flagged`, with the reason. They keep serving,
//!   unless a stop order pauses them.
//! - `POST /v1/developer-mode` with `{ "enabled": true, "by": "<account>" }`: development
//!   versions install (C9). Only the server's operator reaches this socket.
//!
//! Errors are C7's `ApiError`.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, RwLock, Weak};
use std::time::Duration;

use axum::Router;
use axum::extract::{DefaultBodyLimit, Multipart, Path as UrlPath, RawQuery, State};
use axum::http::header::{CACHE_CONTROL, RETRY_AFTER};
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde_json::{Value, json};
use sf_contract::revocations::Revocation;
use sf_core::host::Actor;
use sf_front::{BoxFuture, Front, Lease, Upstream};
use sf_host::{Clock, SignedTickets};
use sf_install::pause::{AppPause, pause_text};
use sf_install::{Installer, Outcome, Policy, Refusal, Release, Rollback, Runtime, Update};
use sf_supervisor::StartError;
use sf_supervisor::slot::{Policy as SlotPolicy, Slot, SlotEvent, SlotMetrics};
use tokio::net::UnixListener;
use tokio::sync::watch;
use tokio::task::JoinHandle as Task;

use crate::admin::OrgAdmin;
use crate::app::{self, Fence};
use crate::bridges::{BridgeApp, ServerBridges};
use crate::dev::{DevError, DevEvent, Sink};
use crate::floor::{Floor, PutBackError};
use crate::manifest::AppBundle;
use crate::older::{Older, StillGood};
use crate::peers::Side;
use crate::revoke::Revoker;
use crate::serve::{AppConfig, IntegrityWatch, ServeEvent};
use crate::server::Gauges;
use crate::sign_in::{AppGate, Org};
use crate::trust::{ServerTrust, Setting};

fn now() -> chrono::DateTime<chrono::Utc> {
    chrono::DateTime::from(std::time::SystemTime::now())
}

/// The largest bundle the admin socket takes, the same bound as a deploy's source (C7).
const MAX_BUNDLE_BYTES: usize = 200 * 1024 * 1024;

/// How long a request waits for a version being switched.
const SWITCH_WAIT: Duration = Duration::from_secs(30);
/// How long the requests in progress get to end before the version that answers them stops.
const SWITCH_DRAIN: Duration = Duration::from_secs(10);

/// A server whose apps are installed from sealed bundles.
#[derive(Debug, Clone)]
pub struct InstallConfig {
    /// The trust root, revocations and organization the seals are checked against.
    pub policy: Policy,
    /// Where the admin socket listens; `None` puts it in the server's socket folder.
    pub admin_socket: Option<PathBuf>,
    /// What a caller of the admin socket must show (`Authorization: Bearer`): the apps run as the
    /// same user as the server, so the socket's mode alone does not keep them out. `None`: the
    /// socket's mode decides alone.
    pub admin_token: Option<String>,
}

/// One installed app: its installer, and the version that serves, which a switch replaces.
pub(crate) struct LiveApp {
    name: String,
    secrets: BTreeMap<String, String>,
    always_on: bool,
    /// `apps/<name>`: `install/`, `data/`, and `live`, the link to the live version's folder.
    home: PathBuf,
    host_socket: PathBuf,
    app_socket: PathBuf,
    fence: Fence,
    launcher: PathBuf,
    js_runtime: PathBuf,
    slot_policy: SlotPolicy,
    tickets: Arc<SignedTickets>,
    integrity: IntegrityWatch,
    org: Option<Arc<Org>>,
    admin: Option<Arc<dyn sf_host::Admin>>,
    bridges: Arc<crate::bridges::ServerBridges>,
    mail: Option<Arc<crate::smtp::MailQueue>>,
    chat: Arc<crate::chat::ChatQueue>,
    sms: Arc<crate::sms::SmsQueue>,
    mail_domain: Option<String>,
    /// The channels of the version that serves; the sockets stay open across a switch.
    realtime: Arc<sf_front::realtime::Hub>,
    front: OnceLock<Weak<Front>>,
    /// Whether a version is being switched: requests wait for the next one.
    switching: watch::Sender<bool>,
    sink: Sink,
    stopped: Arc<dyn Fn(ServeEvent) + Send + Sync>,
    slot: RwLock<Option<Arc<Slot>>>,
    /// The versions before it, for the workflows they started.
    older: Mutex<Option<Arc<Older>>>,
    /// The host of the version that serves.
    host: RwLock<Option<Arc<sf_host::Host>>>,
    tasks: Mutex<Vec<Task<()>>>,
    installer: Mutex<Installer>,
    self_ref: OnceLock<Weak<LiveApp>>,
    trust: Arc<ServerTrust>,
    /// Why nothing of the app runs, when it is paused, and what its people read.
    paused: RwLock<Option<(AppPause, String)>>,
    /// The version and the pause the queues were last told.
    queues_told: Mutex<Option<(String, Option<bool>)>>,
}

impl sf_front::Pause for LiveApp {
    fn answer(&self, page: bool) -> Option<Response> {
        let (pause, text) = self.pause_now()?;
        let mut response = if page {
            crate::sign_in::paused_page(&text, pause.since, self.org.as_ref().map(|o| o.name()))
        } else {
            let error = json!({ "code": "UNAVAILABLE", "message": text });
            let body = axum::Json(json!({ "ok": false, "error": error }));
            (StatusCode::SERVICE_UNAVAILABLE, body).into_response()
        };
        let headers = response.headers_mut();
        headers.insert(RETRY_AFTER, HeaderValue::from_static("3600"));
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        Some(response)
    }
}

impl LiveApp {
    pub(crate) fn live_dir(&self) -> PathBuf {
        self.home.join("live")
    }

    fn data_dir(&self) -> PathBuf {
        self.home.join("data")
    }

    /// The file of its database, there once a version of it ran.
    fn database(&self) -> PathBuf {
        let name = format!("{}.sqlite", sf_host::WORK_DATABASE);
        self.data_dir().join("db").join(name)
    }

    fn current_slot(&self) -> Option<Arc<Slot>> {
        self.slot.read().ok().and_then(|s| s.clone())
    }

    /// The host of the version that serves, for what the runtime writes to its audit log.
    pub(crate) fn current_host(&self) -> Option<Arc<sf_host::Host>> {
        self.host.read().ok().and_then(|h| h.clone())
    }

    /// The counters of the version that serves.
    pub(crate) fn metrics(&self) -> SlotMetrics {
        self.current_slot().map(|s| s.metrics()).unwrap_or_default()
    }

    /// What the app holds of a person, or their erasure; why it could not, for the operator.
    pub(crate) async fn ask_person(&self, person: &str, ask: &str) -> Result<Value, String> {
        if self.pause_now().is_some() {
            return Err("it is paused".to_owned());
        }
        crate::app::ask_person(self, &self.tickets, person, ask).await
    }

    /// Stops the app, what is in progress ending first (`within`), and closes its data.
    pub(crate) async fn stop(&self, within: Duration) {
        let slot = self.slot.write().ok().and_then(|mut s| s.take());
        if let Some(slot) = slot {
            slot.retire(within).await;
        }
        let older = self.older.lock().ok().and_then(|mut o| o.take());
        if let Some(older) = older {
            older.stop(within).await;
        }
        let tasks: Vec<Task<()>> = self
            .tasks
            .lock()
            .map(|mut t| t.drain(..).collect())
            .unwrap_or_default();
        for task in tasks {
            task.abort();
            let _ended = task.await;
        }
    }

    fn installer(&self) -> MutexGuard<'_, Installer> {
        self.installer
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

    /// What `next`, a revocation list just taken, takes down of the live version; `stopped`: it
    /// brings a stop order against it.
    pub(crate) fn flag_revoked(
        &self,
        held: &[Revocation],
        next: &[Revocation],
        stopped: bool,
    ) -> Option<(String, Revocation)> {
        self.installer().flag_revoked(held, next, stopped, now())
    }

    /// The version that is live, whether it runs or not.
    pub(crate) fn live(&self) -> Option<Release> {
        self.installer().state().current.clone()
    }

    fn pause_now(&self) -> Option<(AppPause, String)> {
        self.paused
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    fn set_paused(&self, pause: Option<AppPause>) {
        let name = self
            .org
            .as_ref()
            .and_then(|org| org.app_name(&self.name))
            .unwrap_or_else(|| self.name.clone());
        let next = pause.map(|p| {
            let text = pause_text(&p, &name);
            (p, text)
        });
        *self.paused.write().unwrap_or_else(PoisonError::into_inner) = next;
    }

    pub(crate) fn stopped_by_forgeron(&self) -> bool {
        self.pause_now()
            .is_some_and(|(pause, _)| pause.by == "forgeron")
    }

    /// The pause that holds now for `live`, when one does.
    fn pause_of(&self, live: &Release) -> Option<AppPause> {
        let (active, pause) = self.trust.pause(&self.name, live, now())?;
        active.then_some(pause)
    }

    /// Stops the app when it is paused, or starts it again when nothing pauses it any more; its
    /// data stays as it is. It blocks.
    pub(crate) fn settle_pause(&self, handle: &tokio::runtime::Handle) {
        let installer = self.installer();
        let (Some(live), Some(dir)) = (installer.state().current.clone(), installer.current_dir())
        else {
            return;
        };
        let _guard = handle.enter();
        let next = self.pause_of(&live);
        let was = self.pause_now().map(|(pause, _)| pause);
        match (&was, &next) {
            (None, Some(pause)) => {
                // What harms ends at once; an owner's own pause lets what is in progress end.
                let drain = match pause.by {
                    "forgeron" => Duration::ZERO,
                    _ => SWITCH_DRAIN,
                };
                self.set_paused(next.clone());
                self.realtime.close_all();
                handle.block_on(self.stop(drain));
                *self.host.write().unwrap_or_else(PoisonError::into_inner) = None;
            }
            (Some(_), None) => {
                self.switching.send_replace(true);
                // Still paused when it fails, and tried again at the next turn.
                if let Err(why) = self.start_version(&dir, &live) {
                    (self.sink)(DevEvent::Warning {
                        message: format!("The app cannot run again: {why}"),
                    });
                }
                self.switching.send_replace(false);
            }
            _ if was != next => self.set_paused(next.clone()),
            _ => {}
        }
        self.tell_queues(&live);
    }

    /// Tells the queues of mails and messages whether the app is paused, when that changed.
    fn tell_queues(&self, live: &Release) {
        let by_forgeron = self.pause_now().map(|(pause, _)| pause.by == "forgeron");
        let now = Some((live.digest.clone(), by_forgeron));
        let mut told = self
            .queues_told
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        if *told == now {
            return;
        }
        let of = (self.name.as_str(), live.digest.as_str());
        let mails = self
            .mail
            .as_ref()
            .map_or(Ok(()), |queue| queue.pause(of.0, of.1, by_forgeron));
        let done = mails
            .map_err(|e| e.to_string())
            .and_then(|()| self.chat.pause(of, by_forgeron).map_err(|e| e.to_string()))
            .and_then(|()| self.sms.pause(of, by_forgeron).map_err(|e| e.to_string()));
        match done {
            Ok(()) => *told = now,
            Err(error) => (self.sink)(DevEvent::Warning {
                message: format!("What waits to be sent does not know of the app's pause: {error}"),
            }),
        }
    }

    /// The pause as the operator reads it.
    fn pause_view(&self) -> Result<Value, Refusal> {
        let live = self.live();
        let pause = live.and_then(|live| self.trust.pause(&self.name, &live, now()));
        let (paused, until) = match pause {
            Some((true, pause)) => (Some(pause), None),
            Some((false, next)) => (None, Some(next.since)),
            None => (None, None),
        };
        let held = match &self.mail {
            Some(queue) => queue.held(&self.name).map_err(|e| mail_refusal(&e))?,
            None => 0,
        };
        Ok(json!({ "paused": paused, "resumedUntil": until, "heldMails": held }))
    }

    /// The operator pauses the app, or lets it run again. It blocks.
    fn decide_pause(
        &self,
        paused: bool,
        message: Option<String>,
        handle: &tokio::runtime::Handle,
    ) -> Result<(), Refusal> {
        let at = now();
        let live = self
            .live()
            .ok_or_else(|| Refusal::new("SF7002", "No version of this app is installed yet."))?;
        let message = message
            .map(|m| m.trim().to_owned())
            .filter(|m| !m.is_empty());
        if message.as_ref().is_some_and(|m| m.chars().count() > 500) {
            return Err(Refusal::new(
                "SF7001",
                "The message holds at most 500 characters.",
            ));
        }
        self.trust
            .decide_pause(&self.name, &live, paused, message.clone(), at)?;
        let until = self
            .trust
            .pause(&self.name, &live, at)
            .filter(|(active, _)| !active)
            .map(|(_, next)| next.since);
        self.installer().note_pause(
            if paused { "paused" } else { "resumed" },
            json!({ "digest": live.digest, "by": "operator", "reason": message, "until": until }),
            at,
        );
        self.settle_pause(handle);
        Ok(())
    }

    /// The mails held since a pause leave, or are dropped.
    fn settle_mails(&self, mails: &Mails) -> Result<(), Refusal> {
        let Some(queue) = &self.mail else {
            return Ok(());
        };
        queue
            .settle_held(&self.name, *mails == Mails::Send)
            .map_err(|e| mail_refusal(&e))?;
        Ok(())
    }

    /// Forgets the pause of an app that left the server.
    pub(crate) fn forget_pause(&self) {
        let kept = self.trust.forget_pause(&self.name).map_err(|r| r.message);
        let mails = self
            .mail
            .as_ref()
            .map_or(Ok(()), |q| q.forget_pause(&self.name))
            .map_err(|e| e.to_string());
        for why in [kept, mails].into_iter().filter_map(Result::err) {
            (self.sink)(DevEvent::Warning { message: why });
        }
    }

    /// The versions and the history, as the installer keeps them (Administration).
    pub(crate) fn versions(&self) -> (sf_install::State, Vec<Value>) {
        let installer = self.installer();
        (installer.state().clone(), installer.history())
    }

    /// Runs `work` with the installer from a thread that may block (a host call runs in
    /// `block_in_place`): approving, declining, rolling back (Administration).
    pub(crate) fn act(
        &self,
        work: impl FnOnce(&mut Installer, &mut dyn Runtime) -> Result<Value, Refusal>,
    ) -> Result<Value, Refusal> {
        self.act_on(tokio::runtime::Handle::current(), work)
    }

    fn act_on(
        &self,
        handle: tokio::runtime::Handle,
        work: impl FnOnce(&mut Installer, &mut dyn Runtime) -> Result<Value, Refusal>,
    ) -> Result<Value, Refusal> {
        let mut installer = self.installer();
        let mut switch = Switch { app: self, handle };
        let done = work(&mut installer, &mut switch);
        self.switching.send_replace(false);
        if let Some(live) = &installer.state().current {
            self.tell_queues(live);
        }
        done
    }

    /// What keeps a workflow from going on with a version taken down since. It reads the versions
    /// from the disk: the installer is held while a version is switched.
    fn still_good(&self) -> StillGood {
        let state = self.home.join("install").join("state.json");
        let trust = Arc::clone(&self.trust);
        Box::new(move |digest| {
            let bytes = std::fs::read(&state).map_err(|e| e.to_string())?;
            let known: sf_install::State =
                serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
            let release = known.kept.iter().find(|r| r.digest == digest);
            release.map_or(Ok(()), |release| {
                sf_install::revocations::still_good(release, &trust.policy(), now())
                    .map_err(|refusal| refusal.to_string())
            })
        })
    }

    /// Whether a version serves or waits for an admin: an app without either was never installed.
    pub(crate) fn has_version(&self) -> bool {
        let (state, _) = self.versions();
        state.current.is_some() || state.pending.is_some()
    }

    /// Runs the version whose data `opened` holds, for its requests and its jobs.
    fn run_version(
        &self,
        folder: &Path,
        digest: &str,
        bundle: &AppBundle,
        opened: app::OpenHost,
    ) -> Result<(), String> {
        self.integrity.adopt(&opened.host);
        if let Some(org) = &self.org {
            org.serve_host(&self.name, &opened.host, &self.tickets);
        }
        if let Ok(mut host) = self.host.write() {
            *host = Some(Arc::clone(&opened.host));
        }
        let launch = app::launch(
            &self.fence,
            &self.js_runtime,
            &self.launcher,
            (&self.live_dir(), &bundle.entry),
            (&self.host_socket, &self.app_socket),
            opened.token.clone(),
            self.org.as_ref().map(|org| org.own_origin(&self.name)),
        )
        .map_err(|e| e.to_string())?;
        // The other versions are unpacked beside this one, each in the folder of its digest.
        let older = folder.parent().map(|releases| {
            Arc::new(Older {
                live: digest.to_owned(),
                releases: releases.to_path_buf(),
                fence: self.fence.clone(),
                js_runtime: self.js_runtime.clone(),
                launcher: self.launcher.clone(),
                host_socket: self.host_socket.clone(),
                token: opened.token,
                origin: self.org.as_ref().map(|org| org.own_origin(&self.name)),
                policy: self.slot_policy.clone(),
                on_event: Arc::new(slot_events(&self.name, &self.sink, &self.stopped)),
                still_good: self.still_good(),
                slots: Mutex::new(Some(BTreeMap::new())),
            })
        });
        if let Ok(mut kept) = self.older.lock() {
            kept.clone_from(&older);
        }
        let mut policy = self.slot_policy.clone();
        if self.always_on {
            policy.idle_stop = None;
        }
        let slot = Slot::new(
            launch,
            self.app_socket.clone(),
            policy,
            slot_events(&self.name, &self.sink, &self.stopped),
        );
        let upstream: Arc<dyn Upstream> = match self.self_ref.get().and_then(Weak::upgrade) {
            Some(me) => me,
            None => return Err("the app is shutting down".into()),
        };
        let jobs = tokio::spawn(app::jobs_loop(
            Arc::clone(&opened.host),
            opened.jobs,
            bundle.crons.clone(),
            upstream,
            Arc::clone(&self.tickets),
            Arc::clone(&self.sink),
            older,
        ));
        let monitor = slot.spawn_monitor();
        if let Ok(mut tasks) = self.tasks.lock() {
            tasks.extend([opened.server, jobs, monitor]);
        }
        if let Ok(mut current) = self.slot.write() {
            *current = Some(slot);
        }
        Ok(())
    }

    /// Opens the data on `version`, unpacked in `folder`, and serves it, unless it is paused.
    /// Returns the migrations applied.
    fn start_version(&self, folder: &Path, version: &Release) -> Result<Vec<String>, String> {
        point_link(&self.live_dir(), folder)
            .map_err(|e| format!("cannot point `live` at the version: {e}"))?;
        let live = self.live_dir();
        let bundle = AppBundle::read(&live).map_err(|e| e.to_string())?;
        self.tickets.set_app(bundle.id.clone());
        let data = self.data_dir();
        std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
        let migrated = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&migrated);
        let outer = Arc::clone(&self.sink);
        let sink: Sink = Arc::new(move |event| {
            if let DevEvent::Migrated { name, .. } = &event
                && let Ok(mut list) = seen.lock()
            {
                list.push(name.clone());
            }
            outer(event);
        });
        let people = self.org.as_ref().map_or(sf_host::People::Local, |org| {
            let org = Arc::clone(org);
            sf_host::People::Live(Arc::new(move || org.directory()))
        });
        if let Some(org) = &self.org {
            org.register_app(&self.name, crate::sign_in::AppInfo::of(&bundle))
                .map_err(|e| e.to_string())?;
        }
        let mut setup = bundle.setup(&self.secrets, people);
        setup.integrity = self.integrity.current();
        // `apps/<name>` is under the server's state folder: the Vault is two levels up.
        let state_dir = self
            .home
            .parent()
            .and_then(Path::parent)
            .ok_or_else(|| "the app's folder is not under a state folder".to_owned())?;
        let vault = crate::vault::Vault::shared(state_dir).map_err(|e| e.to_string())?;
        setup.vault = Some(vault.for_app(&self.name));
        let enclave = crate::agreements::Keeper {
            key: vault.enclave_key(&self.name).map_err(|e| e.to_string())?,
            agreements: Arc::new(crate::agreements::OfApp {
                state: state_dir.to_path_buf(),
                app: self.name.clone(),
            }),
        };
        let book = crate::ai::shared(state_dir).map_err(|e| e.to_string())?;
        let opened = app::open_host(
            setup,
            version.expires_at.as_deref(),
            &data,
            &self.host_socket,
            &self.tickets,
            &sink,
            app::Extras {
                admin: self.admin.clone(),
                ai: Some(crate::ai::for_app(book, &self.name)),
                inbox: self
                    .org
                    .as_ref()
                    .map(|org| crate::hub::inbox_for(org, &self.name)),
                settings: self
                    .org
                    .as_ref()
                    .map(|org| crate::settings::for_app(org, &self.name)),
                connections: self
                    .org
                    .as_ref()
                    .map(|org| crate::accounts::for_app(org, &self.name)),
                realtime: Some(Arc::clone(&self.realtime)),
                file_origin: self
                    .org
                    .as_ref()
                    .map(|org| Org::origin_now(org, &self.name)),
                bridges: Some((
                    bundle.bridges.clone(),
                    Arc::clone(&self.bridges) as Arc<dyn sf_host::Bridges>,
                )),
                mailer: crate::serve::mailer(self.mail.as_ref(), &self.name),
                chat: Some(crate::serve::chat(
                    &self.chat,
                    self.org.as_ref(),
                    &self.name,
                )),
                sms: Some(crate::serve::sms(&self.sms, self.org.as_ref(), &self.name)),
                webhooks: bundle.webhooks.clone(),
                computes: bundle.computes.clone(),
                leaving: bundle.leaving.clone(),
                webhooks_out: self
                    .org
                    .as_ref()
                    .map(|org| crate::webhooks_out::for_app(org, &self.name)),
                open: bundle.open.clone(),
                guests: self
                    .org
                    .as_ref()
                    .and_then(|org| crate::guests::entry(org, &self.name, &bundle)),
                mail_triggers: bundle.mail_triggers.clone(),
                mailboxes: crate::mail_server::mailboxes(self.mail_domain.as_ref(), &self.name),
                enclave: Some((bundle.data.clone(), enclave)),
                faults: None,
            },
        )
        .map_err(|e| e.to_string())?;
        self.realtime.set_channels(bundle.realtime.clone());
        let pause = self.pause_of(version);
        if pause.is_some() || self.pause_now().is_some() {
            opened.jobs.forget_missed().map_err(|e| e.to_string())?;
        }
        if pause.is_some() {
            opened.server.abort();
            *self.host.write().unwrap_or_else(PoisonError::into_inner) = None;
        } else {
            self.run_version(folder, &version.digest, &bundle, opened)?;
        }
        self.set_paused(pause);
        // The other apps reach its published operations under its id, known from here on.
        if let Some(front) = self.front.get().and_then(Weak::upgrade) {
            let dir = self.live_dir();
            self.bridges.add(
                bundle.id.clone(),
                BridgeApp {
                    label: self.name.clone(),
                    front,
                    bundle_dir: Arc::new(move || dir.clone()),
                    host: Arc::new({
                        let me = self.self_ref.get().cloned().unwrap_or_default();
                        move || me.upgrade()?.host.read().ok()?.clone()
                    }),
                    side: Side {
                        developer: version.developer.clone(),
                        approved_at: version.approved_at.clone(),
                    },
                },
            );
        }
        let list = migrated.lock().map(|l| l.clone()).unwrap_or_default();
        Ok(list)
    }
}

impl Upstream for LiveApp {
    fn acquire(&self) -> BoxFuture<'_, Result<Lease, String>> {
        Box::pin(async move {
            // A version is being switched: the request waits for the next one.
            let mut switching = self.switching.subscribe();
            let mut tries = 0;
            let lease = loop {
                let _over = tokio::time::timeout(SWITCH_WAIT, switching.wait_for(|on| !on))
                    .await
                    .is_ok();
                if let Some((_, text)) = self.pause_now() {
                    return Err(text);
                }
                let slot = self
                    .current_slot()
                    .ok_or_else(|| "No version of this app is installed yet.".to_owned())?;
                match slot.acquire().await {
                    // Taken just before a switch began: the next version answers.
                    Err(StartError::Retired) if tries < 3 => tries += 1,
                    lease => break lease.map_err(|e| e.to_string())?,
                }
            };
            Ok(Lease {
                socket: lease.socket().to_path_buf(),
                guard: Some(Box::new(lease)),
            })
        })
    }
}

/// Points the link `live` at `target`: a new link beside, renamed over the old one.
fn point_link(live: &Path, target: &Path) -> std::io::Result<()> {
    let beside = live.with_extension("next");
    let _removed = std::fs::remove_file(&beside);
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, &beside)?;
    #[cfg(not(unix))]
    return Err(std::io::Error::other("installed apps need a Unix server"));
    std::fs::rename(&beside, live)
}

fn slot_events(
    name: &str,
    sink: &Sink,
    stopped: &Arc<dyn Fn(ServeEvent) + Send + Sync>,
) -> impl Fn(SlotEvent) + Send + Sync + 'static {
    let sink = Arc::clone(sink);
    let stopped = Arc::clone(stopped);
    let name = name.to_owned();
    move |event| match event {
        SlotEvent::Starting => {}
        SlotEvent::Ready { pid, ms } => {
            sink(DevEvent::AppStarted { pid });
            sink(DevEvent::AppReady { ms });
        }
        SlotEvent::StartFailed { error } => sink(DevEvent::Warning {
            message: format!("The app could not start: {error}"),
        }),
        SlotEvent::Stopped { reason } => stopped(ServeEvent::AppStopped {
            app: name.clone(),
            reason,
        }),
        SlotEvent::Log { stream, line } => sink(DevEvent::AppLog { stream, line }),
    }
}

/// The installer's hands on the running app, from a blocking section of the runtime.
struct Switch<'a> {
    app: &'a LiveApp,
    handle: tokio::runtime::Handle,
}

impl Runtime for Switch<'_> {
    fn pause(&mut self) -> Result<(), String> {
        self.app.switching.send_replace(true);
        self.handle.block_on(self.app.stop(SWITCH_DRAIN));
        Ok(())
    }

    fn resume(&mut self, release: &Path, version: &Release) -> Result<Vec<String>, String> {
        let _guard = self.handle.enter();
        // The version already here starts even when Docker is down: its jobs wait for it.
        let live = self.app.live_dir().canonicalize().ok();
        if live.is_none() || live != release.canonicalize().ok() {
            let bundle = AppBundle::read(release).map_err(|e| e.to_string())?;
            if !bundle.computes.is_empty() {
                let integrity = self.app.integrity.current();
                self.handle
                    .block_on(crate::compute::check(&self.app.data_dir(), integrity))?;
            }
        }
        self.app.start_version(release, version)
    }

    fn lost_settings(&self, next: &Value) -> Vec<String> {
        let org = self.app.org.as_ref();
        let lost = org.and_then(|org| org.members().settings_lost(&self.app.name, next).ok());
        lost.unwrap_or_default()
    }

    fn in_use(&self) -> Vec<String> {
        let host = self.app.current_host();
        host.and_then(|host| host.versions_in_use().ok())
            .unwrap_or_default()
    }
}

/// What the server gives every installed app.
pub(crate) struct Ground {
    /// This server's id, in the tickets it signs.
    pub instance: String,
    pub state_dir: PathBuf,
    pub sockets: PathBuf,
    pub launcher: PathBuf,
    pub js_runtime: PathBuf,
    pub fence: Fence,
    pub slot_policy: SlotPolicy,
    pub integrity: IntegrityWatch,
    pub sink: Arc<dyn Fn(ServeEvent) + Send + Sync>,
    /// The members, when they sign in: the front checks their session, the host reads the
    /// directory.
    pub org: Option<Arc<Org>>,
    /// The server side of the Administration ops, with the members.
    pub admin: Option<Arc<OrgAdmin>>,
    pub bridges: Arc<ServerBridges>,
    pub mail: Option<Arc<crate::smtp::MailQueue>>,
    pub trust: Arc<ServerTrust>,
    pub chat: Arc<crate::chat::ChatQueue>,
    pub sms: Arc<crate::sms::SmsQueue>,
    /// Where the apps receive mails (`<box>.<app>@<domain>`).
    pub mail_domain: Option<String>,
}

/// Opens the app's installer and starts its live version, if any; the app's front door either
/// way (it answers 502 until a version is installed). A live version that cannot start is told
/// as a warning: it does not keep the other apps from serving, nor its own next version from
/// being installed.
pub(crate) fn boot(b: &Ground, spec: &AppConfig) -> Result<(Arc<LiveApp>, Arc<Front>), DevError> {
    let home = b.state_dir.join("apps").join(&spec.name);
    let state_error = |source| DevError::State {
        path: home.clone(),
        source,
    };
    std::fs::create_dir_all(&home).map_err(state_error)?;
    let installer = Installer::open(&home.join("install"), &home.join("data").join("db"), now())
        .map_err(|r| state_error(std::io::Error::other(r.to_string())))?;
    let name = spec.name.clone();
    let outer = Arc::clone(&b.sink);
    let sink: Sink = Arc::new(move |event| {
        outer(ServeEvent::App {
            app: name.clone(),
            event,
        });
    });
    let current = installer.current_dir();
    let version = installer.state().current.clone();
    // Tickets of one app are worth nothing in another: `start_version` names the app.
    let tickets = Arc::new(
        SignedTickets::new(b.instance.clone(), spec.name.clone(), Clock::System)
            .map_err(DevError::Random)?,
    );
    let (host_socket, app_socket) =
        app::app_sockets(&b.sockets, &spec.name).map_err(state_error)?;
    let live = Arc::new(LiveApp {
        name: spec.name.clone(),
        secrets: spec.secrets.clone(),
        always_on: spec.always_on,
        home: home.clone(),
        host_socket,
        app_socket,
        fence: b.fence.clone(),
        launcher: b.launcher.to_path_buf(),
        js_runtime: b.js_runtime.to_path_buf(),
        slot_policy: b.slot_policy.clone(),
        tickets,
        integrity: b.integrity.clone(),
        org: b.org.clone(),
        admin: b.admin.as_ref().map(|a| a.for_app(&spec.name)),
        bridges: Arc::clone(&b.bridges),
        mail: b.mail.clone(),
        chat: Arc::clone(&b.chat),
        sms: Arc::clone(&b.sms),
        mail_domain: b.mail_domain.clone(),
        realtime: Arc::new(sf_front::realtime::Hub::new(BTreeMap::new())),
        front: OnceLock::new(),
        switching: watch::Sender::new(false),
        sink: Arc::clone(&sink),
        stopped: Arc::clone(&b.sink),
        slot: RwLock::new(None),
        older: Mutex::new(None),
        host: RwLock::new(None),
        tasks: Mutex::new(Vec::new()),
        installer: Mutex::new(installer),
        self_ref: OnceLock::new(),
        trust: Arc::clone(&b.trust),
        paused: RwLock::new(None),
        queues_told: Mutex::new(None),
    });
    let _set = live.self_ref.set(Arc::downgrade(&live));
    let served_sink = Arc::clone(&sink);
    let front = Arc::new(Front {
        upstream: Arc::clone(&live) as Arc<dyn Upstream>,
        assets: Some(live.live_dir().join("assets")),
        actor: Actor::None,
        actor_header: None,
        gate: b.org.as_ref().map(|org| {
            Arc::new(AppGate {
                app: spec.name.clone(),
                org: Arc::clone(org),
            }) as Arc<dyn sf_front::Gate>
        }),
        tickets: Arc::clone(&live.tickets) as Arc<dyn sf_core::host::TicketIssuer>,
        on_served: Box::new(move |s| {
            served_sink(DevEvent::Served {
                method: s.method,
                path: s.path,
                status: s.status,
                ms: s.ms,
            });
        }),
        live_reload: None,
        realtime: Some(Arc::clone(&live.realtime)),
        files: b.org.is_some().then(|| {
            let live = Arc::clone(&live);
            Arc::new(crate::files::HostFiles::new(move || live.current_host()))
                as Arc<dyn sf_front::OwnRight>
        }),
        hooks: Some(Arc::new(crate::hooks::HostHooks::new({
            let live = Arc::clone(&live);
            move || live.current_host()
        }))),
        guests: Some(Arc::new(crate::guests::HostGuests::new({
            let live = Arc::clone(&live);
            move || live.current_host()
        }))),
        runs: Some(Arc::new(crate::runs::HostRuns::new({
            let live = Arc::clone(&live);
            move || live.current_host()
        }))),
        paused: Some(Arc::clone(&live) as Arc<dyn sf_front::Pause>),
    });
    let _set = live.front.set(Arc::downgrade(&front));
    if let (Some(dir), Some(version)) = (current, version) {
        if let Err(why) = live.start_version(&dir, &version) {
            sink(DevEvent::Warning {
                message: format!("The installed version cannot start: {why}"),
            });
        }
        live.tell_queues(&version);
    }
    Ok((live, front))
}

struct Admin {
    floor: Arc<Floor>,
    trust: Arc<ServerTrust>,
    revoker: Arc<Revoker>,
    gauges: Arc<Gauges>,
}

/// Serves the admin socket.
pub(crate) fn serve_admin(
    socket: &Path,
    floor: Arc<Floor>,
    config: &InstallConfig,
    trust: Arc<ServerTrust>,
    revoker: Arc<Revoker>,
    gauges: Arc<Gauges>,
) -> Result<Task<()>, DevError> {
    let _removed = std::fs::remove_file(socket);
    let listener = UnixListener::bind(socket).map_err(|source| DevError::Socket {
        path: socket.to_path_buf(),
        source,
    })?;
    app::restrict(socket);
    let token = config.admin_token.clone();
    let guard = axum::middleware::from_fn(
        move |request: axum::extract::Request, next: axum::middleware::Next| {
            let allowed = token.as_ref().is_none_or(|token| {
                request
                    .headers()
                    .get(axum::http::header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.strip_prefix("Bearer "))
                    .is_some_and(|given| same(given, token))
            });
            async move {
                if allowed {
                    next.run(request).await
                } else {
                    api_error(
                        StatusCode::UNAUTHORIZED,
                        "SF7002",
                        "The admin socket needs the server's token.",
                        &[],
                    )
                }
            }
        },
    );
    let still = gauges.backups.as_ref().map(|b| Arc::clone(&b.still));
    let router = Router::new()
        .route("/v1/server", get(server))
        .route("/v1/apps", get(list))
        .route("/v1/invitations", post(invite))
        .route("/v1/backups", post(back_up))
        .route("/v1/apps/{app}", get(status).delete(remove))
        .route("/v1/removed", get(removed))
        .route("/v1/removed/{app}", post(put_back))
        .route("/v1/audit", get(audit_days).post(set_audit_days))
        .route("/v1/agreements", get(agreements).post(set_agreement))
        .route("/v1/holds", get(holds).post(set_hold))
        .route("/v1/people/{person}", get(person).post(erase_person))
        .route(
            "/v1/apps/{app}/retention",
            get(retention).post(set_retention),
        )
        .route("/v1/apps/{app}/installs", post(install))
        .route("/v1/apps/{app}/approve", post(approve))
        .route("/v1/apps/{app}/decline", post(decline))
        .route("/v1/apps/{app}/rollbacks", post(rollback))
        .route("/v1/apps/{app}/pause", get(pause).post(set_pause))
        .route("/v1/revocations", post(revocations))
        .route("/v1/developer-mode", post(developer_mode))
        .layer(axum::middleware::from_fn(
            move |request: axum::extract::Request, next: axum::middleware::Next| {
                let still = still.clone();
                async move {
                    // No version comes or goes while a backup is made; reading waits for nothing.
                    let changes = request.method() != axum::http::Method::GET
                        && request.uri().path().starts_with("/v1/apps/");
                    let _held = match still {
                        Some(still) if changes => Some(still.read_owned().await),
                        _ => None,
                    };
                    next.run(request).await
                }
            },
        ))
        .layer(DefaultBodyLimit::max(MAX_BUNDLE_BYTES + 4 * 1024 * 1024))
        .layer(guard)
        .with_state(Arc::new(Admin {
            floor,
            trust,
            revoker,
            gauges,
        }));
    Ok(tokio::spawn(async move {
        let _ended = axum::serve(listener, router).await;
    }))
}

/// C7's `ApiError`.
fn api_error(status: StatusCode, code: &str, message: &str, details: &[String]) -> Response {
    let mut text = message.to_owned();
    for line in details {
        text.push_str("\n- ");
        text.push_str(line);
    }
    let body = json!({ "error": { "code": code, "status": status.as_u16(), "message": text, "retryable": false } });
    (status, axum::Json(body)).into_response()
}

fn refused(refusal: &Refusal) -> Response {
    let status = match refusal.code {
        "SF7006" | "SF7008" => StatusCode::CONFLICT,
        "SF6002" | "SF6003" | "SF6004" | "SF6005" | "SF6006" | "SF6007" | "SF6008" | "SF6009"
        | "SF6019" | "SF6020" | "SF6033" => StatusCode::UNPROCESSABLE_ENTITY,
        _ => StatusCode::CONFLICT,
    };
    api_error(status, refusal.code, &refusal.message, &refusal.details)
}

fn outcome_json(outcome: &Outcome) -> Value {
    match outcome {
        Outcome::Live { release, migrated } => {
            json!({ "outcome": "live", "version": release.version, "digest": release.digest, "migrated": migrated })
        }
        Outcome::WaitingApproval { release, added } => {
            json!({ "outcome": "waiting-approval", "code": "SF7007", "version": release.version, "digest": release.digest, "added": added })
        }
        Outcome::AlreadyLive => json!({ "outcome": "already-live" }),
        Outcome::Skipped => json!({ "outcome": "skipped" }),
    }
}

fn find(admin: &Admin, name: &str) -> Result<Arc<LiveApp>, Response> {
    admin.floor.installed.get(name).ok_or_else(|| unknown(name))
}

fn unknown(name: &str) -> Response {
    api_error(
        StatusCode::NOT_FOUND,
        "SF7002",
        &format!("No app `{name}` on this server."),
        &[],
    )
}

/// Runs `work` with the app's installer, off the async threads (it stops and starts the app).
async fn with_installer(
    app: Arc<LiveApp>,
    work: impl FnOnce(&mut Installer, &mut dyn Runtime) -> Result<Value, Refusal> + Send + 'static,
) -> Response {
    let handle = tokio::runtime::Handle::current();
    let done = tokio::task::spawn_blocking(move || app.act_on(handle, work)).await;
    answer(done)
}

/// The answer of a piece of work done off the async threads.
fn answer(done: Result<Result<Value, Refusal>, tokio::task::JoinError>) -> Response {
    match done {
        Ok(Ok(body)) => (StatusCode::OK, axum::Json(body)).into_response(),
        Ok(Err(refusal)) => refused(&refusal),
        Err(e) => api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "SF9001",
            "The install stopped.",
            &[e.to_string()],
        ),
    }
}

async fn status(State(admin): State<Arc<Admin>>, UrlPath(name): UrlPath<String>) -> Response {
    let app = match find(&admin, &name) {
        Ok(app) => app,
        Err(response) => return response,
    };
    with_installer(app, |installer, _| {
        Ok(json!({ "state": installer.state(), "history": installer.history() }))
    })
    .await
}

async fn install(
    State(admin): State<Arc<Admin>>,
    UrlPath(name): UrlPath<String>,
    mut parts: Multipart,
) -> Response {
    let mut bundle: Option<Vec<u8>> = None;
    let mut package: Option<Value> = None;
    let mut options = Options::default();
    loop {
        match parts.next_field().await {
            Ok(Some(field)) => {
                let part = field.name().unwrap_or_default().to_owned();
                let bytes = match field.bytes().await {
                    Ok(bytes) => bytes,
                    Err(e) => {
                        return api_error(
                            StatusCode::BAD_REQUEST,
                            "SF7001",
                            "The request was cut.",
                            &[e.to_string()],
                        );
                    }
                };
                match part.as_str() {
                    "bundle" => bundle = Some(bytes.to_vec()),
                    "package" => match serde_json::from_slice(&bytes) {
                        Ok(value) => package = Some(value),
                        Err(e) => {
                            return api_error(
                                StatusCode::BAD_REQUEST,
                                "SF7001",
                                "The package is not JSON.",
                                &[e.to_string()],
                            );
                        }
                    },
                    "options" => match serde_json::from_slice(&bytes) {
                        Ok(value) => options = value,
                        Err(e) => {
                            return api_error(
                                StatusCode::BAD_REQUEST,
                                "SF7001",
                                "The options are not valid.",
                                &[e.to_string()],
                            );
                        }
                    },
                    _ => {}
                }
            }
            Ok(None) => break,
            Err(e) => {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    "SF7001",
                    "The request is not a valid multipart body.",
                    &[e.to_string()],
                );
            }
        }
    }
    let Some(bundle) = bundle else {
        return api_error(
            StatusCode::BAD_REQUEST,
            "SF7001",
            "The request has no `bundle` part.",
            &[],
        );
    };
    let policy = admin.trust.policy();
    let update = match package.map(|p| update_of(&p, &policy)).transpose() {
        Ok(Some(update)) => update,
        Ok(None) => Update {
            confirmed: options.confirmed,
            clearances: options.clearances,
            ..Update::default()
        },
        Err(response) => return response,
    };
    // An address no app has yet gets one, kept only if the bundle is accepted.
    let (app, made) = match admin.floor.open(&name).await {
        Ok(opened) => opened,
        Err(e) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "SF7001",
                "The app cannot be added.",
                &[e.to_string()],
            );
        }
    };
    let incoming = app.home.join("install").join("incoming");
    let received = with_installer(Arc::clone(&app), move |installer, runtime| {
        std::fs::create_dir_all(&incoming).map_err(|e| Refusal::io("receive the bundle", &e))?;
        let file = incoming.join(format!("{}.sfb", std::process::id()));
        std::fs::write(&file, &bundle).map_err(|e| Refusal::io("receive the bundle", &e))?;
        let result = installer.receive(&file, &update, &policy, runtime, now());
        let _removed = std::fs::remove_file(&file);
        result.map(|o| outcome_json(&o))
    })
    .await;
    if app.has_version() {
        admin.floor.settled();
    } else if made {
        admin.floor.discard(&name).await;
    }
    received
}

/// Compares two tokens without telling by the time taken how much of one is right.
fn same(given: &str, expected: &str) -> bool {
    let digest = |t: &str| <sha2::Sha256 as sha2::Digest>::digest(t.as_bytes());
    digest(given) == digest(expected)
}

/// The server as a whole: its apps' processes, its mail, its certificates.
async fn server(State(admin): State<Arc<Admin>>) -> Response {
    let report = move || {
        let mut report = admin.gauges.report();
        if let Some(fields) = report.as_object_mut() {
            fields.insert("revocations".into(), admin.revoker.report());
        }
        report
    };
    match tokio::task::spawn_blocking(report).await {
        Ok(report) => axum::Json(report).into_response(),
        Err(e) => failed(&e.to_string()),
    }
}

/// Makes a backup now, and waits for it.
async fn back_up(State(admin): State<Arc<Admin>>) -> Response {
    let Some(backups) = admin.gauges.backups.clone() else {
        return failed("this server has no [backup] in its file");
    };
    match backups.back_up().await {
        Ok(written) => axum::Json(written.json()).into_response(),
        Err(e) => failed(&e.to_string()),
    }
}

/// Every installed app: its live version, the one waiting, those kept.
async fn list(State(admin): State<Arc<Admin>>) -> Response {
    let installed = admin.floor.installed.all();
    let apps = tokio::task::spawn_blocking(move || {
        installed
            .iter()
            .map(|(label, app)| {
                json!({
                    "app": label,
                    "state": app.versions().0,
                    "pause": app.pause_view().unwrap_or_default(),
                })
            })
            .collect::<Vec<Value>>()
    })
    .await;
    match apps {
        Ok(apps) => axum::Json(json!({ "apps": apps })).into_response(),
        Err(e) => failed(&e.to_string()),
    }
}

/// Takes an app off the server; its data is set aside in the state folder, for a time.
async fn remove(
    State(admin): State<Arc<Admin>>,
    UrlPath(name): UrlPath<String>,
    RawQuery(query): RawQuery,
) -> Response {
    let days = match query.as_deref().map(|q| q.strip_prefix("days=")) {
        None => None,
        Some(given) => match given.and_then(|days| days.parse().ok()) {
            Some(days) => Some(days),
            None => {
                return api_error(
                    StatusCode::BAD_REQUEST,
                    "SF7001",
                    "`days` is a number of days.",
                    &[],
                );
            }
        },
    };
    if days == Some(0) {
        match admin.floor.held(&name) {
            Ok(None) => {}
            Ok(Some(why)) => return api_error(StatusCode::CONFLICT, "SF7001", &why, &[]),
            Err(e) => return failed(&e.to_string()),
        }
    }
    match admin.floor.remove(&name, days).await {
        Ok(Some(_)) if days == Some(0) => {
            axum::Json(json!({ "outcome": "erased" })).into_response()
        }
        Ok(Some(one)) => axum::Json(
            json!({ "outcome": "removed", "kept": one.folder, "at": one.at, "until": one.until }),
        )
        .into_response(),
        Ok(None) => unknown(&name),
        Err(e) => failed(&e.to_string()),
    }
}

/// The apps removed that can still be put back.
async fn removed(State(admin): State<Arc<Admin>>) -> Response {
    match admin.floor.removed() {
        Ok(apps) => axum::Json(json!({ "apps": apps })).into_response(),
        Err(e) => failed(&e.to_string()),
    }
}

/// How many days the audit logs of this server are kept.
async fn audit_days(State(admin): State<Arc<Admin>>) -> Response {
    match admin.floor.audit_days() {
        Ok(days) => axum::Json(json!({ "days": days })).into_response(),
        Err(e) => failed(&e.to_string()),
    }
}

/// How many days to keep them; none without end.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct SetAuditDays {
    days: Option<u32>,
    #[serde(default)]
    sure: bool,
}

async fn set_audit_days(
    State(admin): State<Arc<Admin>>,
    axum::Json(asked): axum::Json<SetAuditDays>,
) -> Response {
    if asked
        .days
        .is_some_and(|days| !(30..=36_500).contains(&days))
    {
        let why = "The audit log is kept from 30 to 36500 days, or without end.";
        return api_error(StatusCode::BAD_REQUEST, "SF7001", why, &[]);
    }
    let floor = &admin.floor;
    let set = tokio::task::block_in_place(|| floor.set_audit_days(asked.days, asked.sure));
    match set.and_then(|gone| Ok((gone, floor.audit_days()?))) {
        Ok((gone, days)) => axum::Json(json!({ "days": days, "gone": gone })).into_response(),
        Err(e) => failed(&e.to_string()),
    }
}

/// The Enclave fields the apps ask for, and what was agreed to.
async fn agreements(State(admin): State<Arc<Admin>>) -> Response {
    match admin.floor.agreements() {
        Ok(all) => axum::Json(json!({ "agreements": all })).into_response(),
        Err(e) => failed(&e.to_string()),
    }
}

/// What to agree to, or no more.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct SetAgreement {
    pub app: String,
    pub domain: String,
    pub days: Option<u32>,
    pub per_day: Option<u32>,
    #[serde(default)]
    pub ended: bool,
}

async fn set_agreement(
    State(admin): State<Arc<Admin>>,
    axum::Json(asked): axum::Json<SetAgreement>,
) -> Response {
    let days = asked.days.is_none_or(|days| (1..=36_500).contains(&days));
    let rows = asked.per_day.is_none_or(|n| (1..=1_000_000).contains(&n));
    if !days || !rows {
        let why = "An agreement lasts from 1 to 36500 days, for 1 to 1000000 rows a day.";
        return api_error(StatusCode::BAD_REQUEST, "SF7001", why, &[]);
    }
    match admin.floor.set_agreement(&asked).await {
        Ok(true) => agreements(State(admin)).await,
        Ok(false) => {
            let why = format!("{} asks for nothing in {}.", asked.app, asked.domain);
            api_error(StatusCode::NOT_FOUND, "SF7001", &why, &[])
        }
        Err(e) => failed(&e.to_string()),
    }
}

/// What is held: nothing erases it meanwhile.
async fn holds(State(admin): State<Arc<Admin>>) -> Response {
    match admin.floor.holds() {
        Ok(held) => axum::Json(held).into_response(),
        Err(e) => failed(&e.to_string()),
    }
}

/// What to hold, or no more: a person, or a row of an app.
#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SetHold {
    #[serde(default)]
    pub person: Option<String>,
    #[serde(default)]
    pub app: Option<String>,
    #[serde(default)]
    pub table: Option<String>,
    #[serde(default)]
    pub row: Option<String>,
    /// Why; none ends the hold.
    pub why: Option<String>,
}

async fn set_hold(
    State(admin): State<Arc<Admin>>,
    axum::Json(asked): axum::Json<SetHold>,
) -> Response {
    let done = admin.floor.set_hold(&asked).await;
    match done.and_then(|there| {
        if there {
            admin.floor.holds().map(Some)
        } else {
            Ok(None)
        }
    }) {
        Ok(Some(held)) => axum::Json(held).into_response(),
        Ok(None) => {
            let why = "There is nothing such to hold on this server.";
            api_error(StatusCode::NOT_FOUND, "SF7001", why, &[])
        }
        Err(e) => failed(&e.to_string()),
    }
}

/// How long the tables of an app keep their rows.
async fn retention(State(admin): State<Arc<Admin>>, UrlPath(name): UrlPath<String>) -> Response {
    match find(&admin, &name) {
        Ok(app) => match sf_host::retention(&app.database()) {
            Ok(tables) => axum::Json(json!({ "tables": tables })).into_response(),
            Err(e) => failed(&e.to_string()),
        },
        Err(response) => response,
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Keep {
    table: String,
    /// Some days, null for no end, or `declared`.
    days: Value,
    /// Set even when rows are over, so go the next night.
    #[serde(default)]
    sure: bool,
}

async fn set_retention(
    State(admin): State<Arc<Admin>>,
    UrlPath(name): UrlPath<String>,
    axum::Json(keep): axum::Json<Keep>,
) -> Response {
    let app = match find(&admin, &name) {
        Ok(app) => app,
        Err(response) => return response,
    };
    let kept = match (&keep.days, keep.days.as_i64()) {
        (Value::Null, _) => sf_host::Kept::Forever,
        (Value::String(text), _) if text == "declared" => sf_host::Kept::Declared,
        (_, Some(days)) if (1..=36_500).contains(&days) => sf_host::Kept::Days(days),
        _ => {
            let why = "`days` is 1 to 36500, null for no end, or `declared`.";
            return api_error(StatusCode::BAD_REQUEST, "SF7001", why, &[]);
        }
    };
    let database = app.database();
    let set = sf_host::set_retention(&database, &keep.table, kept, keep.sure)
        .and_then(|gone| Ok((gone, sf_host::retention(&database)?)));
    match set {
        Ok((Some(gone), tables)) => {
            axum::Json(json!({ "tables": tables, "gone": gone })).into_response()
        }
        Ok((None, _)) => {
            let why = format!(
                "{name} says of no table `{}` how long it keeps its rows.",
                keep.table
            );
            api_error(StatusCode::CONFLICT, "SF7001", &why, &[])
        }
        Err(e) => failed(&e.to_string()),
    }
}

/// What erasing a person does; `?copy=1`: the copy of what is held of them.
async fn person(
    State(admin): State<Arc<Admin>>,
    UrlPath(who): UrlPath<String>,
    RawQuery(query): RawQuery,
) -> Response {
    if query.as_deref() == Some("copy=1") {
        return match admin.floor.export_person(&who).await {
            Ok(Some(copy)) => axum::Json(copy).into_response(),
            Ok(None) => nobody(&who),
            Err(e) => failed(&e.to_string()),
        };
    }
    erasure(&who, admin.floor.erase_person(&who, true, false).await)
}

#[derive(Default, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Erase {
    /// Goes on without the apps that cannot.
    force: bool,
}

async fn erase_person(
    State(admin): State<Arc<Admin>>,
    UrlPath(who): UrlPath<String>,
    axum::Json(how): axum::Json<Erase>,
) -> Response {
    erasure(&who, admin.floor.erase_person(&who, false, how.force).await)
}

fn erasure(who: &str, done: std::io::Result<Option<Result<Value, String>>>) -> Response {
    match done {
        Ok(Some(Ok(report))) => axum::Json(report).into_response(),
        Ok(Some(Err(refused))) => api_error(StatusCode::CONFLICT, "SF7001", &refused, &[]),
        Ok(None) => nobody(who),
        Err(e) => failed(&e.to_string()),
    }
}

fn nobody(who: &str) -> Response {
    api_error(
        StatusCode::NOT_FOUND,
        "SF7001",
        &format!("There is no {who} on this server."),
        &[],
    )
}

async fn put_back(State(admin): State<Arc<Admin>>, UrlPath(name): UrlPath<String>) -> Response {
    match admin.floor.put_back(&name).await {
        Ok(Some(_)) => axum::Json(json!({ "outcome": "back" })).into_response(),
        Ok(None) => api_error(
            StatusCode::NOT_FOUND,
            "SF7002",
            &format!("No app removed from `{name}` waits on this server."),
            &[],
        ),
        Err(e @ PutBackError::Taken) => {
            api_error(StatusCode::CONFLICT, "SF7009", &e.to_string(), &[])
        }
        Err(e) => failed(&e.to_string()),
    }
}

#[derive(serde::Deserialize)]
struct Invitation {
    email: String,
    #[serde(default)]
    teams: Vec<String>,
}

/// Invites a person: the mail leaves as usual, and the link comes back, for the day the mail
/// does not work.
async fn invite(
    State(admin): State<Arc<Admin>>,
    axum::Json(body): axum::Json<Invitation>,
) -> Response {
    let Some(org) = admin.floor.org() else {
        return failed("this server has no members");
    };
    let made = tokio::task::spawn_blocking(move || {
        let teams: Vec<&str> = body.teams.iter().map(String::as_str).collect();
        org.invite(&body.email, &teams, None)
            .map_err(|e| e.to_string())
    })
    .await;
    match made {
        Ok(Ok(link)) => axum::Json(json!({ "link": link })).into_response(),
        Ok(Err(why)) => api_error(
            StatusCode::BAD_REQUEST,
            "SF7001",
            "The invitation was refused.",
            &[why],
        ),
        Err(e) => failed(&e.to_string()),
    }
}

fn failed(why: &str) -> Response {
    api_error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "SF9001",
        "The server could not do it.",
        &[why.to_owned()],
    )
}

/// What the operator adds to a bundle that comes without a package.
#[derive(Default, serde::Deserialize)]
#[serde(default, deny_unknown_fields)]
struct Options {
    /// The destructive migrations accepted, by name.
    confirmed: Vec<String>,
    clearances: Vec<sf_contract::trust_envelope::TrustEnvelope>,
}

/// Reads an `install-package` (C7) into what the installer checks.
fn update_of(package: &Value, policy: &Policy) -> Result<Update, Response> {
    let parsed: sf_contract::install_package::InstallPackage =
        serde_json::from_value(package.clone()).map_err(|e| {
            api_error(
                StatusCode::BAD_REQUEST,
                "SF7001",
                "The package is not a valid install-package.",
                &[e.to_string()],
            )
        })?;
    if *parsed.organization != policy.organization {
        return Err(api_error(
            StatusCode::FORBIDDEN,
            "SF7002",
            &format!(
                "The package is for `{}`, this server is `{}`.",
                *parsed.organization, policy.organization
            ),
            &[],
        ));
    }
    let clearances = parsed
        .clearances
        .iter()
        .filter_map(|c| {
            serde_json::to_value(c)
                .ok()
                .and_then(|v| serde_json::from_value(v).ok())
        })
        .collect();
    Ok(Update {
        seq: Some(parsed.seq.get()),
        migrations: Some(parsed.migrations.to_string()),
        approval: parsed.approval.as_ref().map(|a| a.account.to_string()),
        confirmed: parsed
            .confirmed_migrations
            .iter()
            .map(|m| m.to_string())
            .collect(),
        clearances,
        digest: Some(parsed.bundle.digest.to_string()),
        signature: serde_json::to_vec(&parsed.signature).ok(),
        publisher: None,
    })
}

#[derive(serde::Deserialize)]
struct By {
    by: String,
}

async fn approve(
    State(admin): State<Arc<Admin>>,
    UrlPath(name): UrlPath<String>,
    axum::Json(body): axum::Json<By>,
) -> Response {
    let app = match find(&admin, &name) {
        Ok(app) => app,
        Err(response) => return response,
    };
    with_installer(app, move |installer, runtime| {
        installer
            .approve(&body.by, &admin.trust.policy(), runtime, now())
            .map(|o| outcome_json(&o))
    })
    .await
}

async fn decline(
    State(admin): State<Arc<Admin>>,
    UrlPath(name): UrlPath<String>,
    axum::Json(body): axum::Json<By>,
) -> Response {
    let app = match find(&admin, &name) {
        Ok(app) => app,
        Err(response) => return response,
    };
    with_installer(app, move |installer, _| {
        installer
            .decline(&body.by, now())
            .map(|()| json!({ "outcome": "declined" }))
    })
    .await
}

async fn rollback(
    State(admin): State<Arc<Admin>>,
    UrlPath(name): UrlPath<String>,
    axum::Json(body): axum::Json<Value>,
) -> Response {
    let app = match find(&admin, &name) {
        Ok(app) => app,
        Err(response) => return response,
    };
    let request: sf_contract::rollback_request::RollbackRequest = match serde_json::from_value(body)
    {
        Ok(request) => request,
        Err(e) => {
            return api_error(
                StatusCode::BAD_REQUEST,
                "SF7001",
                "The body is not a valid rollback-request.",
                &[e.to_string()],
            );
        }
    };
    let to = request.to.to_string();
    let restore = if request.restore.to_string() == "before-migration" {
        Rollback::BeforeMigration
    } else {
        Rollback::CodeOnly
    };
    with_installer(app, move |installer, runtime| {
        installer
            .rollback(&to, restore, &admin.trust.policy(), runtime, now())
            .map(|o| outcome_json(&o))
    })
    .await
}

fn mail_refusal(error: &crate::smtp::MailError) -> Refusal {
    Refusal::new("SF7009", "The mail queue does not answer.").detail(error.to_string())
}

/// What the operator says of an app's pause, or of the mails that waited.
#[derive(serde::Deserialize)]
#[serde(untagged, deny_unknown_fields)]
enum PauseRequest {
    Mails {
        mails: Mails,
    },
    Pause {
        paused: bool,
        #[serde(default)]
        message: Option<String>,
    },
}

#[derive(serde::Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mails {
    Send,
    Drop,
}

async fn pause(State(admin): State<Arc<Admin>>, UrlPath(name): UrlPath<String>) -> Response {
    let app = match find(&admin, &name) {
        Ok(app) => app,
        Err(response) => return response,
    };
    answer(tokio::task::spawn_blocking(move || app.pause_view()).await)
}

async fn set_pause(
    State(admin): State<Arc<Admin>>,
    UrlPath(name): UrlPath<String>,
    axum::Json(request): axum::Json<PauseRequest>,
) -> Response {
    let app = match find(&admin, &name) {
        Ok(app) => app,
        Err(response) => return response,
    };
    let handle = tokio::runtime::Handle::current();
    let work = tokio::task::spawn_blocking(move || {
        match request {
            PauseRequest::Mails { mails } => app.settle_mails(&mails)?,
            PauseRequest::Pause { paused, message } => {
                app.decide_pause(paused, message, &handle)?
            }
        }
        app.pause_view()
    });
    answer(work.await)
}

/// Forgeron's revocation list, from the server's agent or its operator.
async fn revocations(
    State(admin): State<Arc<Admin>>,
    axum::Json(envelope): axum::Json<Value>,
) -> Response {
    let work = tokio::task::spawn_blocking(move || admin.revoker.take(&envelope));
    answer(work.await)
}

#[derive(serde::Deserialize)]
struct DeveloperMode {
    enabled: bool,
    by: String,
}

async fn developer_mode(
    State(admin): State<Arc<Admin>>,
    axum::Json(body): axum::Json<DeveloperMode>,
) -> Response {
    let work = tokio::task::spawn_blocking(move || {
        admin
            .trust
            .set(Setting::DeveloperMode, body.enabled, &body.by, now())
            .map(|()| json!({ "enabled": body.enabled }))
    });
    answer(work.await)
}
