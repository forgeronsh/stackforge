//! The runs of an app, as its host keeps them (`stackforge logs`, `metrics`, `errors`): the
//! runtime opens one for each request it hands to the app and each job it calls it back for, and
//! closes it with how it ended. The app only adds its own lines.

use std::sync::Arc;
use std::time::Instant;

use sf_core::host::{Actor, ErrorKind};
use sf_front::{Ending, Handed, Limited, OnEnding, Runs};
use sf_host::{AppError, Host, RunEnd, RunStart, Telemetry};

/// A run going on.
pub(crate) struct OpenRun {
    telemetry: Arc<Telemetry>,
    start: RunStart,
    at: Instant,
}

impl OpenRun {
    pub(crate) fn begin(telemetry: &Arc<Telemetry>, start: RunStart) -> Self {
        telemetry.open(&start);
        Self {
            telemetry: Arc::clone(telemetry),
            start,
            at: Instant::now(),
        }
    }

    /// Writes the run to disk: a few lines of SQLite, off the async runtime's back.
    pub(crate) fn end(self, end: &RunEnd) {
        let ms = self.at.elapsed().as_secs_f64() * 1000.0;
        tokio::task::block_in_place(|| self.telemetry.close(&self.start, end, ms));
    }
}

/// Why the app gave no answer, as its errors list it.
pub(crate) fn stopped(why: &str) -> AppError {
    AppError {
        kind: "AppStopped".to_owned(),
        message: why.chars().take(8000).collect(),
        stack: None,
    }
}

/// The requests of an app's front, kept by the host that serves now (an installed app changes it
/// at each version, dev at each build).
pub(crate) struct HostRuns {
    host: Box<dyn Fn() -> Option<Arc<Host>> + Send + Sync>,
}

impl HostRuns {
    pub(crate) fn new(host: impl Fn() -> Option<Arc<Host>> + Send + Sync + 'static) -> Self {
        Self {
            host: Box::new(host),
        }
    }
}

impl Runs for HostRuns {
    fn admit(&self, actor: &Actor) -> Result<(), Limited> {
        let Some(host) = (self.host)() else {
            return Ok(());
        };
        match tokio::task::block_in_place(|| match actor {
            Actor::Anyone(visitor) | Actor::Guest(visitor) => host.take_visit(visitor),
            _ => host.take_request(actor.member()),
        }) {
            Err(error) if error.kind == ErrorKind::RateLimited => Err(Limited {
                retry_after: error.retry_after.unwrap_or(1),
                message: error.message,
            }),
            // A count that cannot be read keeps nobody out.
            _ => Ok(()),
        }
    }

    fn open(&self) -> Vec<String> {
        let Some(host) = (self.host)() else {
            return Vec::new();
        };
        tokio::task::block_in_place(|| host.open_to_anyone())
    }

    fn embeds(&self) -> Vec<String> {
        let Some(host) = (self.host)() else {
            return Vec::new();
        };
        tokio::task::block_in_place(|| host.embeds())
    }

    fn begin(&self, handed: &Handed<'_>) -> Option<OnEnding> {
        let host = (self.host)()?;
        let person = handed.actor.member().map(str::to_owned);
        let mut start = RunStart::request(handed.id, handed.path, person);
        if handed.by_bridge {
            start.kind = "bridge";
        }
        let run = OpenRun::begin(host.telemetry(), start);
        Some(Box::new(move |ending: Ending| {
            run.end(&RunEnd {
                status: ending.status,
                ok: None,
                error: ending.error.as_deref().map(stopped),
            });
        }))
    }
}
