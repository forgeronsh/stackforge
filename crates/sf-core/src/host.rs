//! The domain of host-api/1 (C4) that every host crate shares: the error table, the limits, the
//! resource kinds and the op table. No I/O: the hosts (sf-host, sf-jobs, sf-serve) do the rest.
//! The Zod source of `packages/contracts/src/host-api` is the reference; a test of sf-serve
//! replays the recordings of `fixtures/host-api` to keep both in step.

use serde_json::{Map, Value, json};

/// The version string of the API, as `host.hello` gives it.
pub const API: &str = "host-api/1";

/// Every refusal of the host, with its diagnostic code (family SF4, C6).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ErrorKind {
    MalformedCall,
    UnknownOp,
    Unauthenticated,
    ResourceNotDeclared,
    PermissionDenied,
    DataAgreementMissing,
    TicketInvalid,
    TooLarge,
    ForbiddenStatement,
    ConstraintFailed,
    SqlError,
    PreconditionFailed,
    RateLimited,
    Timeout,
    Unavailable,
    IntegrityDegraded,
    PersonUnknown,
    NotConnected,
    BudgetExhausted,
    ModelRefused,
    AiNotConfigured,
    Internal,
}

impl ErrorKind {
    /// Every kind, in the order of the contract.
    pub const ALL: &[Self] = &[
        Self::MalformedCall,
        Self::UnknownOp,
        Self::Unauthenticated,
        Self::ResourceNotDeclared,
        Self::PermissionDenied,
        Self::DataAgreementMissing,
        Self::TicketInvalid,
        Self::TooLarge,
        Self::ForbiddenStatement,
        Self::ConstraintFailed,
        Self::SqlError,
        Self::PreconditionFailed,
        Self::RateLimited,
        Self::Timeout,
        Self::Unavailable,
        Self::IntegrityDegraded,
        Self::PersonUnknown,
        Self::NotConnected,
        Self::Internal,
    ];

    /// The kind the contract gives that name.
    #[must_use]
    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.iter().copied().find(|kind| kind.as_str() == name)
    }

    /// The name the contract gives the kind.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::MalformedCall => "malformed_call",
            Self::UnknownOp => "unknown_op",
            Self::Unauthenticated => "unauthenticated",
            Self::ResourceNotDeclared => "resource_not_declared",
            Self::PermissionDenied => "permission_denied",
            Self::DataAgreementMissing => "data_agreement_missing",
            Self::TicketInvalid => "ticket_invalid",
            Self::TooLarge => "too_large",
            Self::ForbiddenStatement => "forbidden_statement",
            Self::ConstraintFailed => "constraint_failed",
            Self::SqlError => "sql_error",
            Self::PreconditionFailed => "precondition_failed",
            Self::RateLimited => "rate_limited",
            Self::Timeout => "timeout",
            Self::Unavailable => "unavailable",
            Self::IntegrityDegraded => "integrity_degraded",
            Self::PersonUnknown => "person_unknown",
            Self::NotConnected => "not_connected",
            Self::BudgetExhausted => "budget_exhausted",
            Self::ModelRefused => "model_refused",
            Self::AiNotConfigured => "ai_not_configured",
            Self::Internal => "internal",
        }
    }

    /// The diagnostic code (`SF4xxx`).
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::MalformedCall => "SF4001",
            Self::UnknownOp => "SF4002",
            Self::Unauthenticated => "SF4003",
            Self::ResourceNotDeclared => "SF4004",
            Self::PermissionDenied => "SF4005",
            Self::DataAgreementMissing => "SF4006",
            Self::TicketInvalid => "SF4007",
            Self::TooLarge => "SF4008",
            Self::ForbiddenStatement => "SF4009",
            Self::ConstraintFailed => "SF4010",
            Self::SqlError => "SF4011",
            Self::PreconditionFailed => "SF4012",
            Self::RateLimited => "SF4013",
            Self::Timeout => "SF4014",
            Self::Unavailable => "SF4015",
            Self::IntegrityDegraded => "SF4016",
            Self::PersonUnknown => "SF4018",
            Self::BudgetExhausted => "SF4019",
            Self::ModelRefused => "SF4020",
            Self::AiNotConfigured => "SF4021",
            Self::NotConnected => "SF4022",
            Self::Internal => "SF4099",
        }
    }

    /// The HTTP status of the binding; the body stays authoritative.
    #[must_use]
    pub const fn status(self) -> u16 {
        match self {
            Self::MalformedCall | Self::SqlError => 400,
            Self::Unauthenticated | Self::TicketInvalid => 401,
            Self::ResourceNotDeclared
            | Self::PermissionDenied
            | Self::DataAgreementMissing
            | Self::ForbiddenStatement
            | Self::ModelRefused => 403,
            Self::UnknownOp | Self::PersonUnknown => 404,
            Self::ConstraintFailed | Self::NotConnected => 409,
            Self::PreconditionFailed => 412,
            Self::TooLarge => 413,
            Self::RateLimited | Self::BudgetExhausted => 429,
            Self::Internal => 500,
            Self::Unavailable | Self::IntegrityDegraded | Self::AiNotConfigured => 503,
            Self::Timeout => 504,
        }
    }

    /// Whether the same call can succeed later without any change.
    #[must_use]
    pub const fn retryable(self) -> bool {
        matches!(
            self,
            Self::RateLimited | Self::Timeout | Self::Unavailable | Self::Internal
        )
    }

    /// Whether a refusal of this kind is a Trust decision, written to the audit log.
    #[must_use]
    pub const fn is_trust(self) -> bool {
        matches!(
            self,
            Self::ResourceNotDeclared
                | Self::PermissionDenied
                | Self::DataAgreementMissing
                | Self::TicketInvalid
                | Self::IntegrityDegraded
        )
    }
}

/// A refusal of the host, as the `error` of a reply.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostError {
    pub kind: ErrorKind,
    /// English, one sentence, never a value or a row.
    pub message: String,
    pub permission: Option<String>,
    pub data_domain: Option<String>,
    pub retry_after: Option<u64>,
}

impl std::fmt::Display for HostError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl HostError {
    #[must_use]
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            permission: None,
            data_domain: None,
            retry_after: None,
        }
    }

    #[must_use]
    pub fn with_permission(mut self, permission: impl Into<String>) -> Self {
        self.permission = Some(permission.into());
        self
    }

    #[must_use]
    pub fn with_data_domain(mut self, domain: impl Into<String>) -> Self {
        self.data_domain = Some(domain.into());
        self
    }

    /// The error as the contract writes it.
    #[must_use]
    pub fn to_json(&self) -> Value {
        let mut error = Map::new();
        error.insert("kind".into(), json!(self.kind.as_str()));
        error.insert("code".into(), json!(self.kind.code()));
        error.insert("message".into(), json!(self.message));
        error.insert("retryable".into(), json!(self.kind.retryable()));
        if let Some(permission) = &self.permission {
            error.insert("permission".into(), json!(permission));
        }
        if let Some(domain) = &self.data_domain {
            error.insert("data_domain".into(), json!(domain));
        }
        if let Some(after) = self.retry_after {
            error.insert("retry_after".into(), json!(after));
        }
        Value::Object(error)
    }
}

/// What a host answers: a result, or a refusal.
pub type OpResult = Result<Value, HostError>;

/// A reply as the contract writes it.
#[must_use]
pub fn reply_json(result: &OpResult) -> Value {
    match result {
        Ok(value) => json!({ "ok": true, "result": value }),
        Err(error) => json!({ "ok": false, "error": error.to_json() }),
    }
}

/// The limits of host-api/1: the smallest of the targets, so that an app moves between them.
pub mod limits {
    pub const SQL_PARAMS: usize = 100;
    pub const SQL_BYTES: usize = 100_000;
    pub const BATCH_STATEMENTS: usize = 1000;
    pub const BATCH_READS: usize = 1000;
    pub const SEARCH_TEXT: usize = 500;
    pub const SEARCH_FIELDS: usize = 16;
    pub const SEARCH_LIMIT: i64 = 100;
    pub const BATCH_RUNS: usize = 1000;
    pub const RUN_STEPS: usize = 1000;
    pub const RUN_TRIES: usize = 9;
    pub const KV_KEY_BYTES: usize = 512;
    pub const KV_VALUE_BYTES: usize = 1_048_576;
    pub const KV_LIST_LIMIT: u64 = 1000;
    pub const BLOB_JSON_BYTES: usize = 8_388_608;
    pub const BLOB_BYTES: usize = 104_857_600;
    pub const BLOB_KEY_BYTES: usize = 1024;
    pub const BLOB_URL_SECONDS: u64 = 3600;
    pub const BLOB_READ_BYTES: usize = 16_777_216;
    pub const BLOB_FILE_BYTES: u64 = 549_755_813_888;
    pub const BLOB_PART_BYTES: u64 = 8_388_608;
    pub const BLOB_PARTS: u64 = 10_000;
    pub const BLOB_UPLOAD_SECONDS: i64 = 604_800;
    pub const IMAGE_BYTES: u64 = 33_554_432;
    pub const IMAGE_SIDE: i64 = 4096;
    pub const DOCUMENT_HTML_BYTES: usize = 4_194_304;
    pub const DOCUMENT_BAND_BYTES: usize = 65_536;
    pub const DOCUMENT_FILES_BYTES: u64 = 16_777_216;
    pub const DOCUMENT_FILES: usize = 100;
    pub const DOCUMENT_ATTACHMENTS: usize = 10;
    pub const QUEUE_MESSAGE_BYTES: usize = 131_072;
    pub const QUEUE_BATCH: usize = 100;
    pub const QUEUE_DELAY_SECONDS: i64 = 43_200;
    pub const STEP_VALUE_BYTES: usize = 1_048_576;
    pub const EMAIL_RECIPIENTS: usize = 50;
    pub const EMAIL_BYTES: usize = 10_485_760;
    pub const EMAIL_ATTACHMENTS: usize = 10;
    pub const PEOPLE_IDS: usize = 100;
    pub const PEOPLE_SEARCH_LIMIT: u64 = 50;
    pub const PREFERENCES_BYTES: usize = 65_536;
    /// The longest window of a rate limit: a year.
    pub const RATE_WINDOW_SECONDS: i64 = 31_536_000;
    pub const SECRET_BYTES: usize = 16_384;
    pub const REALTIME_MESSAGE_BYTES: usize = 32_768;
    pub const HTTP_BODY_BYTES: usize = 8_388_608;
    pub const CONNECTOR_PARAMS: usize = 1000;
    pub const CONNECTOR_ROWS: usize = 10_000;
    pub const CONNECTOR_STATEMENT_MS: u64 = 25_000;
    pub const CALL_TIMEOUT_MS: u64 = 30_000;

    /// The limits as `host.hello` gives them, in the contract's names.
    #[must_use]
    pub fn as_json() -> serde_json::Value {
        serde_json::json!({
            "sql_params": SQL_PARAMS,
            "sql_bytes": SQL_BYTES,
            "batch_statements": BATCH_STATEMENTS,
            "batch_reads": BATCH_READS,
            "search_text": SEARCH_TEXT,
            "search_fields": SEARCH_FIELDS,
            "search_limit": SEARCH_LIMIT,
            "batch_runs": BATCH_RUNS,
            "run_steps": RUN_STEPS,
            "run_tries": RUN_TRIES,
            "kv_key_bytes": KV_KEY_BYTES,
            "kv_value_bytes": KV_VALUE_BYTES,
            "kv_list_limit": KV_LIST_LIMIT,
            "blob_json_bytes": BLOB_JSON_BYTES,
            "blob_bytes": BLOB_BYTES,
            "blob_key_bytes": BLOB_KEY_BYTES,
            "blob_url_seconds": BLOB_URL_SECONDS,
            "blob_read_bytes": BLOB_READ_BYTES,
            "blob_file_bytes": BLOB_FILE_BYTES,
            "blob_part_bytes": BLOB_PART_BYTES,
            "blob_parts": BLOB_PARTS,
            "blob_upload_seconds": BLOB_UPLOAD_SECONDS,
            "image_bytes": IMAGE_BYTES,
            "image_side": IMAGE_SIDE,
            "document_html_bytes": DOCUMENT_HTML_BYTES,
            "document_band_bytes": DOCUMENT_BAND_BYTES,
            "document_files_bytes": DOCUMENT_FILES_BYTES,
            "document_files": DOCUMENT_FILES,
            "document_attachments": DOCUMENT_ATTACHMENTS,
            "queue_message_bytes": QUEUE_MESSAGE_BYTES,
            "queue_batch": QUEUE_BATCH,
            "queue_delay_seconds": QUEUE_DELAY_SECONDS,
            "call_timeout_ms": CALL_TIMEOUT_MS,
            "step_value_bytes": STEP_VALUE_BYTES,
            "email_recipients": EMAIL_RECIPIENTS,
            "email_bytes": EMAIL_BYTES,
            "email_attachments": EMAIL_ATTACHMENTS,
            "people_ids": PEOPLE_IDS,
            "people_search_limit": PEOPLE_SEARCH_LIMIT,
            "preferences_bytes": PREFERENCES_BYTES,
            "rate_window_seconds": RATE_WINDOW_SECONDS,
            "secret_bytes": SECRET_BYTES,
            "realtime_message_bytes": REALTIME_MESSAGE_BYTES,
            "http_body_bytes": HTTP_BODY_BYTES,
            "connector_params": CONNECTOR_PARAMS,
            "connector_rows": CONNECTOR_ROWS,
            "connector_statement_ms": CONNECTOR_STATEMENT_MS,
        })
    }
}

/// The kind of resource an op acts on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ResourceKind {
    Database,
    Kv,
    Blob,
    Queue,
    Schedule,
    Secret,
    /// A run of a cron, a timer or a queue consumer: what durable steps belong to.
    Job,
    /// An operation of another app the manifest consumes (`bridges.consumes`, Bridges v1).
    Bridge,
    /// A realtime channel the pages of the app join (M03).
    Realtime,
    /// An API reached with an account the app never sees (`connectors`).
    Connector,
}

impl ResourceKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Database => "database",
            Self::Kv => "kv",
            Self::Blob => "blob",
            Self::Queue => "queue",
            Self::Schedule => "schedule",
            Self::Secret => "secret",
            Self::Job => "job",
            Self::Bridge => "bridge",
            Self::Realtime => "realtime",
            Self::Connector => "connector",
        }
    }

    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        Some(match text {
            "database" => Self::Database,
            "kv" => Self::Kv,
            "blob" => Self::Blob,
            "queue" => Self::Queue,
            "schedule" => Self::Schedule,
            "secret" => Self::Secret,
            "job" => Self::Job,
            "bridge" => Self::Bridge,
            "realtime" => Self::Realtime,
            "connector" => Self::Connector,
            _ => return None,
        })
    }
}

/// Every op of host-api/1, with the kind of resource it acts on (`None` for `host.hello` and the
/// ops guarded by a permission, whose resource is `null`).
pub const OPS: &[(&str, Option<ResourceKind>)] = &[
    ("host.hello", None),
    ("database.query", Some(ResourceKind::Database)),
    ("database.batch", Some(ResourceKind::Database)),
    ("database.search", Some(ResourceKind::Database)),
    ("database.run", Some(ResourceKind::Database)),
    ("approval.list", Some(ResourceKind::Database)),
    ("approval.answer", Some(ResourceKind::Database)),
    ("kv.get", Some(ResourceKind::Kv)),
    ("kv.put", Some(ResourceKind::Kv)),
    ("kv.delete", Some(ResourceKind::Kv)),
    ("kv.list", Some(ResourceKind::Kv)),
    ("blob.head", Some(ResourceKind::Blob)),
    ("blob.get", Some(ResourceKind::Blob)),
    ("blob.put", Some(ResourceKind::Blob)),
    ("blob.resize", Some(ResourceKind::Blob)),
    ("blob.pdf", Some(ResourceKind::Blob)),
    ("blob.url", Some(ResourceKind::Blob)),
    ("blob.upload", Some(ResourceKind::Blob)),
    ("blob.upload_status", Some(ResourceKind::Blob)),
    ("blob.upload_part", Some(ResourceKind::Blob)),
    ("blob.upload_complete", Some(ResourceKind::Blob)),
    ("blob.upload_abort", Some(ResourceKind::Blob)),
    ("blob.delete", Some(ResourceKind::Blob)),
    ("blob.list", Some(ResourceKind::Blob)),
    ("queue.send", Some(ResourceKind::Queue)),
    ("queue.send_batch", Some(ResourceKind::Queue)),
    ("schedule.at", Some(ResourceKind::Schedule)),
    ("schedule.cancel", Some(ResourceKind::Schedule)),
    ("secret.get", Some(ResourceKind::Secret)),
    ("connector.fetch", Some(ResourceKind::Connector)),
    ("connector.query", Some(ResourceKind::Connector)),
    ("connector.status", Some(ResourceKind::Connector)),
    ("step.get", Some(ResourceKind::Job)),
    ("step.put", Some(ResourceKind::Job)),
    ("realtime.publish", Some(ResourceKind::Realtime)),
    ("email.send", None),
    ("email.get", None),
    ("email.address", None),
    ("notification.send", None),
    ("chat.send", None),
    ("sms.send", None),
    ("sms.get", None),
    ("http.fetch", None),
    ("webhook.send", None),
    ("bridge.call", Some(ResourceKind::Bridge)),
    ("bridge.publish", Some(ResourceKind::Bridge)),
    ("people.get", None),
    ("people.search", None),
    ("teams.list", None),
    ("guests.invite", None),
    ("guests.get", None),
    ("guests.list", None),
    ("guests.remove", None),
    ("guests.link", None),
    ("guests.unlink", None),
    ("person.preferences.get", None),
    ("person.preferences.put", None),
    ("audit.record", None),
    ("enclave.seal", None),
    ("enclave.open", None),
    ("rate.take", None),
    ("settings.read", None),
    ("ai.generate", None),
    ("ai.models", None),
    ("admin.members.list", None),
    ("admin.members.invite", None),
    ("admin.members.set_disabled", None),
    ("admin.members.cancel_invitation", None),
    ("admin.members.renew_invitation", None),
    ("admin.members.sign_out", None),
    ("admin.sign_in.get", None),
    ("admin.sign_in.set", None),
    ("admin.assistants.list", None),
    ("admin.assistants.disconnect", None),
    ("admin.teams.delete", None),
    ("admin.teams.list", None),
    ("admin.teams.put", None),
    ("admin.teams.set_member", None),
    ("admin.apps.list", None),
    ("admin.apps.set_access", None),
    ("admin.apps.versions", None),
    ("admin.trust.get", None),
    ("admin.trust.set", None),
    ("admin.trust.check", None),
    ("admin.apps.approve", None),
    ("admin.apps.decline", None),
    ("admin.apps.rollback", None),
    ("admin.marketplace.list", None),
    ("admin.marketplace.install", None),
    ("admin.marketplace.request", None),
    ("admin.marketplace.dismiss", None),
    ("admin.secrets.list", None),
    ("admin.secrets.set", None),
    ("admin.secrets.delete", None),
    ("admin.settings.list", None),
    ("admin.settings.set", None),
    ("admin.settings.delete", None),
    ("admin.settings.order", None),
    ("admin.connectors.list", None),
    ("admin.connectors.set", None),
    ("admin.connectors.connect", None),
    ("admin.connectors.delete", None),
    ("admin.oauth.list", None),
    ("admin.oauth.set", None),
    ("admin.oauth.delete", None),
    ("admin.agents.list", None),
    ("admin.agents.create", None),
    ("admin.agents.delete", None),
    ("admin.audit.search", None),
    ("admin.logs.search", None),
    ("admin.logs.run", None),
    ("admin.metrics.get", None),
    ("admin.errors.list", None),
    ("admin.ai.get", None),
    ("admin.ai.set", None),
    ("admin.ai.usage", None),
    ("admin.quotas.get", None),
    ("admin.quotas.set", None),
    ("admin.embeds.get", None),
    ("admin.embeds.set", None),
    ("admin.mail.blocked", None),
    ("admin.mail.unblock", None),
    ("telemetry.write", None),
];

/// The ops guarded by a Trust permission instead of a declared resource, with that permission.
pub const PERMISSION_OPS: &[(&str, &str)] = &[
    ("email.send", "email.send"),
    ("email.get", "email.send"),
    ("email.address", "email.receive"),
    ("notification.send", "notifications.in-app"),
    ("chat.send", "chat.send"),
    ("sms.send", "sms.send"),
    ("sms.get", "sms.send"),
    ("http.fetch", "network.fetch"),
    ("people.get", "directory.members.read"),
    ("people.search", "directory.members.read"),
    ("teams.list", "directory.teams.read"),
    ("guests.invite", "guests.sign-in"),
    ("guests.get", "guests.sign-in"),
    ("guests.list", "guests.sign-in"),
    ("guests.remove", "guests.sign-in"),
    ("guests.link", "guests.sign-in"),
    ("guests.unlink", "guests.sign-in"),
    ("ai.generate", "ai.tokens"),
    ("ai.models", "ai.tokens"),
    ("admin.members.list", "system.members.manage"),
    ("admin.members.invite", "system.members.manage"),
    ("admin.members.set_disabled", "system.members.manage"),
    ("admin.members.cancel_invitation", "system.members.manage"),
    ("admin.members.renew_invitation", "system.members.manage"),
    ("admin.members.sign_out", "system.members.manage"),
    ("admin.sign_in.get", "system.members.manage"),
    ("admin.sign_in.set", "system.members.manage"),
    ("admin.assistants.list", "system.members.manage"),
    ("admin.assistants.disconnect", "system.members.manage"),
    ("admin.teams.delete", "system.members.manage"),
    ("admin.teams.list", "system.members.manage"),
    ("admin.teams.put", "system.members.manage"),
    ("admin.teams.set_member", "system.members.manage"),
    ("admin.apps.list", "system.roles.manage"),
    ("admin.apps.set_access", "system.roles.manage"),
    ("admin.apps.versions", "system.apps.manage"),
    ("admin.trust.get", "system.apps.manage"),
    ("admin.trust.set", "system.apps.manage"),
    ("admin.trust.check", "system.apps.manage"),
    ("admin.apps.approve", "system.apps.manage"),
    ("admin.apps.decline", "system.apps.manage"),
    ("admin.apps.rollback", "system.apps.manage"),
    ("admin.marketplace.list", "system.apps.manage"),
    ("admin.marketplace.install", "system.apps.manage"),
    ("admin.marketplace.request", "system.apps.manage"),
    ("admin.marketplace.dismiss", "system.apps.manage"),
    ("admin.secrets.list", "system.apps.manage"),
    ("admin.secrets.set", "system.apps.manage"),
    ("admin.secrets.delete", "system.apps.manage"),
    ("admin.settings.list", "system.apps.manage"),
    ("admin.settings.set", "system.apps.manage"),
    ("admin.settings.delete", "system.apps.manage"),
    ("admin.settings.order", "system.apps.manage"),
    ("admin.connectors.list", "system.apps.manage"),
    ("admin.connectors.set", "system.apps.manage"),
    ("admin.connectors.connect", "system.apps.manage"),
    ("admin.connectors.delete", "system.apps.manage"),
    ("admin.oauth.list", "system.apps.manage"),
    ("admin.oauth.set", "system.apps.manage"),
    ("admin.oauth.delete", "system.apps.manage"),
    ("admin.agents.list", "system.apps.manage"),
    ("admin.agents.create", "system.apps.manage"),
    ("admin.agents.delete", "system.apps.manage"),
    ("admin.audit.search", "system.audit.read"),
    ("admin.logs.search", "system.logs.read"),
    ("admin.logs.run", "system.logs.read"),
    ("admin.metrics.get", "system.logs.read"),
    ("admin.errors.list", "system.logs.read"),
    ("admin.ai.get", "system.usage.manage"),
    ("admin.ai.set", "system.usage.manage"),
    ("admin.ai.usage", "system.usage.manage"),
    ("admin.quotas.get", "system.logs.read"),
    ("admin.quotas.set", "system.apps.manage"),
    ("admin.embeds.get", "system.logs.read"),
    ("admin.embeds.set", "system.apps.manage"),
    ("admin.mail.blocked", "system.logs.read"),
    ("admin.mail.unblock", "system.apps.manage"),
];

/// Whether an op belongs to the Administration (P2-14): the server answers it, as the admin of
/// the ticket.
#[must_use]
pub fn is_admin_op(op: &str) -> bool {
    op.starts_with("admin.")
}

/// The ops of the person of the ticket (C10): no resource, no permission, a person's ticket.
pub const PERSON_OPS: &[&str] = &["person.preferences.get", "person.preferences.put"];

/// Whether an op belongs to the person of the ticket.
#[must_use]
pub fn is_person_op(op: &str) -> bool {
    PERSON_OPS.contains(&op)
}

/// The Trust permission that guards an op without resource, if any.
#[must_use]
pub fn op_permission(op: &str) -> Option<&'static str> {
    PERMISSION_OPS
        .iter()
        .find(|(name, _)| *name == op)
        .map(|(_, permission)| *permission)
}

/// The resource kind of an op, or `None` when the op is not part of host-api/1.
#[must_use]
pub fn op_kind(op: &str) -> Option<Option<ResourceKind>> {
    OPS.iter()
        .find(|(name, _)| *name == op)
        .map(|(_, kind)| *kind)
}

/// The ops that write to a kv or a blob store, refused on a domain granted for reading.
#[must_use]
pub fn writes_store(op: &str) -> bool {
    matches!(
        op,
        "kv.put"
            | "kv.delete"
            | "blob.put"
            | "blob.resize"
            | "blob.pdf"
            | "blob.delete"
            | "blob.upload"
            | "blob.upload_part"
            | "blob.upload_complete"
            | "blob.upload_abort"
    )
}

/// A resource name as the manifest declares it: `^[a-z][a-z0-9_-]{0,62}$`.
#[must_use]
pub fn is_resource_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some('a'..='z'))
        && name.len() <= 63
        && chars.all(|c| matches!(c, 'a'..='z' | '0'..='9' | '_' | '-'))
}

/// A secret name: `^[A-Z][A-Z0-9_]{0,127}$`.
#[must_use]
pub fn is_secret_name(name: &str) -> bool {
    let mut chars = name.chars();
    matches!(chars.next(), Some('A'..='Z'))
        && name.len() <= 128
        && chars.all(|c| matches!(c, 'A'..='Z' | '0'..='9' | '_'))
}

/// Who a call acts for, read from its ticket; never a name the app gives.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Actor {
    User(String),
    Job(String),
    /// Another app that calls by itself through a bridge, by its app id.
    App(String),
    /// Whoever asks at the public address of an app, by the name the door made for the day.
    Anyone(String),
    /// A guest of the app, who is no member (`gst_<ULID>`).
    Guest(String),
    /// A program with an account of its own, and the key it came with.
    Machine {
        id: String,
        key: String,
    },
    None,
}

impl Actor {
    #[must_use]
    pub fn to_json(&self) -> Value {
        match self {
            Self::User(id) => json!({ "kind": "user", "id": id }),
            Self::Job(id) => json!({ "kind": "job", "id": id }),
            Self::App(id) => json!({ "kind": "app", "id": id }),
            Self::Anyone(id) => json!({ "kind": "anyone", "id": id }),
            Self::Guest(id) => json!({ "kind": "guest", "id": id }),
            Self::Machine { id, .. } => json!({ "kind": "machine", "id": id }),
            Self::None => json!({ "kind": "none", "id": null }),
        }
    }

    #[must_use]
    pub fn id(&self) -> Option<&str> {
        match self {
            Self::User(id)
            | Self::Job(id)
            | Self::App(id)
            | Self::Anyone(id)
            | Self::Guest(id)
            | Self::Machine { id, .. } => Some(id),
            Self::None => None,
        }
    }

    /// Whose requests are counted, and named in the log: a person's, a machine's, or
    /// those of an app that calls by itself.
    #[must_use]
    pub fn member(&self) -> Option<&str> {
        match self {
            Self::User(id) | Self::App(id) | Self::Machine { id, .. } => Some(id),
            _ => None,
        }
    }
}

/// Turns tickets into actors. The front door issues them, the host reads them.
pub trait Tickets: Send + Sync {
    /// The actor of a ticket, or `None` when it is unknown or expired.
    fn resolve(&self, ticket: &str) -> Option<Actor>;
    /// How many apps led each other to the work of this ticket, as the host signed it.
    fn hops(&self, _ticket: &str) -> u32 {
        0
    }
}

/// Issues tickets: the front door, for each request, job or delivery.
pub trait TicketIssuer: Send + Sync {
    /// A new ticket for `actor`, or `None` when none can be made (no randomness).
    fn issue(&self, actor: Actor) -> Option<String> {
        self.issue_after(actor, 0)
    }
    /// A new ticket for work that `hops` apps led each other to.
    fn issue_after(&self, actor: Actor, hops: u32) -> Option<String>;
    /// Forgets a ticket once its request or job is over.
    fn revoke(&self, ticket: &str);
    /// Gives a ticket as long again, for a request whose answer is still being sent.
    fn extend(&self, _ticket: &str) {}
    /// The id of a visitor nobody signed in, from the network they come from: the same for a day,
    /// and it tells no address. `None` when these tickets are for no visitor.
    fn visitor(&self, _network: &str) -> Option<String> {
        None
    }
    /// The proof of work to ask a visitor for before `action` runs, or `None` when `given` is one.
    fn challenge(&self, _action: &str, _given: Option<&str>) -> Option<String> {
        None
    }
}

/// JSON with sorted keys and no spaces: enough of JCS (RFC 8785) for audit hashes of plain data,
/// and the same bytes as `canonicalJson` of `@stackforge/testing`.
#[must_use]
pub fn canonical_json(value: &Value) -> String {
    match value {
        Value::Array(items) => {
            let inner: Vec<String> = items.iter().map(canonical_json).collect();
            format!("[{}]", inner.join(","))
        }
        Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let inner: Vec<String> = keys
                .into_iter()
                .filter_map(|k| {
                    map.get(k)
                        .map(|v| format!("{}:{}", Value::String(k.clone()), canonical_json(v)))
                })
                .collect();
            format!("{{{}}}", inner.join(","))
        }
        other => other.to_string(),
    }
}

/// Gives the ids a host hands out (`msg_0001`, `tmr_0002`): one counter per host, so that a
/// replay gives the same ids and a restarted dev host never repeats one.
pub trait IdSource {
    fn next_id(&self, prefix: &str) -> String;
}

/// Runs the ops of a kind the data host does not hold itself (queues, schedules, durable steps:
/// sf-jobs), once the Trust checks passed.
pub trait OpHandler: Send + Sync {
    /// `args` passed the op's schema; `now` is the host's clock, RFC 3339 in UTC.
    fn execute(
        &self,
        op: &str,
        resource: &str,
        args: &Value,
        now: &str,
        ids: &dyn IdSource,
    ) -> OpResult;
}

/// A call to a model, once the app may make it (`ai.generate`).
#[derive(Debug, Clone, Copy)]
pub struct AiCall<'a> {
    pub app: &'a str,
    /// `None`: a job.
    pub person: Option<&'a str>,
    /// Checked against the op's schema, without `key`.
    pub args: &'a Value,
}

/// How a call to a model ended.
#[derive(Debug, Clone)]
pub struct AiOutcome {
    /// The result of `ai.generate`, or why there is none.
    pub answer: OpResult,
    /// For the audit: the model, the tokens and the cost.
    pub details: Value,
}

/// Hears an `AiEvent` as the model answers; false once nobody listens, which stops the call.
pub type AiListener<'a> = &'a mut dyn FnMut(Value) -> bool;

/// Serves the models of the Organization (`ai.*`): sf-ai.
pub trait Ai: Send + Sync {
    /// The models an app may ask for (`AiModelInfo`).
    ///
    /// # Errors
    /// When the settings cannot be read.
    fn models(&self) -> OpResult;

    /// Asks a model. `listener` is `None` when nobody hears the answer before its end.
    ///
    /// # Errors
    /// The refusal of a call that never left: a budget, an unknown model, nothing set up.
    fn generate(
        &self,
        call: AiCall<'_>,
        listener: Option<AiListener<'_>>,
    ) -> Result<AiOutcome, HostError>;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_error_table_matches_the_contract() {
        let e = HostError::new(ErrorKind::ResourceNotDeclared, "x").with_permission("kv:cache");
        assert_eq!(
            e.to_json(),
            json!({"kind":"resource_not_declared","code":"SF4004","message":"x","retryable":false,"permission":"kv:cache"})
        );
        assert_eq!(ErrorKind::Unavailable.status(), 503);
        assert!(ErrorKind::Unavailable.retryable());
        assert!(ErrorKind::TicketInvalid.is_trust());
    }

    #[test]
    fn names_follow_the_manifest() {
        assert!(is_resource_name("main"));
        assert!(!is_resource_name("Main Database"));
        assert!(is_secret_name("STRIPE_KEY"));
        assert!(!is_secret_name("stripe"));
        assert_eq!(op_kind("step.get"), Some(Some(ResourceKind::Job)));
        assert_eq!(op_kind("host.hello"), Some(None));
        assert_eq!(op_kind("database.drop"), None);
    }

    #[test]
    fn canonical_json_sorts_keys() {
        let v = json!({"b": 1, "a": [true, null, "é"], "c": {"z": 1, "y": 2}});
        assert_eq!(
            canonical_json(&v),
            r#"{"a":[true,null,"é"],"b":1,"c":{"y":2,"z":1}}"#
        );
    }
}
