//! The Organization's AI: who serves its models, what may be spent and what was. One SQLite file
//! of the server.
//!
//! A call is counted at its highest cost before it leaves, then at its real one: two calls at the
//! same time cannot pass a budget together, and one lost with the server stays counted.

use std::net::IpAddr;
use std::path::Path;
use std::sync::{Mutex, MutexGuard, OnceLock};

use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Map, Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult};

use crate::json::{count, field, list, text};
use crate::reader::Tokens;
use crate::wire::Target;

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS setting (name TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS spent (month TEXT NOT NULL, app TEXT NOT NULL, person TEXT NOT NULL, model TEXT NOT NULL, calls INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cached INTEGER NOT NULL, cost INTEGER NOT NULL, PRIMARY KEY (month, app, person, model));
-- A call on its way: what was counted for it, to take back once its real cost is known.
CREATE TABLE IF NOT EXISTS call (id INTEGER PRIMARY KEY AUTOINCREMENT, month TEXT NOT NULL, app TEXT NOT NULL, person TEXT NOT NULL, model TEXT NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cost INTEGER NOT NULL);
";

/// The keys of the sources, sealed by whoever keeps them.
pub trait Keys: Send + Sync {
    /// The sources that have one.
    ///
    /// # Errors
    /// When they cannot be read.
    fn known(&self) -> Result<Vec<String>, HostError>;
    /// The key of a source.
    ///
    /// # Errors
    /// When it does not open.
    fn open(&self, source: &str) -> Result<Option<String>, HostError>;
    /// Keeps a key.
    ///
    /// # Errors
    /// When it cannot be kept.
    fn set(&self, source: &str, key: &str, by: &str) -> Result<(), HostError>;
    /// Forgets a key.
    ///
    /// # Errors
    /// When it cannot be removed.
    fn delete(&self, source: &str, by: &str) -> Result<(), HostError>;
}

/// No source has a key.
#[derive(Debug, Clone, Copy, Default)]
pub struct NoKeys;

impl Keys for NoKeys {
    fn known(&self) -> Result<Vec<String>, HostError> {
        Ok(Vec::new())
    }
    fn open(&self, _source: &str) -> Result<Option<String>, HostError> {
        Ok(None)
    }
    fn set(&self, _source: &str, _key: &str, _by: &str) -> Result<(), HostError> {
        Err(HostError::new(
            ErrorKind::Unavailable,
            "This server keeps no key.",
        ))
    }
    fn delete(&self, _source: &str, _by: &str) -> Result<(), HostError> {
        Ok(())
    }
}

/// The time, RFC 3339 in UTC.
pub type Clock = Box<dyn Fn() -> String + Send + Sync>;

/// A call that may leave, already counted.
#[derive(Debug, Clone)]
pub struct Reservation {
    id: i64,
    pub source: String,
    pub target: Target,
    pub price: Option<Value>,
}

/// The real use of a call.
#[derive(Debug, Clone, Copy, Default)]
pub struct Spent {
    pub tokens: Tokens,
    pub cost: u64,
}

/// The most a call can send, in tokens: text by its length, a file by a flat share. `args` are
/// normalized.
#[must_use]
pub fn estimate_input(args: &Value) -> u64 {
    let mut files = 0;
    let mut said = Map::new();
    let mut messages = field(args, "messages").clone();
    for message in messages.as_array_mut().into_iter().flatten() {
        let content = message.get_mut("content").and_then(Value::as_array_mut);
        for part in content.into_iter().flatten() {
            if text(part, "type") != "file" {
                continue;
            }
            files += 3000 + (text(part, "data").len() as u64).div_ceil(100);
            if let Some(part) = part.as_object_mut() {
                part.insert("data".into(), json!(""));
            }
        }
    }
    said.insert("messages".into(), messages);
    if let Some(output) = args.get("output") {
        said.insert("output".into(), output.clone());
    }
    said.insert("tools".into(), field(args, "tools").clone());
    (Value::Object(said).to_string().len() as u64).div_ceil(3) + files
}

/// What tokens cost, in millionths of a US dollar, rounded up.
#[must_use]
pub fn cost_of(price: &Value, tokens: Tokens) -> u64 {
    let above = field(price, "above");
    let rate = match count(above, "tokens") {
        Some(most) if tokens.input > most => above,
        _ => price,
    };
    let at =
        |key: &str, many: u64| u128::from(many) * u128::from(count(rate, key).unwrap_or_default());
    let fresh = tokens
        .input
        .saturating_sub(tokens.cached)
        .saturating_sub(tokens.written);
    let write = if rate.get("cache_write").is_some() {
        "cache_write"
    } else {
        "input"
    };
    let sum = at("input", fresh)
        + at("cached", tokens.cached)
        + at(write, tokens.written)
        + at("output", tokens.output);
    u64::try_from(sum.div_ceil(1_000_000)).unwrap_or(u64::MAX)
}

/// The most a call can cost: its input could all be written to the cache.
fn highest(price: &Value, input: u64, output: u64) -> u64 {
    let plain = Tokens {
        input,
        output,
        ..Tokens::default()
    };
    cost_of(price, plain).max(cost_of(
        price,
        Tokens {
            written: input,
            ..plain
        },
    ))
}

/// The prices Stackforge knows, the file the contract ships.
fn known_prices() -> &'static Value {
    static PRICES: OnceLock<Value> = OnceLock::new();
    PRICES.get_or_init(|| {
        let file: Value = serde_json::from_str(include_str!(
            "../../../packages/contracts/src/host-api/ai-prices.json"
        ))
        .unwrap_or_default();
        field(&file, "prices").clone()
    })
}

fn needs_key(api: &str) -> bool {
    !matches!(api, "compatible" | "simulated")
}

fn refused(kind: ErrorKind, message: impl Into<String>) -> HostError {
    HostError::new(kind, message)
}

fn invalid(message: impl Into<String>) -> HostError {
    HostError::new(ErrorKind::PreconditionFailed, message)
}

fn store_failed(error: &rusqlite::Error) -> HostError {
    HostError::new(
        ErrorKind::Internal,
        format!("The AI settings cannot be read or written: {error}."),
    )
}

fn by_id<'a>(sources: &'a [Value], id: &str) -> Option<&'a Value> {
    sources.iter().find(|source| text(source, "id") == id)
}

/// The price in use: the Organization's own, or the known one of a provider's own address.
fn price_of(settings: &Value, model: &Value) -> Option<Value> {
    let own = field(model, "price");
    if !own.is_null() {
        return Some(own.clone());
    }
    let source = by_id(list(settings, "sources"), text(model, "source"))?;
    let api = text(source, "api");
    if api == "simulated" {
        return Some(json!({ "input": 0, "output": 0, "cached": 0 }));
    }
    if !field(source, "url").is_null() {
        return None;
    }
    known_prices().get(api)?.get(text(model, "model")).cloned()
}

/// The month of an RFC 3339 time in UTC, and the seconds before the next one.
fn month_of(now: &str) -> (String, u64) {
    let month = now.get(..7).unwrap_or_default().to_owned();
    let wait = now
        .parse::<jiff::Timestamp>()
        .ok()
        .and_then(|now| {
            let day = jiff::tz::Offset::UTC.to_datetime(now).date();
            let next = day.last_of_month().tomorrow().ok()?;
            let next: jiff::Timestamp = format!("{next}T00:00:00Z").parse().ok()?;
            u64::try_from((next.as_millisecond() - now.as_millisecond() + 999) / 1000).ok()
        })
        .unwrap_or_default();
    (month, wait)
}

/// A count as SQLite keeps it.
fn cell(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}

/// The settings, the counts and the budgets of an Organization.
pub struct AiBook {
    db: Mutex<Connection>,
    keys: Box<dyn Keys>,
    now: Clock,
}

impl std::fmt::Debug for AiBook {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("AiBook")
    }
}

impl AiBook {
    /// Opens the book of a server, `None`: in memory.
    ///
    /// # Errors
    /// When its file cannot be opened.
    pub fn open(
        path: Option<&Path>,
        keys: Box<dyn Keys>,
        now: Clock,
    ) -> Result<Self, rusqlite::Error> {
        let db = match path {
            Some(path) => Connection::open(path)?,
            None => Connection::open_in_memory()?,
        };
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        if path.is_some() {
            db.execute_batch("PRAGMA journal_mode = WAL;")?;
        }
        db.execute_batch(SCHEMA)?;
        Ok(Self {
            db: Mutex::new(db),
            keys,
            now,
        })
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        self.db
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn settings(db: &Connection) -> Result<Value, HostError> {
        let kept: Option<String> = db
            .query_row(
                "SELECT value FROM setting WHERE name = 'settings'",
                [],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_failed(&e))?;
        Ok(kept
            .and_then(|kept| serde_json::from_str(&kept).ok())
            .unwrap_or_else(|| {
                json!({
                    "enabled": false,
                    "sources": [],
                    "models": [],
                    "budgets": {},
                    "europe_only": false,
                })
            }))
    }

    /// `admin.ai.get`
    ///
    /// # Errors
    /// When the store or the keys cannot be read.
    pub fn view(&self) -> OpResult {
        let mut settings = Self::settings(&self.db())?;
        let known = self.keys.known()?;
        let models: Vec<_> = list(&settings, "models")
            .iter()
            .map(|model| {
                let mut model = model.clone();
                let price = price_of(&settings, &model);
                if let Some(model) = model.as_object_mut() {
                    model.insert("known_price".into(), price.into());
                }
                model
            })
            .collect();
        let all = settings
            .as_object_mut()
            .ok_or_else(|| invalid("The AI settings cannot be read."))?;
        let sources = all.get_mut("sources").and_then(Value::as_array_mut);
        for source in sources.into_iter().flatten() {
            let set = known.iter().any(|id| id == text(source, "id"));
            if let Some(source) = source.as_object_mut() {
                source.insert("key_set".into(), json!(set));
            }
        }
        all.insert("models".into(), json!(models));
        Ok(settings)
    }

    /// `admin.ai.set`, its arguments checked against their schema.
    ///
    /// # Errors
    /// `precondition_failed` for settings that point nowhere.
    pub fn set(&self, patch: &Value, by: &str) -> OpResult {
        {
            let db = self.db();
            let before = Self::settings(&db)?;
            let mut next = before.clone();
            let changed = next
                .as_object_mut()
                .ok_or_else(|| invalid("The AI settings cannot be read."))?;
            for key in ["enabled", "europe_only", "budgets"] {
                if let Some(value) = patch.get(key) {
                    changed.insert(key.into(), value.clone());
                }
            }
            if patch.get("models").is_some() {
                let models: Vec<_> = list(patch, "models")
                    .iter()
                    .map(|m| {
                        json!({
                            "name": field(m, "name"),
                            "source": field(m, "source"),
                            "model": field(m, "model"),
                            "price": field(m, "price"),
                        })
                    })
                    .collect();
                changed.insert("models".into(), json!(models));
            }
            if patch.get("sources").is_some() {
                let sources: Vec<_> = list(patch, "sources")
                    .iter()
                    .map(|s| {
                        json!({
                            "id": field(s, "id"),
                            "api": field(s, "api"),
                            "url": field(s, "url"),
                            "europe": field(s, "europe") == &json!(true),
                        })
                    })
                    .collect();
                changed.insert("sources".into(), json!(sources));
            }
            check(&next)?;
            if patch.get("sources").is_some() {
                self.move_keys(&before, &next, list(patch, "sources"), by)?;
            }
            db.execute(
                "INSERT OR REPLACE INTO setting (name, value) VALUES ('settings', ?1)",
                params![next.to_string()],
            )
            .map_err(|e| store_failed(&e))?;
        }
        self.view()
    }

    /// Keeps the keys given and forgets those of the sources that left. A key never follows a
    /// source to another address: whoever moves it gives the key again.
    fn move_keys(
        &self,
        before: &Value,
        next: &Value,
        given: &[Value],
        by: &str,
    ) -> Result<(), HostError> {
        for id in self.keys.known()? {
            let stays = by_id(given, &id).is_some_and(|source| match source.get("key") {
                Some(key) => !key.is_null(),
                None => {
                    let old = by_id(list(before, "sources"), &id);
                    let now = by_id(list(next, "sources"), &id);
                    old.zip(now).is_some_and(|(old, now)| {
                        old.get("api") == now.get("api") && old.get("url") == now.get("url")
                    })
                }
            });
            if !stays {
                self.keys.delete(&id, by)?;
            }
        }
        for source in given {
            if let Some(key) = source.get("key").and_then(Value::as_str) {
                self.keys.set(text(source, "id"), key, by)?;
            }
        }
        Ok(())
    }

    /// The models an app may ask for, `{ "models": [...] }`.
    ///
    /// # Errors
    /// When the store or the keys cannot be read.
    pub fn models(&self) -> OpResult {
        let settings = Self::settings(&self.db())?;
        let known = self.keys.known()?;
        let on = field(&settings, "enabled") == &json!(true);
        let europe_only = field(&settings, "europe_only") == &json!(true);
        let models: Vec<_> = list(&settings, "models")
            .iter()
            .filter(|_| on)
            .filter_map(|model| {
                let id = text(model, "source");
                let source = by_id(list(&settings, "sources"), id)?;
                let europe = field(source, "europe") == &json!(true);
                let usable = (known.iter().any(|k| k == id) || !needs_key(text(source, "api")))
                    && (europe || !europe_only);
                usable.then(|| {
                    json!({
                        "name": field(model, "name"),
                        "model": field(model, "model"),
                        "source": id,
                        "europe": europe,
                    })
                })
            })
            .collect();
        Ok(json!({ "models": models }))
    }

    /// Finds who serves the call and counts it at its highest cost, or refuses it. `input` and
    /// `output`: the most tokens it can read and write.
    ///
    /// # Errors
    /// The refusal of the call.
    pub fn reserve(
        &self,
        app: &str,
        person: Option<&str>,
        name: &str,
        input: u64,
        output: u64,
    ) -> Result<Reservation, HostError> {
        let mut db = self.db();
        let settings = Self::settings(&db)?;
        let models = list(&settings, "models");
        if field(&settings, "enabled") != &json!(true) || models.is_empty() {
            return Err(refused(
                ErrorKind::AiNotConfigured,
                "The Organization has not set up AI yet.",
            ));
        }
        let model = models.iter().find(|m| text(m, "name") == name);
        let source = model.and_then(|m| by_id(list(&settings, "sources"), text(m, "source")));
        let (Some(model), Some(source)) = (model, source) else {
            let names: Vec<_> = models.iter().map(|m| text(m, "name")).collect();
            return Err(refused(
                ErrorKind::ModelRefused,
                format!(
                    "The Organization has no model `{name}`. It has: {}.",
                    names.join(", ")
                ),
            ));
        };
        if field(&settings, "europe_only") == &json!(true)
            && field(source, "europe") != &json!(true)
        {
            return Err(refused(
                ErrorKind::ModelRefused,
                format!("The Organization keeps AI in Europe, and `{name}` is served elsewhere."),
            ));
        }
        let (id, api) = (text(source, "id"), text(source, "api"));
        let key = self.keys.open(id)?;
        if key.is_none() && needs_key(api) {
            return Err(refused(
                ErrorKind::AiNotConfigured,
                format!("The source `{id}` has no key yet."),
            ));
        }

        let price = price_of(&settings, model);
        let cost = price.as_ref().map_or(0, |p| highest(p, input, output));
        let (month, wait) = month_of(&(self.now)());
        let budgets = field(&settings, "budgets");
        let own = field(budgets, "apps").get(app);
        let limits = [
            ("of the Organization", field(budgets, "organization"), None),
            (
                "of this app",
                own.unwrap_or_else(|| field(budgets, "app")),
                Some(("app", app)),
            ),
            (
                "of this person",
                person.map_or(&Value::Null, |_| field(budgets, "person")),
                person.map(|person| ("person", person)),
            ),
        ];
        for (whose, limit, scope) in limits {
            let (most, tokens) = (count(limit, "cost_micros"), count(limit, "tokens"));
            if most.is_none() && tokens.is_none() {
                continue;
            }
            if most.is_some() && price.is_none() {
                return Err(refused(
                    ErrorKind::ModelRefused,
                    format!(
                        "The price of `{name}` is not known, so no budget can hold it: an admin gives it."
                    ),
                ));
            }
            let (spent, used) = used(&db, &month, scope).map_err(|e| store_failed(&e))?;
            if most.is_some_and(|most| spent.saturating_add(cost) > most)
                || tokens.is_some_and(|most| used.saturating_add(input + output) > most)
            {
                let mut error = refused(
                    ErrorKind::BudgetExhausted,
                    format!("The month's AI budget {whose} cannot pay for this call."),
                );
                error.retry_after = Some(wait);
                return Err(error);
            }
        }

        let served = text(model, "model");
        let counted = [cell(input), cell(output), 0, cell(cost)];
        let whose = [&month, app, person.unwrap_or_default(), served];
        let id_of_call = record(&mut db, whose, counted).map_err(|e| store_failed(&e))?;
        Ok(Reservation {
            id: id_of_call,
            source: id.to_owned(),
            target: Target {
                api: api.to_owned(),
                url: field(source, "url").as_str().map(str::to_owned),
                key,
                model: served.to_owned(),
            },
            price,
        })
    }

    /// Counts a call at its real cost.
    ///
    /// # Errors
    /// When the store cannot be written: the call then stays counted at its highest cost.
    pub fn settle(&self, call: &Reservation, real: Spent) -> Result<(), HostError> {
        let mut db = self.db();
        settle(&mut db, call.id, real).map_err(|e| store_failed(&e))
    }

    /// `admin.ai.usage`
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn usage(&self, month: Option<&str>) -> OpResult {
        let month = month.map_or_else(|| month_of(&(self.now)()).0, str::to_owned);
        let db = self.db();
        let by = |column: &str| sums(&db, &month, column).map_err(|e| store_failed(&e));
        let named = |label: &str, rows: Vec<Sums>| -> Vec<Value> {
            rows.into_iter()
                .map(|(name, mut sums)| {
                    let nobody = label == "person" && name.is_empty();
                    sums.insert(label.into(), if nobody { Value::Null } else { json!(name) });
                    Value::Object(sums)
                })
                .collect()
        };
        let total = by("''")?.into_iter().next().map_or_else(
            || json!({ "calls": 0, "input": 0, "output": 0, "cached": 0, "cost_micros": 0 }),
            |(_, sums)| Value::Object(sums),
        );
        Ok(json!({
            "month": month,
            "total": total,
            "by_app": named("app", by("app")?),
            "by_person": named("person", by("person")?),
            "by_model": named("model", by("model")?),
        }))
    }
}

/// What the month cost so far, and its tokens, for all or for one app or person.
fn used(
    db: &Connection,
    month: &str,
    scope: Option<(&str, &str)>,
) -> Result<(u64, u64), rusqlite::Error> {
    let (column, value) = scope.unwrap_or(("month", month));
    db.query_row(
        &format!(
            "SELECT COALESCE(SUM(cost), 0), COALESCE(SUM(input + output), 0) FROM spent
             WHERE month = ?1 AND {column} = ?2"
        ),
        params![month, value],
        |row| {
            let (cost, tokens): (i64, i64) = (row.get(0)?, row.get(1)?);
            Ok((
                u64::try_from(cost).unwrap_or(0),
                u64::try_from(tokens).unwrap_or(0),
            ))
        },
    )
}

/// What an app, a person or a model used.
type Sums = (String, Map<String, Value>);

fn sums(db: &Connection, month: &str, column: &str) -> Result<Vec<Sums>, rusqlite::Error> {
    db.prepare(&format!(
        "SELECT {column}, SUM(calls), SUM(input), SUM(output), SUM(cached), SUM(cost) FROM spent
         WHERE month = ?1 GROUP BY 1 ORDER BY 6 DESC, 1"
    ))?
    .query_map(params![month], |row| {
        let mut sums = Map::new();
        for (at, key) in ["calls", "input", "output", "cached", "cost_micros"]
            .into_iter()
            .enumerate()
        {
            sums.insert(key.into(), json!(row.get::<_, i64>(at + 1)?));
        }
        Ok((row.get(0)?, sums))
    })?
    .collect()
}

/// `whose`: month, app, person, model. `sums`: input, output, cached, cost.
fn add(
    db: &Connection,
    whose: [&str; 4],
    calls: i64,
    sums: [i64; 4],
) -> Result<(), rusqlite::Error> {
    let [month, app, person, model] = whose;
    let [input, output, cached, cost] = sums;
    db.execute(
        "INSERT INTO spent (month, app, person, model, calls, input, output, cached, cost)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
         ON CONFLICT (month, app, person, model) DO UPDATE SET calls = calls + excluded.calls,
           input = input + excluded.input, output = output + excluded.output,
           cached = cached + excluded.cached, cost = cost + excluded.cost",
        params![
            month, app, person, model, calls, input, output, cached, cost
        ],
    )?;
    Ok(())
}

fn record(
    db: &mut Connection,
    whose: [&str; 4],
    counted: [i64; 4],
) -> Result<i64, rusqlite::Error> {
    let [month, app, person, model] = whose;
    let [input, output, _, cost] = counted;
    let tx = db.transaction()?;
    tx.execute(
        "INSERT INTO call (month, app, person, model, input, output, cost)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![month, app, person, model, input, output, cost],
    )?;
    let id = tx.last_insert_rowid();
    add(&tx, whose, 1, counted)?;
    tx.commit()?;
    Ok(id)
}

fn settle(db: &mut Connection, id: i64, real: Spent) -> Result<(), rusqlite::Error> {
    type Counted = ([String; 4], [i64; 3]);
    let tx = db.transaction()?;
    let counted: Option<Counted> = tx
        .query_row(
            "DELETE FROM call WHERE id = ?1
             RETURNING month, app, person, model, input, output, cost",
            params![id],
            |row| {
                Ok((
                    [row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?],
                    [row.get(4)?, row.get(5)?, row.get(6)?],
                ))
            },
        )
        .optional()?;
    if let Some(([month, app, person, model], [input, output, cost])) = counted {
        let sums = [
            cell(real.tokens.input) - input,
            cell(real.tokens.output) - output,
            cell(real.tokens.cached),
            cell(real.cost) - cost,
        ];
        add(&tx, [&month, &app, &person, &model], 0, sums)?;
    }
    tx.commit()
}

/// Settings that lead somewhere. A server of the Organization's own may call its own network:
/// its admin says where, an app never does.
fn check(settings: &Value) -> Result<(), HostError> {
    let (sources, models) = (list(settings, "sources"), list(settings, "models"));
    let twice = |all: &[Value], key: &str| {
        all.iter().enumerate().find_map(|(at, one)| {
            let name = text(one, key);
            all.iter()
                .take(at)
                .any(|other| text(other, key) == name)
                .then(|| name.to_owned())
        })
    };
    if let Some(id) = twice(sources, "id") {
        return Err(invalid(format!("Two sources are named `{id}`.")));
    }
    if let Some(name) = twice(models, "name") {
        return Err(invalid(format!("Two models are named `{name}`.")));
    }
    for model in models {
        let from = text(model, "source");
        if by_id(sources, from).is_none() {
            let name = text(model, "name");
            return Err(invalid(format!(
                "The model `{name}` names no source: `{from}`."
            )));
        }
    }
    for source in sources {
        let id = text(source, "id");
        let Some(url) = field(source, "url").as_str() else {
            if text(source, "api") == "compatible" {
                return Err(invalid(format!(
                    "The source `{id}` needs the address of its server."
                )));
            }
            continue;
        };
        let url = url::Url::parse(url)
            .ok()
            .filter(|url| matches!(url.scheme(), "http" | "https"))
            .ok_or_else(|| invalid(format!("The source `{id}` needs an http or https address.")))?;
        if !url.username().is_empty() || url.password().is_some() || url.query().is_some() {
            return Err(invalid(format!(
                "The address of `{id}` holds no password and no query."
            )));
        }
        // The metadata of a cloud machine is never a model.
        if url
            .host_str()
            .and_then(|host| host.parse::<IpAddr>().ok())
            .is_some_and(|ip| matches!(ip, IpAddr::V4(v4) if v4.is_link_local()))
        {
            return Err(invalid(format!("The address of `{id}` is not a server's.")));
        }
    }
    Ok(())
}
