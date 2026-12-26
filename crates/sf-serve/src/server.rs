//! What a server in production has beyond the apps: HTTPS, mail that leaves, and numbers for the
//! operator's monitoring. `stackforge serve`, on a computer, has none of it.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use axum::http::{StatusCode, header};
use axum::routing::get;
use serde_json::{Value, json};

use crate::acme::CertEvent;
use crate::backup::{BackupConfig, BackupEvent, Backups};
use crate::dev::DevEvent;
use crate::door::{Certs, Tls};
use crate::mail_server::ReceiveConfig;
use crate::revoke::RevocationEvent;
use crate::serve::{AppMetrics, IntegrityWatch, ServeEvent, metrics_text};
use crate::smtp::{MailEvent, MailQueue, SmtpConfig};

/// The production side of a server.
#[derive(Debug, Clone, Default)]
pub struct ServerConfig {
    /// This server's id (C9, `inst_…`): an Organization may have several. In its tickets, its
    /// status and its backups.
    pub instance: Option<String>,
    pub tls: Tls,
    /// The plain HTTP port beside HTTPS: the certificate authority's checks, and the redirect.
    pub plain_listen: Option<SocketAddr>,
    /// The operator's mail provider; `None` keeps mails as files, for a trial.
    pub mail: Option<SmtpConfig>,
    /// Where the apps receive mails; `None`: they receive none.
    pub receive: Option<ReceiveConfig>,
    /// Where `/metrics` and `/healthz` answer: this machine or a private network only.
    pub metrics_listen: Option<SocketAddr>,
    /// The program that confines each app (`stackforge`, for its `sandbox` command): its own
    /// files, the host, nothing else. `None` lets the apps' code reach what the server reaches.
    pub sandbox: Option<PathBuf>,
    /// Its backups; `None` makes none.
    pub backup: Option<BackupConfig>,
    /// Where Forgeron's revocation list is read; `None` leaves it to the operator. A server
    /// whose root names no revocation key reads nothing.
    pub revocations: Option<String>,
}

/// Something the server did, for its logs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ServerEvent {
    Mail(MailEvent),
    Certificate(CertEvent),
    Backup(BackupEvent),
    Revocations(RevocationEvent),
    Warning(String),
}

/// One server per state folder: two would run the same jobs twice. Freed when dropped, or by the
/// system when the process dies, however it dies.
#[derive(Debug)]
pub(crate) struct StateLock(#[expect(dead_code, reason = "held for its lock")] std::fs::File);

impl StateLock {
    pub(crate) fn take(state_dir: &Path) -> std::io::Result<Self> {
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(state_dir.join("server.lock"))?;
        match file.try_lock() {
            Ok(()) => Ok(Self(file)),
            Err(std::fs::TryLockError::WouldBlock) => Err(std::io::Error::new(
                std::io::ErrorKind::ResourceBusy,
                "another server already runs on this folder",
            )),
            Err(std::fs::TryLockError::Error(e)) => Err(e),
        }
    }
}

/// The answers of one app, by status class.
#[derive(Debug, Clone, Default)]
struct Answers {
    by_class: [u64; 5],
    ms: f64,
}

/// Counts what goes by in the server's events.
#[derive(Default)]
pub(crate) struct Traffic(Mutex<BTreeMap<String, Answers>>);

impl Traffic {
    pub(crate) fn see(&self, event: &ServeEvent) {
        if let ServeEvent::App {
            app,
            event: DevEvent::Served { status, ms, .. },
        } = event
        {
            let mut apps = self.0.lock().unwrap_or_else(PoisonError::into_inner);
            let answers = apps.entry(app.clone()).or_default();
            let class = usize::from(status / 100).saturating_sub(1);
            if let Some(count) = answers.by_class.get_mut(class) {
                *count = count.saturating_add(1);
            }
            answers.ms += ms;
        }
    }

    fn text(&self, out: &mut String) {
        let apps = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let _ok = writeln!(
            out,
            "# HELP stackforge_http_requests_total Requests answered, by status class.\n# TYPE stackforge_http_requests_total counter"
        );
        for (app, answers) in apps.iter() {
            for (class, count) in answers.by_class.iter().enumerate() {
                let _ok = writeln!(
                    out,
                    "stackforge_http_requests_total{{app=\"{app}\",code=\"{}xx\"}} {count}",
                    class + 1
                );
            }
        }
        let _ok = writeln!(
            out,
            "# HELP stackforge_http_request_milliseconds_total Time spent answering.\n# TYPE stackforge_http_request_milliseconds_total counter"
        );
        for (app, answers) in apps.iter() {
            let _ok = writeln!(
                out,
                "stackforge_http_request_milliseconds_total{{app=\"{app}\"}} {:.0}",
                answers.ms
            );
        }
    }
}

/// Everything the operator may look at, read when asked.
pub(crate) struct Gauges {
    pub instance: Option<String>,
    pub started: i64,
    pub apps: Box<dyn Fn() -> Vec<AppMetrics> + Send + Sync>,
    pub traffic: Arc<Traffic>,
    pub mail: Option<Arc<MailQueue>>,
    pub certs: Option<Arc<Certs>>,
    pub backups: Option<Arc<Backups>>,
    pub integrity: IntegrityWatch,
}

impl Gauges {
    /// The Prometheus text of `/metrics`.
    pub(crate) fn text(&self) -> String {
        let mut out = metrics_text(&(self.apps)());
        self.traffic.text(&mut out);
        let mut one = |name: &str, kind: &str, help: &str, lines: &[(String, i64)]| {
            let _ok = writeln!(out, "# HELP {name} {help}.\n# TYPE {name} {kind}");
            for (labels, value) in lines {
                let _ok = writeln!(out, "{name}{labels} {value}");
            }
        };
        one(
            "stackforge_start_time_seconds",
            "gauge",
            "When the server started",
            &[(String::new(), self.started)],
        );
        let status = self.integrity.current();
        one(
            "stackforge_runtime_modified",
            "gauge",
            "1 when the runtime is not the one its release says",
            &[(
                String::new(),
                i64::from(status == sf_host::Integrity::Modified),
            )],
        );
        if let Some(stats) = self.mail.as_ref().and_then(|m| m.stats().ok()) {
            let count = |n: u64| i64::try_from(n).unwrap_or(i64::MAX);
            one(
                "stackforge_mail",
                "gauge",
                "Mails of the last 30 days, by state",
                &[
                    ("{state=\"waiting\"}".to_owned(), count(stats.waiting)),
                    ("{state=\"sent\"}".to_owned(), count(stats.sent)),
                    ("{state=\"failed\"}".to_owned(), count(stats.failed)),
                ],
            );
        }
        if let Some(certs) = &self.certs {
            let lines: Vec<(String, i64)> = certs
                .expiries()
                .into_iter()
                .map(|(name, until)| (format!("{{name=\"{name}\"}}"), until))
                .collect();
            one(
                "stackforge_certificate_expiry_seconds",
                "gauge",
                "When each certificate ends",
                &lines,
            );
        }
        if let Some(backups) = &self.backups {
            let (last, bytes, failed) = backups.numbers();
            for (name, help, value) in [
                (
                    "stackforge_backup_last_success_timestamp_seconds",
                    "When the last good backup was made, 0 for never",
                    last,
                ),
                (
                    "stackforge_backup_size_bytes",
                    "The size of the last backup",
                    bytes,
                ),
                (
                    "stackforge_backup_failed",
                    "1 when the last try failed",
                    i64::from(failed),
                ),
            ] {
                one(name, "gauge", help, &[(String::new(), value)]);
            }
        }
        out
    }

    /// The same for `stackforge host status`.
    pub(crate) fn report(&self) -> Value {
        let apps: Vec<Value> = (self.apps)()
            .into_iter()
            .map(|a| {
                json!({
                    "app": a.app,
                    "running": a.slot.running,
                    "starts": a.slot.starts,
                    "start_failures": a.slot.start_failures,
                    "watchdog_kills": a.slot.watchdog_kills,
                    "exits": a.slot.exits,
                })
            })
            .collect();
        let mail = self
            .mail
            .as_ref()
            .and_then(|m| m.stats().ok().map(|s| (m, s)))
            .map(|(m, s)| {
                json!({
                    "from": m.from(), "waiting": s.waiting, "sent": s.sent, "failed": s.failed,
                    "last_error": s.last_error,
                })
            });
        json!({
            "instance": self.instance,
            "version": env!("CARGO_PKG_VERSION"),
            "started": self.started,
            "integrity": self.integrity.current().as_str(),
            "apps": apps,
            "mail": mail,
            "backup": self.backups.as_ref().map(|b| b.report()),
            "certificates": self.certs.as_ref().map(|c| c.expiries()),
        })
    }
}

/// `/metrics` for a Prometheus scraper, `/healthz` for a monitor.
pub(crate) fn router(gauges: Arc<Gauges>) -> axum::Router {
    let metrics = move || {
        let gauges = Arc::clone(&gauges);
        async move {
            let text = tokio::task::spawn_blocking(move || gauges.text()).await;
            match text {
                Ok(text) => (
                    StatusCode::OK,
                    [(header::CONTENT_TYPE, "text/plain; version=0.0.4")],
                    text,
                ),
                Err(_) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    [(header::CONTENT_TYPE, "text/plain")],
                    String::new(),
                ),
            }
        }
    };
    axum::Router::new()
        .route("/metrics", get(metrics))
        .route("/healthz", get(|| async { "ok" }))
}
