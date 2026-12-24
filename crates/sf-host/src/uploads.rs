//! Files sent in parts (`blob.upload*`): what the store keeps of an upload while it lasts. The
//! rules are those of host-core's `uploads.ts`. Each part goes straight to its place in one file
//! on disk, so that finishing an upload copies nothing, whatever its size.

use std::fs::{File, OpenOptions};
use std::io;
use std::path::PathBuf;

use md5::{Digest as _, Md5};
use rusqlite::{OptionalExtension as _, params};
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};

use crate::clock::add_seconds;
use crate::disk::IncomingPart;
use crate::files::FileLimits;
use crate::store::{Store, disk_error, metadata_json, store_error, text};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS upload (id TEXT PRIMARY KEY, resource TEXT NOT NULL, key TEXT NOT NULL, size INTEGER, part_bytes INTEGER NOT NULL, content_type TEXT, metadata TEXT NOT NULL, only_new INTEGER NOT NULL, file TEXT NOT NULL, expires_at TEXT NOT NULL, done TEXT);
CREATE TABLE IF NOT EXISTS upload_part (upload TEXT NOT NULL, part INTEGER NOT NULL, size INTEGER NOT NULL, etag TEXT NOT NULL, PRIMARY KEY (upload, part));
";

const MIB: u64 = 1024 * 1024;

/// The size of the parts of a file: the usual one, or more when it would need too many parts.
fn part_bytes_for(size: Option<u64>) -> u64 {
    let needed = size.unwrap_or(0).div_ceil(limits::BLOB_PARTS);
    limits::BLOB_PART_BYTES.max(needed.div_ceil(MIB) * MIB)
}

fn refuse(kind: ErrorKind, message: impl Into<String>) -> HostError {
    HostError::new(kind, message)
}

fn gone() -> HostError {
    refuse(
        ErrorKind::PreconditionFailed,
        "This upload is unknown, given up or expired: start another.",
    )
}

struct Upload {
    id: String,
    resource: String,
    key: String,
    size: Option<u64>,
    part_bytes: u64,
    content_type: Option<String>,
    metadata: String,
    only_new: bool,
    file: String,
    expires_at: String,
    done: bool,
}

#[derive(PartialEq, Eq)]
struct Part {
    part: u64,
    size: u64,
    etag: String,
}

impl Upload {
    fn count(&self) -> Option<u64> {
        self.size.map(|size| size.div_ceil(self.part_bytes))
    }

    /// The bytes part `part` must hold, or why it cannot be one of this upload.
    fn check(&self, part: u64, size: u64, limits: Option<&FileLimits>) -> Result<(), HostError> {
        let malformed = |message: String| Err(refuse(ErrorKind::MalformedCall, message));
        if !(1..=limits::BLOB_PARTS).contains(&part) {
            return malformed(format!(
                "A part has a number from 1 to {}.",
                limits::BLOB_PARTS
            ));
        }
        let before = (part - 1) * self.part_bytes;
        let Some(whole) = self.size else {
            if size < 1 || size > self.part_bytes {
                return malformed(format!("A part holds 1 to {} bytes.", self.part_bytes));
            }
            return limits.map_or(Ok(()), |l| {
                l.check(before + size, self.content_type.as_deref())
            });
        };
        let wanted = self.part_bytes.min(whole.saturating_sub(before));
        if wanted == 0 {
            return malformed(format!(
                "This file has {} parts, not {part}.",
                self.count().unwrap_or(0)
            ));
        }
        if size != wanted {
            return malformed(format!("Part {part} holds {wanted} bytes, not {size}."));
        }
        Ok(())
    }

    /// The size of the file, once every part is there.
    fn whole(&self, parts: &[Part]) -> Result<u64, HostError> {
        let incomplete = |message| Err(refuse(ErrorKind::PreconditionFailed, message));
        let last = self
            .count()
            .unwrap_or_else(|| parts.last().map_or(0, |p| p.part));
        let missing: Vec<String> = (1..=last)
            .filter(|n| parts.binary_search_by_key(n, |p| p.part).is_err())
            .take(5)
            .map(|n| n.to_string())
            .collect();
        if !missing.is_empty() {
            let more = if missing.len() == 5 { "..." } else { "" };
            return incomplete(format!(
                "This upload is not whole: part {}{more} missing.",
                missing.join(", ")
            ));
        }
        let Some((tail, others)) = parts.split_last() else {
            return Ok(0);
        };
        if let Some(short) = others.iter().find(|p| p.size != self.part_bytes) {
            return incomplete(format!(
                "Part {} is not the last one: it must hold {} bytes.",
                short.part, self.part_bytes
            ));
        }
        Ok((tail.part - 1) * self.part_bytes + tail.size)
    }
}

/// The etag of a file made of parts, as S3 and R2 give it: the MD5 of the parts' MD5s, and how
/// many; the MD5 of nothing for an empty file.
fn parts_etag(parts: &[Part]) -> String {
    let mut all = Md5::new();
    for part in parts {
        all.update(crate::unhex(&part.etag));
    }
    let digest = crate::hex(&all.finalize());
    if parts.is_empty() {
        digest
    } else {
        format!("{digest}-{}", parts.len())
    }
}

/// An upload about to become a file: its bytes go to the disk before the store says so.
pub(crate) struct Finishing {
    id: String,
    path: PathBuf,
    parts: Vec<Part>,
    size: u64,
}

impl Finishing {
    pub(crate) fn size(&self) -> u64 {
        self.size
    }

    /// Can take long on a big file, so it runs without holding the store.
    pub(crate) fn sync(&self) -> io::Result<()> {
        let file: File = OpenOptions::new().write(true).open(&self.path)?;
        file.set_len(self.size)?;
        file.sync_all()
    }
}

/// What [`Store::prepare_finish`] found.
pub(crate) enum Finish {
    /// Finished before: the same answer again.
    Done(Value),
    Ready(Finishing),
}

impl Store {
    pub(crate) fn open_upload(
        &self,
        resource: &str,
        args: &Value,
        files: Option<&FileLimits>,
        now: &str,
    ) -> Result<Value, HostError> {
        let key = text(args, "key").unwrap_or_default();
        let size = args.get("size").and_then(Value::as_u64);
        let content_type = text(args, "content_type");
        if let Some(files) = files {
            files.check(size.unwrap_or(0), content_type)?;
        }
        let only_new = text(args, "if_none_match") == Some("*");
        if only_new {
            self.must_be_new(resource, key)?;
        }
        self.forget_expired(now)?;
        let seconds = args
            .get("expires_seconds")
            .and_then(Value::as_i64)
            .unwrap_or(86_400);
        let expires_at = add_seconds(now, seconds)
            .ok_or_else(|| refuse(ErrorKind::Internal, "The expiry is out of range."))?;
        let file = self.disk().create().map_err(|e| disk_error(&e))?;
        let id = self.next_id("upl");
        let part_bytes = part_bytes_for(size);
        self.conn()
            .execute(
                "INSERT INTO upload (id, resource, key, size, part_bytes, content_type, metadata, only_new, file, expires_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    id,
                    resource,
                    key,
                    size,
                    part_bytes,
                    content_type,
                    metadata_json(args.get("metadata")).unwrap_or_else(|| "{}".into()),
                    only_new,
                    file.name(),
                    expires_at
                ],
            )
            .map_err(|e| store_error(&e))?;
        file.keep();
        self.upload_state(&id, Some(resource), now)?
            .ok_or_else(gone)
    }

    /// The upload `id`, unless it is unknown, of another resource, or over.
    fn upload(
        &self,
        id: &str,
        resource: Option<&str>,
        now: &str,
    ) -> Result<Option<Upload>, HostError> {
        self.conn()
            .query_row(
                "SELECT id, resource, key, size, part_bytes, content_type, metadata, only_new, file, expires_at, done FROM upload WHERE id = ?1 AND (?2 IS NULL OR resource = ?2) AND expires_at > ?3",
                params![id, resource, now],
                |row| {
                    Ok(Upload {
                        id: row.get(0)?,
                        resource: row.get(1)?,
                        key: row.get(2)?,
                        size: row.get(3)?,
                        part_bytes: row.get(4)?,
                        content_type: row.get(5)?,
                        metadata: row.get(6)?,
                        only_new: row.get(7)?,
                        file: row.get(8)?,
                        expires_at: row.get(9)?,
                        done: row.get::<_, Option<String>>(10)?.is_some(),
                    })
                },
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    pub(crate) fn upload_resource(&self, id: &str) -> Result<Option<String>, HostError> {
        self.conn()
            .query_row(
                "SELECT resource FROM upload WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_error(&e))
    }

    fn parts(&self, id: &str) -> Result<Vec<Part>, HostError> {
        self.conn()
            .prepare("SELECT part, size, etag FROM upload_part WHERE upload = ?1 ORDER BY part")
            .and_then(|mut statement| {
                statement
                    .query_map(params![id], |row| {
                        Ok(Part {
                            part: row.get(0)?,
                            size: row.get(1)?,
                            etag: row.get(2)?,
                        })
                    })?
                    .collect()
            })
            .map_err(|e| store_error(&e))
    }

    /// An upload as its sender sees it, without its address.
    pub(crate) fn upload_state(
        &self,
        id: &str,
        resource: Option<&str>,
        now: &str,
    ) -> Result<Option<Value>, HostError> {
        let Some(upload) = self.upload(id, resource, now)? else {
            return Ok(None);
        };
        let received: Vec<u64> = self.parts(id)?.iter().map(|p| p.part).collect();
        Ok(Some(json!({
            "id": upload.id,
            "key": upload.key,
            "size": upload.size,
            "part_bytes": upload.part_bytes,
            "parts": upload.count(),
            "received": received,
            "complete": upload.done,
            "expires_at": upload.expires_at,
        })))
    }

    /// Makes ready to receive a part, or refuses it before its bytes go anywhere.
    pub(crate) fn begin_part(
        &self,
        id: &str,
        resource: Option<&str>,
        part: u64,
        size: u64,
        files: Option<&FileLimits>,
        now: &str,
    ) -> Result<IncomingPart, HostError> {
        let upload = self.upload(id, resource, now)?.ok_or_else(gone)?;
        if upload.done {
            return Err(refuse(
                ErrorKind::PreconditionFailed,
                "This upload is complete already.",
            ));
        }
        upload.check(part, size, files)?;
        let incoming = IncomingPart::open(
            &self.disk().path(&upload.file),
            (part - 1) * upload.part_bytes,
            size,
            (upload.id, part),
            self.busy(),
        )
        .map_err(|e| disk_error(&e))?
        .ok_or_else(|| {
            refuse(
                ErrorKind::PreconditionFailed,
                format!("Part {part} is being sent already."),
            )
        })?;
        // Its old bytes are about to go: until the new ones are all there, it did not arrive.
        self.conn()
            .execute(
                "DELETE FROM upload_part WHERE upload = ?1 AND part = ?2",
                params![id, part],
            )
            .map_err(|e| store_error(&e))?;
        Ok(incoming)
    }

    /// Notes a part whose bytes are on the disk.
    pub(crate) fn end_part(
        &self,
        incoming: &IncomingPart,
        etag: &str,
        now: &str,
    ) -> Result<(), HostError> {
        let (id, part) = incoming.part();
        if self.upload(id, None, now)?.is_none_or(|u| u.done) {
            return Err(gone());
        }
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO upload_part (upload, part, size, etag) VALUES (?1, ?2, ?3, ?4)",
                params![id, part, incoming.size(), etag],
            )
            .map(drop)
            .map_err(|e| store_error(&e))
    }

    /// Checks that every part is there.
    pub(crate) fn prepare_finish(
        &self,
        id: &str,
        resource: Option<&str>,
        now: &str,
    ) -> Result<Finish, HostError> {
        let upload = self.upload(id, resource, now)?.ok_or_else(gone)?;
        if upload.done {
            return self
                .describe(&upload.resource, &upload.key)?
                .map(Finish::Done)
                .ok_or_else(|| {
                    refuse(
                        ErrorKind::PreconditionFailed,
                        "This upload is complete, and its file deleted since.",
                    )
                });
        }
        let parts = self.parts(id)?;
        let size = upload.whole(&parts)?;
        if upload.only_new {
            self.must_be_new(&upload.resource, &upload.key)?;
        }
        Ok(Finish::Ready(Finishing {
            id: upload.id,
            path: self.disk().path(&upload.file),
            parts,
            size,
        }))
    }

    /// Puts the file in place, once [`Finishing::sync`] is done.
    pub(crate) fn finish(&self, ready: &Finishing, now: &str) -> OpResult {
        // Read again: the store was free meanwhile.
        let upload = match self.prepare_finish(&ready.id, None, now)? {
            Finish::Done(object) => return Ok(object),
            Finish::Ready(again) if again.parts == ready.parts => {
                self.upload(&ready.id, None, now)?.ok_or_else(gone)?
            }
            Finish::Ready(_) => {
                return Err(refuse(
                    ErrorKind::PreconditionFailed,
                    "A part was sent again meanwhile: finish once more.",
                ));
            }
        };
        let etag = parts_etag(&ready.parts);
        let transaction = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_error(&e))?;
        let old = self.set_blob(
            &upload.resource,
            &upload.key,
            &upload.file,
            ready.size,
            upload.content_type.as_deref(),
            &upload.metadata,
            now,
            &etag,
        )?;
        self.conn()
            .execute(
                "UPDATE upload SET done = ?2 WHERE id = ?1",
                params![upload.id, etag],
            )
            .and_then(|_| {
                self.conn().execute(
                    "DELETE FROM upload_part WHERE upload = ?1",
                    params![upload.id],
                )
            })
            .map_err(|e| store_error(&e))?;
        transaction.commit().map_err(|e| store_error(&e))?;
        if let Some(old) = old {
            self.disk().remove(&old);
        }
        Ok(self
            .describe(&upload.resource, &upload.key)?
            .unwrap_or(Value::Null))
    }

    pub(crate) fn abort_upload(
        &self,
        id: &str,
        resource: Option<&str>,
        now: &str,
    ) -> Result<bool, HostError> {
        match self.upload(id, resource, now)? {
            Some(upload) if !upload.done => {
                self.forget_upload(id, Some(&upload.file))?;
                Ok(true)
            }
            _ => Ok(false),
        }
    }

    /// Forgets a few uploads whose time is over.
    fn forget_expired(&self, now: &str) -> Result<(), HostError> {
        let expired: Vec<(String, Option<String>)> = self
            .conn()
            .prepare(
                "SELECT id, CASE WHEN done IS NULL THEN file END FROM upload WHERE expires_at <= ?1 LIMIT 20",
            )
            .and_then(|mut statement| {
                statement
                    .query_map(params![now], |row| Ok((row.get(0)?, row.get(1)?)))?
                    .collect()
            })
            .map_err(|e| store_error(&e))?;
        for (id, file) in expired {
            self.forget_upload(&id, file.as_deref())?;
        }
        Ok(())
    }

    fn forget_upload(&self, id: &str, file: Option<&str>) -> Result<(), HostError> {
        self.conn()
            .execute("DELETE FROM upload_part WHERE upload = ?1", params![id])
            .and_then(|_| {
                self.conn()
                    .execute("DELETE FROM upload WHERE id = ?1", params![id])
            })
            .map_err(|e| store_error(&e))?;
        if let Some(file) = file {
            self.disk().remove(file);
        }
        Ok(())
    }

    fn must_be_new(&self, resource: &str, key: &str) -> Result<(), HostError> {
        match self.describe(resource, key)? {
            None => Ok(()),
            Some(_) => Err(refuse(
                ErrorKind::PreconditionFailed,
                format!("The blob `{key}` already exists."),
            )),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_grow_with_the_file() {
        assert_eq!(part_bytes_for(None), 8 * MIB);
        assert_eq!(part_bytes_for(Some(10_000 * 8 * MIB)), 8 * MIB);
        assert_eq!(part_bytes_for(Some(10_000 * 8 * MIB + 1)), 9 * MIB);
    }
}
