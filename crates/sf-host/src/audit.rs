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
    let mut prev: Option<String> = None;
    for event in events {
        let mut body = event.0.clone();
        let Some(map) = body.as_object_mut() else {
            return false;
        };
        let Some(Value::String(hash)) = map.remove("hash") else {
            return false;
        };
        if map
            .get("prev_hash")
            .and_then(Value::as_str)
            .map(str::to_owned)
            != prev
        {
            return false;
        }
        if format!(
            "sha256:{}",
            crate::hex(&Sha256::digest(canonical_json(&body).as_bytes()))
        ) != hash
        {
            return false;
        }
        prev = Some(hash);
    }
    true
}
