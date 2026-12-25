//! What the host keeps of each run of an app (a request, a job, a queue message): its log, what it
//! asked of the host, how long it took, and its errors grouped; and counters by minute and hour.
//! The host measures, the app only adds its own lines (`telemetry.write`). The cloud hosts keep
//! the same in `packages/host-core/src/telemetry.ts`; `fixtures/telemetry/store.json` holds both
//! to the same answers.
//!
//! Kept in a file of its own beside the host's store: a log is neither backed up nor chained, and
//! writing one never waits for the app's data. Nothing here fails a call: what cannot be written
//! is lost.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};

use rusqlite::types::Value as Sql;
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};

use crate::clock::{Clock, format_timestamp};

/// The file of an app's runs, in the folder of its host.
pub const TELEMETRY_FILE: &str = "telemetry.sqlite";

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
CREATE TABLE IF NOT EXISTS run (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, person TEXT, ok INTEGER NOT NULL, level INTEGER NOT NULL, bytes INTEGER NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS run_at ON run (at);
CREATE TABLE IF NOT EXISTS error_group (fingerprint TEXT PRIMARY KEY, type TEXT NOT NULL, message TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL, frame TEXT, count INTEGER NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL, first_version TEXT NOT NULL, last_version TEXT NOT NULL, last_run TEXT NOT NULL, stack TEXT);
CREATE TABLE IF NOT EXISTS metric (step TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (step, at));
";

const MINUTE: i64 = 60_000;
const HOUR: i64 = 3_600_000;
const DAY: i64 = 86_400_000;

/// How long, and how much, one app keeps.
const KEEP_RUNS_MS: i64 = 14 * DAY;
const KEEP_RUNS_BYTES: i64 = 64 * 1_048_576;
const KEEP_MINUTES_MS: i64 = 2 * DAY;
const KEEP_HOURS_MS: i64 = 90 * DAY;
const KEEP_ERRORS_MS: i64 = 90 * DAY;
const KEEP_ERRORS: i64 = 500;

/// Old rows are looked for at most this often, or once this much was written.
const SWEEP_MS: i64 = HOUR;
const SWEEP_BYTES: usize = 8 * 1_048_576;
/// The counters are written at most this often.
const FLUSH_MS: i64 = 1000;
/// Runs held in memory: those going on, and those just ended that wait for their log.
const HELD: usize = 64;
/// The upper bounds of the histogram of durations; one more bucket takes the rest.
const BOUNDS: [f64; 10] = [
    10.0, 25.0, 50.0, 100.0, 250.0, 500.0, 1000.0, 2500.0, 5000.0, 10_000.0,
];
/// Different names kept in one minute or hour; past them, `other`.
const NAMES: usize = 200;
const LEVELS: [&str; 4] = ["debug", "info", "warn", "error"];

// `TELEMETRY_LIMITS` of the contract.
/// Lines, and spans, in one `telemetry.write`.
pub(crate) const BATCH: usize = 256;
const TEXT_BYTES: usize = 8192;
const COUNTS: usize = 50;
const RUN_LINES: usize = 1000;
const RUN_SPANS: usize = 500;
const RUN_CALLS: usize = 200;
const RUN_BYTES: usize = 262_144;
const PAGE_BYTES: usize = 1_048_576;

/// The parts of a field's name that say its value is not for a log.
const HIDDEN: [&str; 10] = [
    "password",
    "passwd",
    "secret",
    "token",
    "authorization",
    "cookie",
    "api_key",
    "apikey",
    "api-key",
    "private_key",
];

/// What the host knows of a run when it starts it.
#[derive(Debug, Clone, Default)]
pub struct RunStart {
    pub id: String,
    /// `request`, `api`, `mcp`, `bridge`, `cron`, `timer` or `queue`.
    pub kind: &'static str,
    pub name: String,
    pub path: Option<String>,
    pub person: Option<String>,
}

impl RunStart {
    /// A request to the app, named by what it is, never by what a client typed: names stay few.
    #[must_use]
    pub fn request(id: impl Into<String>, path: &str, person: Option<String>) -> Self {
        let (kind, name) = match path.strip_prefix("/api/") {
            Some(name) if is_operation(name) => ("api", name),
            Some(_) => ("api", "unknown"),
            None if path == "/mcp" => ("mcp", "mcp"),
            None => ("request", "page"),
        };
        Self {
            id: id.into(),
            kind,
            name: name.to_owned(),
            path: Some(path.chars().take(512).collect()),
            person,
        }
    }
}

fn is_operation(name: &str) -> bool {
    name.len() <= 100
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

/// An error nobody expected.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct AppError {
    #[serde(rename = "type")]
    pub kind: String,
    pub message: String,
    pub stack: Option<String>,
}

/// How a run ended.
#[derive(Debug, Clone, Default)]
pub struct RunEnd {
    /// The HTTP status, when the run has one.
    pub status: Option<u16>,
    /// Whether it did its work; by default, a status under 500 and no error.
    pub ok: Option<bool>,
    /// What the platform saw fail (the app stopped, no answer in time).
    pub error: Option<AppError>,
}

/// A call the app made to its host.
#[derive(Debug, Clone)]
pub struct HostCallSeen {
    pub op: String,
    pub target: Option<String>,
    /// When it started, in milliseconds.
    pub at: i64,
    pub ms: f64,
    pub error: Option<&'static str>,
    pub detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Line {
    level: String,
    message: String,
    at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    fields: Option<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Seen {
    op: String,
    target: Option<String>,
    start: Value,
    ms: Value,
    error: Option<String>,
    detail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Span {
    name: String,
    start: Value,
    ms: Value,
    ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Failure {
    fingerprint: String,
    #[serde(rename = "type")]
    kind: String,
    message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Run {
    id: String,
    /// In milliseconds.
    at: i64,
    kind: String,
    name: String,
    path: Option<String>,
    person: Option<String>,
    version: String,
    status: Option<u16>,
    ok: bool,
    ms: Option<Value>,
    dropped: usize,
    bytes: usize,
    error: Option<Failure>,
    stack: Option<String>,
    lines: Vec<Line>,
    calls: Vec<Seen>,
    spans: Vec<Span>,
}

/// Runs, errors, the sum and the longest of their durations, and the histogram.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Load(u64, u64, f64, f64, Vec<u64>);

impl Load {
    fn one(ms: f64, ok: bool) -> Self {
        let at = BOUNDS.iter().position(|bound| ms <= *bound);
        let at = at.unwrap_or(BOUNDS.len());
        let buckets = (0..=BOUNDS.len()).map(|i| u64::from(i == at)).collect();
        Self(1, u64::from(!ok), round(ms), round(ms), buckets)
    }

    fn add(&mut self, more: &Self) {
        self.0 += more.0;
        self.1 += more.1;
        self.2 += more.2;
        self.3 = self.3.max(more.3);
        self.4.resize(BOUNDS.len() + 1, 0);
        for (into, n) in self.4.iter_mut().zip(&more.4) {
            *into += n;
        }
    }

    /// The duration under which `percent` of the runs ended: the top of its bucket.
    fn percentile(&self, percent: u64) -> Value {
        if self.0 == 0 {
            return Value::Null;
        }
        let wanted = (self.0 * percent).div_ceil(100);
        let mut seen = 0;
        for (i, count) in self.4.iter().enumerate() {
            seen += count;
            if seen >= wanted {
                return number(BOUNDS.get(i).copied().unwrap_or(self.3).min(self.3));
            }
        }
        number(self.3)
    }

    fn view(&self) -> Map<String, Value> {
        let mut view = Map::new();
        view.insert("runs".to_owned(), json!(self.0));
        view.insert("errors".to_owned(), json!(self.1));
        view.insert("p50".to_owned(), self.percentile(50));
        view.insert("p95".to_owned(), self.percentile(95));
        view
    }
}

/// The counters of a minute or an hour: runs by kind and name, host calls by op, the app's own.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Bucket {
    r: BTreeMap<String, Load>,
    c: BTreeMap<String, (u64, u64, f64)>,
    u: BTreeMap<String, f64>,
}

impl Bucket {
    fn merge(&mut self, more: &Self) {
        for (key, load) in &more.r {
            let known = if self.r.contains_key(key) || self.r.len() < NAMES {
                key.clone()
            } else {
                format!("{}/other", key.split('/').next().unwrap_or_default())
            };
            self.r.entry(known).or_default().add(load);
        }
        for (op, (n, errors, ms)) in &more.c {
            let sum = self.c.entry(op.clone()).or_default();
            sum.0 += n;
            sum.1 += errors;
            sum.2 += ms;
        }
        for (name, n) in &more.u {
            if self.u.contains_key(name) || self.u.len() < NAMES {
                *self.u.entry(name.clone()).or_default() += n;
            }
        }
    }

    fn counts(&self) -> Value {
        let counts = self.u.iter().map(|(name, n)| (name.clone(), number(*n)));
        Value::Object(counts.collect())
    }
}

fn round(ms: f64) -> f64 {
    (ms * 10.0).round() / 10.0
}

/// A number as JavaScript writes it: `40`, not `40.0`.
fn number(n: f64) -> Value {
    #[expect(
        clippy::cast_possible_truncation,
        reason = "only a whole number under 2^53 is written as an integer"
    )]
    if n.fract() == 0.0 && n.abs() < 9_007_199_254_740_992.0 {
        json!(n as i64)
    } else {
        json!(n)
    }
}

#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds of one run, far below 2^52"
)]
fn since(start: i64, at: i64) -> Value {
    number((at - start).max(0) as f64)
}

fn iso(ms: i64) -> String {
    jiff::Timestamp::from_millisecond(ms)
        .map(format_timestamp)
        .unwrap_or_default()
}

fn millis(at: &str) -> Option<i64> {
    let at: jiff::Timestamp = at.parse().ok()?;
    Some(at.as_millisecond())
}

fn head(text: &str, chars: usize) -> String {
    text.chars().take(chars).collect()
}

/// The first place in the app's code a stack names.
fn frame_of(stack: Option<&str>) -> Option<String> {
    stack?
        .lines()
        .find_map(|line| line.trim().strip_prefix("at "))
        .map(|frame| head(frame, 300))
}

/// Two messages that differ by an id or a number are the same error.
fn without_ids(message: &str) -> String {
    let mut out = String::new();
    let mut word = String::new();
    let close = |word: &mut String, out: &mut String| {
        if word.contains(|c: char| c.is_ascii_digit()) {
            out.push('#');
        } else {
            out.push_str(word);
        }
        word.clear();
    };
    for c in message.chars().take(200) {
        if c.is_ascii_alphanumeric() || matches!(c, '_' | '-') {
            word.push(c);
        } else {
            close(&mut word, &mut out);
            out.push(c);
        }
    }
    close(&mut word, &mut out);
    out
}

/// The same type, in the same run, at the same function (else with the same message).
fn fingerprint_of(run: &Run, error: &AppError, frame: Option<&str>) -> String {
    let function = frame
        .map(|f| f.strip_prefix("async ").unwrap_or(f))
        .and_then(|f| f.split_once(" ("))
        .map(|(function, _)| function)
        // An error of the framework (a refused statement) always comes from the same place in it:
        // its message says which one it is.
        .filter(|f| *f != "<anonymous>" && error.kind != "StackforgeError");
    let place = function.map_or_else(|| without_ids(&error.message), |f| format!("at {f}"));
    let text = [
        error.kind.as_str(),
        run.kind.as_str(),
        run.name.as_str(),
        &place,
    ]
    .join("\n");
    Sha256::digest(text.as_bytes())
        .iter()
        .take(6)
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The runs of one app. `Send + Sync`: the front, the jobs and the host's own calls all write.
pub struct Telemetry {
    inner: Mutex<Inner>,
}

struct Inner {
    conn: Connection,
    clock: Clock,
    version: String,
    /// Oldest first.
    held: Vec<Run>,
    /// Values the host gave the app from the Vault: never written in a log.
    secrets: Vec<String>,
    pending: BTreeMap<i64, Bucket>,
    flushed: i64,
    swept: i64,
    written: usize,
}

impl std::fmt::Debug for Telemetry {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Telemetry")
    }
}

impl Telemetry {
    pub fn memory(clock: Clock, version: &str) -> Result<Self, rusqlite::Error> {
        Self::on(Connection::open_in_memory()?, clock, version)
    }

    pub fn file(path: &Path, clock: Clock, version: &str) -> Result<Self, rusqlite::Error> {
        Self::on(Connection::open(path)?, clock, version)
    }

    /// The runs kept in the folder of a host, to read them (`stackforge logs`), whether that host
    /// runs or not. An app that never ran there has nothing to say.
    ///
    /// # Errors
    /// When the file cannot be opened.
    pub fn read_folder(dir: &Path) -> Result<Self, rusqlite::Error> {
        let path = dir.join(TELEMETRY_FILE);
        if path.is_file() {
            Self::file(&path, Clock::System, "")
        } else {
            Self::memory(Clock::System, "")
        }
    }

    /// Answers one of the four ops that read it (`admin.logs.*`, `admin.metrics.get`,
    /// `admin.errors.list`), for Administration and for the CLI.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn answer(&self, op: &str, args: &Value) -> Result<Value, rusqlite::Error> {
        match op {
            "admin.logs.search" => self.search(args),
            "admin.logs.run" => Ok(json!({ "detail": self.run(str_of(args, "run"))? })),
            "admin.metrics.get" => self.metrics(args),
            _ => Ok(json!({ "errors": self.errors()? })),
        }
    }

    /// The requests that came in the last minute: of the person who made the most, and in all.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn last_minute(&self) -> Result<(i64, i64), rusqlite::Error> {
        let inner = self.lock();
        inner.conn.query_row(
            "SELECT coalesce(max(CASE WHEN person IS NOT NULL THEN n END), 0), coalesce(sum(n), 0)
             FROM (SELECT person, count(*) AS n FROM run
                   WHERE at > ?1 AND kind IN ('request', 'api', 'mcp', 'bridge') GROUP BY person)",
            [inner.now() - MINUTE],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
    }

    fn on(conn: Connection, clock: Clock, version: &str) -> Result<Self, rusqlite::Error> {
        conn.execute_batch(SCHEMA)?;
        Ok(Self {
            inner: Mutex::new(Inner {
                conn,
                clock,
                version: version.to_owned(),
                held: Vec::new(),
                secrets: Vec::new(),
                pending: BTreeMap::new(),
                flushed: 0,
                swept: 0,
                written: 0,
            }),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn now(&self) -> i64 {
        self.lock().now()
    }

    /// A run starts.
    pub fn open(&self, start: &RunStart) {
        let mut inner = self.lock();
        let run = inner.start(start);
        inner.hold(run);
    }

    /// A run ends, `ms` after it started: kept, counted, and its error grouped.
    pub fn close(&self, start: &RunStart, end: &RunEnd, ms: f64) {
        self.lock().close(start, end, ms);
    }

    /// A call the app made to the host, in the run `id`.
    pub fn call(&self, id: Option<&str>, seen: HostCallSeen) {
        self.lock().call(id, seen);
    }

    /// A secret the host gave the app: taken out of everything written from now on.
    pub fn hide(&self, secret: &str) {
        // A short one is a word: hiding it would only make the log unreadable.
        if secret.len() < 8 {
            return;
        }
        let mut inner = self.lock();
        // As a multi-line key is often logged one line at a time.
        let lines = secret.lines().filter(|line| line.trim().len() >= 16);
        for value in std::iter::once(secret).chain(lines) {
            if !inner.secrets.iter().any(|known| known == value) {
                inner.secrets.push(value.to_owned());
            }
        }
    }

    /// Adds what the app wrote (`telemetry.write`, already checked) to the run `id`; returns how
    /// much was left out.
    pub fn write(&self, id: Option<&str>, batch: &Value) -> usize {
        self.lock().write(id, batch)
    }

    /// `admin.logs.search`: a page of runs, with their lines.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn search(&self, filter: &Value) -> Result<Value, rusqlite::Error> {
        self.lock().search(filter)
    }

    /// `admin.logs.run`: one run in full, or null.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn run(&self, id: &str) -> Result<Value, rusqlite::Error> {
        let found = self.lock().load(id)?;
        Ok(found.map_or(Value::Null, |(cursor, run)| {
            json!({
                "run": view(cursor, &run),
                "calls": run.calls,
                "spans": run.spans,
                "stack": run.stack,
            })
        }))
    }

    /// `admin.metrics.get`: how much the app runs, how fast, how often it fails.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn metrics(&self, filter: &Value) -> Result<Value, rusqlite::Error> {
        self.lock().metrics(filter)
    }

    /// `admin.errors.list`: the errors, the same ones grouped, the latest first.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn errors(&self) -> Result<Value, rusqlite::Error> {
        self.lock().errors()
    }

    /// Writes the counters waiting in memory: the runtime calls it every second or so, since an
    /// app that went quiet has no next run to do it.
    pub fn flush(&self) {
        self.lock().flush();
    }

    /// Whether an app may be told of a call: not of its own log, nor of its first hello.
    pub(crate) fn counts(op: &str) -> bool {
        !matches!(op, "telemetry.write" | "host.hello")
    }
}

impl Drop for Inner {
    fn drop(&mut self) {
        self.flush();
        let going_on = std::mem::take(&mut self.held);
        for run in going_on.iter().filter(|run| run.ms.is_none()) {
            self.save(run);
        }
    }
}

impl Inner {
    fn now(&self) -> i64 {
        match &self.clock {
            Clock::Fixed(at) => millis(at).unwrap_or_default(),
            Clock::System => jiff::Timestamp::now().as_millisecond(),
        }
    }

    fn start(&self, start: &RunStart) -> Run {
        Run {
            id: start.id.clone(),
            at: self.now(),
            kind: start.kind.to_owned(),
            name: start.name.clone(),
            path: start.path.clone(),
            person: start.person.clone(),
            version: self.version.clone(),
            status: None,
            ok: true,
            ms: None,
            dropped: 0,
            bytes: 0,
            error: None,
            stack: None,
            lines: Vec::new(),
            calls: Vec::new(),
            spans: Vec::new(),
        }
    }

    /// Keeps a run at hand; the oldest leaves, written if it never ended.
    fn hold(&mut self, run: Run) {
        self.held.retain(|held| held.id != run.id);
        self.held.push(run);
        if self.held.len() > HELD {
            let oldest = self.held.remove(0);
            if oldest.ms.is_none() {
                self.save(&oldest);
            }
        }
    }

    /// The run `id`, taken from those held or read back.
    fn take(&mut self, id: &str) -> Option<Run> {
        match self.held.iter().position(|run| run.id == id) {
            Some(at) => Some(self.held.remove(at)),
            None => self.load(id).ok().flatten().map(|(_, run)| run),
        }
    }

    fn load(&self, id: &str) -> Result<Option<(i64, Run)>, rusqlite::Error> {
        let row: Option<(i64, String)> = self
            .conn
            .query_row("SELECT seq, body FROM run WHERE id = ?1", [id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })
            .optional()?;
        Ok(row.and_then(|(seq, body)| Some((seq, serde_json::from_str(&body).ok()?))))
    }

    #[expect(
        clippy::cast_possible_truncation,
        reason = "the milliseconds of one run, as a time to go back"
    )]
    fn close(&mut self, start: &RunStart, end: &RunEnd, ms: f64) {
        let mut run = self.take(&start.id).unwrap_or_else(|| {
            // The host started again meanwhile: the run is known by its end only.
            let mut run = self.start(start);
            run.at -= ms.ceil() as i64;
            run
        });
        // Counted once, even when the end is told twice.
        if run.ms.is_some() {
            return;
        }
        run.status = end.status;
        run.ms = Some(number(round(ms)));
        if let Some(error) = &end.error {
            self.fail(&mut run, error);
        }
        run.ok = end
            .ok
            .unwrap_or(end.status.unwrap_or(200) < 500 && run.error.is_none());
        self.count(&Bucket {
            r: BTreeMap::from([(format!("{}/{}", run.kind, run.name), Load::one(ms, run.ok))]),
            ..Bucket::default()
        });
        self.save(&run);
        self.hold(run);
    }

    fn call(&mut self, id: Option<&str>, seen: HostCallSeen) {
        let failed = u64::from(seen.error.is_some());
        self.count(&Bucket {
            c: BTreeMap::from([(seen.op.clone(), (1, failed, round(seen.ms)))]),
            ..Bucket::default()
        });
        let detail = seen
            .detail
            .as_deref()
            .map(|detail| self.hidden(&head(detail, 200)));
        let Some(run) = id.and_then(|id| self.held.iter_mut().find(|run| run.id == id)) else {
            return;
        };
        if run.calls.len() >= RUN_CALLS {
            run.dropped += 1;
            return;
        }
        run.calls.push(Seen {
            op: seen.op,
            target: seen.target,
            start: since(run.at, seen.at),
            ms: number(round(seen.ms)),
            error: seen.error.map(str::to_owned),
            detail,
        });
    }

    fn write(&mut self, id: Option<&str>, batch: &Value) -> usize {
        let list = |key: &str| {
            batch
                .get(key)
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or_default()
        };
        let (lines, spans) = (list("lines"), list("spans"));
        let mut dropped = 0;
        if let Some(counts) = batch.get("counts").and_then(Value::as_object)
            && !counts.is_empty()
        {
            dropped += counts.len().saturating_sub(COUNTS);
            let kept = counts.iter().take(COUNTS);
            self.count(&Bucket {
                u: kept
                    .map(|(name, n)| (name.clone(), n.as_f64().unwrap_or_default()))
                    .collect(),
                ..Bucket::default()
            });
        }
        let Some(id) = id else {
            return dropped + lines.len() + spans.len();
        };
        let known = self.take(id);
        let unseen = known.is_none();
        let mut run = known.unwrap_or_else(|| {
            self.start(&RunStart {
                id: id.to_owned(),
                kind: "request",
                name: "unknown".to_owned(),
                ..RunStart::default()
            })
        });
        for line in lines {
            let kept = self.line(line);
            let bytes = serde_json::to_string(&kept).map_or(0, |text| text.len());
            if run.lines.len() >= RUN_LINES || run.bytes + bytes > RUN_BYTES {
                dropped += 1;
                continue;
            }
            run.bytes += bytes;
            run.lines.push(kept);
        }
        for span in spans {
            if run.spans.len() >= RUN_SPANS {
                dropped += 1;
                continue;
            }
            let at = str_of(span, "at");
            run.spans.push(Span {
                name: self.hidden(str_of(span, "name")),
                start: since(run.at, millis(at).unwrap_or(run.at)),
                ms: number(round(
                    span.get("ms").and_then(Value::as_f64).unwrap_or_default(),
                )),
                ok: span.get("ok").and_then(Value::as_bool).unwrap_or(true),
            });
        }
        run.dropped += dropped;
        let error = batch
            .get("error")
            .and_then(|error| AppError::deserialize(error).ok());
        if let Some(error) = error.filter(|_| run.error.is_none()) {
            self.fail(&mut run, &error);
            // Told after the end of a run that looked fine: it was not.
            if run.ms.is_some() && run.ok {
                run.ok = false;
                let load = Load(0, 1, 0.0, 0.0, vec![0; BOUNDS.len() + 1]);
                self.count(&Bucket {
                    r: BTreeMap::from([(format!("{}/{}", run.kind, run.name), load)]),
                    ..Bucket::default()
                });
            }
        }
        // A run going on is written when it ends, and before that only once it lasts: `logs
        // --follow` shows a long job as it goes. One the host did not see start may never be told
        // to end.
        if unseen || run.ms.is_some() || self.now() - run.at >= 2000 {
            self.save(&run);
        }
        // Once it has its log, no need to hold it any more.
        if run.ms.is_none() {
            self.hold(run);
        }
        dropped
    }

    /// Writes a run, as the latest: whoever follows the log sees what was added to it.
    fn save(&mut self, run: &Run) {
        let Ok(body) = serde_json::to_string(run) else {
            return;
        };
        let lines = run
            .lines
            .iter()
            .filter_map(|line| LEVELS.iter().position(|level| *level == line.level))
            .filter_map(|level| i64::try_from(level).ok())
            .max()
            .unwrap_or(-1);
        let level = if run.ok && run.error.is_none() {
            lines
        } else {
            3
        };
        let bytes = i64::try_from(body.len()).unwrap_or(i64::MAX);
        let _lost = self.conn.execute(
            "INSERT OR REPLACE INTO run (id, at, kind, name, person, ok, level, bytes, body) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            params![run.id, run.at, run.kind, run.name, run.person, run.ok, level, bytes, body],
        );
        self.written += body.len();
        if self.now() - self.swept >= SWEEP_MS || self.written >= SWEEP_BYTES {
            self.sweep();
        }
    }

    /// Groups an error with the same ones, and marks its run.
    fn fail(&self, run: &mut Run, raw: &AppError) {
        let error = AppError {
            kind: self.hidden(&raw.kind),
            message: self.hidden(&raw.message),
            stack: raw.stack.as_deref().map(|stack| self.hidden(stack)),
        };
        let frame = frame_of(error.stack.as_deref());
        let fingerprint = fingerprint_of(run, &error, frame.as_deref());
        let now = self.now();
        let _lost = self.conn.execute(
            "INSERT INTO error_group (fingerprint, type, message, kind, name, frame, count, first_at, last_at, first_version, last_version, last_run, stack)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1, ?7, ?7, ?8, ?8, ?9, ?10)
             ON CONFLICT (fingerprint) DO UPDATE SET count = count + 1, message = excluded.message,
               frame = excluded.frame, last_at = excluded.last_at, last_version = excluded.last_version,
               last_run = excluded.last_run, stack = excluded.stack",
            params![fingerprint, error.kind, error.message, run.kind, run.name, frame, now, run.version, run.id, error.stack],
        );
        run.stack = error.stack;
        run.error = Some(Failure {
            fingerprint,
            kind: error.kind,
            message: error.message,
        });
    }

    fn count(&mut self, more: &Bucket) {
        let now = self.now();
        let minute = now.div_euclid(MINUTE) * MINUTE;
        self.pending.entry(minute).or_default().merge(more);
        if now - self.flushed >= FLUSH_MS {
            self.flush();
        }
    }

    fn flush(&mut self) {
        self.flushed = self.now();
        if self.pending.is_empty() {
            return;
        }
        let waiting = std::mem::take(&mut self.pending);
        let _lost = self.write_counters(&waiting);
    }

    fn write_counters(&mut self, waiting: &BTreeMap<i64, Bucket>) -> Result<(), rusqlite::Error> {
        let transaction = self.conn.transaction()?;
        for (minute, more) in waiting {
            let hour = minute.div_euclid(HOUR) * HOUR;
            for (step, at) in [("minute", *minute), ("hour", hour)] {
                let known: Option<String> = transaction
                    .query_row(
                        "SELECT body FROM metric WHERE step = ?1 AND at = ?2",
                        params![step, at],
                        |row| row.get(0),
                    )
                    .optional()?;
                let mut bucket: Bucket = known
                    .and_then(|body| serde_json::from_str(&body).ok())
                    .unwrap_or_default();
                bucket.merge(more);
                let body = serde_json::to_string(&bucket).unwrap_or_default();
                transaction.execute(
                    "INSERT OR REPLACE INTO metric (step, at, body) VALUES (?1, ?2, ?3)",
                    params![step, at, body],
                )?;
            }
        }
        transaction.commit()
    }

    /// Forgets what is too old, or too much.
    fn sweep(&mut self) {
        let now = self.now();
        self.swept = now;
        self.written = 0;
        for (sql, value) in [
            ("DELETE FROM run WHERE at < ?1", now - KEEP_RUNS_MS),
            (
                "DELETE FROM run WHERE seq <= (SELECT max(seq) FROM (SELECT seq, sum(bytes) OVER (ORDER BY seq DESC) AS total FROM run) WHERE total > ?1)",
                KEEP_RUNS_BYTES,
            ),
            (
                "DELETE FROM metric WHERE step = 'minute' AND at < ?1",
                now - KEEP_MINUTES_MS,
            ),
            (
                "DELETE FROM metric WHERE step = 'hour' AND at < ?1",
                now - KEEP_HOURS_MS,
            ),
            (
                "DELETE FROM error_group WHERE last_at < ?1",
                now - KEEP_ERRORS_MS,
            ),
            (
                "DELETE FROM error_group WHERE fingerprint NOT IN (SELECT fingerprint FROM error_group ORDER BY last_at DESC LIMIT ?1)",
                KEEP_ERRORS,
            ),
        ] {
            let _kept = self.conn.execute(sql, [value]);
        }
    }

    // What never goes in a log.

    fn line(&self, line: &Value) -> Line {
        let fields = line
            .get("fields")
            .map(|fields| self.clean(fields, ""))
            .filter(|fields| fields.as_object().is_some_and(|f| !f.is_empty()))
            .map(|fields| {
                if fields.to_string().len() > TEXT_BYTES {
                    json!({ "truncated": true })
                } else {
                    fields
                }
            });
        Line {
            level: str_of(line, "level").to_owned(),
            message: self.hidden(str_of(line, "message")),
            at: str_of(line, "at").to_owned(),
            fields,
        }
    }

    fn hidden(&self, text: &str) -> String {
        self.secrets.iter().fold(text.to_owned(), |text, secret| {
            if text.contains(secret) {
                text.replace(secret, "[secret]")
            } else {
                text
            }
        })
    }

    fn clean(&self, value: &Value, key: &str) -> Value {
        match value {
            Value::String(text) => {
                let name = key.to_lowercase();
                if HIDDEN.iter().any(|part| name.contains(part)) {
                    json!("[hidden]")
                } else {
                    json!(self.hidden(text))
                }
            }
            Value::Array(items) => items.iter().map(|item| self.clean(item, key)).collect(),
            Value::Object(fields) => fields
                .iter()
                .map(|(name, value)| (name.clone(), self.clean(value, name)))
                .collect(),
            other => other.clone(),
        }
    }

    // Reading.

    fn search(&self, filter: &Value) -> Result<Value, rusqlite::Error> {
        let text = |key: &str| filter.get(key).and_then(Value::as_str);
        let int = |key: &str| filter.get(key).and_then(Value::as_i64);
        let mut wanted: Vec<(&str, Sql)> = Vec::new();
        if let Some(level) = text("level") {
            let level = LEVELS.iter().position(|known| *known == level);
            let level = level.and_then(|l| i64::try_from(l).ok()).unwrap_or(3);
            wanted.push(("level >= ?", Sql::Integer(level)));
        }
        if filter.get("failed").and_then(Value::as_bool) == Some(true) {
            wanted.push(("ok = ?", Sql::Integer(0)));
        }
        for (key, sql) in [
            ("kind", "kind = ?"),
            ("name", "name = ?"),
            ("person", "person = ?"),
        ] {
            if let Some(value) = text(key) {
                wanted.push((sql, Sql::Text(value.to_owned())));
            }
        }
        if let Some(value) = text("text") {
            // The body is JSON: what is looked for is written as JSON writes it.
            let written = json!(value).to_string();
            let inside = written.trim_start_matches('"');
            let inside = inside.strip_suffix('"').unwrap_or(inside);
            wanted.push((
                "instr(lower(body), lower(?)) > 0",
                Sql::Text(inside.to_owned()),
            ));
        }
        for (key, sql) in [("since", "at >= ?"), ("until", "at < ?")] {
            if let Some(at) = text(key).and_then(millis) {
                wanted.push((sql, Sql::Integer(at)));
            }
        }
        for (key, sql) in [("after", "seq > ?"), ("before", "seq < ?")] {
            if let Some(cursor) = int(key) {
                wanted.push((sql, Sql::Integer(cursor)));
            }
        }
        let limit = int("limit").unwrap_or(50);
        let conditions: Vec<&str> = wanted.iter().map(|(sql, _)| *sql).collect();
        let sql = format!(
            "SELECT seq, bytes, body FROM run {}{} ORDER BY seq {} LIMIT ?",
            if conditions.is_empty() { "" } else { "WHERE " },
            conditions.join(" AND "),
            if int("after").is_some() {
                "ASC"
            } else {
                "DESC"
            },
        );
        let values = wanted
            .into_iter()
            .map(|(_, value)| value)
            .chain([Sql::Integer(limit + 1)]);
        let mut statement = self.conn.prepare(&sql)?;
        let mut rows = statement.query(params_from_iter(values))?;
        let limit = usize::try_from(limit).unwrap_or(50);
        let mut runs = Vec::new();
        let mut bytes = 0;
        let mut more = false;
        while let Some(row) = rows.next()? {
            bytes += usize::try_from(row.get::<_, i64>(1)?).unwrap_or_default();
            if runs.len() >= limit || (!runs.is_empty() && bytes > PAGE_BYTES) {
                more = true;
                break;
            }
            if let Ok(run) = serde_json::from_str::<Run>(&row.get::<_, String>(2)?) {
                runs.push(view(row.get(0)?, &run));
            }
        }
        Ok(json!({ "runs": runs, "more": more }))
    }

    fn metrics(&mut self, filter: &Value) -> Result<Value, rusqlite::Error> {
        self.flush();
        let text = |key: &str| filter.get(key).and_then(Value::as_str);
        let step = text("step").unwrap_or("hour");
        let (size, back) = if step == "minute" {
            (MINUTE, HOUR)
        } else {
            (HOUR, DAY)
        };
        let now = self.now();
        let from = text("since").and_then(millis).unwrap_or(now - back);
        let until = text("until").and_then(millis).unwrap_or(now + 1);
        let mut statement = self.conn.prepare(
            "SELECT at, body FROM metric WHERE step = ?1 AND at >= ?2 AND at < ?3 ORDER BY at",
        )?;
        let rows = statement
            .query_map(params![step, from.div_euclid(size) * size, until], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut all = Bucket::default();
        let mut total = Load::default();
        let mut points = Vec::new();
        for (at, body) in rows {
            let bucket: Bucket = serde_json::from_str(&body).unwrap_or_default();
            all.merge(&bucket);
            let mut load = Load::default();
            for one in bucket.r.values() {
                load.add(one);
            }
            total.add(&load);
            let mut point = load.view();
            point.insert("at".to_owned(), json!(iso(at)));
            point.insert("counts".to_owned(), bucket.counts());
            points.push(Value::Object(point));
        }
        // The most used first; the maps are in the order of their names, which a stable sort keeps.
        let mut names: Vec<_> = all.r.iter().collect();
        names.sort_by_key(|(_, load)| std::cmp::Reverse(load.0));
        let names: Vec<Value> = names
            .into_iter()
            .map(|(key, load)| {
                let (kind, name) = key.split_once('/').unwrap_or(("request", key));
                let mut one = load.view();
                one.insert("kind".to_owned(), json!(kind));
                one.insert("name".to_owned(), json!(name));
                Value::Object(one)
            })
            .collect();
        let mut calls: Vec<_> = all.c.iter().collect();
        calls.sort_by_key(|(_, (count, _, _))| std::cmp::Reverse(*count));
        #[expect(
            clippy::cast_precision_loss,
            reason = "a mean of durations, shown rounded"
        )]
        let calls: Vec<Value> = calls
            .into_iter()
            .map(|(op, (count, errors, ms))| {
                let mean = number(round(ms / (*count).max(1) as f64));
                json!({ "op": op, "count": count, "errors": errors, "ms": mean })
            })
            .collect();
        Ok(json!({
            "step": step,
            "points": points,
            "total": total.view(),
            "names": names,
            "calls": calls,
            "counts": all.counts(),
        }))
    }

    fn errors(&self) -> Result<Value, rusqlite::Error> {
        let mut statement = self.conn.prepare(
            "SELECT fingerprint, type, message, kind, name, frame, count, first_at, last_at, first_version, last_version, last_run, stack
             FROM error_group ORDER BY last_at DESC, fingerprint LIMIT 200",
        )?;
        let rows = statement.query_map([], |row| {
            Ok(json!({
                "fingerprint": row.get::<_, String>(0)?,
                "type": row.get::<_, String>(1)?,
                "message": row.get::<_, String>(2)?,
                "kind": row.get::<_, String>(3)?,
                "name": row.get::<_, String>(4)?,
                "frame": row.get::<_, Option<String>>(5)?,
                "count": row.get::<_, i64>(6)?,
                "first_at": iso(row.get(7)?),
                "last_at": iso(row.get(8)?),
                "first_version": row.get::<_, String>(9)?,
                "last_version": row.get::<_, String>(10)?,
                "last_run": row.get::<_, String>(11)?,
                "stack": row.get::<_, Option<String>>(12)?,
            }))
        })?;
        rows.collect::<Result<Vec<_>, _>>().map(Value::Array)
    }
}

fn str_of<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn view(cursor: i64, run: &Run) -> Value {
    json!({
        "id": run.id,
        "cursor": cursor,
        "at": iso(run.at),
        "kind": run.kind,
        "name": run.name,
        "path": run.path,
        "person": run.person,
        "version": run.version,
        "status": run.status,
        "ok": run.ok,
        "ms": run.ms,
        "lines": run.lines,
        "dropped": run.dropped,
        "error": run.error,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const KINDS: [&str; 10] = [
        "request", "api", "mcp", "bridge", "cron", "timer", "queue", "webhook", "mail", "workflow",
    ];

    fn start_of(value: &Value) -> RunStart {
        let text = |key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
        RunStart {
            id: text("id").unwrap(),
            kind: KINDS
                .into_iter()
                .find(|kind| Some(*kind) == value["kind"].as_str())
                .unwrap(),
            name: text("name").unwrap(),
            path: text("path"),
            person: text("person"),
        }
    }

    fn at(start: i64, ms: i64) -> Clock {
        Clock::Fixed(iso(start + ms))
    }

    /// The same steps give the same answers as `packages/host-core` (telemetry.test.ts).
    #[test]
    fn answers_as_the_shared_fixture_says() {
        let fixture: Value =
            serde_json::from_str(include_str!("../../../fixtures/telemetry/store.json")).unwrap();
        let start = millis(fixture["start"].as_str().unwrap()).unwrap();
        let telemetry = Telemetry::memory(at(start, 0), "1.2.0").unwrap();
        for step in fixture["steps"].as_array().unwrap() {
            let now = step["now"].as_i64().unwrap();
            telemetry.lock().clock = at(start, now);
            if let Some(run) = step.get("open") {
                telemetry.open(&start_of(run));
            }
            if let Some(secret) = step["hide"].as_str() {
                telemetry.hide(secret);
            }
            if let Some(call) = step.get("call") {
                let ms = call["ms"].as_f64().unwrap();
                telemetry.call(
                    call["run"].as_str(),
                    HostCallSeen {
                        op: call["op"].as_str().unwrap().to_owned(),
                        target: call["target"].as_str().map(str::to_owned),
                        at: start + now - i64::from(ms as i32),
                        ms,
                        error: call["error"].as_str().map(|_| "unavailable"),
                        detail: call["detail"].as_str().map(str::to_owned),
                    },
                );
            }
            if let Some(close) = step.get("close") {
                let end = &close["end"];
                telemetry.close(
                    &start_of(&close["run"]),
                    &RunEnd {
                        status: end["status"].as_u64().map(|s| u16::try_from(s).unwrap()),
                        ok: end["ok"].as_bool(),
                        error: end.get("error").map(|e| AppError::deserialize(e).unwrap()),
                    },
                    close["ms"].as_f64().unwrap(),
                );
            }
            if let Some(write) = step.get("write") {
                let dropped = telemetry.write(write["run"].as_str(), &write["batch"]);
                assert_eq!(json!(dropped), step["dropped"], "{step}");
            }
        }
        let reads = fixture["reads"].as_array().unwrap();
        assert!(reads.len() > 5);
        for read in reads {
            let args = read.get("args").cloned().unwrap_or_else(|| json!({}));
            let given = match read["read"].as_str().unwrap() {
                "search" => telemetry.search(&args),
                "run" => telemetry.run(args.as_str().unwrap()),
                "metrics" => telemetry.metrics(&args),
                _ => telemetry.errors(),
            }
            .unwrap();
            assert_eq!(given, read["gives"], "{} {args}", read["read"]);
        }
    }

    #[test]
    fn keeps_what_was_going_on_when_the_host_stops() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(TELEMETRY_FILE);
        let nothing = Telemetry::read_folder(dir.path()).unwrap();
        assert_eq!(nothing.errors().unwrap(), json!([]));
        let telemetry = Telemetry::file(&path, Clock::System, "1.0.0").unwrap();
        telemetry.open(&RunStart::request("r1", "/deals/42", None));
        let done = RunStart::request("r2", "/api/deals.move", Some("per_1".to_owned()));
        telemetry.close(&done, &RunEnd::default(), 12.0);
        telemetry.write(Some("r2"), &json!({ "counts": { "deals.moved": 1 } }));
        drop(telemetry);
        let again = Telemetry::read_folder(dir.path()).unwrap();
        assert_eq!(again.run("r1").unwrap()["run"]["ms"], Value::Null);
        assert_eq!(again.run("r1").unwrap()["run"]["name"], json!("page"));
        let metrics = again.metrics(&json!({ "step": "minute" })).unwrap();
        assert_eq!(metrics["total"]["runs"], json!(1));
        assert_eq!(metrics["counts"], json!({ "deals.moved": 1 }));
    }

    #[test]
    fn drops_what_is_past_the_limits_and_forgets_what_is_too_old() {
        let telemetry = Telemetry::memory(at(0, 0), "1").unwrap();
        let line =
            json!({ "level": "info", "message": "x".repeat(8000), "at": "1970-01-01T00:00:00Z" });
        let run = RunStart::request("old", "/", None);
        telemetry.open(&run);
        let dropped = telemetry.write(Some("old"), &json!({ "lines": vec![line; 40] }));
        assert!(dropped > 0);
        let error = AppError {
            kind: "E".to_owned(),
            message: "m".to_owned(),
            stack: None,
        };
        let failed = RunEnd {
            error: Some(error),
            ..RunEnd::default()
        };
        telemetry.close(&run, &failed, 1.0);
        let kept = telemetry.run("old").unwrap()["run"]["lines"]
            .as_array()
            .unwrap()
            .len();
        assert_eq!(kept, 40 - dropped);
        telemetry.lock().clock = at(0, KEEP_ERRORS_MS + HOUR);
        telemetry.close(
            &RunStart::request("new", "/", None),
            &RunEnd::default(),
            1.0,
        );
        let runs = telemetry.search(&json!({})).unwrap();
        assert_eq!(runs["runs"].as_array().unwrap().len(), 1);
        assert_eq!(telemetry.errors().unwrap(), json!([]));
    }
}
