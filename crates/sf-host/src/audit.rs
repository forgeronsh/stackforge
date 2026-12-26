//! The audit log: every Trust decision and every sensitive access, never a value. Each event
//! carries the hash of the previous one, so that history cannot be rewritten unseen. The hash is
//! `sha256` of the event's canonical JSON without its `hash`, as `@stackforge/testing` computes it.

use serde_json::{Value, json};
use sf_core::host::{Actor, canonical_json};
use sha2::{Digest, Sha256};

/// What the host writes for one decision, before it is numbered and chained.
pub struct Entry<'a> {
    pub at: String,
    pub app_id: &'a str,
    pub app_version: &'a str,
    pub op: &'a str,
    pub resource: Option<&'a str>,
    pub decision: &'a str,
    pub reason: Option<&'a str>,
    pub actor: &'a Actor,
    pub request_id: Option<&'a str>,
    pub data_domain: Option<&'a str>,
    pub permission: Option<&'a str>,
    /// What the app says of its own event (`audit.record`), as JSON text.
    pub details: Option<&'a str>,
}

/// An audit event as the contract writes it (`host-api-audit-event`).
#[derive(Debug, Clone, PartialEq)]
pub struct AuditEvent(pub Value);

impl AuditEvent {
    #[must_use]
    pub fn hash(&self) -> Option<&str> {
        self.0.get("hash").and_then(Value::as_str)
    }
}

/// Numbers and chains an entry after `prev`.
#[must_use]
pub fn chain(entry: &Entry<'_>, seq: u64, prev_hash: Option<&str>) -> AuditEvent {
    let mut body = json!({
        "seq": seq,
        "at": entry.at,
        "app_id": entry.app_id,
        "app_version": entry.app_version,
        "op": entry.op,
        "resource": entry.resource,
        "decision": entry.decision,
        "reason": entry.reason,
        "actor": entry.actor.to_json(),
        "request_id": entry.request_id,
        "data_domain": entry.data_domain,
        "permission": entry.permission,
        "prev_hash": prev_hash,
    });
    if let (Some(details), Some(map)) = (entry.details, body.as_object_mut()) {
        map.insert("details".into(), Value::from(details));
    }
    let hash = format!(
        "sha256:{}",
        crate::hex(&Sha256::digest(canonical_json(&body).as_bytes()))
    );
    if let Some(map) = body.as_object_mut() {
        map.insert("hash".into(), Value::String(hash));
    }
    AuditEvent(body)
}

/// Checks a chain: each event's hash is right and names the one before it.
#[must_use]
pub fn verify(events: &[AuditEvent]) -> bool {
    verify_chain(events).is_ok()
}

/// Where a chain breaks: the position of the first event that is not what the chain says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Break {
    pub at: usize,
}

/// The op of the event a cut leaves, and who writes it.
pub(crate) const CUT: &str = "audit.cut";
pub(crate) const CUT_BY: &str = "_sf.audit";

/// What a cut says of the log it leaves: the first event it kept, and what came before.
pub(crate) fn cut_details(days: u32, start: &AuditEvent) -> String {
    canonical_json(&json!({
        "days": days,
        "prev_hash": start.0.get("prev_hash"),
        "start": start.0.get("seq"),
    }))
}

/// Where the log says it starts, and the hash before: at 0 after nothing, unless it was cut
/// (`packages/host-core/src/audit-cut.ts`), as the last `audit.cut` event says.
fn start_of(events: &[AuditEvent]) -> (u64, Option<String>) {
    let cut = events.iter().rev().find(|event| {
        let actor = event.0.get("actor");
        event.0.get("op").and_then(Value::as_str) == Some(CUT)
            && actor.and_then(|a| a.get("id")).and_then(Value::as_str) == Some(CUT_BY)
    });
    let details = cut
        .and_then(|event| event.0.get("details"))
        .and_then(Value::as_str)
        .and_then(|text| serde_json::from_str::<Value>(text).ok());
    let start = |details: &Value| {
        let hash = details.get("prev_hash").and_then(Value::as_str);
        Some((details.get("start")?.as_u64()?, hash.map(str::to_owned)))
    };
    details.as_ref().and_then(start).unwrap_or_default()
}

/// Checks a chain from its first event: numbered from 0, or from where the last cut says, with no
/// gap, each hash right and naming the one before it.
///
/// # Errors
/// The first event that breaks it.
pub fn verify_chain(events: &[AuditEvent]) -> Result<(), Break> {
    let (start, mut prev) = start_of(events);
    for (at, event) in events.iter().enumerate() {
        let broken = Break { at };
        let mut body = event.0.clone();
        let map = body.as_object_mut().ok_or(broken)?;
        let Some(Value::String(hash)) = map.remove("hash") else {
            return Err(broken);
        };
        if map.get("seq").and_then(Value::as_u64) != u64::try_from(at).ok().map(|at| start + at) {
            return Err(broken);
        }
        if map
            .get("prev_hash")
            .and_then(Value::as_str)
            .map(str::to_owned)
            != prev
        {
            return Err(broken);
        }
        if format!(
            "sha256:{}",
            crate::hex(&Sha256::digest(canonical_json(&body).as_bytes()))
        ) != hash
        {
            return Err(broken);
        }
        prev = Some(hash);
    }
    Ok(())
}

/// The format of an audit checkpoint (`host-api-audit-checkpoint`).
pub const CHECKPOINT_FORMAT: &str = "stackforge.audit-checkpoint/1";

/// The signed head of `events`, at `at`, by the instance key.
#[must_use]
pub fn checkpoint(
    events: &[AuditEvent],
    host: &str,
    app_id: &str,
    at: &str,
    key: &crate::InstanceKey,
) -> Value {
    let mut body = json!({
        "format": CHECKPOINT_FORMAT,
        "host": host,
        "app_id": app_id,
        "size": events.len(),
        "head": events.last().and_then(AuditEvent::hash),
        "at": at,
        "key": { "alg": "ed25519", "public": key.public() },
    });
    let signature = key.sign(canonical_json(&body).as_bytes());
    if let Some(map) = body.as_object_mut() {
        map.insert("signature".into(), Value::String(signature));
    }
    body
}

/// What is wrong with an export.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum ExportProblem {
    #[error("line {0} is not JSON")]
    NotJson(usize),
    #[error("the export does not end with a checkpoint")]
    NoCheckpoint,
    #[error("the checkpoint does not follow the contract: {0}")]
    BadCheckpoint(String),
    #[error("the chain breaks at line {0}")]
    Chain(usize),
    #[error("the checkpoint covers {expected} events, the export holds {found}")]
    Size { expected: u64, found: usize },
    #[error("the last event is not the head the checkpoint signed")]
    Head,
    #[error("the checkpoint's signature is not valid")]
    Signature,
    #[error("the checkpoint is signed by another key than the one expected")]
    Key,
}

/// What a valid export says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportSummary {
    pub host: String,
    pub app_id: String,
    pub size: u64,
    pub head: Option<String>,
    pub at: String,
    /// The public key that signed the checkpoint.
    pub key: String,
}

/// Checks an export offline (`stackforge audit verify`): every line an event, the chain whole from
/// its start, the last line a checkpoint that meets the chain's end and is signed by its key, and,
/// when `expected_key` is given, that this key is the instance's.
///
/// # Errors
/// The first problem found.
pub fn verify_export(
    text: &str,
    expected_key: Option<&str>,
) -> Result<ExportSummary, ExportProblem> {
    let mut lines: Vec<(usize, Value)> = Vec::new();
    for (index, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let value = serde_json::from_str(line).map_err(|_| ExportProblem::NotJson(index + 1))?;
        lines.push((index + 1, value));
    }
    let (_, last) = lines.pop().ok_or(ExportProblem::NoCheckpoint)?;
    if last.get("format").and_then(Value::as_str) != Some(CHECKPOINT_FORMAT) {
        return Err(ExportProblem::NoCheckpoint);
    }
    let checkpoint: sf_contract::host_api_audit_checkpoint::AuditCheckpoint =
        serde_json::from_value(last.clone())
            .map_err(|e| ExportProblem::BadCheckpoint(e.to_string()))?;
    // Who signed, before what they signed: a forged head says nothing about the chain.
    let public = checkpoint.key.public.to_string();
    let mut body = last;
    let signature = body
        .as_object_mut()
        .and_then(|m| m.remove("signature"))
        .and_then(|s| s.as_str().map(str::to_owned))
        .unwrap_or_default();
    if !crate::instance::verify_signature(&public, canonical_json(&body).as_bytes(), &signature) {
        return Err(ExportProblem::Signature);
    }
    if expected_key.is_some_and(|k| k != public) {
        return Err(ExportProblem::Key);
    }
    let events: Vec<AuditEvent> = lines.iter().map(|(_, v)| AuditEvent(v.clone())).collect();
    verify_chain(&events)
        .map_err(|b| ExportProblem::Chain(lines.get(b.at).map_or(b.at + 1, |(line, _)| *line)))?;
    let size = u64::try_from(checkpoint.size).unwrap_or(u64::MAX);
    if u64::try_from(events.len()).ok() != Some(size) {
        return Err(ExportProblem::Size {
            expected: size,
            found: events.len(),
        });
    }
    let head = checkpoint.head.as_ref().map(|h| h.to_string());
    if events.last().and_then(AuditEvent::hash) != head.as_deref() {
        return Err(ExportProblem::Head);
    }
    Ok(ExportSummary {
        host: checkpoint.host.to_string(),
        app_id: checkpoint.app_id,
        size,
        head,
        at: body
            .get("at")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        key: public,
    })
}
