//! `stackforge logs`, `metrics` and `errors`: what an app did, as its host keeps it; `quotas`:
//! what it may use; `embeds`: the sites that may show it. The same
//! commands read the project's own `stackforge dev`, an app of a server on this computer
//! (`--state`) and an app of an Organization on Forgeron Cloud (`--org`, `--cloud`).

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use serde_json::{Map, Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_host::Telemetry;
use sf_term::{Paint, Term, pad};

use crate::cli::{
    EmbedsArgs, ErrorsArgs, InstanceArg, LogsArgs, MetricsArgs, QuotasArgs, WhereArgs,
};
use crate::codes;
use crate::deploy::Cloud;
use crate::failure::Failure;
use crate::project::Project;

/// How often `--follow` asks for what is new: a file here, a request there.
const EVERY_LOCAL: Duration = Duration::from_millis(300);
const EVERY_CLOUD: Duration = Duration::from_secs(2);
/// The most runs one page holds.
const PAGE: u64 = 200;

/// Where the log of the app is.
pub(crate) enum Source {
    Folder(PathBuf),
    Cloud { cloud: Box<Cloud>, base: String },
}

impl Source {
    pub(crate) fn find(term: &Term, command: &str, at: &WhereArgs) -> Result<Self, Failure> {
        let project = || {
            let dir = at.dir.clone().unwrap_or_else(|| PathBuf::from("."));
            Project::find(&dir)
        };
        let header = |app: &str, place: &str| {
            term.header(
                command,
                &format!("{app} {place}"),
                json!({ "app": app, "where": place }),
            );
        };
        if at.cloud || at.org.is_some() || at.instance.is_some() {
            let app = match &at.app {
                Some(app) => app.clone(),
                None => project()?.id,
            };
            label(&app)?;
            let cloud = Cloud::new()?;
            let root = project().ok().map(|p| p.root);
            // The variable alone does not turn `stackforge logs` away from this computer.
            let instance = InstanceArg {
                instance: at
                    .instance
                    .clone()
                    .or_else(|| std::env::var("STACKFORGE_INSTANCE").ok()),
            };
            let org =
                crate::instance::target(&cloud, at.org.as_deref(), &instance, root.as_deref())?
                    .address;
            header(&app, &format!("in {org}"));
            return Ok(Self::Cloud {
                cloud: Box::new(cloud),
                base: format!("/v1/orgs/{org}/apps/{app}"),
            });
        }
        let (app, data) = if at.app.is_some() || at.state.is_some() {
            let app = match &at.app {
                Some(app) => app.clone(),
                None => project()?.short_name().to_owned(),
            };
            label(&app)?;
            let state = at
                .state
                .clone()
                .unwrap_or_else(|| PathBuf::from(".stackforge/serve"));
            let data = state.join("apps").join(&app).join("data");
            (app, data)
        } else {
            let project = project()?;
            let data = project.state_dir().join("dev").join("data");
            (project.id, data)
        };
        if !data.is_dir() {
            return Err(Failure::new(
                Finding::error(
                    codes::IO,
                    format!("{app} never ran here: there is no {}.", data.display()),
                )
                .help("run it with `stackforge dev`; for an app of a server, pass its name and --state <folder>; on Forgeron Cloud, pass --cloud"),
            ));
        }
        header(&app, &format!("in {}", data.display()));
        Ok(Self::Folder(data))
    }

    /// Answers one of the ops Administration reads the log with.
    fn read(&self, op: &str, args: &Value) -> Result<Value, Failure> {
        match self {
            Self::Folder(data) => Telemetry::read_folder(data)
                .and_then(|telemetry| telemetry.answer(op, args))
                .map_err(|e| {
                    Failure::new(Finding::error(
                        codes::IO,
                        format!("Cannot read the log in {}: {e}", data.display()),
                    ))
                }),
            Self::Cloud { cloud, base } => {
                let filter = encoded(&args.to_string());
                let run = args.get("run").and_then(Value::as_str).unwrap_or_default();
                cloud.get(&match op {
                    "admin.logs.search" => format!("{base}/logs?filter={filter}"),
                    "admin.logs.run" => format!("{base}/logs/{}", encoded(run)),
                    "admin.metrics.get" => format!("{base}/metrics?filter={filter}"),
                    _ => format!("{base}/errors"),
                })
            }
        }
    }

    /// Limits the app; `None`: no longer.
    fn limit(&self, name: &str, limit: Option<i64>) -> Result<(), Failure> {
        match self {
            Self::Folder(data) => {
                sf_host::set_quota(data, name, limit).map_err(|e| host_failed(&e))
            }
            Self::Cloud { cloud, base } => cloud
                .post_ok(
                    &format!("{base}/quotas"),
                    &json!({ "name": name, "limit": limit }),
                )
                .map(|_| ()),
        }
    }

    fn quotas(&self) -> Result<Vec<Value>, Failure> {
        match self {
            Self::Folder(data) => sf_host::read_quotas(data).map_err(|e| host_failed(&e)),
            Self::Cloud { cloud, base } => {
                Ok(list(&cloud.get(&format!("{base}/quotas"))?, "quotas").to_vec())
            }
        }
    }

    /// The sites that may show the app in a frame, once replaced by `set` when there is one.
    fn embeds(&self, set: Option<&[String]>) -> Result<Vec<String>, Failure> {
        match self {
            Self::Folder(data) => set
                .map_or_else(
                    || sf_host::read_embeds(data),
                    |sites| sf_host::set_embeds(data, sites),
                )
                .map_err(|e| host_failed(&e)),
            Self::Cloud { cloud, base } => {
                let path = format!("{base}/embeds");
                let found = match set {
                    Some(sites) => cloud.post_ok(&path, &json!({ "sites": sites }))?,
                    None => cloud.get(&path)?,
                };
                let sites = list(&found, "sites").iter().filter_map(Value::as_str);
                Ok(sites.map(str::to_owned).collect())
            }
        }
    }

    pub(crate) fn mails(&self, limit: u32) -> Result<Value, Failure> {
        match self {
            Self::Folder(data) => sf_host::read_mails(data, limit)
                .map(|mails| json!({ "mails": mails }))
                .map_err(|e| host_failed(&e)),
            Self::Cloud { cloud, base } => cloud.get(&format!("{base}/mails?limit={limit}")),
        }
    }

    fn every(&self) -> Duration {
        match self {
            Self::Folder(_) => EVERY_LOCAL,
            Self::Cloud { .. } => EVERY_CLOUD,
        }
    }
}

fn host_failed(error: &sf_core::host::HostError) -> Failure {
    Failure::new(Finding::error(codes::IO, error.message.clone()))
}

/// `http_calls=2000` or `file_bytes=5GB`: a quota and its limit.
fn setting(text: &str) -> Result<(&str, i64), Failure> {
    text.split_once('=')
        .and_then(|(name, limit)| {
            let digits = limit.trim_end_matches(|c: char| c.is_ascii_alphabetic());
            let unit: i64 = match limit.strip_prefix(digits)? {
                "" => 1,
                "KB" => 1024,
                "MB" => 1024 * 1024,
                "GB" => 1024 * 1024 * 1024,
                _ => return None,
            };
            let limit = digits.parse::<u32>().ok()?;
            Some((known(name).ok()?, i64::from(limit).checked_mul(unit)?))
        })
        .ok_or_else(|| {
            Failure::new(
                Finding::error(
                    codes::USAGE,
                    format!("`{text}` is not a quota and its limit."),
                )
                .help(format!(
                    "write http_calls=2000 or file_bytes=5GB, with one of {}",
                    names()
                )),
            )
        })
}

fn names() -> String {
    sf_host::QUOTAS.map(|(name, _)| name).join(", ")
}

fn known(name: &str) -> Result<&str, Failure> {
    if sf_host::QUOTAS.iter().any(|(known, _)| *known == name) {
        Ok(name)
    } else {
        Err(Failure::new(
            Finding::error(codes::USAGE, format!("There is no quota `{name}`."))
                .help(format!("one of {}", names())),
        ))
    }
}

/// The app names a folder or a part of an address: nothing else than a name or an id.
pub(crate) fn label(app: &str) -> Result<(), Failure> {
    let ok = app.starts_with(|c: char| c.is_ascii_lowercase() || c.is_ascii_digit())
        && app
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '-' | '.'))
        && !app.contains("..");
    if ok {
        Ok(())
    } else {
        Err(Failure::new(
            Finding::error(
                codes::BAD_NAME,
                format!("`{app}` is not the name of an app."),
            )
            .help("the first word of its address (`notes`), or its id (`moreau.notes`)"),
        ))
    }
}

/// Percent-encoded, for a part of an address.
pub(crate) fn encoded(text: &str) -> String {
    text.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
                char::from(b).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// `15m`, `2h`, `3d` ago, or a time as it is (RFC 3339).
fn when(text: &str) -> Result<String, Failure> {
    let split = text.len().saturating_sub(1);
    let ago = text
        .split_at_checked(split)
        .and_then(|(count, unit)| {
            let seconds = match unit {
                "s" => 1,
                "m" => 60,
                "h" => 3600,
                "d" => 86_400,
                _ => return None,
            };
            count.parse::<u32>().ok()?.checked_mul(seconds)
        })
        .and_then(|seconds| {
            jiff::Timestamp::now()
                .checked_sub(jiff::SignedDuration::from_secs(i64::from(seconds)))
                .ok()
        });
    let at = ago.or_else(|| text.parse::<jiff::Timestamp>().ok());
    at.map(|at| at.strftime("%Y-%m-%dT%H:%M:%SZ").to_string())
        .ok_or_else(|| {
            Failure::new(
                Finding::error(codes::USAGE, format!("`{text}` is not a time."))
                    .help("write 15m, 2h or 3d for a while ago, or 2026-12-24T10:00:00Z"),
            )
        })
}

pub(crate) fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

pub(crate) fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value
        .get(key)
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// What an app wrote, safe on a terminal: its control characters could move the cursor, or
/// write a line that looks like ours.
pub(crate) fn shown(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\t' => ' '.to_string(),
            c if c.is_control() => c.escape_default().to_string(),
            c => c.to_string(),
        })
        .collect()
}

/// A time of the log in the local zone.
pub(crate) fn local(at: &str, format: &str) -> String {
    at.parse::<jiff::Timestamp>().map_or_else(
        |_| at.to_owned(),
        |at| {
            at.to_zoned_datetime(jiff::tz::TimeZone::system())
                .strftime(format)
                .to_string()
        },
    )
}

fn ms(value: Option<&Value>) -> String {
    match value.and_then(Value::as_f64) {
        None => "…".to_owned(),
        Some(ms) if ms >= 10_000.0 => format!("{:.1} s", ms / 1000.0),
        Some(ms) if ms >= 10.0 => format!("{ms:.0} ms"),
        Some(ms) => format!("{ms:.1} ms"),
    }
}

/// An event of `--json`: what was read, under its name.
pub(crate) fn event(name: &str, value: &Value) -> Value {
    let mut event = Map::from_iter([("event".to_owned(), json!(name))]);
    if let Some(fields) = value.as_object() {
        event.extend(fields.clone());
    }
    Value::Object(event)
}

/// What of each run was already printed: a run comes back when more was added to it.
#[derive(Default)]
struct Printed {
    runs: HashMap<String, (usize, bool)>,
    last: String,
}

impl Printed {
    fn run(&mut self, term: &Term, run: &Value) {
        term.event(&event("run", run));
        if term.is_json() {
            return;
        }
        let p = term.paint();
        let id = text(run, "id").to_owned();
        let lines = list(run, "lines");
        let ended = run.get("ms").is_some_and(|ms| !ms.is_null());
        let known = self.runs.get(&id).copied();
        let (seen, told) = known.unwrap_or_default();
        if known.is_none() || (ended && !told) {
            term.line(&summary(p, run));
        } else if lines.len() > seen && self.last != id {
            term.line(&format!("  {}", p.dim(&format!("… {id}"))));
        }
        for line in lines.iter().skip(seen) {
            term.line(&log_line(p, line));
        }
        if let Some(error) = run.get("error").filter(|e| !e.is_null())
            && !told
            && ended
        {
            term.line(&format!(
                "             {} {}",
                p.red(&format!(
                    "{}: {}",
                    shown(text(error, "type")),
                    shown(text(error, "message"))
                )),
                p.dim(text(error, "fingerprint")),
            ));
        }
        self.runs.insert(id.clone(), (lines.len(), ended));
        self.last = id;
    }
}

fn summary(p: Paint, run: &Value) -> String {
    let status = run.get("status").and_then(Value::as_u64);
    let ended = run.get("ms").is_some_and(|ms| !ms.is_null());
    let ok = run.get("ok").and_then(Value::as_bool) != Some(false);
    let word = match (status, ended, ok) {
        (Some(status), _, _) => status.to_string(),
        (None, false, _) => "…".to_owned(),
        (None, true, true) => "ok".to_owned(),
        (None, true, false) => "failed".to_owned(),
    };
    let word = pad(&word, 7);
    let word = match (ok, status) {
        (false, _) => p.red(&word),
        (true, Some(400..)) => p.yellow(&word),
        (true, _) if ended => p.green(&word),
        (true, _) => p.dim(&word),
    };
    let name = match (text(run, "kind"), text(run, "path")) {
        ("request", path) if !path.is_empty() => path,
        _ => text(run, "name"),
    };
    let person = text(run, "person");
    format!(
        "  {}  {word}{}{} {}{}",
        p.dim(&local(text(run, "at"), "%m-%d %H:%M:%S")),
        pad(text(run, "kind"), 9),
        p.bold(&shown(name)),
        p.dim(&ms(run.get("ms"))),
        p.dim(&format!(
            "  {}{}",
            if person.is_empty() {
                String::new()
            } else {
                format!("{person}  ")
            },
            shown(text(run, "id"))
        )),
    )
}

fn log_line(p: Paint, line: &Value) -> String {
    let level = text(line, "level");
    let word = pad(level, 6);
    let word = match level {
        "error" => p.red(&word),
        "warn" => p.yellow(&word),
        "debug" => p.dim(&word),
        _ => p.cyan(&word),
    };
    let message = text(line, "message")
        .lines()
        .map(shown)
        .collect::<Vec<_>>()
        .join("\n                   ");
    let fields = line
        .get("fields")
        .filter(|f| !f.is_null())
        .map_or_else(String::new, |fields| {
            format!(" {}", p.dim(&shown(&fields.to_string())))
        });
    format!("             {word}{message}{fields}")
}

pub fn logs(term: &Term, args: &LogsArgs) -> Result<Exit, Failure> {
    let source = Source::find(term, "logs", &args.at)?;
    if let Some(run) = &args.run {
        return one(term, &source, run);
    }
    let mut filter = Map::new();
    for (key, value) in [
        ("level", &args.level),
        ("kind", &args.kind),
        ("name", &args.name),
        ("person", &args.person),
        ("text", &args.text),
    ] {
        if let Some(value) = value {
            filter.insert(key.to_owned(), json!(value));
        }
    }
    if args.failed {
        filter.insert("failed".to_owned(), json!(true));
    }
    for (key, value) in [("since", &args.since), ("until", &args.until)] {
        if let Some(value) = value {
            filter.insert(key.to_owned(), json!(when(value)?));
        }
    }
    let mut first = filter.clone();
    first.insert("limit".to_owned(), json!(args.limit));
    let page = source.read("admin.logs.search", &Value::Object(first))?;
    let mut printed = Printed::default();
    let mut cursor = 0;
    // The latest come first: a terminal reads down to now.
    let runs = list(&page, "runs");
    for run in runs.iter().rev() {
        printed.run(term, run);
        cursor = cursor.max(cursor_of(run));
    }
    let more = page.get("more").and_then(Value::as_bool) == Some(true);
    if !args.follow {
        if runs.is_empty() {
            term.line("  Nothing in the log for this.");
        } else {
            term.line("");
            if more {
                term.line(&format!(
                    "  {}",
                    term.paint().dim(
                        "There is more before: --limit, or --until with the first time above."
                    )
                ));
            }
            term.next(
                "stackforge logs --run <id>",
                "one run in full, with its calls to the host",
            );
        }
        return Ok(term.end(Exit::Done, json!({ "runs": runs.len(), "more": more })));
    }
    filter.insert("limit".to_owned(), json!(PAGE));
    loop {
        filter.insert("after".to_owned(), json!(cursor));
        let page = match source.read("admin.logs.search", &Value::Object(filter.clone())) {
            Ok(page) => page,
            // A network that comes back must not end what a person left running.
            Err(failure) if failure.finding.code.as_deref() == Some(codes::CLOUD_UNREACHABLE) => {
                std::thread::sleep(source.every());
                continue;
            }
            Err(failure) => return Err(failure),
        };
        for run in list(&page, "runs") {
            printed.run(term, run);
            cursor = cursor.max(cursor_of(run));
        }
        if page.get("more").and_then(Value::as_bool) != Some(true) {
            std::thread::sleep(source.every());
        }
    }
}

fn cursor_of(run: &Value) -> i64 {
    run.get("cursor").and_then(Value::as_i64).unwrap_or(0)
}

/// One run in full: its lines, its calls to the host and its spans, in the order they happened.
fn one(term: &Term, source: &Source, id: &str) -> Result<Exit, Failure> {
    let found = source.read("admin.logs.run", &json!({ "run": id }))?;
    let Some(detail) = found.get("detail").filter(|d| !d.is_null()) else {
        return Err(Failure::new(
            Finding::error(codes::USAGE, format!("There is no run `{id}` in the log."))
                .help("runs are kept 14 days; `stackforge logs` lists them with their id"),
        ));
    };
    term.event(&event("run-detail", detail));
    let p = term.paint();
    let run = detail.get("run").unwrap_or(&Value::Null);
    term.line(&summary(p, run));
    term.line(&format!(
        "             {}",
        p.dim(&format!("version {}", text(run, "version")))
    ));
    let start = text(run, "at").parse::<jiff::Timestamp>().ok();
    let mut rows: Vec<(f64, String)> = Vec::new();
    for line in list(run, "lines") {
        let at = text(line, "at").parse::<jiff::Timestamp>().ok();
        let after = start.zip(at).map_or(0.0, |(start, at)| {
            at.duration_since(start).as_secs_f64() * 1000.0
        });
        rows.push((after, log_line(p, line).trim_start().to_owned()));
    }
    let time = |value: &Value, key: &str| value.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    for call in list(detail, "calls") {
        let error = text(call, "error");
        rows.push((
            time(call, "start"),
            format!(
                "{} {} {}{} {}",
                p.bold(text(call, "op")),
                shown(text(call, "target")),
                p.dim(&ms(call.get("ms"))),
                if error.is_empty() {
                    String::new()
                } else {
                    p.red(&format!("  {error}"))
                },
                p.dim(&shown(text(call, "detail"))),
            ),
        ));
    }
    for span in list(detail, "spans") {
        let failed = span.get("ok").and_then(Value::as_bool) == Some(false);
        rows.push((
            time(span, "start"),
            format!(
                "{} {}{}",
                p.orange(&shown(text(span, "name"))),
                p.dim(&ms(span.get("ms"))),
                if failed {
                    p.red("  failed")
                } else {
                    String::new()
                },
            ),
        ));
    }
    rows.sort_by(|a, b| a.0.total_cmp(&b.0));
    term.line("");
    for (after, row) in rows {
        term.line(&format!(
            "  {}{row}",
            p.dim(&pad(&format!("+{after:.0} ms"), 11))
        ));
    }
    let dropped = run.get("dropped").and_then(Value::as_u64).unwrap_or(0);
    if dropped > 0 {
        term.line(&p.yellow(&format!(
            "  {dropped} more were left out: a run keeps so much."
        )));
    }
    if let Some(error) = run.get("error").filter(|e| !e.is_null()) {
        term.line("");
        term.line(&format!(
            "  {}",
            p.red(&format!(
                "{}: {}",
                shown(text(error, "type")),
                shown(text(error, "message"))
            ))
        ));
        stack(term, detail);
    }
    Ok(term.end(Exit::Done, json!({ "run": id })))
}

fn stack(term: &Term, of: &Value) {
    let p = term.paint();
    for line in text(of, "stack")
        .lines()
        .filter(|line| line.trim_start().starts_with("at ") || line.starts_with("Caused by"))
    {
        term.line(&format!("    {}", p.dim(&shown(line.trim()))));
    }
}

pub fn metrics(term: &Term, args: &MetricsArgs) -> Result<Exit, Failure> {
    let source = Source::find(term, "metrics", &args.at)?;
    let mut filter = Map::from_iter([("step".to_owned(), json!(args.by))]);
    for (key, value) in [("since", &args.since), ("until", &args.until)] {
        if let Some(value) = value {
            filter.insert(key.to_owned(), json!(when(value)?));
        }
    }
    let view = source.read("admin.metrics.get", &Value::Object(filter))?;
    term.event(&event("metrics", &view));
    let p = term.paint();
    let count = |value: &Value, key: &str| value.get(key).and_then(Value::as_u64).unwrap_or(0);
    let row = |first: &str, of: &Value| {
        let errors = count(of, "errors");
        let errors = pad(&errors.to_string(), 9);
        format!(
            "  {}{}{}{}{}",
            pad(first, 34),
            pad(&count(of, "runs").to_string(), 9),
            if count(of, "errors") > 0 {
                p.red(&errors)
            } else {
                p.dim(&errors)
            },
            pad(&ms(of.get("p50")), 10),
            ms(of.get("p95")),
        )
    };
    let total = view.get("total").unwrap_or(&Value::Null);
    let runs = count(total, "runs");
    if runs == 0 && list(&view, "calls").is_empty() {
        term.line("  The app did not run in this time.");
        return Ok(term.end(Exit::Done, json!({ "runs": 0 })));
    }
    term.line(&p.dim(&format!(
        "  {}{}{}{}95 of 100 under",
        pad("", 34),
        pad("runs", 9),
        pad("errors", 9),
        pad("half under", 10)
    )));
    for name in list(&view, "names") {
        term.line(&row(
            &format!("{} {}", text(name, "kind"), shown(text(name, "name"))),
            name,
        ));
    }
    term.line(&row("all", total));
    term.line("");
    let format = if args.by == "minute" {
        "%H:%M"
    } else {
        "%m-%d %H:00"
    };
    for point in list(&view, "points") {
        term.line(&row(&local(text(point, "at"), format), point));
    }
    let calls = list(&view, "calls");
    if !calls.is_empty() {
        term.line("");
        term.line(&p.dim("  What the app asked of its host"));
        for call in calls {
            let errors = count(call, "errors");
            term.line(&format!(
                "  {}{}{}{}",
                pad(text(call, "op"), 34),
                pad(&count(call, "count").to_string(), 9),
                pad(&errors.to_string(), 9),
                ms(call.get("ms")),
            ));
        }
    }
    if let Some(counts) = view.get("counts").and_then(Value::as_object)
        && !counts.is_empty()
    {
        term.line("");
        term.line(&p.dim("  What the app counts"));
        for (name, n) in counts {
            term.line(&format!("  {}{n}", pad(name, 34)));
        }
    }
    Ok(term.end(
        Exit::Done,
        json!({ "runs": runs, "errors": count(total, "errors") }),
    ))
}

pub fn errors(term: &Term, args: &ErrorsArgs) -> Result<Exit, Failure> {
    let source = Source::find(term, "errors", &args.at)?;
    let found = source.read("admin.errors.list", &json!({}))?;
    let groups = list(&found, "errors");
    let p = term.paint();
    for group in groups {
        term.event(&event("error-group", group));
        let count = group.get("count").and_then(Value::as_u64).unwrap_or(1);
        let versions = match (text(group, "first_version"), text(group, "last_version")) {
            (first, last) if first == last => format!("version {last}"),
            (first, last) => format!("versions {first} to {last}"),
        };
        term.line(&format!(
            "  {} {}",
            p.red(&shown(text(group, "type"))),
            shown(text(group, "message")),
        ));
        term.line(&p.dim(&format!(
            "    {count} {} in {} {}, last {}, first {}, {versions}",
            if count == 1 { "time" } else { "times" },
            text(group, "kind"),
            shown(text(group, "name")),
            local(text(group, "last_at"), "%Y-%m-%d %H:%M:%S"),
            local(text(group, "first_at"), "%Y-%m-%d %H:%M"),
        )));
        if args.stack {
            stack(term, group);
        } else if let Some(frame) = group.get("frame").and_then(Value::as_str) {
            term.line(&p.dim(&format!("    at {}", shown(frame))));
        }
        term.line(&p.dim(&format!("    last run {}", shown(text(group, "last_run")))));
        term.line("");
    }
    if groups.is_empty() {
        term.line("  No error in the last 90 days.");
    } else {
        term.next("stackforge logs --run <id>", "what happened in a run");
    }
    Ok(term.end(Exit::Done, json!({ "errors": groups.len() })))
}

pub fn quotas(term: &Term, args: &QuotasArgs) -> Result<Exit, Failure> {
    // Every word is read before anything changes.
    let mut changes = Vec::new();
    for text in &args.set {
        let (name, limit) = setting(text)?;
        changes.push((name, Some(limit)));
    }
    for name in &args.reset {
        changes.push((known(name)?, None));
    }
    let source = Source::find(term, "quotas", &args.at)?;
    for (name, limit) in changes {
        source.limit(name, limit)?;
    }
    let found = source.quotas()?;
    let p = term.paint();
    for quota in &found {
        term.event(&event("quota", quota));
        let name = text(quota, "name");
        let amount = |key: &str| {
            quota
                .get(key)
                .and_then(Value::as_i64)
                .map(|n| sf_host::quota_amount(name, n))
        };
        let window = match quota.get("window_seconds").and_then(Value::as_i64) {
            Some(60) => " in a minute",
            Some(_) => " in 24 hours",
            None => "",
        };
        term.line(&format!(
            "  {}{}{}{}",
            pad(name, 22),
            pad(&amount("used").unwrap_or_default(), 12),
            amount("limit").map_or_else(|| "no limit".to_owned(), |limit| format!("of {limit}")),
            p.dim(window),
        ));
    }
    term.line("");
    term.next(
        "stackforge quotas --set <name>=<limit>",
        "to limit the app further",
    );
    Ok(term.end(Exit::Done, json!({ "quotas": found.len() })))
}

pub fn embeds(term: &Term, args: &EmbedsArgs) -> Result<Exit, Failure> {
    let source = Source::find(term, "embeds", &args.at)?;
    let mut sites = source.embeds(None)?;
    if !args.add.is_empty() || !args.remove.is_empty() {
        sites.retain(|site| !args.remove.contains(site));
        sites.extend(args.add.iter().cloned());
        sites = source.embeds(Some(&sites))?;
    }
    for site in &sites {
        term.event(&json!({ "event": "site", "site": site }));
        term.line(&format!("  {}", shown(site)));
    }
    if sites.is_empty() {
        term.line("  No other site shows this app.");
    }
    term.line("");
    term.next(
        "stackforge embeds --add https://www.example.com",
        "to let a site show its `embed` pages in a frame",
    );
    Ok(term.end(Exit::Done, json!({ "sites": sites.len() })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quota_is_set_by_name_with_a_count_or_a_size() {
        assert_eq!(setting("http_calls=20").ok(), Some(("http_calls", 20)));
        assert_eq!(
            setting("file_bytes=5GB").ok(),
            Some(("file_bytes", 5 << 30))
        );
        for wrong in [
            "",
            "http_calls",
            "http_calls=",
            "calls=2",
            "jobs=-1",
            "jobs=2go",
        ] {
            assert!(setting(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn reads_a_while_ago_and_a_time() {
        assert_eq!(
            when("2026-12-24T10:00:00Z").ok().unwrap(),
            "2026-12-24T10:00:00Z"
        );
        let ago: jiff::Timestamp = when("15m").ok().unwrap().parse().unwrap();
        let seconds = jiff::Timestamp::now().duration_since(ago).as_secs();
        assert!((900..=902).contains(&seconds), "{seconds}");
        for wrong in ["", "m", "15", "yesterday", "é", "99999999999d"] {
            assert!(when(wrong).is_err(), "{wrong}");
        }
    }

    #[test]
    fn an_app_is_a_name_or_an_id_and_nothing_else() {
        assert!(label("notes").is_ok() && label("moreau.notes").is_ok());
        for wrong in ["", "../notes", "a/b", "Notes", "a..b", ".notes"] {
            assert!(label(wrong).is_err(), "{wrong}");
        }
        assert_eq!(encoded(r#"{"a":"é"}"#), "%7B%22a%22%3A%22%C3%A9%22%7D");
    }

    #[test]
    fn a_line_of_an_app_cannot_drive_the_terminal() {
        assert_eq!(shown("a\u{1b}[2Jb\tc"), "a\\u{1b}[2Jb c");
    }
}
