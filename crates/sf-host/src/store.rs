//! The host's own store, one SQLite file: kv entries, blobs, the id counter and the audit chain.
//! The ops follow the in-memory host of `@stackforge/testing` line for line, so that both answer
//! the recordings alike.

use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use md5::{Digest as _, Md5};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde_json::{Map, Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};

use crate::audit::{self, AuditEvent, Entry};
use crate::clock::add_seconds;

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS kv (resource TEXT NOT NULL, key TEXT NOT NULL, value BLOB NOT NULL, metadata TEXT, expires_at TEXT, PRIMARY KEY (resource, key));
CREATE INDEX IF NOT EXISTS kv_expires ON kv (expires_at) WHERE expires_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS blob (resource TEXT NOT NULL, key TEXT NOT NULL, body BLOB NOT NULL, content_type TEXT, metadata TEXT NOT NULL, uploaded_at TEXT NOT NULL, etag TEXT NOT NULL, PRIMARY KEY (resource, key));
CREATE TABLE IF NOT EXISTS counter (id INTEGER PRIMARY KEY CHECK (id = 0), value INTEGER NOT NULL);
INSERT OR IGNORE INTO counter (id, value) VALUES (0, 0);
CREATE TABLE IF NOT EXISTS audit (seq INTEGER PRIMARY KEY, event TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS mail (id TEXT PRIMARY KEY, at TEXT NOT NULL, idempotency_key TEXT, mail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS mail_key ON mail (idempotency_key, at);
CREATE TABLE IF NOT EXISTS preference (person TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS rate (key TEXT NOT NULL, until INTEGER NOT NULL, calls INTEGER NOT NULL, PRIMARY KEY (key, until));
CREATE INDEX IF NOT EXISTS rate_until ON rate (until);
";

pub struct Store {
    conn: Connection,
}

fn store_error(error: &rusqlite::Error) -> HostError {
    HostError::new(
        ErrorKind::Internal,
        format!("The host store failed: {error}"),
    )
}

fn text<'a>(args: &'a Value, key: &str) -> Option<&'a str> {
    args.get(key).and_then(Value::as_str)
}

fn metadata_json(value: Option<&Value>) -> Option<String> {
    value.filter(|v| v.is_object()).map(Value::to_string)
}

fn parse_metadata(text: Option<String>) -> Value {
    text.and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or(Value::Null)
}

fn decode_cursor(args: &Value) -> Option<String> {
    text(args, "cursor")
        .and_then(|c| URL_SAFE_NO_PAD.decode(c.trim_end_matches('=')).ok())
        .map(|b| String::from_utf8_lossy(&b).into_owned())
}

fn limit(args: &Value) -> usize {
    args.get("limit")
        .and_then(Value::as_u64)
        .and_then(|l| usize::try_from(l).ok())
        .unwrap_or(1000)
}

impl Store {
    pub fn memory() -> Result<Self, rusqlite::Error> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self { conn })
    }

    pub fn file(path: &Path) -> Result<Self, rusqlite::Error> {
        let conn = Connection::open(path)?;
        conn.execute_batch(SCHEMA)?;
        Ok(Self { conn })
    }

    pub fn next_id(&self, prefix: &str) -> String {
        let value: i64 = self
            .conn
            .query_row(
                "UPDATE counter SET value = value + 1 WHERE id = 0 RETURNING value",
                [],
                |row| row.get(0),
            )
            .unwrap_or_default();
        format!("{prefix}_{value:04}")
    }

    /// Adds an event to the chain. In one transaction: while `stackforge dev` reloads, two hosts
    /// are open on the store for a moment, and each event must follow the last one written.
    pub fn append_audit(&self, entry: &Entry<'_>) -> Result<AuditEvent, rusqlite::Error> {
        // Rolled back when dropped before its commit.
        let transaction = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let appended = self.append_audit_locked(entry)?;
        transaction.commit()?;
        Ok(appended)
    }

    fn append_audit_locked(&self, entry: &Entry<'_>) -> Result<AuditEvent, rusqlite::Error> {
        let last: Option<(i64, String)> = self
            .conn
            .query_row(
                "SELECT seq, hash FROM audit ORDER BY seq DESC LIMIT 1",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let seq = last.as_ref().map_or(0, |(s, _)| s + 1);
        let event = audit::chain(
            entry,
            seq.unsigned_abs(),
            last.as_ref().map(|(_, h)| h.as_str()),
        );
        self.conn.execute(
            "INSERT INTO audit (seq, event, hash) VALUES (?1, ?2, ?3)",
            params![seq, event.0.to_string(), event.hash().unwrap_or_default()],
        )?;
        Ok(event)
    }

    pub fn audit_events(&self) -> Result<Vec<AuditEvent>, rusqlite::Error> {
        let mut statement = self.conn.prepare("SELECT event FROM audit ORDER BY seq")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|r| r.map(|t| AuditEvent(serde_json::from_str(&t).unwrap_or(Value::Null))))
            .collect()
    }

    /// The mail sent with this idempotency key at or after `since`, if any.
    pub fn mail_with_key(&self, key: &str, since: &str) -> Result<Option<String>, HostError> {
        self.conn
            .query_row(
                "SELECT id FROM mail WHERE idempotency_key = ?1 AND at >= ?2 ORDER BY at DESC LIMIT 1",
                params![key, since],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    pub fn save_mail(
        &self,
        id: &str,
        at: &str,
        key: Option<&str>,
        mail: &Value,
    ) -> Result<(), HostError> {
        self.conn
            .execute(
                "INSERT INTO mail (id, at, idempotency_key, mail) VALUES (?1, ?2, ?3, ?4)",
                params![id, at, key, mail.to_string()],
            )
            .map(drop)
            .map_err(|e| store_error(&e))
    }

    /// The preferences a person stored in this app, as canonical JSON.
    pub fn preferences(&self, person: &str) -> Result<Option<String>, HostError> {
        self.conn
            .query_row(
                "SELECT value FROM preference WHERE person = ?1",
                params![person],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    /// Replaces a person's preferences; `None` forgets them.
    pub fn set_preferences(&self, person: &str, value: Option<&str>) -> Result<(), HostError> {
        let result = match value {
            Some(value) => self.conn.execute(
                "INSERT INTO preference (person, value) VALUES (?1, ?2)
                 ON CONFLICT (person) DO UPDATE SET value = excluded.value",
                params![person, value],
            ),
            None => self
                .conn
                .execute("DELETE FROM preference WHERE person = ?1", params![person]),
        };
        result.map(drop).map_err(|e| store_error(&e))
    }

    /// `rate.take`: counts one call of a key, unless `max` calls already count in the window.
    ///
    /// Calls are counted by slots of 1/60 of the window, and a slot counts until all its calls
    /// have left the window: never more than `max` in any window (as `takeRate` of host-core).
    pub fn take_rate(&self, args: &Value, now: &str) -> OpResult {
        const SLOTS: i64 = 60;
        let int = |key: &str| args.get(key).and_then(Value::as_i64).unwrap_or(1);
        let (key, max) = (text(args, "key").unwrap_or_default(), int("max"));
        let window = int("window_seconds").saturating_mul(1000);
        let now = now
            .parse::<jiff::Timestamp>()
            .map_err(|_| HostError::new(ErrorKind::Internal, "The host clock is not readable."))?
            .as_millisecond();
        let slots = self.rate_slots(key, now).map_err(|e| store_error(&e))?;
        let mut used: i64 = slots.iter().map(|(_, calls)| calls).sum();
        if used >= max {
            // Allowed again once enough of the oldest calls have left the window.
            let mut free_at = now;
            for (until, calls) in slots {
                free_at = until;
                used -= calls;
                if used < max {
                    break;
                }
            }
            let wait = (free_at - now + 999) / 1000;
            return Ok(json!({ "allowed": false, "remaining": 0, "retry_after": wait }));
        }
        let slot = (window + SLOTS - 1) / SLOTS;
        self.conn
            .execute(
                "INSERT INTO rate (key, until, calls) VALUES (?1, ?2, 1)
                 ON CONFLICT (key, until) DO UPDATE SET calls = calls + 1",
                params![key, (now / slot + 1) * slot + window],
            )
            .map_err(|e| store_error(&e))?;
        Ok(json!({ "allowed": true, "remaining": max - used - 1, "retry_after": 0 }))
    }

    /// The slots of a key that still count at `now`, oldest first; the others are forgotten.
    fn rate_slots(&self, key: &str, now: i64) -> Result<Vec<(i64, i64)>, rusqlite::Error> {
        self.conn
            .execute("DELETE FROM rate WHERE until <= ?1", params![now])?;
        self.conn
            .prepare("SELECT until, calls FROM rate WHERE key = ?1 ORDER BY until")?
            .query_map(params![key], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect()
    }

    /// Every mail kept, oldest first, as [`crate::CapturedMail::to_json`] wrote it.
    pub fn mails(&self) -> Result<Vec<Value>, rusqlite::Error> {
        let mut statement = self.conn.prepare("SELECT mail FROM mail ORDER BY rowid")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        rows.map(|r| r.map(|t| serde_json::from_str(&t).unwrap_or(Value::Null)))
            .collect()
    }

    pub fn kv(&self, op: &str, resource: &str, args: &Value, now: &str) -> OpResult {
        let key = text(args, "key").unwrap_or_default();
        let base64 = text(args, "encoding") == Some("base64");
        match op {
            "kv.get" => {
                let row: Option<(Vec<u8>, Option<String>, Option<String>)> = self
                    .conn
                    .query_row(
                        "SELECT value, metadata, expires_at FROM kv WHERE resource = ?1 AND key = ?2 AND (expires_at IS NULL OR expires_at > ?3)",
                        params![resource, key, now],
                        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                    )
                    .optional()
                    .map_err(|e| store_error(&e))?;
                Ok(match row {
                    None => json!({ "value": null, "metadata": null, "expires_at": null }),
                    Some((value, metadata, expires_at)) => json!({
                        "value": if base64 { STANDARD.encode(&value) } else { String::from_utf8_lossy(&value).into_owned() },
                        "metadata": parse_metadata(metadata),
                        "expires_at": expires_at,
                    }),
                })
            }
            "kv.put" => {
                let raw = text(args, "value").unwrap_or_default();
                let value = if base64 {
                    STANDARD.decode(raw).map_err(|_| {
                        HostError::new(
                            ErrorKind::MalformedCall,
                            "Invalid call to kv.put at args.value.",
                        )
                    })?
                } else {
                    raw.as_bytes().to_vec()
                };
                if value.len() > limits::KV_VALUE_BYTES {
                    return Err(HostError::new(
                        ErrorKind::TooLarge,
                        format!("A kv value holds at most {} bytes.", limits::KV_VALUE_BYTES),
                    ));
                }
                let expires = match args.get("ttl_seconds").and_then(Value::as_i64) {
                    Some(ttl) => add_seconds(now, ttl),
                    None => text(args, "expires_at").map(str::to_owned),
                };
                self.conn
                    .execute(
                        "INSERT OR REPLACE INTO kv (resource, key, value, metadata, expires_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![resource, key, value, metadata_json(args.get("metadata")), expires],
                    )
                    .map_err(|e| store_error(&e))?;
                // What expired is no longer read; it goes a little at a time, with the writes.
                self.conn
                    .execute(
                        "DELETE FROM kv WHERE rowid IN (SELECT rowid FROM kv WHERE expires_at <= ?1 ORDER BY expires_at LIMIT 20)",
                        params![now],
                    )
                    .map_err(|e| store_error(&e))?;
                Ok(json!({}))
            }
            "kv.delete" => {
                let deleted = self
                    .conn
                    .execute(
                        "DELETE FROM kv WHERE resource = ?1 AND key = ?2",
                        params![resource, key],
                    )
                    .map_err(|e| store_error(&e))?;
                Ok(json!({ "deleted": deleted > 0 }))
            }
            _ => self.kv_list(resource, args, now),
        }
    }

    fn kv_list(&self, resource: &str, args: &Value, now: &str) -> OpResult {
        let prefix = text(args, "prefix").unwrap_or_default();
        let after = decode_cursor(args);
        let limit = limit(args);
        let mut statement = self
            .conn
            .prepare(
                "SELECT key, metadata, expires_at FROM kv WHERE resource = ?1 AND substr(key, 1, length(?2)) = ?2 AND (expires_at IS NULL OR expires_at > ?3) AND (?4 IS NULL OR key > ?4) ORDER BY key LIMIT ?5",
            )
            .map_err(|e| store_error(&e))?;
        let fetch = i64::try_from(limit + 1).unwrap_or(i64::MAX);
        let rows: Vec<(String, Option<String>, Option<String>)> = statement
            .query_map(params![resource, prefix, now, after, fetch], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .and_then(Iterator::collect)
            .map_err(|e| store_error(&e))?;
        let more = rows.len() > limit;
        let page: Vec<_> = rows.into_iter().take(limit).collect();
        let cursor = if more {
            page.last()
                .map(|(k, _, _)| URL_SAFE_NO_PAD.encode(k.as_bytes()))
        } else {
            None
        };
        let keys: Vec<Value> = page
            .into_iter()
            .map(|(key, metadata, expires_at)| {
                json!({ "key": key, "metadata": parse_metadata(metadata), "expires_at": expires_at })
            })
            .collect();
        Ok(json!({ "keys": keys, "cursor": cursor }))
    }

    pub fn blob(&self, op: &str, resource: &str, args: &Value, now: &str, max: usize) -> OpResult {
        let key = text(args, "key").unwrap_or_default();
        match op {
            "blob.head" => Ok(json!({ "object": self.describe(resource, key)?.map(|(o, _)| o) })),
            "blob.get" => {
                let Some((object, body)) = self.describe(resource, key)? else {
                    return Ok(json!({ "object": null, "body": null }));
                };
                let body = match args.get("range") {
                    None => &body[..],
                    Some(range) => {
                        let offset = range
                            .get("offset")
                            .and_then(Value::as_u64)
                            .and_then(|o| usize::try_from(o).ok())
                            .unwrap_or(0)
                            .min(body.len());
                        let end = range
                            .get("length")
                            .and_then(Value::as_u64)
                            .and_then(|l| usize::try_from(l).ok())
                            .map_or(body.len(), |l| offset.saturating_add(l).min(body.len()));
                        body.get(offset..end).unwrap_or_default()
                    }
                };
                Ok(json!({ "object": object, "body": STANDARD.encode(body) }))
            }
            "blob.put" => {
                let body = STANDARD
                    .decode(text(args, "body").unwrap_or_default())
                    .map_err(|_| {
                        HostError::new(
                            ErrorKind::MalformedCall,
                            "Invalid call to blob.put at args.body.",
                        )
                    })?;
                if body.len() > max {
                    return Err(HostError::new(
                        ErrorKind::TooLarge,
                        "Send blobs this large through the streaming HTTP binding.",
                    ));
                }
                self.put_blob(
                    resource,
                    key,
                    &body,
                    text(args, "content_type"),
                    args.get("metadata"),
                    text(args, "if_match"),
                    text(args, "if_none_match") == Some("*"),
                    now,
                )
            }
            "blob.delete" => {
                let keys = args
                    .get("keys")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default();
                let mut deleted = 0_usize;
                for k in keys.iter().filter_map(Value::as_str) {
                    deleted += self
                        .conn
                        .execute(
                            "DELETE FROM blob WHERE resource = ?1 AND key = ?2",
                            params![resource, k],
                        )
                        .map_err(|e| store_error(&e))?;
                }
                Ok(json!({ "deleted": deleted }))
            }
            _ => self.blob_list(resource, args),
        }
    }

    /// Writes a blob, for `blob.put` and the streaming binding alike.
    #[expect(
        clippy::too_many_arguments,
        reason = "the fields of a blob.put, read from JSON or from HTTP headers"
    )]
    pub fn put_blob(
        &self,
        resource: &str,
        key: &str,
        body: &[u8],
        content_type: Option<&str>,
        metadata: Option<&Value>,
        if_match: Option<&str>,
        if_none_match: bool,
        now: &str,
    ) -> OpResult {
        let current: Option<String> = self
            .conn
            .query_row(
                "SELECT etag FROM blob WHERE resource = ?1 AND key = ?2",
                params![resource, key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_error(&e))?;
        if if_none_match && current.is_some() {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!("The blob `{key}` already exists."),
            ));
        }
        if let Some(expected) = if_match
            && current.as_deref() != Some(expected)
        {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!("The blob `{key}` does not have the etag given in if_match."),
            ));
        }
        let etag = crate::hex(&Md5::digest(body));
        let metadata = metadata_json(metadata).unwrap_or_else(|| "{}".into());
        self.conn
            .execute(
                "INSERT OR REPLACE INTO blob (resource, key, body, content_type, metadata, uploaded_at, etag) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![resource, key, body, content_type, metadata, now, etag],
            )
            .map_err(|e| store_error(&e))?;
        let object = self
            .describe(resource, key)?
            .map(|(o, _)| o)
            .unwrap_or(Value::Null);
        Ok(json!({ "object": object }))
    }

    /// A blob's description and body.
    pub fn describe(
        &self,
        resource: &str,
        key: &str,
    ) -> Result<Option<(Value, Vec<u8>)>, HostError> {
        self.conn
            .query_row(
                "SELECT body, content_type, metadata, uploaded_at, etag FROM blob WHERE resource = ?1 AND key = ?2",
                params![resource, key],
                |row| {
                    let body: Vec<u8> = row.get(0)?;
                    let object = object_json(key, body.len(), row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?);
                    Ok((object, body))
                },
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    fn blob_list(&self, resource: &str, args: &Value) -> OpResult {
        let prefix = text(args, "prefix").unwrap_or_default();
        let delimiter = text(args, "delimiter").filter(|d| !d.is_empty());
        let after = decode_cursor(args);
        let limit = limit(args);
        let mut statement = self
            .conn
            .prepare(
                "SELECT key, length(body), content_type, metadata, uploaded_at, etag FROM blob WHERE resource = ?1 AND substr(key, 1, length(?2)) = ?2 AND (?3 IS NULL OR key > ?3) ORDER BY key",
            )
            .map_err(|e| store_error(&e))?;
        let rows: Vec<(String, Value)> = statement
            .query_map(params![resource, prefix, after], |row| {
                let key: String = row.get(0)?;
                let size: i64 = row.get(1)?;
                let object = object_json(
                    &key,
                    usize::try_from(size).unwrap_or_default(),
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                );
                Ok((key, object))
            })
            .and_then(Iterator::collect)
            .map_err(|e| store_error(&e))?;
        let mut objects = Vec::new();
        let mut prefixes: Vec<String> = Vec::new();
        let mut last: Option<String> = None;
        let mut more = false;
        for (key, object) in rows {
            if objects.len() + prefixes.len() >= limit {
                more = true;
                break;
            }
            let rest = key.get(prefix.len()..).unwrap_or_default();
            match delimiter.and_then(|d| rest.find(d).map(|cut| (d, cut))) {
                Some((d, cut)) => {
                    let common =
                        format!("{prefix}{}", rest.get(..cut + d.len()).unwrap_or_default());
                    if !prefixes.contains(&common) {
                        prefixes.push(common);
                    }
                }
                None => objects.push(object),
            }
            last = Some(key);
        }
        let cursor = if more {
            last.map(|k| URL_SAFE_NO_PAD.encode(k.as_bytes()))
        } else {
            None
        };
        Ok(json!({ "objects": objects, "prefixes": prefixes, "cursor": cursor }))
    }
}

fn object_json(
    key: &str,
    size: usize,
    content_type: Option<String>,
    metadata: String,
    uploaded_at: String,
    etag: String,
) -> Value {
    let metadata =
        serde_json::from_str::<Value>(&metadata).unwrap_or_else(|_| Value::Object(Map::new()));
    json!({
        "key": key,
        "size": size,
        "etag": etag,
        "content_type": content_type,
        "uploaded_at": uploaded_at,
        "metadata": metadata,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_keys_go_for_good_as_others_are_written() {
        let store = Store::memory().unwrap();
        let put = |key: &str, ttl: Option<i64>, now: &str| {
            let mut args = json!({ "key": key, "value": "v", "encoding": "utf8" });
            if let (Some(ttl), Some(map)) = (ttl, args.as_object_mut()) {
                map.insert("ttl_seconds".into(), json!(ttl));
            }
            store.kv("kv.put", "cache", &args, now).unwrap();
        };
        put("forever", None, "2027-01-10T10:00:00Z");
        put("minute", Some(60), "2027-01-10T10:00:00Z");
        put("hour", Some(3600), "2027-01-10T10:00:00Z");
        put("new", None, "2027-01-10T10:01:00Z");
        let mut keys = store
            .conn
            .prepare("SELECT key FROM kv ORDER BY key")
            .unwrap();
        let kept: Vec<String> = keys
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(kept, ["forever", "hour", "new"]);
    }
}
