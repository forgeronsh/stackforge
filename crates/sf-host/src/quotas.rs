//! What one app may use on this server, and what it used: requests by minute, calls outside, mail
//! recipients and jobs by day, and what it keeps. Nothing is limited until who runs the server
//! says so (`stackforge quotas`, Administration): the machine is theirs. `packages/host-core`
//! (`quotas.ts`) does the same on Forgeron Cloud, where the platform has its own ceilings.
//!
//! The settings are read at each use, from the host's store: a command sets them while the
//! server runs.

use std::collections::{BTreeMap, VecDeque};
use std::path::Path;
use std::sync::{Mutex, MutexGuard, PoisonError};

use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError};

use crate::clock::Clock;
use crate::store::Store;
use crate::telemetry::Telemetry;

/// Seconds in the window of the quotas counted by day.
pub(crate) const DAY: i64 = 86_400;

/// Each quota with its window in seconds; `None` for a size in bytes (`quotaWindows` of the
/// contract).
pub const QUOTAS: [(&str, Option<i64>); 9] = [
    ("requests_per_person", Some(60)),
    ("requests", Some(60)),
    ("visits", Some(DAY)),
    ("http_calls", Some(DAY)),
    ("mail_recipients", Some(DAY)),
    ("jobs", Some(DAY)),
    ("compute_seconds", Some(DAY)),
    ("database_bytes", None),
    ("file_bytes", None),
];

/// The apps an admin acts with, and the way to the others: a limit must never lock them out.
#[must_use]
pub fn is_unlimited(app_id: &str) -> bool {
    matches!(app_id, "forgeron.hub" | "forgeron.admin")
}

/// `2147483648` as `2 GB` (binary units, as the manifest writes them), one decimal at most.
fn size_text(bytes: i64) -> String {
    let mut unit = 1;
    let mut name = "bytes";
    for next in ["KB", "MB", "GB"] {
        if bytes < unit * 1024 {
            break;
        }
        unit *= 1024;
        name = next;
    }
    match bytes.saturating_mul(10) / unit % 10 {
        0 => format!("{} {name}", bytes / unit),
        tenth => format!("{}.{tenth} {name}", bytes / unit),
    }
}

/// An amount of a quota: `2 GB` for a size, `500` for a count.
#[must_use]
pub fn quota_amount(name: &str, amount: i64) -> String {
    match name {
        "database_bytes" | "file_bytes" => size_text(amount),
        _ => amount.to_string(),
    }
}

/// A quota in words: `500 mail recipients in 24 hours`.
#[must_use]
pub fn quota_text(name: &str, limit: i64) -> String {
    let limit = quota_amount(name, limit);
    match name {
        "requests_per_person" => format!("{limit} requests per minute for one person"),
        "requests" => format!("{limit} requests per minute"),
        "visits" => format!("{limit} requests of visitors in 24 hours"),
        "http_calls" => format!("{limit} calls outside in 24 hours"),
        "mail_recipients" => format!("{limit} mail recipients in 24 hours"),
        "jobs" => format!("{limit} jobs in 24 hours"),
        "compute_seconds" => format!("{limit} seconds of compute() in 24 hours"),
        "database_bytes" => format!("{limit} of database"),
        _ => format!("{limit} of files"),
    }
}

/// The app reached a quota counted over time.
pub(crate) fn limited(name: &str, limit: i64, retry_after: i64) -> HostError {
    HostError {
        retry_after: Some(u64::try_from(retry_after.max(1)).unwrap_or(1)),
        ..HostError::new(
            ErrorKind::RateLimited,
            format!("This app is limited to {}.", quota_text(name, limit)),
        )
    }
}

/// The app keeps as much as it may.
pub(crate) fn full(name: &str, limit: i64) -> HostError {
    HostError::new(
        ErrorKind::TooLarge,
        format!(
            "This app is full: it keeps at most {}. Reading and deleting still work.",
            quota_text(name, limit)
        ),
    )
}

/// The requests of one second.
struct Second {
    /// When (seconds) they have all left the minute.
    until: i64,
    all: i64,
    /// Of them, those of visitors of a public address.
    visitors: i64,
    people: BTreeMap<String, i64>,
}

impl Second {
    fn of(&self, person: &str) -> i64 {
        self.people.get(person).copied().unwrap_or_default()
    }
}

const PER_PERSON: &str = "requests_per_person";
const REQUESTS: &str = "requests";

/// What one visitor may ask in a minute, whatever a member may (`quotas.ts` has the same).
const VISITOR_REQUESTS: i64 = 120;

/// What may be asked in a minute; `None` without a limit.
#[derive(Clone, Copy)]
pub(crate) struct Limits {
    pub per_person: Option<i64>,
    pub all: Option<i64>,
}

/// A quota, its limit, and what one second counts for it.
type Check<'a> = (&'static str, Option<i64>, &'a dyn Fn(&Second) -> i64);

/// The requests of the last minute: in memory, as writing each one down would cost more than
/// serving it.
#[derive(Default)]
pub(crate) struct Minute(Mutex<VecDeque<Second>>);

impl Minute {
    fn lock(&self) -> MutexGuard<'_, VecDeque<Second>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Counts one request of `person` at `now` (seconds), or says why it is refused. Gives back
    /// what each limited quota is at.
    pub fn take(
        &self,
        person: &str,
        now: i64,
        limits: Limits,
    ) -> Result<Vec<(&'static str, i64)>, HostError> {
        self.count(
            person,
            false,
            now,
            &[
                (PER_PERSON, limits.per_person, &|s| s.of(person)),
                (REQUESTS, limits.all, &|s| s.all),
            ],
        )
    }

    /// [`Minute::take`] for a visitor nobody signed in. All of them take half of what the app may
    /// serve at most: the members keep the rest, whoever floods its public address.
    pub fn take_visit(
        &self,
        visitor: &str,
        now: i64,
        limits: Limits,
    ) -> Result<Vec<(&'static str, i64)>, HostError> {
        let own = limits.per_person.unwrap_or(VISITOR_REQUESTS);
        let half = limits.all.map(|all| (all + 1) / 2);
        self.count(
            visitor,
            true,
            now,
            &[
                (PER_PERSON, Some(own.min(VISITOR_REQUESTS)), &|s| {
                    s.of(visitor)
                }),
                (REQUESTS, half, &|s| s.visitors),
                (REQUESTS, limits.all, &|s| s.all),
            ],
        )
    }

    fn count(
        &self,
        who: &str,
        visitor: bool,
        now: i64,
        checks: &[Check<'_>],
    ) -> Result<Vec<(&'static str, i64)>, HostError> {
        let mut seconds = self.lock();
        while seconds.front().is_some_and(|s| s.until <= now) {
            seconds.pop_front();
        }
        let mut at = Vec::new();
        for (name, limit, count) in checks {
            let Some(limit) = *limit else { continue };
            let mut used: i64 = seconds.iter().map(count).sum();
            if used < limit {
                at.push((*name, used + 1));
                continue;
            }
            let free = seconds.iter().find_map(|s| {
                used -= count(s);
                (used < limit).then_some(s.until)
            });
            return Err(limited(name, limit, free.unwrap_or(now + 60) - now));
        }
        let until = now + 61;
        if seconds.back().is_none_or(|s| s.until != until) {
            seconds.push_back(Second {
                until,
                all: 0,
                visitors: 0,
                people: BTreeMap::new(),
            });
        }
        if let Some(last) = seconds.back_mut() {
            last.all += 1;
            last.visitors += i64::from(visitor);
            *last.people.entry(who.to_owned()).or_default() += 1;
        }
        Ok(at)
    }
}

fn internal(error: impl std::fmt::Display) -> HostError {
    HostError::new(
        ErrorKind::Internal,
        format!("The quotas cannot be read: {error}"),
    )
}

fn store_of(data: &Path) -> Result<Store, HostError> {
    Store::file(&data.join("host.sqlite")).map_err(internal)
}

/// The bytes a database file holds, free pages left out.
fn size_of(path: &Path) -> Result<i64, rusqlite::Error> {
    crate::database::size(&rusqlite::Connection::open(path)?)
}

/// The latest `limit` mails of the app whose host keeps its data in `data`, sent and received,
/// never their content. The server may be running.
///
/// # Errors
/// When the data cannot be read.
pub fn read_mails(data: &Path, limit: u32) -> Result<Value, HostError> {
    store_of(data)?.mail_log(limit)
}

/// Every quota of the app whose host keeps its data in `data`, with what it used
/// (`admin.quotas.get`). The server may be running.
///
/// # Errors
/// When the data cannot be read.
pub fn read_quotas(data: &Path) -> Result<Vec<Value>, HostError> {
    let store = store_of(data)?;
    let now = Clock::System.now();
    let (person, all) = Telemetry::read_folder(data)
        .and_then(|telemetry| telemetry.last_minute())
        .map_err(internal)?;
    let mut databases = 0;
    if let Ok(files) = std::fs::read_dir(data.join("db")) {
        for file in files.flatten() {
            if file.path().extension().is_some_and(|e| e == "sqlite") {
                databases += size_of(&file.path()).map_err(internal)?;
            }
        }
    }
    QUOTAS
        .iter()
        .map(|(name, window)| {
            let used = match *name {
                "requests_per_person" => person,
                "requests" => all,
                "database_bytes" => databases,
                "file_bytes" => store.blob_bytes()?,
                name => store.rate_used(&key(name), &now)?,
            };
            Ok(json!({
                "name": name,
                "limit": store.quota(name)?,
                "ceiling": null,
                "used": used,
                "window_seconds": window,
            }))
        })
        .collect()
}

/// Limits the app whose host keeps its data in `data`; `None` takes the limit away
/// (`admin.quotas.set`). A server that runs follows it at once.
///
/// # Errors
/// When there is no such quota, or the data cannot be written.
pub fn set_quota(data: &Path, name: &str, limit: Option<i64>) -> Result<(), HostError> {
    if !QUOTAS.iter().any(|(known, _)| *known == name) || limit.is_some_and(|l| l < 0) {
        return Err(HostError::new(
            ErrorKind::PreconditionFailed,
            format!("There is no quota `{name}`, or its limit is under zero."),
        ));
    }
    store_of(data)?.set_quota(name, limit)
}

/// The host's own counter of a quota: an app cannot name it in `rate.take`.
pub(crate) fn key(name: &str) -> String {
    format!("host:{name}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_sizes_as_the_manifest_writes_them() {
        assert_eq!(quota_text("file_bytes", 20 << 30), "20 GB of files");
        assert_eq!(quota_text("database_bytes", 1536), "1.5 KB of database");
        assert_eq!(quota_text("database_bytes", 12), "12 bytes of database");
    }

    #[test]
    fn a_minute_refuses_a_person_then_the_app_and_says_how_long() {
        let minute = Minute::default();
        let limits = Limits {
            per_person: Some(2),
            all: Some(3),
        };
        assert!(minute.take("ada", 100, limits).is_ok());
        assert!(minute.take("ada", 110, limits).is_ok());
        let refused = minute.take("ada", 120, limits).unwrap_err();
        assert_eq!(refused.kind, ErrorKind::RateLimited);
        // The first one leaves the minute at 161.
        assert_eq!(refused.retry_after, Some(41));
        assert!(minute.take("bob", 120, limits).is_ok());
        let refused = minute.take("eve", 121, limits).unwrap_err();
        assert!(refused.message.contains("3 requests per minute"));
        assert!(minute.take("ada", 161, limits).is_ok());
        let none = Limits {
            per_person: None,
            all: Some(0),
        };
        assert_eq!(
            minute.take("ada", 161, none).unwrap_err().retry_after,
            Some(60)
        );
    }

    #[test]
    fn visitors_leave_the_members_half_of_the_app() {
        let minute = Minute::default();
        let limits = Limits {
            per_person: None,
            all: Some(5),
        };
        for visitor in ["v_1", "v_2", "v_3"] {
            assert!(minute.take_visit(visitor, 100, limits).is_ok());
        }
        assert!(minute.take_visit("v_4", 100, limits).is_err());
        assert!(minute.take("ada", 100, limits).is_ok());
        assert!(minute.take("ada", 100, limits).is_ok());
        assert!(minute.take("ada", 100, limits).is_err());

        // Without any limit of the admin's, one visitor still has theirs.
        let (minute, none) = (
            Minute::default(),
            Limits {
                per_person: None,
                all: None,
            },
        );
        for _ in 0..VISITOR_REQUESTS {
            assert!(minute.take_visit("v_1", 100, none).is_ok());
        }
        assert!(minute.take_visit("v_1", 100, none).is_err());
        assert!(minute.take_visit("v_2", 100, none).is_ok());
    }
}
