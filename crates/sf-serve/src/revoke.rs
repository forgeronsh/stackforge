//! How a server learns what Forgeron revoked (C9): it reads the signed list every fifteen
//! minutes, or its operator brings the file. A live version that stands on something revoked
//! keeps serving, unless a stop order pauses it, and the admins are told by mail.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use chrono::{DateTime, Utc};
use serde_json::{Value, json};
use sf_host::{Outside as _, OutsideRequest};
use sf_install::{Refusal, revocations};

use crate::floor::Floor;
use crate::install::LiveApp;
use crate::outside::Network;
use crate::sign_in::{Org, now};
use crate::trust::ServerTrust;

const EVERY: Duration = Duration::from_secs(15 * 60);
/// How often a pause whose time came is looked for.
const PAUSES_EVERY: Duration = Duration::from_secs(30);
/// Without a reading for this long, the log says so, and again each time it passes.
const SILENCE: i64 = 86_400;
const LIST_BYTES: u64 = 8 * 1024 * 1024;

/// A live version that stands on something Forgeron revoked.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Flagged {
    pub app: String,
    pub version: String,
    /// `malware`, `vulnerability`, `key-compromise`, …
    pub reason: String,
    /// Whether Forgeron stopped it: nothing of it runs.
    pub paused: bool,
}

impl Flagged {
    fn json(&self) -> Value {
        json!({ "app": self.app, "version": self.version, "reason": self.reason, "paused": self.paused })
    }
}

/// What the server says of the revocation list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RevocationEvent {
    /// A newer list is held, and the live versions it takes down.
    Received {
        sequence: u64,
        flagged: Vec<Flagged>,
    },
    /// Nothing read for a day or more.
    Silent { hours: i64, error: String },
}

#[derive(Debug)]
struct Reading {
    /// Unix seconds of the last answer; the server's start before the first one.
    good: i64,
    told: i64,
    error: Option<String>,
}

pub(crate) struct Revoker {
    trust: Arc<ServerTrust>,
    floor: Arc<Floor>,
    org: Option<Arc<Org>>,
    /// Where the list is read; `None` leaves it to the operator.
    url: Option<String>,
    /// Whether the root names a key that signs the list: without one, no list counts.
    listens: bool,
    reading: Mutex<Reading>,
    tell: Box<dyn Fn(RevocationEvent) + Send + Sync>,
}

impl Revoker {
    pub(crate) fn new(
        trust: Arc<ServerTrust>,
        floor: Arc<Floor>,
        org: Option<Arc<Org>>,
        url: Option<String>,
        tell: impl Fn(RevocationEvent) + Send + Sync + 'static,
    ) -> Self {
        let root = serde_json::to_value(&trust.policy().root).unwrap_or_default();
        let signs = |a: &Value| a.get("role").is_some_and(|role| role == "revocation");
        let listens = root
            .get("authorities")
            .and_then(Value::as_array)
            .is_some_and(|all| all.iter().any(signs));
        Self {
            trust,
            floor,
            org,
            url,
            listens,
            reading: Mutex::new(Reading {
                good: now(),
                told: now(),
                error: None,
            }),
            tell: Box::new(tell),
        }
    }

    /// Takes a newer list, flags the live versions it takes down, and tells the admins.
    /// It blocks.
    ///
    /// # Errors
    /// The refusal of the list.
    pub(crate) fn take(&self, envelope: &Value) -> Result<Value, Refusal> {
        let installed: Vec<_> = self
            .floor
            .installed
            .all()
            .into_iter()
            .map(|(app, live)| {
                let before = live.live().map(|v| self.trust.stops(&v));
                (app, live, before.unwrap_or_default())
            })
            .collect();
        let (sequence, held) = self.trust.receive(envelope, clock())?;
        let entries = self.trust.revoked();
        let mut flagged = Vec::new();
        for (app, live, before) in &installed {
            let version = live.live();
            let stops = version.as_ref().map(|v| self.trust.stops(v));
            let stopped = stops.is_some_and(|now| now.difference(before).next().is_some());
            // Stopped first, told after.
            self.settle(live);
            if let Some((version, entry)) = live.flag_revoked(&held, &entries, stopped) {
                flagged.push(Flagged {
                    app: app.clone(),
                    version,
                    reason: entry.reason.to_string(),
                    paused: live.stopped_by_forgeron(),
                });
            }
        }
        if let (Some(org), false) = (&self.org, flagged.is_empty()) {
            org.warn_admins("Forgeron revoked an app you use", &letter(&flagged));
        }
        let answer = json!({
            "sequence": sequence,
            "flagged": flagged.iter().map(Flagged::json).collect::<Vec<_>>(),
        });
        (self.tell)(RevocationEvent::Received { sequence, flagged });
        Ok(answer)
    }

    fn settle(&self, live: &LiveApp) {
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            live.settle_pause(&handle);
        }
    }

    /// Stops the apps whose owner's time ran out, and starts again those that could not.
    pub(crate) async fn watch_pauses(self: Arc<Self>) {
        let mut every = tokio::time::interval(PAUSES_EVERY);
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            let me = Arc::clone(&self);
            let _done = tokio::task::spawn_blocking(move || {
                for live in me.floor.installed.all().values() {
                    me.settle(live);
                }
            })
            .await;
        }
    }

    /// Reads the list once. It blocks.
    fn read(&self, url: &str) -> Result<(), String> {
        let reply = Network::within(Duration::from_secs(30), LIST_BYTES)
            .call(&OutsideRequest {
                url: url.to_owned(),
                method: "GET".to_owned(),
                headers: vec![("accept".to_owned(), "application/json".to_owned())],
                body: None,
            })
            .map_err(|e| e.message)?;
        match reply.status {
            200 => {}
            // Forgeron has revoked nothing yet.
            404 => return Ok(()),
            status => return Err(format!("{url} answered {status}")),
        }
        let envelope = serde_json::from_slice(&reply.body)
            .map_err(|_| format!("{url} did not answer with a list"))?;
        match self.take(&envelope) {
            // The one held already.
            Err(refusal) if refusal.code == "SF6010" => Ok(()),
            Err(refusal) => Err(format!("{} {}", refusal.code, refusal.message)),
            Ok(_) => Ok(()),
        }
    }

    /// Notes how a reading went; what to tell when there was none for too long.
    fn note(&self, read: Result<(), String>, now: i64) -> Option<RevocationEvent> {
        let mut reading = self.reading.lock().unwrap_or_else(PoisonError::into_inner);
        match read {
            Ok(()) => {
                (reading.good, reading.told, reading.error) = (now, now, None);
                None
            }
            Err(error) => {
                reading.error = Some(error.clone());
                if now.saturating_sub(reading.told) < SILENCE {
                    return None;
                }
                reading.told = now;
                let hours = now.saturating_sub(reading.good) / 3600;
                Some(RevocationEvent::Silent { hours, error })
            }
        }
    }

    /// Reads the list now, then every fifteen minutes.
    pub(crate) async fn run(self: Arc<Self>) {
        let Some(url) = self.url.clone().filter(|_| self.listens) else {
            return;
        };
        let mut every = tokio::time::interval(EVERY);
        every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            every.tick().await;
            let (me, url) = (Arc::clone(&self), url.clone());
            let read = tokio::task::spawn_blocking(move || me.read(&url))
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
            if let Some(event) = self.note(read, now()) {
                (self.tell)(event);
            }
        }
    }

    /// For `/v1/server`; `null` when the root names no key that signs a list. It blocks.
    pub(crate) fn report(&self) -> Value {
        if !self.listens {
            return Value::Null;
        }
        let list = self.trust.list();
        let entries = list.as_ref().map_or(&[][..], |l| l.entries.as_slice());
        let mut live = Vec::new();
        for (app, installed) in &self.floor.installed.all() {
            let (state, _) = installed.versions();
            let current = state.current.as_ref();
            if let Some((release, entry)) =
                current.and_then(|r| Some((r, revocations::revocation_of(r, entries)?)))
            {
                let flagged = Flagged {
                    app: app.clone(),
                    version: release.version.clone(),
                    reason: entry.reason.to_string(),
                    paused: installed.stopped_by_forgeron(),
                };
                live.push(flagged.json());
            }
        }
        let reading = self.reading.lock().unwrap_or_else(PoisonError::into_inner);
        json!({
            "sequence": list.as_ref().map_or(0, |l| l.sequence.get()),
            "issued": list.as_ref().map(|l| l.issued_at.timestamp()),
            "stale": list.as_ref().is_some_and(|l| revocations::stale(l, clock())),
            "error": reading.error,
            "live": live,
        })
    }
}

fn clock() -> DateTime<Utc> {
    DateTime::from_timestamp(now(), 0).unwrap_or_default()
}

fn letter(flagged: &[Flagged]) -> String {
    let lines = |paused: bool| -> String {
        flagged
            .iter()
            .filter(|f| f.paused == paused)
            .map(|f| format!("- {} {} ({})\n", f.app, f.version, f.reason))
            .collect()
    };
    let mut text = String::new();
    let (stopped, revoked) = (lines(true), lines(false));
    if !stopped.is_empty() {
        text.push_str(&format!(
            "Forgeron paused these apps, which are dangerous as they are:\n\n{stopped}\nNothing of them runs; their data is kept. Install another version: the app runs again at once. `stackforge host status` says where each stands.\n\n"
        ));
    }
    if !revoked.is_empty() {
        text.push_str(&format!(
            "Forgeron revoked something these apps stand on:\n\n{revoked}\nThey keep running, but this version can no longer be installed. Update each app, or remove it from the server.\n"
        ));
    }
    text
}
