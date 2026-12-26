//! The data host of host-api/1 (C4): the Trust checks every call goes through, the hash-chained
//! audit, and the data ops (database, kv, blob, secret). Queues, schedules and durable steps
//! run in sf-jobs, behind [`sf_core::host::OpHandler`]; sf-serve puts both together and serves
//! them over HTTP. The same code answers the recordings of `fixtures/host-api` (in memory, fixed
//! clock) and the Local Runtime (`stackforge dev`, on disk, system clock).

mod agents;
pub mod approval;
mod approvals;
mod audit;
mod check;
mod clock;
mod computes;
mod connectors;
mod database;
mod disk;
mod documents;
mod embeds;
mod enclave;
mod faults;
mod fields;
mod file_access;
mod files;
mod guests;
mod history;
mod holds;
mod http;
mod instance;
pub mod integrity;
mod mail;
mod mail_door;
mod mail_in;
mod mail_states;
mod mail_text;
pub mod oauth;
pub mod oidc;
mod people;
mod pictures;
mod proof;
mod quotas;
mod retention;
mod search;
mod settings;
mod sms;
mod store;
mod telemetry;
mod tickets;
pub mod trust;
mod uploads;
mod webhooks;
mod webhooks_out;
mod work;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::{Value, json};
use sf_core::host::{
    self, Actor, Ai, AiCall, AiListener, ErrorKind, HostError, IdSource, OpHandler, OpResult,
    ResourceKind, Tickets,
};
use sha2::{Digest as _, Sha256};

pub use agents::AgentTarget;
pub use audit::{
    AuditEvent, Break, CHECKPOINT_FORMAT, ExportProblem, ExportSummary, verify as verify_audit,
    verify_chain, verify_export,
};
pub use clock::Clock;
pub use computes::{Compute, LeasedCompute};
pub use connectors::{
    ClientAuth, ConnectedAccount, Connection, ConnectionAuth, DatabaseAddress, DatabaseQuery,
    connection_key, is_database, refused_connection, split_login,
};
pub use database::{Migration, MigrationError};
pub use disk::{Incoming, IncomingPart, StoredFile};
pub use embeds::{read_embeds, set_embeds};
pub use enclave::{Agreements, EnclaveUse};
pub use faults::{Fault, Faults, UnknownCall};
pub use files::{FILE_URL_PATH, FileGrant, FileLimits, FileUrls, type_of};
pub use guests::{
    GUEST_CODE_SECONDS, GuestEntry, GuestMail, GuestSession, erase_guests_since, sign_guests_out,
};
pub use history::HistoryRules;
pub use holds::{Hold, drop_holds, hold_people, hold_row, holds, put_holds, release_row};
pub use http::{Outside, OutsideReply, OutsideRequest};
pub use instance::{InstanceKey, KeyError, verify_signature};
pub use mail::{Attachment, CapturedMail, Mailbox, dev_sender};
pub use mail_door::Mailboxes;
pub use mail_in::{IncomingMail, MailAddress, MailAnswer, MailAuth};
pub use mail_states::{MailNews, MailTrigger};
pub use people::{Directory, DirectoryReader, People, Person, PersonKind};
pub use quotas::{
    QUOTAS, is_unlimited, quota_amount, quota_text, read_mails, read_quotas, set_quota,
};
pub use retention::{Kept, RetainRules, Retention, retention, set_retention};
pub use settings::SettingSource;
pub use sms::{SmsParts, sms_parts};
pub use telemetry::{AppError, HostCallSeen, RunEnd, RunStart, TELEMETRY_FILE, Telemetry};
pub use tickets::{
    IssueError, JOB_TICKET_SECONDS, SignedTickets, TicketBook, TicketProblem, USER_TICKET_SECONDS,
};
pub use webhooks::{Delivery, Received, WEBHOOK_BYTES, Webhook, WebhookAnswer};
pub use webhooks_out::{
    OLD_SECRET_SECONDS, WebhookTarget, WebhookTargets, refused_webhook, webhook_secret,
};
pub use work::{Attempt, LeasedRun, PARALLEL_RUNS, WaitingTimer};

/// The run that sends what an action or a step asked to send (`SEND_RUN` of the contract): no
/// handler has this name, and the app declares no queue for it.
const SEND_RUN: &str = "_sf.send";

/// The database that keeps the runs of the app: the runtime gives every app one of this name.
pub const WORK_DATABASE: &str = "main";

/// How sure the host is of itself (Trust, Integrity).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Integrity {
    Official,
    Community,
    Modified,
    Development,
}

impl Integrity {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Official => "official",
            Self::Community => "community",
            Self::Modified => "modified",
            Self::Development => "development",
        }
    }

    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "official" => Self::Official,
            "community" => Self::Community,
            "modified" => Self::Modified,
            "development" => Self::Development,
            _ => return None,
        })
    }

    /// What every page shows at the top, when the host is not the official one.
    #[must_use]
    pub const fn banner(self) -> Option<&'static str> {
        match self {
            Self::Official => None,
            Self::Community => Some("Unofficial version of Stackforge, not verified by Forgeron."),
            Self::Modified => Some("This installation was modified."),
            Self::Development => Some("Development host."),
        }
    }
}

/// A resource the app declared, as the host binds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Resource {
    pub kind: ResourceKind,
    pub name: String,
    /// The data domain the resource holds data of (Trust, Enclave), chosen at install.
    pub data_domain: Option<String>,
    /// `true` when the app's manifest asks that domain for reading only.
    pub read_only: bool,
    /// For a database: the bundle's migrations, applied in order before the first call.
    pub migrations: Vec<Migration>,
    /// For a database: its tables that keep a history (`tables.*.history`).
    pub history: HistoryRules,
    /// For a database: how long its tables keep their rows (`tables.*.retain`).
    pub retain: RetainRules,
    /// For a blob store: the size and the types the manifest declared (none: no limit).
    pub files: Option<FileLimits>,
    /// For a secret: each person gives their own value (`resources.personSecrets`), read with
    /// that person's ticket.
    pub per_person: bool,
    /// For a connector to a database: its statements may change something.
    pub write: bool,
}

impl Resource {
    #[must_use]
    pub fn new(kind: ResourceKind, name: impl Into<String>) -> Self {
        Self {
            kind,
            name: name.into(),
            data_domain: None,
            read_only: false,
            migrations: Vec::new(),
            history: HistoryRules::new(),
            retain: RetainRules::new(),
            files: None,
            per_person: false,
            write: false,
        }
    }

    /// A secret each person gives their own value of.
    #[must_use]
    pub fn person_secret(name: impl Into<String>) -> Self {
        Self {
            per_person: true,
            ..Self::new(ResourceKind::Secret, name)
        }
    }
}

/// Where a host reads the values of secrets: the Vault of the runtime, or fixed values (the
/// recordings). A value set while the host runs is read at the next `secret.get`.
pub trait SecretSource: Send + Sync {
    /// The value an admin gave a secret of the app.
    fn app_secret(&self, app: &str, name: &str) -> Option<String>;
    /// The value a person gave a person secret of the app.
    fn person_secret(&self, app: &str, person: &str, name: &str) -> Option<String>;
}

/// Fixed secret values: the person secrets of a recording, by person then name.
#[derive(Debug, Default, Clone)]
pub struct FixedSecrets {
    pub person: BTreeMap<String, BTreeMap<String, String>>,
}

impl SecretSource for FixedSecrets {
    fn app_secret(&self, _app: &str, _name: &str) -> Option<String> {
        None
    }

    fn person_secret(&self, _app: &str, person: &str, name: &str) -> Option<String> {
        self.person.get(person)?.get(name).cloned()
    }
}

/// The shared [`SecretSource`] of a [`Setup`].
#[derive(Clone)]
pub struct Vault(pub Arc<dyn SecretSource>);

impl std::fmt::Debug for Vault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Vault")
    }
}

/// A decision the runtime writes to an app's audit log itself ([`Host::note`]).
pub struct Note<'a> {
    pub op: &'a str,
    pub resource: Option<&'a str>,
    /// `allow` or `deny`.
    pub decision: &'a str,
    pub reason: Option<&'a str>,
    pub actor: &'a Actor,
    pub request_id: Option<&'a str>,
    pub permission: Option<&'a str>,
}

/// What a host is set up with: the app, what it declared and what the organization granted.
#[derive(Debug, Clone)]
pub struct Setup {
    pub app_id: String,
    pub app_version: String,
    pub host_version: String,
    pub resources: Vec<Resource>,
    /// Data domains the organization signed an agreement for.
    pub agreements: Vec<String>,
    /// Fixed values of the app's secrets (development reads `.env.local`). A value in `vault`
    /// wins.
    pub secrets: BTreeMap<String, String>,
    /// The Vault the values come from. Absent (development): a person secret falls back to the
    /// value of the same name in `secrets`, the same for every person.
    pub vault: Option<Vault>,
    /// Trust permissions the organization granted the app (`email.send`): what guards the ops
    /// without resource.
    pub grants: Vec<String>,
    /// Who a mail may name as `{ person }`.
    pub people: People,
    pub integrity: Integrity,
    pub clock: Clock,
    /// The hosts `network.fetch` names (`targets` of the manifest), approved at install: what
    /// `http.fetch` reaches.
    pub network: Vec<String>,
}

/// Where the host keeps its state.
#[derive(Debug, Clone)]
pub enum Storage {
    /// Nothing outlives the host: the recordings.
    Memory,
    /// One folder: `host.sqlite` (kv, ids, audit, mail, what each file is), `files/` (the bytes
    /// of the files), `db/<name>.sqlite` and `mail/<id>.eml`.
    Folder(PathBuf),
}

/// Why a host could not open.
#[derive(Debug, thiserror::Error)]
pub enum OpenError {
    #[error("cannot create the state folder {path}: {source}")]
    Folder {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("cannot open the host store: {0}")]
    Store(#[from] rusqlite::Error),
    #[error(transparent)]
    Migration(#[from] MigrationError),
}

/// Something the host did that the developer may want to see.
#[derive(Debug, Clone)]
pub enum HostEvent {
    /// A migration was applied to a database.
    Migrated { database: String, name: String },
    /// A Trust decision written to the audit log.
    Audit(AuditEvent),
    /// A mail the host kept instead of sending it.
    Mail(Box<CapturedMail>),
    /// A notification the app sent a person.
    Notification(Box<Notification>),
    /// A message for a chat channel: the arguments of `chat.send`.
    Chat(Box<Value>),
    /// A text message: the arguments of `sms.send`.
    Sms(Box<Value>),
    /// The audit log read at start is not a whole chain (SF6014): someone changed the store.
    /// An official or community host then counts as modified; a development host only warns.
    AuditChainBroken { seq: usize },
    /// The app has used 80 % of a quota set for it: told once a day at most for each.
    NearQuota {
        name: &'static str,
        used: i64,
        limit: i64,
    },
}

/// Who sends the mails of an app on a server ([`Host::serve_mail`]). Without one, the host keeps
/// them and writes `.eml` files (development).
pub trait Mailer: Send + Sync {
    /// The address every mail comes from.
    fn sender(&self) -> String;
    /// Keeps the mail until it is sent. Once this answers, the mail is not lost by a crash.
    ///
    /// # Errors
    /// Why the mail could not be kept, for the server's logs.
    fn queue(&self, mail: &CapturedMail) -> Result<(), String>;
}

/// The data host: answers host-api/1 calls. `Send + Sync`: calls may come from any thread.
pub struct Host {
    setup: Setup,
    tickets: Arc<dyn Tickets>,
    jobs: Option<Arc<dyn OpHandler>>,
    databases: BTreeMap<String, Mutex<database::Database>>,
    store: Mutex<store::Store>,
    /// The requests of the last minute.
    minute: quotas::Minute,
    /// What it keeps of each run of the app.
    telemetry: Arc<Telemetry>,
    /// Where kept mails are written as `.eml` files, when the host has a folder.
    mail_dir: Option<PathBuf>,
    /// Who sends the mails; `None`: they are kept, never sent.
    mailer: Option<Arc<dyn Mailer>>,
    webhooks: BTreeMap<String, Webhook>,
    /// The heavy work it may ask for, by name (`resources.computes`).
    computes: BTreeMap<String, Compute>,
    computes_in: PathBuf,
    /// What the app opens to anyone (the targets of `public.expose`).
    open: Vec<String>,
    /// What the app does of the mails it receives and of what became of those it sent, by name.
    mail_triggers: BTreeMap<String, MailTrigger>,
    /// The whole address of each mailbox; `None`: this host receives no mail.
    mailboxes: Option<Mailboxes>,
    listener: Option<Box<dyn Fn(HostEvent) + Send + Sync>>,
    /// For a development version (C9): past this time (RFC 3339), every call is refused.
    expires_at: Option<String>,
    file_urls: Option<FileUrls>,
    /// Held while a picture is made smaller: one at a time, for the memory it takes.
    pictures: Mutex<()>,
    /// The same for a PDF.
    documents: Mutex<()>,
    /// Starts as the setup says, then follows the runtime's hourly self-check.
    integrity: Mutex<Integrity>,
    /// The audit chain was broken at start (SF6014).
    chain_broken: bool,
    /// Who answers the Administration ops (P2-14); `None`: they are unavailable here.
    admin: Option<Arc<dyn Admin>>,
    /// The operations of other apps the manifest consumes, by name, and who reaches the
    /// providers (Bridges v1); `None`: no other app is reachable.
    bridges: Option<(BTreeMap<String, Consumed>, Arc<dyn Bridges>)>,
    /// Who hands the app's realtime messages to the pages (M03); `None`: nobody is connected.
    realtime: Option<Arc<dyn Realtime>>,
    /// The inboxes of the Organization (`notification.send`); `None`: nobody has one here.
    inbox: Option<Arc<dyn Inbox>>,
    /// Who posts in the app's chat channels; `None`: its messages are kept, never posted.
    chat: Option<Arc<dyn Chat>>,
    sms: Option<Arc<dyn Sms>>,
    /// Who makes the app's calls outside (`http.fetch`); `None`: nothing is reachable.
    outside: Option<Arc<dyn Outside>>,
    /// Who knows its connectors; `None`: none is connected.
    connections: Option<Arc<dyn Connections>>,
    /// The events of the app that leave it (`webhook: true`).
    leaving: Vec<String>,
    /// Who knows the addresses they go to; `None`: nobody gave any.
    webhooks_out: Option<Arc<dyn WebhookTargets>>,
    settings: Option<Arc<dyn SettingSource>>,
    enclave: enclave::Enclave,
    ai: Option<Arc<dyn Ai>>,
    /// How the guests of the app come in; `None`: it takes none.
    guests: Option<GuestEntry>,
    /// The failures a developer asked for (`stackforge simulate fail`); `None` but in dev.
    faults: Option<Arc<Faults>>,
}

/// An operation of another app the manifest consumes (`bridges.consumes`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Consumed {
    pub app: String,
    pub operation: String,
    pub major: u64,
    pub hash: String,
}

impl Consumed {
    /// The consumed operations of a manifest's `bridges.consumes`; entries that do not read
    /// are left out (the manifest's schema refuses them first).
    #[must_use]
    pub fn from_manifest(manifest: &Value) -> BTreeMap<String, Self> {
        manifest
            .pointer("/bridges/consumes")
            .and_then(Value::as_object)
            .map(|consumes| {
                consumes
                    .iter()
                    .filter_map(|(name, c)| {
                        Some((
                            name.clone(),
                            Self {
                                app: c.get("app")?.as_str()?.to_owned(),
                                operation: c.get("operation")?.as_str()?.to_owned(),
                                major: c.get("major")?.as_u64()?,
                                hash: c.get("hash")?.as_str()?.to_owned(),
                            },
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default()
    }

    /// Checks this operation against what the provider publishes now (its manifest's
    /// `bridges.provides`, `None` when it is not installed): the action to run, or the refusal.
    ///
    /// # Errors
    /// `unavailable` without a provider; `precondition_failed` when the operation is gone or its
    /// major version or hash changed.
    pub fn resolve(&self, provides: Option<&Value>) -> Result<String, HostError> {
        let name = format!("{} / {}", self.app, self.operation);
        let Some(provides) = provides else {
            return Err(HostError::new(
                ErrorKind::Unavailable,
                format!(
                    "The app {} is not installed in this Organization.",
                    self.app
                ),
            ));
        };
        let Some(op) = provides.get(&self.operation) else {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!(
                    "The installed version of {} publishes no operation {}.",
                    self.app, self.operation
                ),
            ));
        };
        let major = op
            .get("version")
            .and_then(Value::as_str)
            .and_then(|v| v.split('.').next())
            .and_then(|m| m.parse::<u64>().ok())
            .unwrap_or(0);
        if major != self.major {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!(
                    "{name} is at major version {major}; this app was built for {}.",
                    self.major
                ),
            ));
        }
        if op.get("hash").and_then(Value::as_str) != Some(self.hash.as_str()) {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!("The contract of {name} changed since this app was built (SF2008)."),
            ));
        }
        op.get("action")
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or_else(|| internal("a provided operation without action"))
    }
}

/// One call of another app's operation, once the host passed its Trust checks.
#[derive(Debug, Clone)]
pub struct BridgeRequest<'a> {
    /// The calling app.
    pub from: &'a str,
    /// The name it consumes the operation under.
    pub name: &'a str,
    pub consumed: &'a Consumed,
    pub input: &'a Value,
    /// The person of the ticket: the provider runs with their access.
    pub person: &'a str,
    pub request_id: Option<&'a str>,
}

/// The server side of the bridges (Bridges v1): finds the provider in the Organization, checks
/// it with [`Consumed::resolve`], and runs the operation as the person.
pub trait Bridges: Send + Sync {
    /// The provider's answer: `{ "output": .. }`, or its own refusal `{ "error": { code, message } }`.
    ///
    /// # Errors
    /// When the provider cannot be reached as built (`unavailable`, `precondition_failed`).
    fn call(&self, request: &BridgeRequest<'_>) -> OpResult;
}

/// Where the app's realtime messages go (`realtime.publish`): the front's sockets.
pub trait Realtime: Send + Sync {
    /// Hands the message to whoever joined the channel (or its instance `key`): how many
    /// sockets it reached.
    fn publish(&self, channel: &str, key: Option<&str>, event: &str, data: &Value) -> usize;
}

/// A notification of the app for a person of the Organization (`notification.send`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Notification {
    pub person: String,
    pub title: String,
    pub body: Option<String>,
    /// A path of the app.
    pub link: Option<String>,
    /// Whose action it comes from, as the app says.
    pub by: Option<String>,
    pub tag: Option<String>,
    /// The message it tells (`msg_…`): its mail leaves only if this stays unread.
    pub message: Option<String>,
    /// What the devices of the person show, when the app asked for it.
    pub push: Option<Push>,
}

/// What the phones and computers a person added show of a notification.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Push {
    pub title: String,
    pub body: Option<String>,
    /// Takes the place of the one shown with the same tag.
    pub tag: Option<String>,
    /// Leaves at once, and may wake a sleeping phone.
    pub urgent: bool,
}

/// When the mail of a message leaves.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum MailChoice {
    /// Once its notification stayed unread for a while.
    #[default]
    Wait,
    Now,
    Never,
}

/// How long a person has to see a notification before its mail leaves, in seconds.
const MAIL_WAIT: i64 = 5 * 60;

/// Where the app's messages for its chat channels go (`chat.send`).
pub trait Chat: Send + Sync {
    /// Keeps a message until the chat tool takes it, once for each `id`.
    ///
    /// # Errors
    /// When it cannot be kept, or when too many already wait.
    fn queue(&self, id: &str, message: &Value) -> Result<(), HostError>;
}

/// How long before the text message of an urgent message leaves, in seconds.
const SMS_WAIT: i64 = 15 * 60;

/// A text message of the app, for a whole number.
#[derive(Clone, PartialEq, Eq)]
pub struct OutgoingSms<'a> {
    pub id: &'a str,
    pub to: &'a str,
    pub text: &'a str,
    pub tag: Option<&'a str>,
    /// How many messages the provider bills it as.
    pub parts: usize,
}

/// Where the app's text messages go (`sms.send`).
pub trait Sms: Send + Sync {
    /// The number a person gave and proved; `None` when they gave none.
    ///
    /// # Errors
    /// When the directory cannot be read.
    fn phone(&self, person: &str) -> Result<Option<String>, HostError>;

    /// Keeps a message until the provider takes it, once for each id.
    ///
    /// # Errors
    /// When it cannot be kept, or when too many already wait.
    fn queue(&self, message: &OutgoingSms<'_>) -> Result<(), HostError>;

    /// What became of a message, as `sms.get` answers it; `None` when none is known by this id.
    ///
    /// # Errors
    /// When the queue cannot be read.
    fn state(&self, id: &str) -> Result<Option<Value>, HostError>;
}

/// Where the app's notifications go: the inbox each person has in the Organization.
pub trait Inbox: Send + Sync {
    /// Leaves it in the inbox of its person, active in the directory; returns its id.
    ///
    /// # Errors
    /// When the inbox cannot be written.
    fn deliver(&self, notification: &Notification) -> Result<String, HostError>;

    /// What was chosen for the mail of the message `id` named `tag`, and whether the person saw
    /// its notification.
    ///
    /// # Errors
    /// When the inbox cannot be read.
    fn notice(
        &self,
        person: &str,
        id: &str,
        tag: Option<&str>,
    ) -> Result<(MailChoice, bool), HostError>;
}

/// Who knows where the app's connectors lead, and renews the accounts behind them.
pub trait Connections: Send + Sync {
    /// What a call through the connector `name` uses now; `None`: it is not connected.
    /// `person`: whose account, for a connector each person connects. `stale`: the token the
    /// service just refused.
    ///
    /// # Errors
    /// When the account cannot be renewed for now.
    fn connection(
        &self,
        name: &str,
        person: Option<&str>,
        stale: Option<&str>,
    ) -> Result<Option<Connection>, HostError>;
}

/// Where a person connects an account of theirs, on the app's own address, before its name.
pub const CONNECT_PATH: &str = "/_sf/connect/";

/// The server side of the Administration ops (`admin.*`, P2-14): the host has checked the
/// app's system permission, the integrity and the person of the ticket, and audited the call;
/// the server checks that person's own rights and acts.
pub trait Admin: Send + Sync {
    /// Answers `op` (already checked against its schema) as the person `by`.
    ///
    /// # Errors
    /// The refusal to send back to the app.
    fn call(&self, op: &str, args: &Value, by: &str) -> OpResult;
}

impl Host {
    /// Opens the host: creates its stores and applies the migrations not applied yet.
    ///
    /// # Errors
    /// When a store cannot be opened or a migration fails.
    pub fn open(
        setup: Setup,
        storage: &Storage,
        tickets: Arc<dyn Tickets>,
        jobs: Option<Arc<dyn OpHandler>>,
    ) -> Result<(Self, Vec<HostEvent>), OpenError> {
        let mut events = Vec::new();
        let mail_dir = match storage {
            Storage::Memory => None,
            Storage::Folder(dir) => Some(dir.join("mail")),
        };
        let version = setup.app_version.as_str();
        let telemetry = match storage {
            Storage::Memory => Telemetry::memory(setup.clock.clone(), version)?,
            Storage::Folder(dir) => {
                std::fs::create_dir_all(dir).map_err(|source| OpenError::Folder {
                    path: dir.clone(),
                    source,
                })?;
                Telemetry::file(&dir.join(TELEMETRY_FILE), setup.clock.clone(), version)?
            }
        };
        let (store, db_dir) = match storage {
            Storage::Memory => (store::Store::memory()?, None),
            Storage::Folder(dir) => {
                let db_dir = dir.join("db");
                std::fs::create_dir_all(&db_dir).map_err(|source| OpenError::Folder {
                    path: db_dir.clone(),
                    source,
                })?;
                (store::Store::file(&dir.join("host.sqlite"))?, Some(db_dir))
            }
        };
        let mut setup = setup;
        let chain = audit::verify_chain(&store.audit_events()?);
        let chain_broken = chain.is_err();
        if let Err(broken) = chain {
            events.push(HostEvent::AuditChainBroken { seq: broken.at });
            if matches!(setup.integrity, Integrity::Official | Integrity::Community) {
                setup.integrity = Integrity::Modified;
            }
        }
        let mut databases = BTreeMap::new();
        for resource in &setup.resources {
            if resource.kind != ResourceKind::Database {
                continue;
            }
            let path = db_dir
                .as_ref()
                .map(|dir| dir.join(format!("{}.sqlite", resource.name)));
            let (db, applied) = database::Database::open(
                path.as_deref(),
                &resource.name,
                &resource.migrations,
                &resource.history,
                &resource.retain,
                resource.read_only,
            )?;
            events.extend(applied.into_iter().map(|name| HostEvent::Migrated {
                database: resource.name.clone(),
                name,
            }));
            databases.insert(resource.name.clone(), Mutex::new(db));
        }
        let integrity = Mutex::new(setup.integrity);
        let host = Self {
            setup,
            tickets,
            jobs,
            databases,
            store: Mutex::new(store),
            minute: quotas::Minute::default(),
            telemetry: Arc::new(telemetry),
            mail_dir,
            mailer: None,
            webhooks: BTreeMap::new(),
            computes: BTreeMap::new(),
            computes_in: PathBuf::new(),
            open: Vec::new(),
            mail_triggers: BTreeMap::new(),
            mailboxes: None,
            listener: None,
            expires_at: None,
            file_urls: None,
            pictures: Mutex::new(()),
            documents: Mutex::new(()),
            integrity,
            chain_broken,
            admin: None,
            bridges: None,
            realtime: None,
            inbox: None,
            chat: None,
            sms: None,
            outside: None,
            connections: None,
            leaving: Vec::new(),
            webhooks_out: None,
            settings: None,
            enclave: enclave::Enclave::default(),
            ai: None,
            guests: None,
            faults: None,
        };
        Ok((host, events))
    }

    /// The runs of the app: the runtime opens and closes them, `stackforge logs` reads them.
    #[must_use]
    pub fn telemetry(&self) -> &Arc<Telemetry> {
        &self.telemetry
    }

    /// Limits the app (`None`: no longer), as `admin.quotas.set` does.
    ///
    /// # Errors
    /// When the store cannot be written.
    pub fn set_quota(&self, name: &str, limit: Option<i64>) -> Result<(), HostError> {
        lock(&self.store).set_quota(name, limit)
    }

    /// The limit of a quota of this app now; `None` without one.
    fn quota(&self, name: &str) -> Result<Option<i64>, HostError> {
        if is_unlimited(&self.setup.app_id) {
            return Ok(None);
        }
        lock(&self.store).quota(name)
    }

    /// Counts one request to the app (a page, an action, a bridge call), of `person` when someone
    /// is signed in.
    ///
    /// # Errors
    /// `rate_limited`, with the wait, when the person or the app is over what it may do in a
    /// minute.
    pub fn take_request(&self, person: Option<&str>) -> Result<(), HostError> {
        let per_person = person.map_or(Ok(None), |_| self.quota("requests_per_person"))?;
        let limits = quotas::Limits {
            per_person,
            all: self.quota("requests")?,
        };
        let now = self.telemetry.now() / 1000;
        for (name, used) in self.minute.take(person.unwrap_or_default(), now, limits)? {
            self.near(name, used);
        }
        Ok(())
    }

    /// Counts one request of a visitor nobody signed in, at the public address of the app.
    ///
    /// # Errors
    /// `rate_limited`, with the wait, when the visitor, all of them or the app is over what it
    /// may do in a minute.
    pub fn take_visit(&self, visitor: &str) -> Result<(), HostError> {
        let limits = quotas::Limits {
            per_person: self.quota("requests_per_person")?,
            all: self.quota("requests")?,
        };
        let now = self.telemetry.now() / 1000;
        // What one visitor used says nothing of the quota of a member.
        for (name, used) in self.minute.take_visit(visitor, now, limits)? {
            if name == "requests" {
                self.near(name, used);
            }
        }
        self.take("visits", 1)
    }

    /// Counts `n` more of a quota by day, or refuses them all with `rate_limited`.
    fn take(&self, name: &'static str, n: i64) -> Result<(), HostError> {
        let limit = self.quota(name)?;
        let now = self.setup.clock.now();
        let key = quotas::key(name);
        let Some(limit) = limit else {
            return lock(&self.store).rate_spend(&key, n, quotas::DAY, &now);
        };
        // Let go of the store before anyone hears of it.
        let taken = lock(&self.store).rate_take(&key, limit, n, quotas::DAY, &now)?;
        match taken {
            store::Rate::Taken { remaining } => {
                self.near(name, limit - remaining);
                Ok(())
            }
            store::Rate::Full { retry_after } => Err(quotas::limited(name, limit, retry_after)),
        }
    }

    /// How many jobs the app may be handed now, `most` at most. Past its quota they wait where
    /// they are.
    #[must_use]
    pub fn jobs_left(&self, most: usize) -> usize {
        let Ok(Some(limit)) = self.quota("jobs") else {
            return most;
        };
        let used = lock(&self.store).rate_used(&quotas::key("jobs"), &self.setup.clock.now());
        let left = limit - used.unwrap_or_default();
        most.min(usize::try_from(left).unwrap_or_default())
    }

    /// Counts jobs handed to the app: there was room for them.
    pub fn jobs_handed(&self, n: usize) {
        if let Ok(n) = i64::try_from(n) {
            self.spend_day("jobs", n);
        }
    }

    /// Counts `n` more of a quota of the day.
    pub(crate) fn spend_day(&self, quota: &'static str, n: i64) {
        if n == 0 {
            return;
        }
        let (key, now) = (quotas::key(quota), self.setup.clock.now());
        let used = {
            let store = lock(&self.store);
            store
                .rate_spend(&key, n, quotas::DAY, &now)
                .and_then(|()| store.rate_used(&key, &now))
        };
        if let Ok(used) = used {
            self.near(quota, used);
        }
    }

    /// Refuses `bytes` more of files when the app is full.
    pub(crate) fn room_for_files(&self, bytes: u64) -> Result<(), HostError> {
        let Some(limit) = self.quota("file_bytes")? else {
            return Ok(());
        };
        let used = lock(&self.store).blob_bytes()?;
        let after = used.saturating_add(i64::try_from(bytes).unwrap_or(i64::MAX));
        if after > limit {
            return Err(quotas::full("file_bytes", limit));
        }
        self.near("file_bytes", after);
        Ok(())
    }

    /// The bytes of every database but `except`.
    fn databases_size(&self, except: Option<&str>) -> Result<i64, HostError> {
        self.databases
            .iter()
            .filter(|(name, _)| Some(name.as_str()) != except)
            .map(|(_, db)| lock(db).size())
            .sum()
    }

    /// Tells the admins once a day that the app has used most of a quota, before anything is
    /// refused.
    fn near(&self, name: &'static str, used: i64) {
        let Ok(Some(limit)) = self.quota(name) else {
            return;
        };
        if limit == 0 || used.saturating_mul(10) < limit.saturating_mul(8) {
            return;
        }
        let first = lock(&self.store).rate_take(
            &format!("host:nearly:{name}"),
            1,
            1,
            quotas::DAY,
            &self.setup.clock.now(),
        );
        if !matches!(first, Ok(store::Rate::Taken { .. })) {
            return;
        }
        if let Some(inbox) = &self.inbox {
            for person in self.setup.people.in_team(sf_core::access::ADMIN_TEAM) {
                // One inbox that cannot be written does not keep the others from hearing.
                let _delivered = inbox.deliver(&Notification {
                    person,
                    title: format!("The app {} is close to its limit", self.setup.app_id),
                    body: Some(format!(
                        "{} so far, and it may use {}.",
                        quota_text(name, used),
                        quota_text(name, limit)
                    )),
                    link: None,
                    by: None,
                    tag: Some(format!("quota.{name}")),
                    message: None,
                    push: None,
                });
            }
        }
        if let Some(listener) = &self.listener {
            listener(HostEvent::NearQuota { name, used, limit });
        }
    }

    /// How sure the host is of itself now (the banner of `host.hello`).
    #[must_use]
    pub fn integrity(&self) -> Integrity {
        *lock(&self.integrity)
    }

    /// The runtime's self-check changed its verdict (Integrity v1): the banner and the pause of
    /// sensitive data follow at the next call. A broken audit chain keeps the host modified.
    pub fn set_integrity(&self, integrity: Integrity) {
        let mut current = lock(&self.integrity);
        if !(*current == Integrity::Modified && self.chain_broken) {
            *current = integrity;
        }
    }

    /// Makes this a development version that stops answering at `at` (RFC 3339): its calls are
    /// then refused and audited, its data kept for the next version (C9, SF6009).
    pub fn expire_at(&mut self, at: impl Into<String>) {
        self.expires_at = Some(at.into());
    }

    /// What other services may post to the app, by name (`webhooks` of the manifest).
    pub fn serve_webhooks(&mut self, webhooks: BTreeMap<String, Webhook>) {
        self.webhooks = webhooks;
    }

    /// What the app opens to anyone, as its manifest lists it (the targets of `public.expose`).
    pub fn expose(&mut self, open: Vec<String>) {
        self.open = open;
    }

    /// What the app opens to anyone; empty when nothing is, or when an admin closed its public
    /// address (`visits=0`).
    #[must_use]
    pub fn open_to_anyone(&self) -> Vec<String> {
        self.unless_closed(&self.open)
    }

    /// The same for its guests (the targets of `guests.sign-in`).
    #[must_use]
    pub fn open_to_guests(&self) -> Vec<String> {
        let entry = self.guests.as_ref();
        entry.map_or_else(Vec::new, |entry| self.unless_closed(&entry.targets))
    }

    /// The sites that may show its `embed` pages in a frame; empty when it has no such page.
    #[must_use]
    pub fn embeds(&self) -> Vec<String> {
        let guests = self.guests.iter().flat_map(|entry| &entry.targets);
        let mut open = self.open.iter().chain(guests);
        if !open.any(|target| target.starts_with("embed:/")) {
            return Vec::new();
        }
        // A list that cannot be read lets no site in.
        lock(&self.store).embeds().unwrap_or_default()
    }

    fn unless_closed(&self, targets: &[String]) -> Vec<String> {
        if targets.is_empty() || matches!(self.quota("visits"), Ok(Some(0))) {
            return Vec::new();
        }
        targets.to_vec()
    }

    /// What the app does of mails, by name (`mail` of the manifest).
    pub fn follow_mails(&mut self, triggers: BTreeMap<String, MailTrigger>) {
        self.mail_triggers = triggers;
    }

    /// Sends the app's mails through `mailer` instead of keeping them as files.
    pub fn serve_mail(&mut self, mailer: Arc<dyn Mailer>) {
        self.mailer = Some(mailer);
    }

    /// Lets this host answer the Administration ops through `admin`. Only an app granted the
    /// system permissions reaches it.
    pub fn serve_admin(&mut self, admin: Arc<dyn Admin>) {
        self.admin = Some(admin);
    }

    /// Lets this app call the operations it consumes (`bridges.consumes` of its manifest)
    /// through `bridges`.
    pub fn serve_bridges(
        &mut self,
        consumes: BTreeMap<String, Consumed>,
        bridges: Arc<dyn Bridges>,
    ) {
        self.bridges = Some((consumes, bridges));
    }

    /// Keeps the Enclave fields of the app (`data` of its manifest) with `key`,
    /// as far as `agreements` allow.
    pub fn serve_enclave(
        &mut self,
        uses: Vec<EnclaveUse>,
        key: &[u8; 32],
        agreements: Arc<dyn Agreements>,
    ) {
        self.enclave.uses = uses;
        self.enclave.agreements = Some(agreements);
        self.enclave.sealer = enclave::Sealer::new(key);
    }

    /// Hands the app's realtime messages to `realtime` (the front's sockets).
    pub fn serve_realtime(&mut self, realtime: Arc<dyn Realtime>) {
        self.realtime = Some(realtime);
    }

    /// Leaves the app's notifications in `inbox`.
    pub fn serve_inbox(&mut self, inbox: Arc<dyn Inbox>) {
        self.inbox = Some(inbox);
    }

    /// Posts the app's messages for its chat channels through `chat`.
    pub fn serve_chat(&mut self, chat: Arc<dyn Chat>) {
        self.chat = Some(chat);
    }

    /// Sends the app's text messages through `sms`.
    pub fn serve_sms(&mut self, sms: Arc<dyn Sms>) {
        self.sms = Some(sms);
    }

    /// Lets this app call the hosts its manifest names (`network.fetch`) through `outside`.
    pub fn serve_outside(&mut self, outside: Arc<dyn Outside>) {
        self.outside = Some(outside);
    }

    /// Lets this app call through its connectors, as `connections` knows them.
    pub fn serve_connections(&mut self, connections: Arc<dyn Connections>) {
        self.connections = Some(connections);
    }

    /// Lets the events `leaving` names go to the addresses `targets` knows; `None`: nowhere.
    pub fn serve_webhooks_out(
        &mut self,
        leaving: Vec<String>,
        targets: Option<Arc<dyn WebhookTargets>>,
    ) {
        self.leaving = leaving;
        self.webhooks_out = targets;
    }

    /// Lets this app read what was given to its settings and flags.
    pub fn serve_settings(&mut self, settings: Arc<dyn SettingSource>) {
        self.settings = Some(settings);
    }

    /// Lets this app ask the Organization's models (`ai.*`) through `ai`.
    pub fn serve_ai(&mut self, ai: Arc<dyn Ai>) {
        self.ai = Some(ai);
    }

    /// Lets the app take guests, who come in as `entry` says.
    pub fn serve_guests(&mut self, entry: GuestEntry) {
        self.guests = Some(entry);
    }

    /// Makes the app's calls fail as `faults` asks: for the runtime of `stackforge dev` only.
    pub fn serve_faults(&mut self, faults: Arc<Faults>) {
        self.faults = Some(faults);
    }

    /// The work of a call that passed every check, unless a developer asked it to fail.
    fn simulated(&self, call: &check::Call, work: impl FnOnce() -> OpResult) -> OpResult {
        match &self.faults {
            Some(faults) => faults.around(&call.op, call.resource.as_deref(), work),
            None => work(),
        }
    }

    /// Calls `listener` for each later event (audit entries).
    pub fn on_event(&mut self, listener: impl Fn(HostEvent) + Send + Sync + 'static) {
        self.listener = Some(Box::new(listener));
    }

    #[must_use]
    pub fn setup(&self) -> &Setup {
        &self.setup
    }

    /// Every audit event, oldest first.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn audit(&self) -> Result<Vec<AuditEvent>, rusqlite::Error> {
        lock(&self.store).audit_events()
    }

    /// Writes a decision the runtime took for this app outside its host calls (a tool called
    /// through the Organization's MCP address), in the same chain as the host's own.
    ///
    /// # Errors
    /// When the store cannot be written.
    pub fn note(&self, note: &Note<'_>) -> Result<AuditEvent, rusqlite::Error> {
        let entry = audit::Entry {
            at: self.setup.clock.now(),
            app_id: &self.setup.app_id,
            app_version: &self.setup.app_version,
            op: note.op,
            resource: note.resource,
            decision: note.decision,
            reason: note.reason,
            actor: note.actor,
            request_id: note.request_id,
            data_domain: None,
            permission: note.permission,
            details: None,
        };
        let event = lock(&self.store).append_audit(&entry)?;
        if let Some(listener) = &self.listener {
            listener(HostEvent::Audit(event.clone()));
        }
        Ok(event)
    }

    /// The audit log as an export: every event, oldest first, then the checkpoint that `key`
    /// signs for host `host` (`stackforge audit export`; [`verify_export`] reads it back).
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn export_audit(
        &self,
        host: &str,
        key: &InstanceKey,
    ) -> Result<Vec<Value>, rusqlite::Error> {
        let events = self.audit()?;
        let checkpoint = audit::checkpoint(
            &events,
            host,
            &self.setup.app_id,
            &self.setup.clock.now(),
            key,
        );
        Ok(events
            .into_iter()
            .map(|e| e.0)
            .chain([checkpoint])
            .collect())
    }

    /// Every mail the host kept, oldest first, as [`CapturedMail::to_json`] writes it.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn outbox(&self) -> Result<Vec<Value>, rusqlite::Error> {
        lock(&self.store).mails()
    }

    /// Learns what became of a mail of this app: `email.get` tells it and its triggers run. How
    /// many recipients it changed something for.
    ///
    /// The runs start before anything is noted: when that fails, the same news again start them
    /// once more, which their keys make the same ones.
    ///
    /// # Errors
    /// When the store or the database cannot be written: the news are to be told again.
    pub fn mail_news(&self, id: &str, news: &MailNews) -> Result<usize, HostError> {
        let changes = lock(&self.store).mail_changes(id, news, &self.setup.clock.now())?;
        for (name, trigger) in &self.mail_triggers {
            for change in changes.iter().filter(|c| trigger.wants(c)) {
                let run = json!({
                    "id": disk::random_name().map_err(|e| internal(&e.to_string()))?,
                    "kind": "mail",
                    "name": name,
                    "key": change.key(),
                    "input": change.input(),
                });
                self.work(|work, now| work.start(&run, now, None))?;
            }
        }
        lock(&self.store).note_mail(&changes)?;
        Ok(changes.len())
    }

    /// Answers one call, given as its JSON body (`{ op, resource, args, ctx }`). Never fails:
    /// every refusal is a reply. `authenticated` says whether the HTTP layer accepted the app's
    /// token; it is checked first, before the call is read, in the order of the contract.
    pub fn call(&self, raw: &Value, authenticated: bool) -> OpResult {
        self.call_with(raw, authenticated, false, None)
    }

    /// As [`Host::call`], for a call whose events are heard before its reply (`ai.generate`).
    pub fn call_heard(
        &self,
        raw: &Value,
        authenticated: bool,
        listener: AiListener<'_>,
    ) -> OpResult {
        self.call_with(raw, authenticated, false, Some(listener))
    }

    /// As [`Host::call`], for a blob that came through the streaming binding: it may hold up
    /// to `blob_bytes` instead of `blob_json_bytes`.
    pub fn call_streamed(&self, raw: &Value, authenticated: bool) -> OpResult {
        self.call_with(raw, authenticated, true, None)
    }

    fn call_with(
        &self,
        raw: &Value,
        authenticated: bool,
        streamed: bool,
        listener: Option<AiListener<'_>>,
    ) -> OpResult {
        if !authenticated {
            return Err(HostError::new(
                ErrorKind::Unauthenticated,
                "The app token is missing or invalid.",
            ));
        }
        let started = self.setup.clock.started();
        let op = raw.get("op").and_then(Value::as_str).unwrap_or_default();
        if host::op_kind(op).is_none() || !Telemetry::counts(op) {
            return self.answer(raw, started, streamed, listener);
        }
        let at = self.telemetry.now();
        let result = self.answer(raw, started, streamed, listener);
        let (target, detail) = seen_of(op, raw);
        self.telemetry.call(
            raw.pointer("/ctx/request_id").and_then(Value::as_str),
            HostCallSeen {
                op: op.to_owned(),
                target,
                at,
                ms: self
                    .setup
                    .clock
                    .elapsed_ms(started)
                    .as_f64()
                    .unwrap_or_default(),
                error: result.as_ref().err().map(|error| error.kind.as_str()),
                detail,
            },
        );
        result
    }

    fn answer(
        &self,
        raw: &Value,
        started: clock::Started,
        streamed: bool,
        listener: Option<AiListener<'_>>,
    ) -> OpResult {
        let call = check::parse(raw)?;
        // Sent when the run is over: its ticket may have ended with it, and nothing here needs one.
        if call.op == "telemetry.write" {
            let dropped = self.telemetry.write(call.request_id.as_deref(), &call.args);
            return Ok(json!({ "dropped": dropped }));
        }
        if let Some(at) = self
            .expires_at
            .as_ref()
            .filter(|at| expired(at, &self.setup.clock.now()))
        {
            let error = HostError::new(
                ErrorKind::PermissionDenied,
                format!("This development version expired on {at} (SF6009): deploy it again."),
            );
            return self.deny(&call, &Actor::None, None, error);
        }
        let mut actor = Actor::None;
        if let Some(ticket) = &call.ticket {
            match self.tickets.resolve(ticket) {
                Some(found) => actor = found,
                None => {
                    return self.deny(
                        &call,
                        &actor,
                        None,
                        HostError::new(
                            ErrorKind::TicketInvalid,
                            "The ticket is unknown or expired.",
                        ),
                    );
                }
            }
        }
        // What was opened stays here: a mail or a request would carry it out.
        if self.leaves_with_opened(&call) {
            let why = "This run opened Enclave fields: it sends nothing outside any more.";
            let error = HostError::new(ErrorKind::PermissionDenied, why);
            return self.deny(&call, &actor, None, error);
        }
        let Some(kind) = call.kind else {
            if call.op.starts_with("enclave.") {
                return self.enclave_op(&call, &actor);
            }
            if call.op == "audit.record" {
                return self.business_event(&call, &actor);
            }
            if call.op == "webhook.send" {
                return self.send_webhook(&call, &actor);
            }
            if call.op == "rate.take" {
                return self.simulated(&call, || {
                    lock(&self.store).take_rate(&call.args, &self.setup.clock.now())
                });
            }
            if call.op == "settings.read" {
                return self.simulated(&call, || {
                    let given = self.settings.as_ref();
                    let all = given.map_or(Ok(Vec::new()), |s| s.given())?;
                    settings::read(all, &actor, &self.setup.people)
                });
            }
            if host::is_person_op(&call.op) {
                return self.person_op(&call, &actor);
            }
            return match host::op_permission(&call.op) {
                Some(permission) => self.permission_op(&call, &actor, permission, listener),
                None => Ok(self.hello()),
            };
        };
        if kind == ResourceKind::Bridge {
            return self.bridge_op(&call, &actor);
        }
        let Some(resource) = self
            .setup
            .resources
            .iter()
            .find(|r| r.kind == kind && Some(r.name.as_str()) == call.resource.as_deref())
        else {
            let name = call.resource.clone().unwrap_or_default();
            let error = HostError::new(
                ErrorKind::ResourceNotDeclared,
                format!(
                    "The {} `{name}` is not declared in the manifest.",
                    kind.as_str()
                ),
            )
            .with_permission(format!("{}:{name}", kind.as_str()));
            return self.deny(&call, &actor, None, error);
        };
        if let Some(domain) = &resource.data_domain {
            if !self.setup.agreements.contains(domain) {
                let error = HostError::new(
                    ErrorKind::DataAgreementMissing,
                    format!("No signed agreement covers the data domain `{domain}`."),
                )
                .with_data_domain(domain.clone());
                return self.deny(&call, &actor, Some(resource), error);
            }
            if actor == Actor::None {
                let error = HostError::new(
                    ErrorKind::TicketInvalid,
                    format!("A call on the data domain `{domain}` needs a ticket."),
                );
                return self.deny(&call, &actor, Some(resource), error);
            }
        }
        if resource.read_only && host::writes_store(&call.op) {
            let domain = resource.data_domain.clone().unwrap_or_default();
            let error = HostError::new(
                ErrorKind::PermissionDenied,
                format!("The data domain `{domain}` is granted for reading only."),
            )
            .with_data_domain(domain);
            return self.deny(&call, &actor, Some(resource), error);
        }
        // What is a person's own is used with that person's ticket only.
        let person = if resource.per_person {
            match self.setup.people.person_of(&actor) {
                Ok(person) => Some(person),
                Err(_) => {
                    let error = HostError::new(
                        ErrorKind::PersonUnknown,
                        format!(
                            "The {} `{}` is each person's own: use it with the ticket of a person of the organization.",
                            resource.kind.as_str(),
                            resource.name
                        ),
                    );
                    return self.deny(&call, &actor, Some(resource), error);
                }
            }
        } else {
            None
        };
        if call.op == "approval.list" || call.op == "approval.answer" {
            return self.approval(&call, &actor, resource);
        }
        if resource.kind == ResourceKind::Connector {
            return self.connector(&call, &actor, resource, person.as_deref());
        }
        let sensitive = resource.data_domain.is_some() || call.op == "secret.get";
        if sensitive && self.integrity() == Integrity::Modified {
            let error = HostError::new(
                ErrorKind::IntegrityDegraded,
                "This installation was modified: sensitive data is paused.",
            );
            return self.deny(&call, &actor, Some(resource), error);
        }
        // A sensitive access is audited once it passes the Trust checks, whatever the op returns.
        if sensitive {
            self.record(&call, "allow", None, &actor, Some(resource), None);
        }
        let result = self.simulated(&call, || {
            if resource.kind == ResourceKind::Secret {
                self.secret(resource, person.as_deref())
            } else {
                self.execute(&call, &actor, resource, started, streamed)
            }
        });
        match result {
            Err(error) if error.kind == ErrorKind::PermissionDenied => {
                self.deny(&call, &actor, Some(resource), error)
            }
            other => other,
        }
    }

    /// Tells those an approval asks, in their inbox. The approval is kept: a failure here undoes
    /// nothing.
    fn tell_asked(&self, args: &Value) {
        let run = args.pointer("/work/run/id").and_then(Value::as_str);
        let waits = args.pointer("/work/waits").and_then(Value::as_array);
        let (Some(run), Some(inbox)) = (run, &self.inbox) else {
            return;
        };
        for wait in waits.into_iter().flatten() {
            let step = wait.get("step").and_then(Value::as_str);
            let title = wait.pointer("/approval/title").and_then(Value::as_str);
            let link = wait.pointer("/approval/link").and_then(Value::as_str);
            let (Some(step), Some(title)) = (step, title) else {
                continue;
            };
            let among = self.named(wait.pointer("/approval/to"));
            let asked = self.work(|work, _| work.asked(run, step, among));
            for person in asked.unwrap_or_default() {
                let _told = inbox.deliver(&Notification {
                    person,
                    title: title.to_owned(),
                    body: None,
                    link: link.map(str::to_owned),
                    by: None,
                    tag: Some("approval".to_owned()),
                    message: None,
                    push: None,
                });
            }
        }
    }

    /// The active people an approval names, by themselves or by a team.
    fn named(&self, to: Option<&Value>) -> Vec<approvals::Member> {
        let people = &self.setup.people;
        let mut ids = std::collections::BTreeSet::new();
        for one in to.and_then(Value::as_array).into_iter().flatten() {
            let text = |key: &str| one.get(key).and_then(Value::as_str);
            ids.extend(text("person").map(str::to_owned));
            ids.extend(
                text("team")
                    .into_iter()
                    .flat_map(|team| people.in_team(team)),
            );
        }
        ids.into_iter()
            .filter_map(|person| {
                let teams = people.person(&person)?.teams;
                Some(approvals::Member { person, teams })
            })
            .collect()
    }

    /// Who answers is who the ticket stands for, with the teams they have now: never what the app
    /// says.
    fn approval(&self, call: &check::Call, actor: &Actor, resource: &Resource) -> OpResult {
        let people = &self.setup.people;
        let by = people
            .person_of(actor)
            .ok()
            .map(|person| approvals::Member {
                teams: people.person(&person).map(|p| p.teams).unwrap_or_default(),
                person,
            });
        let Some(by) = by else {
            let error = HostError::new(
                ErrorKind::PersonUnknown,
                "An approval needs the ticket of a person of the organization.",
            );
            return self.deny(call, actor, Some(resource), error);
        };
        let db = self
            .databases
            .get(&resource.name)
            .ok_or_else(|| internal("database not opened"))?;
        let answers = call.op == "approval.answer";
        let result = self.simulated(call, || {
            lock(db).runs(&self.setup.clock, |work, now| {
                if answers {
                    work.answer_approval(&call.args, &by, now)
                } else {
                    work.approvals(&by)
                }
            })
        });
        match result {
            Err(error) if error.kind == ErrorKind::PermissionDenied => {
                self.deny(call, actor, Some(resource), error)
            }
            Ok(done) => {
                if answers {
                    self.record(call, "allow", None, actor, Some(resource), None);
                }
                Ok(done)
            }
            Err(error) => Err(error),
        }
    }

    /// The value of a secret: the app's, or `person`'s own for a person secret.
    fn secret(&self, resource: &Resource, person: Option<&str>) -> OpResult {
        let app = self.setup.app_id.as_str();
        let name = resource.name.as_str();
        let vault = self.setup.vault.as_ref().map(|v| &v.0);
        let value = match person {
            None => vault
                .and_then(|v| v.app_secret(app, name))
                .or_else(|| self.setup.secrets.get(name).cloned()),
            Some(person) => match vault {
                Some(v) => v.person_secret(app, person, name),
                None => self.setup.secrets.get(name).cloned(),
            },
        };
        match value {
            Some(value) => {
                self.telemetry.hide(&value);
                Ok(json!({ "value": value }))
            }
            None => Err(HostError::new(
                ErrorKind::Unavailable,
                match person {
                    None => format!("The secret `{name}` is declared but has no value yet."),
                    Some(_) => format!(
                        "The person has not given the secret `{name}` yet: they set it in their account."
                    ),
                },
            )),
        }
    }

    /// `audit.record`: a business event of the app, kept in the audit log with who did it.
    fn business_event(&self, call: &check::Call, actor: &Actor) -> OpResult {
        let entry = audit::Entry {
            at: self.setup.clock.now(),
            app_id: &self.setup.app_id,
            app_version: &self.setup.app_version,
            op: &call.op,
            resource: call.args.get("event").and_then(Value::as_str),
            decision: "allow",
            reason: None,
            actor,
            request_id: call.request_id.as_deref(),
            data_domain: None,
            permission: None,
            details: call.args.get("details").and_then(Value::as_str),
        };
        let event = lock(&self.store).append_audit(&entry).map_err(|_| {
            HostError::new(ErrorKind::Internal, "The audit log could not be written.")
        })?;
        if let Some(listener) = &self.listener {
            listener(HostEvent::Audit(event));
        }
        Ok(json!({}))
    }

    /// An op of the person of the ticket (`person.preferences.*`): no permission, not audited,
    /// but a person's ticket.
    fn person_op(&self, call: &check::Call, actor: &Actor) -> OpResult {
        let person = self.setup.people.person_of(actor)?;
        self.simulated(call, || {
            let store = lock(&self.store);
            if call.op == "person.preferences.put" {
                let value = people::preferences_value(&call.args)?;
                store.set_preferences(&person, value.as_deref())?;
                return Ok(json!({}));
            }
            people::preferences_reply(store.preferences(&person)?.as_deref())
        })
    }

    /// An op guarded by a Trust permission instead of a resource (`email.send`, the directory):
    /// granted, an unmodified host, then an audited sensitive access.
    fn permission_op(
        &self,
        call: &check::Call,
        actor: &Actor,
        permission: &str,
        listener: Option<AiListener<'_>>,
    ) -> OpResult {
        let pushes = call.op == "notification.send" && call.args.get("push").is_some();
        let missing = [permission]
            .into_iter()
            .chain(pushes.then_some("notifications.push"))
            .find(|needed| !self.setup.grants.iter().any(|g| g == needed));
        if let Some(missing) = missing {
            let error = HostError::new(
                ErrorKind::PermissionDenied,
                format!("The permission `{missing}` is not granted to this app."),
            )
            .with_permission(missing);
            return self.deny(call, actor, None, error);
        }
        if self.integrity() == Integrity::Modified {
            let message = match call.op.as_str() {
                "email.send" | "email.get" | "email.address" | "notification.send"
                | "chat.send" | "sms.send" | "sms.get" => {
                    "This installation was modified: sending is paused."
                }
                "http.fetch" => "This installation was modified: calling outside is paused.",
                "ai.generate" | "ai.models" => "This installation was modified: AI is paused.",
                _ => "This installation was modified: sensitive data is paused.",
            };
            let error = HostError::new(ErrorKind::IntegrityDegraded, message);
            return self.deny(call, actor, None, error);
        }
        if host::is_admin_op(&call.op) {
            return self.admin_op(call, actor, permission);
        }
        if call.op == "http.fetch" {
            return self.fetch(call, actor, permission);
        }
        if call.op == "ai.generate" {
            return self.generate(call, actor, permission, listener);
        }
        self.record(call, "allow", None, actor, None, Some(permission));
        let with_teams = self
            .setup
            .grants
            .iter()
            .any(|g| g == "directory.teams.read");
        self.simulated(call, || match call.op.as_str() {
            "people.get" => Ok(people::get(&self.setup.people, &call.args, with_teams)),
            "people.search" => Ok(people::search(&self.setup.people, &call.args, with_teams)),
            "ai.models" => match &self.ai {
                Some(ai) => ai.models(),
                None => Ok(json!({ "models": [] })),
            },
            "teams.list" => Ok(people::teams(&self.setup.people)),
            "guests.invite" | "guests.get" | "guests.list" | "guests.remove" | "guests.link"
            | "guests.unlink" => self.guests(call),
            "notification.send" => self.notify(&call.args),
            "chat.send" => self.post_chat(&call.args),
            "sms.send" => self.send_sms(&call.args),
            "sms.get" => {
                let id = store::text(&call.args, "id").unwrap_or_default();
                let found = self.sms.as_ref().map(|sms| sms.state(id)).transpose()?;
                Ok(json!({ "sms": found.flatten() }))
            }
            "email.get" => lock(&self.store).mail_state(
                call.args
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
            ),
            "email.address" => self.reply_address(&call.args),
            _ => self.send_mail(call, actor),
        })
    }

    /// The guests of the app, told by their id: no address goes to the audit.
    fn guests(&self, call: &check::Call) -> OpResult {
        let Some(entry) = &self.guests else {
            return Err(HostError::new(
                ErrorKind::Unavailable,
                "This app takes no guests.",
            ));
        };
        match call.op.as_str() {
            "guests.get" => lock(&self.store).guest(&call.args),
            "guests.list" => lock(&self.store).guest_list(&call.args),
            "guests.remove" => lock(&self.store).remove_guest(&call.args, &self.setup.clock.now()),
            "guests.unlink" => lock(&self.store).remove_link(&call.args),
            "guests.link" => {
                let origin = entry.mail.origin();
                lock(&self.store).make_link(&origin, &call.args, &self.setup.clock.now())
            }
            _ => {
                let email = store::text(&call.args, "email").unwrap_or_default();
                let invited = lock(&self.store).invite_guest(email, &self.setup.clock.now())?;
                entry.invite(invited, &call.args)
            }
        }
    }

    /// The name of the app as its guests read it; `None` when it takes none.
    #[must_use]
    pub fn guests_app(&self) -> Option<&str> {
        self.guests.as_ref().map(|entry| entry.app.as_str())
    }

    /// Mails a code to whoever asks to sign in as a guest, if they may; the caller answers the
    /// same either way.
    ///
    /// # Errors
    /// When the store fails.
    pub fn guest_code(&self, email: &str, visitor: &str) -> Result<(), HostError> {
        let Some(entry) = &self.guests else {
            return Ok(());
        };
        let now = self.setup.clock.now();
        let code = lock(&self.store).guest_code(email, entry.open, visitor, &now)?;
        if let Some((to, code)) = code {
            entry.send_code(&to, &code);
        }
        Ok(())
    }

    /// Opens a guest's session for the code they got by mail; `None` when it is not right.
    ///
    /// # Errors
    /// When the store fails.
    pub fn sign_in_guest(
        &self,
        email: &str,
        code: &str,
    ) -> Result<Option<GuestSession>, HostError> {
        let Some(entry) = &self.guests else {
            return Ok(None);
        };
        let now = self.setup.clock.now();
        lock(&self.store).sign_in_guest(email, code, entry.open, &now)
    }

    /// The id of the guest whose session `token` is, still open.
    ///
    /// # Errors
    /// When the store fails.
    pub fn known_guest(&self, token: &str) -> Result<Option<String>, HostError> {
        if self.guests.is_none() {
            return Ok(None);
        }
        lock(&self.store).known_guest(token, &self.setup.clock.now())
    }

    /// What the link whose secret is `token` opens, as an app reads it; `None`: nothing any more.
    ///
    /// # Errors
    /// When the store fails.
    pub fn opened_link(&self, token: &str) -> Result<Option<Value>, HostError> {
        if self.guests.is_none() {
            return Ok(None);
        }
        lock(&self.store).opened_link(token, &self.setup.clock.now())
    }

    /// Ends a guest's session.
    ///
    /// # Errors
    /// When the store fails.
    pub fn sign_out_guest(&self, token: &str) -> Result<(), HostError> {
        lock(&self.store).sign_out_guest(token)
    }

    /// A bridge call: a consumed operation, the permission `bridges.consume`, an unmodified
    /// host and a person's ticket; then the provider, audited either way with the name of the
    /// operation as the resource.
    fn bridge_op(&self, call: &check::Call, actor: &Actor) -> OpResult {
        const PERMISSION: &str = "bridges.consume";
        // The audit names the permission of every refusal; the reply, only when it is what lacks.
        let deny = |error: HostError| {
            self.record(
                call,
                "deny",
                Some(error.kind.as_str()),
                actor,
                None,
                Some(error.permission.as_deref().unwrap_or(PERMISSION)),
            );
            Err(error)
        };
        let name = call.resource.clone().unwrap_or_default();
        let found = self
            .bridges
            .as_ref()
            .and_then(|(consumes, bridges)| consumes.get(&name).map(|c| (c, bridges)));
        let Some((consumed, bridges)) = found else {
            return deny(
                HostError::new(
                    ErrorKind::ResourceNotDeclared,
                    format!("The bridge `{name}` is not consumed in the manifest."),
                )
                .with_permission(format!("bridge:{name}")),
            );
        };
        if !self.setup.grants.iter().any(|g| g == PERMISSION) {
            return deny(
                HostError::new(
                    ErrorKind::PermissionDenied,
                    format!("The permission `{PERMISSION}` is not granted to this app."),
                )
                .with_permission(PERMISSION),
            );
        }
        if self.integrity() == Integrity::Modified {
            return deny(HostError::new(
                ErrorKind::IntegrityDegraded,
                "This installation was modified: bridges are paused.",
            ));
        }
        let person = match self.setup.people.person_of(actor) {
            Ok(person) => person,
            Err(_) => {
                return deny(HostError::new(
                    ErrorKind::PersonUnknown,
                    "A bridge call needs the ticket of a person of the organization.",
                ));
            }
        };
        let input = call.args.get("input").cloned().unwrap_or(Value::Null);
        if input.to_string().len() > host::limits::STEP_VALUE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "A bridge input holds at most {} bytes of JSON.",
                    host::limits::STEP_VALUE_BYTES
                ),
            ));
        }
        let request = BridgeRequest {
            from: &self.setup.app_id,
            name: &name,
            consumed,
            input: &input,
            person: &person,
            request_id: call.request_id.as_deref(),
        };
        match self.simulated(call, || bridges.call(&request)) {
            Ok(answer) => {
                self.record(call, "allow", None, actor, None, Some(PERMISSION));
                Ok(answer)
            }
            Err(error) => deny(error),
        }
    }

    /// An Administration op: the ticket of a person, audited with what it acts on (an app, a
    /// team, a person; never an address), then the server's answer.
    fn admin_op(&self, call: &check::Call, actor: &Actor, permission: &str) -> OpResult {
        let person = match self.setup.people.person_of(actor) {
            Ok(person) => person,
            Err(error) => return self.deny(call, actor, None, error),
        };
        let target = ["app", "team", "person"]
            .iter()
            .find_map(|key| call.args.get(*key).and_then(Value::as_str))
            .map(str::to_owned);
        let audited = check::Call {
            resource: target,
            ..call.clone()
        };
        let Some(admin) = &self.admin else {
            let error = HostError::new(
                ErrorKind::Unavailable,
                "This server does not run an Organization: there is nothing to administer.",
            );
            return self.deny(&audited, actor, None, error);
        };
        match self.simulated(call, || admin.call(&call.op, &call.args, &person)) {
            Err(error) if error.kind == ErrorKind::PermissionDenied => {
                self.deny(&audited, actor, None, error)
            }
            other => {
                self.record(&audited, "allow", None, actor, None, Some(permission));
                other
            }
        }
    }

    fn notify(&self, args: &Value) -> OpResult {
        let text = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
        let notification = Notification {
            person: text("person").unwrap_or_default(),
            title: text("title").unwrap_or_default(),
            body: text("body"),
            link: text("link"),
            by: text("by"),
            tag: text("tag"),
            message: text("message"),
            push: args.get("push").map(|push| Push {
                title: store::text(push, "title").unwrap_or_default().to_owned(),
                body: store::text(push, "body").map(str::to_owned),
                tag: store::text(push, "tag").map(str::to_owned),
                urgent: push.get("urgent") == Some(&Value::Bool(true)),
            }),
        };
        if self.setup.people.person(&notification.person).is_none() {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!("No person `{}` in this organization.", notification.person),
            ));
        }
        let (id, status) = match &self.inbox {
            Some(inbox) => (inbox.deliver(&notification)?, "delivered"),
            None => (lock(&self.store).next_id("ntf"), "captured"),
        };
        if let Some(listener) = &self.listener {
            listener(HostEvent::Notification(Box::new(notification)));
        }
        Ok(json!({ "id": id, "status": status }))
    }

    fn post_chat(&self, args: &Value) -> OpResult {
        let id = args
            .get("id")
            .and_then(Value::as_str)
            .map_or_else(|| lock(&self.store).next_id("cht"), str::to_owned);
        let status = match &self.chat {
            Some(chat) => {
                chat.queue(&id, args)?;
                "queued"
            }
            None => "captured",
        };
        if let Some(listener) = &self.listener {
            listener(HostEvent::Chat(Box::new(args.clone())));
        }
        Ok(json!({ "id": id, "status": status }))
    }

    /// The text of an urgent message leaves only when its person did not see the notification.
    fn send_sms(&self, args: &Value) -> OpResult {
        let text = store::text(args, "text").unwrap_or_default();
        let tag = store::text(args, "tag");
        let parts = sms_parts(text).parts;
        let id =
            store::text(args, "id").map_or_else(|| lock(&self.store).next_id("sms"), str::to_owned);
        let answer = |status: &str| json!({ "id": id, "parts": parts, "status": status });
        // Sent before, and the answer was lost.
        if let Some(sms) = &self.sms
            && sms.state(&id)?.is_some()
        {
            return Ok(answer("queued"));
        }
        let to = match args.pointer("/to/person").and_then(Value::as_str) {
            None => store::text(args, "to").map(str::to_owned),
            Some(person) => {
                if self.setup.people.person(person).is_none() {
                    return Err(HostError::new(
                        ErrorKind::PreconditionFailed,
                        format!("No person `{person}` in this organization."),
                    ));
                }
                if let (Some(message), Some(inbox)) = (args.get("message"), &self.inbox) {
                    let seen = store::text(message, "id").unwrap_or_default();
                    if inbox.notice(person, seen, tag)?.1 {
                        return Ok(answer("skipped"));
                    }
                    let until = store::text(message, "at")
                        .and_then(|at| clock::add_seconds(at, SMS_WAIT))
                        .filter(|until| clock::is_before(&self.setup.clock.now(), until));
                    if let (Some(until), Some(true)) =
                        (until, message.get("wait").and_then(Value::as_bool))
                    {
                        let mut held = answer("held");
                        if let Some(fields) = held.as_object_mut() {
                            fields.insert("retry_at".to_owned(), json!(until));
                        }
                        return Ok(held);
                    }
                }
                match &self.sms {
                    Some(sms) => sms.phone(person)?,
                    None => Some(person.to_owned()),
                }
            }
        };
        let Some(to) = to else {
            return Ok(answer("skipped"));
        };
        let status = match &self.sms {
            Some(sms) => {
                sms.queue(&OutgoingSms {
                    id: &id,
                    to: &to,
                    text,
                    tag,
                    parts,
                })?;
                "queued"
            }
            None => "captured",
        };
        if let Some(listener) = &self.listener {
            listener(HostEvent::Sms(Box::new(args.clone())));
        }
        Ok(answer(status))
    }

    /// A call outside the Organization: an address among the declared hosts, then the call
    /// itself. Audited either way with the host name as the resource, never the path nor the
    /// query.
    fn fetch(&self, call: &check::Call, actor: &Actor, permission: &str) -> OpResult {
        let url = call
            .args
            .get("url")
            .and_then(Value::as_str)
            .and_then(http::call_address)
            .ok_or_else(|| internal("an address was not checked"))?;
        let audited = check::Call {
            resource: url.host_str().map(str::to_owned),
            ..call.clone()
        };
        let development = self.integrity() == Integrity::Development;
        if let Some(why) = http::refused_address(&url, &self.setup.network, development) {
            let error =
                HostError::new(ErrorKind::PermissionDenied, why).with_permission(permission);
            return self.deny(&audited, actor, None, error);
        }
        let request = http::request(url, &call.args)?;
        self.leave(&audited, actor, permission, &request)
    }

    /// The call itself, counted and audited, once its address passed the checks.
    fn leave(
        &self,
        audited: &check::Call,
        actor: &Actor,
        permission: &str,
        request: &OutsideRequest,
    ) -> OpResult {
        self.take("http_calls", 1)?;
        self.record(audited, "allow", None, actor, None, Some(permission));
        self.simulated(audited, || {
            let outside = self.outside.as_ref().ok_or_else(|| {
                HostError::new(
                    ErrorKind::Unavailable,
                    "This host does not call outside addresses.",
                )
            })?;
            outside.call(request).map(http::reply)
        })
    }

    /// An event that leaves the app: without `to`, the addresses that listen to it; with one, the
    /// call itself, signed. No permission: the manifest says what leaves, an admin says where to.
    fn send_webhook(&self, call: &check::Call, actor: &Actor) -> OpResult {
        let message: webhooks_out::WebhookMessage = serde_json::from_value(call.args.clone())
            .map_err(|_| internal("a webhook was not checked"))?;
        if !self.leaving.contains(&message.event) {
            let why = format!(
                "The event `{}` stays inside the app: mark it `webhook: true`.",
                message.event
            );
            let error = HostError::new(ErrorKind::PermissionDenied, why);
            return self.deny(call, actor, None, error);
        }
        let targets = self.webhooks_out.as_ref();
        let Some(to) = call.args.get("to").and_then(Value::as_str) else {
            return self.simulated(call, || {
                let ids = targets.map(|t| t.listening(&message.event)).transpose()?;
                Ok(json!({ "to": ids.unwrap_or_default() }))
            });
        };
        let integrity = self.integrity();
        if integrity == Integrity::Modified {
            let error = HostError::new(
                ErrorKind::IntegrityDegraded,
                "This installation was modified: sending is paused.",
            );
            return self.deny(call, actor, None, error);
        }
        let Some(targets) = targets else {
            return Ok(json!({ "to": [] }));
        };
        let Some(target) = targets.open(to, &message.event)? else {
            return Ok(json!({ "to": [] }));
        };
        let url = http::call_address(&target.url)
            .ok_or_else(|| internal("the address of a webhook was not checked"))?;
        // Checked when it was given too: what is refused may have changed since.
        let opens = |host: &str| self.outside.as_ref().is_some_and(|o| o.opens(host));
        if let Some(why) = connectors::refused(&url, integrity == Integrity::Development, opens) {
            return Err(HostError::new(ErrorKind::PermissionDenied, why));
        }
        let outside = self.outside.as_ref().ok_or_else(|| {
            HostError::new(
                ErrorKind::Unavailable,
                "This host does not call outside addresses.",
            )
        })?;
        self.take("http_calls", 1)?;
        let host = url.host_str().unwrap_or_default();
        let audited = check::Call {
            resource: Some(host.to_owned()),
            ..call.clone()
        };
        self.record(&audited, "allow", None, actor, None, None);
        let now = self.setup.clock.now();
        let sent_at = work::millis(&now).ok_or_else(|| internal("the clock is not readable"))?;
        let request = webhooks_out::request(&target, &message, sent_at)?;
        self.simulated(&audited, || {
            let reply = outside.call(&request);
            let status = reply.as_ref().ok().map(|r| r.status);
            targets.tried(to, &now, status)?;
            let status = reply?.status;
            if status == 410 || (200..300).contains(&status) {
                return Ok(json!({ "to": [to] }));
            }
            Err(HostError::new(
                ErrorKind::Unavailable,
                format!("`{host}` answered {status}."),
            ))
        })
    }

    /// A call through a connector: what the admin gave says where it goes and with what proof,
    /// and the app learns neither.
    fn connector(
        &self,
        call: &check::Call,
        actor: &Actor,
        resource: &Resource,
        person: Option<&str>,
    ) -> OpResult {
        let permission = "connectors.use";
        let refuse = |why: String| {
            HostError::new(ErrorKind::PermissionDenied, why).with_permission(permission)
        };
        if !self.setup.grants.iter().any(|g| g == permission) {
            let why = format!("The permission `{permission}` is not granted to this app.");
            return self.deny(call, actor, None, refuse(why));
        }
        let name = resource.name.as_str();
        let find = |stale: Option<&str>| match &self.connections {
            Some(known) => known.connection(name, person, stale),
            None => Ok(None),
        };
        let connection = find(None)?;
        if call.op == "connector.status" {
            let account = connection.as_ref().and_then(|c| c.account.as_ref());
            return Ok(json!({
                "connected": connection.is_some(),
                "account": account.and_then(|a| a.label.as_ref()),
                "connect": person.map(|_| format!("{CONNECT_PATH}{name}")),
            }));
        }
        let integrity = self.integrity();
        if integrity == Integrity::Modified {
            let error = HostError::new(
                ErrorKind::IntegrityDegraded,
                "This installation was modified: calling outside is paused.",
            );
            return self.deny(call, actor, None, error);
        }
        let reachable = |c: &Connection| {
            connectors::base(&c.url).is_some() || connectors::database(&c.url).is_some()
        };
        let Some(connection) = connection.filter(reachable) else {
            let why = match person {
                None => format!(
                    "The connector `{name}` is not connected yet: an admin does it in Administration."
                ),
                Some(_) => format!(
                    "This person has not connected `{name}` yet: they do it at {CONNECT_PATH}{name}."
                ),
            };
            return Err(HostError::new(ErrorKind::NotConnected, why));
        };
        let opens = |host: &str| self.outside.as_ref().is_some_and(|o| o.opens(host));
        let development = integrity == Integrity::Development;
        let base = match (connectors::base(&connection.url), call.op.as_str()) {
            (None, "connector.query") => {
                let address = connectors::database(&connection.url);
                let address = address.ok_or_else(|| internal("the address was read before"))?;
                if let Some(why) = connectors::refused_database(&address, development, opens) {
                    return self.deny(call, actor, None, refuse(why));
                }
                return self.statement(call, actor, permission, resource, &connection, &address);
            }
            (Some(base), op) if op != "connector.query" => base,
            (leads, _) => {
                let (what, how) = match leads {
                    Some(_) => ("an API", "fetch"),
                    None => ("a database", "query"),
                };
                return Err(HostError::new(
                    ErrorKind::MalformedCall,
                    format!("The connector `{name}` leads to {what}: call it with {how}."),
                ));
            }
        };
        let path = call.args.get("path").and_then(Value::as_str);
        let hosts = connection.account.as_ref().map(|a| a.hosts.as_slice());
        let Some(url) =
            connectors::address(&base, path.unwrap_or_default(), hosts.unwrap_or_default())
        else {
            let why = format!("This path leads outside the connector `{name}`.");
            return self.deny(call, actor, None, refuse(why));
        };
        if let Some(why) = connectors::refused(&url, development, opens) {
            return self.deny(call, actor, None, refuse(why));
        }
        let send = |auth: &ConnectionAuth| {
            for value in auth.hidden() {
                self.telemetry.hide(&value);
            }
            let mut request = http::request(url.clone(), &call.args)?;
            auth.prove(&mut request.headers);
            self.leave(call, actor, permission, &request)
        };
        let reply = send(&connection.auth)?;
        // The service took the access back early: it is renewed, and the call made once more. A
        // 401 did nothing there.
        let refused = reply.get("status").and_then(Value::as_u64) == Some(401);
        let (true, Some(_), ConnectionAuth::Bearer { token }) =
            (refused, &connection.account, &connection.auth)
        else {
            return Ok(reply);
        };
        match find(Some(token.as_str()))? {
            Some(Connection {
                auth: auth @ ConnectionAuth::Bearer { .. },
                ..
            }) if auth != connection.auth => send(&auth),
            _ => Ok(reply),
        }
    }

    /// One statement on a database, audited like any call outside.
    fn statement(
        &self,
        call: &check::Call,
        actor: &Actor,
        permission: &str,
        resource: &Resource,
        connection: &Connection,
        address: &DatabaseAddress,
    ) -> OpResult {
        for value in connection.auth.hidden() {
            self.telemetry.hide(&value);
        }
        let (user, password) = match &connection.auth {
            ConnectionAuth::Basic { username, password } => (username.as_str(), password.as_str()),
            _ => ("", ""),
        };
        let params = call.args.get("params").and_then(Value::as_array);
        let query = DatabaseQuery {
            address,
            user,
            password,
            write: resource.write,
            sql: call
                .args
                .get("sql")
                .and_then(Value::as_str)
                .unwrap_or_default(),
            params: params.map(Vec::as_slice).unwrap_or_default(),
        };
        self.take("http_calls", 1)?;
        self.record(call, "allow", None, actor, None, Some(permission));
        self.simulated(call, || match &self.outside {
            Some(outside) => outside.query(&query),
            None => Err(HostError::new(
                ErrorKind::Unavailable,
                "This host does not reach databases.",
            )),
        })
    }

    /// A call to a model. Audited once it is over, with the model, the tokens and the cost: a
    /// deny when the Organization refused it (budget, unknown model), an allow once it left.
    fn generate(
        &self,
        call: &check::Call,
        actor: &Actor,
        permission: &str,
        mut listener: Option<AiListener<'_>>,
    ) -> OpResult {
        let mut args = call.args.clone();
        let key = args.as_object_mut().and_then(|args| args.remove("key"));
        let key = key.as_ref().and_then(Value::as_str);
        let digest = hex(&Sha256::digest(args.to_string()));
        let kept = match key {
            Some(key) => lock(&self.store).ai_answer(key, &self.setup.clock.now())?,
            None => None,
        };
        if let Some((kept, mut result)) = kept {
            if kept != digest {
                return Err(HostError::new(
                    ErrorKind::PreconditionFailed,
                    "This key was used for another call to a model.",
                ));
            }
            let parts = result
                .pointer("/message/content")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for mut part in parts {
                if let Some(part) = part.as_object_mut() {
                    part.remove("opaque");
                }
                if part.get("text") != Some(&json!(""))
                    && let Some(listener) = listener.as_mut()
                {
                    listener(part);
                }
            }
            if let Some(result) = result.as_object_mut() {
                result.insert("repeated".into(), json!(true));
            }
            return Ok(result);
        }
        let audited = check::Call {
            resource: args.get("model").and_then(Value::as_str).map(str::to_owned),
            ..call.clone()
        };
        let person = match actor {
            Actor::User(id) => Some(id.as_str()),
            _ => None,
        };
        self.simulated(&audited, || {
            let asked = match &self.ai {
                Some(ai) => ai.generate(
                    AiCall {
                        app: &self.setup.app_id,
                        person,
                        args: &args,
                    },
                    listener,
                ),
                None => Err(HostError::new(
                    ErrorKind::AiNotConfigured,
                    "The Organization has not set up AI yet.",
                )),
            };
            let outcome = match asked {
                Ok(outcome) => outcome,
                Err(error) => return self.deny(&audited, actor, None, error),
            };
            let details = outcome.details.to_string();
            self.record_with(
                &audited,
                ("allow", None),
                actor,
                None,
                Some(permission),
                Some(&details),
            );
            let result = outcome.answer?;
            if let Some(key) = key {
                lock(&self.store).remember_ai_answer(
                    key,
                    &digest,
                    &result,
                    &self.setup.clock.now(),
                )?;
            }
            Ok(result)
        })
    }

    /// What to answer for the mail of a message that does not leave now: its person wants none,
    /// saw it elsewhere, or still has time to.
    fn message_mail(&self, args: &Value, now: &str) -> Result<Option<Value>, HostError> {
        let (Some(message), Some(inbox)) = (args.get("message"), &self.inbox) else {
            return Ok(None);
        };
        let text = |of: &Value, key: &str| of.get(key).and_then(Value::as_str).map(str::to_owned);
        let person = args
            .pointer("/to/0/person")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let id = text(message, "id").unwrap_or_default();
        let (choice, read) = inbox.notice(person, &id, text(args, "tag").as_deref())?;
        let name = text(args, "id").unwrap_or(id);
        let mut answer = json!({ "message_id": name, "deduplicated": false, "status": "skipped" });
        match choice {
            MailChoice::Now => return Ok(None),
            MailChoice::Never => return Ok(Some(answer)),
            MailChoice::Wait if read => return Ok(Some(answer)),
            MailChoice::Wait => {}
        }
        let until = text(message, "at").and_then(|at| clock::add_seconds(&at, MAIL_WAIT));
        let waits = message.get("wait") == Some(&Value::Bool(true));
        let Some(until) = until.filter(|until| waits && clock::is_before(now, until)) else {
            return Ok(None);
        };
        if let Some(fields) = answer.as_object_mut() {
            fields.insert("status".to_owned(), json!("held"));
            fields.insert("retry_at".to_owned(), json!(until));
        }
        Ok(Some(answer))
    }

    fn send_mail(&self, call: &check::Call, actor: &Actor) -> OpResult {
        let now = self.setup.clock.now();
        let draft = mail::draft(
            &call.args,
            &self.setup.people,
            &self.setup.app_id,
            now.clone(),
            call.request_id.clone(),
            actor.clone(),
        )?;
        let status = if self.mailer.is_some() {
            "queued"
        } else {
            "captured"
        };
        let known =
            |id: String| json!({ "message_id": id, "deduplicated": true, "status": status });
        if let Some(asked) = &draft.id
            && let Some(id) = lock(&self.store).mail_named(asked)?
        {
            return Ok(known(id));
        }
        if let Some(key) = &draft.idempotency_key {
            let since = clock::add_seconds(&now, -86_400).unwrap_or_default();
            let store = lock(&self.store);
            if let Some(id) = store.mail_with_key(key, &since)? {
                if let Some(asked) = &draft.id {
                    store.alias_mail(asked, &id)?;
                }
                return Ok(known(id));
            }
        }
        if let Some(answer) = self.message_mail(&call.args, &now)? {
            return Ok(answer);
        }
        let mut mail = draft.mail;
        let sent_from = self.sent_from(&call.args, draft.thread.as_deref())?;
        if mail.reply_to.is_none() {
            mail.reply_to = sent_from.reply_to;
        }
        if let Some(id) = store::text(&call.args, "in_reply_to") {
            mail.headers = self.answer_headers(id, actor)?;
        }
        let recipients = mail.to.len() + mail.cc.len() + mail.bcc.len();
        self.take(
            "mail_recipients",
            i64::try_from(recipients).unwrap_or(i64::MAX),
        )?;
        let store = lock(&self.store);
        mail.message_id = draft.id.unwrap_or_else(|| store.next_id("eml"));
        // Queued before it is written down as sent: a call tried again after a failure here
        // must not be told it already went.
        if let Some(mailer) = &self.mailer {
            mail.from.email = mailer.sender();
        }
        if let Some(address) = sent_from.address {
            mail.from.email = address;
        }
        if let Some(mailer) = &self.mailer {
            mailer.queue(&mail).map_err(|e| {
                HostError::new(
                    ErrorKind::Unavailable,
                    format!("The mail could not be queued ({e})."),
                )
            })?;
        }
        let mut kept = mail.to_json();
        // On a server the content is the queue's, which erases it once the mail left.
        if self.mailer.is_some()
            && let Some(fields) = kept.as_object_mut()
        {
            fields.insert("text".to_owned(), Value::Null);
            fields.insert("html".to_owned(), Value::Null);
        }
        store.save_mail(
            &mail.message_id,
            &now,
            draft.idempotency_key.as_deref(),
            &kept,
        )?;
        store.trace_mail(
            &mail,
            draft.thread.as_deref(),
            &draft.recipients,
            status,
            &now,
        )?;
        drop(store);
        if let Some(dir) = self.mail_dir.as_ref().filter(|_| self.mailer.is_none()) {
            let path = dir.join(format!("{}.eml", mail.message_id));
            // The mail is kept in the store whatever happens to the file: a full disk only
            // costs the developer the copy they open with a mail reader.
            if std::fs::create_dir_all(dir).is_ok() && std::fs::write(&path, mail.to_eml()).is_ok()
            {
                mail.path = Some(path);
            }
        }
        let id = mail.message_id.clone();
        if let Some(listener) = &self.listener {
            listener(HostEvent::Mail(Box::new(mail)));
        }
        Ok(json!({ "message_id": id, "deduplicated": false, "status": status }))
    }

    fn hello(&self) -> Value {
        let resources: Vec<Value> = self
            .setup
            .resources
            .iter()
            .map(|r| json!({ "kind": r.kind.as_str(), "name": r.name }))
            .collect();
        json!({
            "api": host::API,
            "host_version": self.setup.host_version,
            "app": { "id": self.setup.app_id, "version": self.setup.app_version },
            "resources": resources,
            "limits": host::limits::as_json(),
            "integrity": {
                "status": self.integrity().as_str(),
                "banner": self.integrity().banner(),
            },
        })
    }

    /// Work goes with the app's own database, and starts only what the manifest declares.
    fn check_work(&self, database: &str, args: &Value) -> Result<(), HostError> {
        let Some(work) = args.get("work") else {
            return Ok(());
        };
        if database != WORK_DATABASE {
            return Err(HostError::new(
                ErrorKind::MalformedCall,
                format!("Work goes with the database `{WORK_DATABASE}` only."),
            ));
        }
        // No person has a passkey on a server yet; in development, nobody signs.
        let mut waits = work
            .get("waits")
            .and_then(Value::as_array)
            .into_iter()
            .flatten();
        if self.integrity() != Integrity::Development && waits.any(approvals::signed) {
            return Err(HostError::new(
                ErrorKind::PermissionDenied,
                "A signed approval needs the passkeys of Forgeron Cloud: this server has none.",
            ));
        }
        let waits = work.get("waits").and_then(Value::as_array);
        for wait in waits.into_iter().flatten() {
            self.check_compute(wait)?;
        }
        let starts = work.get("start").and_then(Value::as_array);
        for run in starts.into_iter().flatten() {
            let text = |key: &str| run.get(key).and_then(Value::as_str).unwrap_or_default();
            if text("kind") == "event" && text("name") == SEND_RUN {
                continue;
            }
            // The events of an app wait in its queue, which is one for all its handlers.
            let (needs, called) = match text("kind") {
                "timer" => (ResourceKind::Schedule, text("name")),
                "workflow" => (ResourceKind::Job, text("name")),
                _ => (ResourceKind::Queue, WORK_DATABASE),
            };
            let resources = &self.setup.resources;
            if !resources
                .iter()
                .any(|r| r.kind == needs && r.name == called)
            {
                let needs = needs.as_str();
                return Err(HostError::new(
                    ErrorKind::ResourceNotDeclared,
                    format!("The {needs} `{called}` is not declared in the manifest."),
                )
                .with_permission(format!("{needs}:{called}")));
            }
        }
        Ok(())
    }

    fn work<T>(
        &self,
        act: impl FnOnce(&work::Work<'_>, i64) -> Result<T, HostError>,
    ) -> Result<T, HostError> {
        let db = self
            .databases
            .get(WORK_DATABASE)
            .ok_or_else(|| internal("the app has no database for its runs"))?;
        lock(db).runs(&self.setup.clock, act)
    }

    /// Takes the runs that are due, to hand them to the app: at most [`PARALLEL_RUNS`] at once,
    /// and none past its quota of jobs.
    ///
    /// # Errors
    /// When the database fails, as every op on the runs.
    pub fn lease_runs(&self) -> Result<Vec<LeasedRun>, HostError> {
        let left = self.jobs_left(PARALLEL_RUNS);
        if left == 0 {
            return Ok(Vec::new());
        }
        let leased = self.work(|work, now| work.lease(now, None, left))?;
        self.jobs_handed(leased.len());
        Ok(leased)
    }

    /// Keeps the firing of a cron as a run; one it already has is not started again.
    ///
    /// # Errors
    /// When the database fails.
    pub fn start_cron(&self, name: &str, scheduled_at: &str) -> Result<(), HostError> {
        self.work(|work, now| work.start(&cron_run(name, scheduled_at), now, None))
    }

    /// What another service posted at `/_sf/hooks/<name>`. It hears "received" once the delivery
    /// is kept; the app gets it right after, and again later when it fails.
    #[must_use]
    pub fn webhook(&self, name: &str, delivery: &Delivery) -> WebhookAnswer {
        let Some(webhook) = self.webhooks.get(name) else {
            return WebhookAnswer::new(404, "No webhook at this address.");
        };
        if self.integrity() == Integrity::Modified {
            return WebhookAnswer::new(503, "This installation was modified: webhooks are paused.");
        }
        let resource = Resource::new(ResourceKind::Secret, webhook.secret.clone());
        let secret = self.secret(&resource, None);
        let Some(secret) = secret.as_ref().ok().and_then(|v| v.get("value")?.as_str()) else {
            return WebhookAnswer::new(503, "The secret of this webhook is not set yet.");
        };
        let now = work::millis(&self.setup.clock.now()).unwrap_or_default();
        let mut answer = webhooks::receive(webhook, secret, delivery, now);
        if let Some(received) = answer.received.take()
            && let Err(error) = self.keep_delivery(name, received)
        {
            let status = match error.kind {
                ErrorKind::TooLarge => 413,
                _ => 503,
            };
            return WebhookAnswer::new(status, error.message);
        }
        answer
    }

    fn keep_delivery(
        &self,
        name: &str,
        Received { id, event, data }: Received,
    ) -> Result<(), HostError> {
        let run_id = disk::random_name().map_err(|_| {
            HostError::new(ErrorKind::Unavailable, "This delivery cannot be kept now.")
        })?;
        let run = json!({
            "id": run_id,
            "kind": "webhook",
            "name": name,
            "key": id,
            "input": { "id": id, "event": event, "data": data },
        });
        self.work(|work, now| work.start(&run, now, None))
    }

    /// The webhooks of the app, by name.
    #[must_use]
    pub fn webhooks(&self) -> &BTreeMap<String, Webhook> {
        &self.webhooks
    }

    /// Hands the app a delivery no service sent, for a developer who tries a webhook: nothing is
    /// signed. Without an event, it is the first one the webhook listens to. Gives the event.
    ///
    /// # Errors
    /// When the app has no such webhook, or does not listen to this event.
    pub fn simulate_webhook(
        &self,
        name: &str,
        mut received: Received,
    ) -> Result<Option<String>, String> {
        let Some(webhook) = self.webhooks.get(name) else {
            return Err(format!("the app declares no webhook named `{name}`"));
        };
        let events = webhook.events.as_deref();
        if received.event.is_none() {
            received.event = events.and_then(|e| e.first().cloned());
        }
        if !webhooks::is_wanted(events, received.event.as_deref()) {
            let events = events.unwrap_or_default().join(", ");
            return Err(format!("`{name}` listens to {events} only"));
        }
        let event = received.event.clone();
        self.keep_delivery(name, received).map_err(|e| e.message)?;
        Ok(event)
    }

    /// Starts a cron now and takes its run at once.
    ///
    /// # Errors
    /// When the database fails.
    pub fn lease_cron(&self, name: &str) -> Result<Option<LeasedRun>, HostError> {
        let run = cron_run(name, &self.setup.clock.now());
        let id = run.get("id").and_then(Value::as_str).unwrap_or_default();
        self.work(|work, now| {
            work.start(&run, now, None)?;
            Ok(work.lease(now, Some(id), 1)?.pop())
        })
    }

    /// What became of an attempt (`failure`: why it did not end well): in how many seconds the
    /// run is tried again, `None` when it is over.
    ///
    /// # Errors
    /// When the database fails.
    pub fn finish_run(
        &self,
        run: &Attempt,
        failure: Option<&str>,
    ) -> Result<Option<i64>, HostError> {
        self.work(|work, now| {
            let wake = work.finish(run, failure, now)?;
            Ok(wake.map(|at| (at - now) / 1000))
        })
    }

    /// The runs in hand when the host last stopped start again: called before any is handed over.
    ///
    /// # Errors
    /// When the database fails.
    pub fn reclaim_runs(&self) -> Result<(), HostError> {
        self.work(|work, now| work.reclaim(now))
    }

    /// Keeps which version of the app, by digest, has a run in hand.
    ///
    /// # Errors
    /// When the database fails.
    pub fn ran_by(&self, run: &Attempt, code: &str) -> Result<(), HostError> {
        self.work(|work, _| work.ran_by(run, code))
    }

    /// The versions of the app that runs not over yet may still need, by digest.
    ///
    /// # Errors
    /// When the database fails.
    pub fn versions_in_use(&self) -> Result<Vec<String>, HostError> {
        self.work(|work, _| work.codes())
    }

    /// Puts back runs the app could not be called for: they are due again in `seconds`.
    ///
    /// # Errors
    /// When the database fails.
    pub fn release_runs(&self, runs: &[LeasedRun], seconds: i64) -> Result<(), HostError> {
        self.work(|work, now| {
            runs.iter()
                .try_for_each(|run| work.release(&run.attempt(), now + seconds * 1000))
        })
    }

    /// The timers that wait, the next one first.
    ///
    /// # Errors
    /// When the database fails.
    pub fn waiting_timers(&self) -> Result<Vec<WaitingTimer>, HostError> {
        self.work(|work, _| work.waiting())
    }

    /// Makes the waiting timers of `schedule` due now: how many there were.
    ///
    /// # Errors
    /// When the database fails.
    pub fn hurry_timers(&self, schedule: &str) -> Result<usize, HostError> {
        self.work(|work, now| work.hurry(schedule, now))
    }

    fn execute(
        &self,
        call: &check::Call,
        actor: &Actor,
        resource: &Resource,
        started: clock::Started,
        streamed: bool,
    ) -> OpResult {
        let now = self.setup.clock.now();
        let args = &call.args;
        match resource.kind {
            ResourceKind::Database => {
                let db = self
                    .databases
                    .get(&resource.name)
                    .ok_or_else(|| internal("database not opened"))?;
                if call.op == "database.batch" {
                    self.check_work(&resource.name, args)?;
                }
                // The others first, and one at a time: two calls never wait for each other.
                let limit = self
                    .quota("database_bytes")?
                    .filter(|_| !resource.read_only);
                let others = match limit {
                    Some(_) => self.databases_size(Some(&resource.name))?,
                    None => 0,
                };
                let room = limit.map(|limit| database::Room {
                    max: limit - others,
                    limit,
                });
                let mut db = lock(db);
                let clock = &self.setup.clock;
                let result = match call.op.as_str() {
                    "database.batch" => {
                        let by = match actor {
                            Actor::User(person) => Some(person.as_str()),
                            _ => None,
                        };
                        db.batch(args, clock, started, room, by)
                    }
                    "database.run" => db.runs(clock, |work, _| work.find(args)),
                    "database.search" => db.search(args, clock, started, room),
                    _ => db.query(args, clock, started, room),
                };
                let size = room.map(|_| db.size()).transpose()?;
                drop(db);
                if let Some(size) = size {
                    self.near("database_bytes", others + size);
                }
                if call.op == "database.batch" && result.is_ok() {
                    self.tell_asked(args);
                }
                result
            }
            ResourceKind::Kv => lock(&self.store).kv(&call.op, &resource.name, args, &now),
            ResourceKind::Blob if call.op == "blob.resize" => self.blob_resize(resource, args),
            ResourceKind::Blob if call.op == "blob.pdf" => self.blob_pdf(resource, args),
            ResourceKind::Blob if call.op == "blob.url" => self.blob_url(resource, args),
            ResourceKind::Blob if call.op.starts_with("blob.upload") => {
                self.blob_upload(&call.op, resource, args)
            }
            ResourceKind::Blob => {
                if call.op == "blob.put" {
                    let size = args
                        .get("body")
                        .and_then(Value::as_str)
                        .map_or(0, files::decoded_len);
                    if let Some(limits) = &resource.files {
                        limits.check(size, args.get("content_type").and_then(Value::as_str))?;
                    }
                    self.room_for_files(size)?;
                }
                let max = if streamed {
                    host::limits::BLOB_BYTES
                } else if call.op == "blob.get" {
                    host::limits::BLOB_READ_BYTES
                } else {
                    host::limits::BLOB_JSON_BYTES
                };
                lock(&self.store).blob(&call.op, &resource.name, args, &now, max)
            }
            ResourceKind::Secret => self.secret(resource, None),
            ResourceKind::Connector => Err(internal("a connector call is not a resource op")),
            ResourceKind::Bridge => Err(internal("a bridge call is not a resource op")),
            ResourceKind::Realtime => {
                let data = args.get("data").cloned().unwrap_or(Value::Null);
                if data.to_string().len() > host::limits::REALTIME_MESSAGE_BYTES {
                    return Err(HostError::new(
                        ErrorKind::TooLarge,
                        format!(
                            "A realtime message holds at most {} bytes of JSON.",
                            host::limits::REALTIME_MESSAGE_BYTES
                        ),
                    ));
                }
                let key = args.get("key").and_then(Value::as_str);
                let event = args
                    .get("event")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let delivered = self
                    .realtime
                    .as_ref()
                    .map_or(0, |r| r.publish(&resource.name, key, event, &data));
                Ok(json!({ "delivered": delivered }))
            }
            ResourceKind::Queue | ResourceKind::Schedule | ResourceKind::Job => {
                let jobs = self.jobs.as_ref().ok_or_else(|| {
                    HostError::new(
                        ErrorKind::UnknownOp,
                        format!("The op {} is not served by this host.", call.op),
                    )
                })?;
                jobs.execute(&call.op, &resource.name, args, &now, self)
            }
        }
    }

    fn deny(
        &self,
        call: &check::Call,
        actor: &Actor,
        resource: Option<&Resource>,
        error: HostError,
    ) -> OpResult {
        self.record(
            call,
            "deny",
            Some(error.kind.as_str()),
            actor,
            resource,
            error.permission.as_deref(),
        );
        Err(error)
    }

    fn record(
        &self,
        call: &check::Call,
        decision: &str,
        reason: Option<&str>,
        actor: &Actor,
        resource: Option<&Resource>,
        permission: Option<&str>,
    ) {
        self.record_with(call, (decision, reason), actor, resource, permission, None);
    }

    fn record_with(
        &self,
        call: &check::Call,
        (decision, reason): (&str, Option<&str>),
        actor: &Actor,
        resource: Option<&Resource>,
        permission: Option<&str>,
        details: Option<&str>,
    ) {
        let entry = audit::Entry {
            at: self.setup.clock.now(),
            app_id: &self.setup.app_id,
            app_version: &self.setup.app_version,
            op: &call.op,
            resource: call.resource.as_deref(),
            decision,
            reason,
            actor,
            request_id: call.request_id.as_deref(),
            data_domain: resource.and_then(|r| r.data_domain.as_deref()),
            permission,
            details,
        };
        self.append(&entry);
    }

    fn append(&self, entry: &audit::Entry<'_>) {
        // An audit write that fails must not pass silently, but it cannot change the reply
        // either: the listener hears of it as an event with an empty hash.
        let event = lock(&self.store).append_audit(entry);
        if let (Some(listener), Ok(event)) = (&self.listener, event) {
            listener(HostEvent::Audit(event));
        }
    }
}

impl IdSource for Host {
    fn next_id(&self, prefix: &str) -> String {
        lock(&self.store).next_id(prefix)
    }
}

/// What a call acts on, and the start of its SQL, without the values.
fn seen_of(op: &str, raw: &Value) -> (Option<String>, Option<String>) {
    let args = raw.get("args");
    let text = |key: &str| args.and_then(|a| a.get(key)).and_then(Value::as_str);
    let target = if op == "http.fetch" {
        text("url")
            .and_then(|url| url::Url::parse(url).ok())
            .and_then(|url| url.host_str().map(str::to_owned))
    } else if op == "ai.generate" {
        text("model").map(|name| name.chars().take(128).collect())
    } else {
        let resource = raw.get("resource").and_then(Value::as_str);
        resource.map(|name| name.chars().take(128).collect())
    };
    let statements = args
        .and_then(|a| a.get("statements"))
        .and_then(Value::as_array);
    let detail = match statements.filter(|_| op == "database.batch") {
        Some(all) => all
            .first()
            .and_then(|first| first.get("sql"))
            .and_then(Value::as_str)
            .map(|sql| match all.len() {
                0 | 1 => sql.to_owned(),
                more => format!("({more} statements) {sql}"),
            }),
        // What was looked for is a value: a trace shows only where.
        None if op == "database.search" => text("table").map(|t| t.chars().take(128).collect()),
        None => text("sql").map(str::to_owned),
    };
    (target, detail)
}

/// Whether `now` is at or past `expires_at` (both RFC 3339). A time that cannot be read counts as
/// past: a development version never outlives a doubt.
fn expired(expires_at: &str, now: &str) -> bool {
    match (
        expires_at.parse::<jiff::Timestamp>(),
        now.parse::<jiff::Timestamp>(),
    ) {
        (Ok(end), Ok(now)) => now >= end,
        _ => true,
    }
}

fn internal(message: &str) -> HostError {
    HostError::new(ErrorKind::Internal, message)
}

/// A poisoned lock only means another call panicked; the data under it is still consistent,
/// since every write is one SQLite transaction.
/// A firing of a cron, as a run: its id says which, so that it is never started twice.
fn cron_run(name: &str, scheduled_at: &str) -> Value {
    json!({
        "id": format!("{name}@{scheduled_at}"),
        "kind": "cron",
        "name": name,
        "at": scheduled_at,
        "input": null,
    })
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// The audit log kept in a host folder (`Storage::Folder`) as an export, without opening the
/// host: every event, then the checkpoint `key` signs. The host may be running: the store is
/// SQLite in WAL mode.
///
/// # Errors
/// When the folder holds no host store, or it cannot be read.
pub fn export_audit_folder(
    dir: &Path,
    host: &str,
    app_id: &str,
    clock: &Clock,
    key: &InstanceKey,
) -> Result<Vec<Value>, rusqlite::Error> {
    let path = dir.join("host.sqlite");
    if !path.is_file() {
        return Err(rusqlite::Error::InvalidPath(path));
    }
    let events = store::Store::file(&path)?.audit_events()?;
    let checkpoint = audit::checkpoint(&events, host, app_id, &clock.now(), key);
    Ok(events
        .into_iter()
        .map(|e| e.0)
        .chain([checkpoint])
        .collect())
}

/// The audit log of the host whose state is in `dir`, oldest first; empty when it never ran.
/// The host may be running: the store is SQLite in WAL mode.
///
/// # Errors
/// When the store cannot be read.
pub fn read_audit_folder(dir: &Path) -> Result<Vec<AuditEvent>, rusqlite::Error> {
    let path = dir.join("host.sqlite");
    if !path.is_file() {
        return Ok(Vec::new());
    }
    store::Store::file(&path)?.audit_events()
}

/// Takes from the audit log of a data folder the events of more than `days` days, or only counts
/// them, while the app runs or not; how many.
///
/// # Errors
/// When the log cannot be read or written.
pub fn cut_audit_folder(dir: &Path, days: u32, count: bool) -> Result<i64, rusqlite::Error> {
    let path = dir.join("host.sqlite");
    if !path.is_file() {
        return Ok(0);
    }
    store::Store::file(&path)?.cut_audit(days, &Clock::System.now(), count)
}

/// Reads the `.sql` files of a bundle's `migrations/` folder, in name order.
///
/// # Errors
/// When the folder cannot be read.
pub fn read_migrations(dir: &Path) -> std::io::Result<Vec<Migration>> {
    let mut files: Vec<PathBuf> = match std::fs::read_dir(dir) {
        Ok(entries) => entries
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.extension().is_some_and(|x| x == "sql"))
            .collect(),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    files.sort();
    files
        .into_iter()
        .map(|path| {
            let sql = std::fs::read_to_string(&path)?;
            let name = path
                .file_stem()
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_default();
            Ok(Migration { name, sql })
        })
        .collect()
}

/// The bytes a lowercase hex text says; what is not hex is left out.
pub(crate) fn unhex(text: &str) -> Vec<u8> {
    text.as_bytes()
        .chunks(2)
        .filter_map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok())
        .collect()
}

/// Lowercase hex of a digest.
pub(crate) fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut out, b| {
            let _infallible = write!(out, "{b:02x}");
            out
        })
}
