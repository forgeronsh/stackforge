//! What the apps of a server post in chat tools (Slack, Teams), through the address an admin
//! gave each channel: a Slack incoming webhook, or a Teams workflow ("Send webhook alerts to a
//! channel"). Whoever has that address can post there: it stays in the Vault, and no error names
//! it. `chat.ts` of `@stackforge/host-core` writes the same bodies; `fixtures/chat/` says what is
//! expected of both.
//!
//! - A message is kept in `<state>/chat.sqlite` before the app gets its answer, and posted from
//!   there, one a second in each channel (Slack's pace), again later when the tool is down.
//! - Its text is erased once it is posted or given up; the rest of its trace stays 30 days.

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::{Map, Value, json};
use sf_core::host::{ErrorKind, HostError};
use sf_host::{Outside as _, OutsideRequest};
use tokio::sync::Notify;

use crate::outside::Network;
use crate::vault::Vault;

const DB_FILE: &str = "chat.sqlite";
/// The waits before each new try, in milliseconds: about a day in all.
const RETRIES: [i64; 7] = [
    60_000, 300_000, 900_000, 3_600_000, 10_800_000, 21_600_000, 43_200_000,
];
/// Between two messages of a channel.
const PACE: i64 = 1_000;
/// How long the trace of a message is kept.
const TRACE: i64 = 30 * 86_400_000;
/// Past it an app is told to slow down.
const WAITING: i64 = 1_000;
/// How long a chat tool has to answer, and how much of its answer is read.
const ANSWER: Duration = Duration::from_secs(10);
const ANSWER_BYTES: u64 = 64 * 1024;
/// What starts the name of a channel's address in the Vault: no secret of an app has it.
const SECRET: &str = "chat.";

/// Why the queue of messages failed.
#[derive(Debug, thiserror::Error)]
#[error("the messages for chat channels cannot be kept: {0}")]
pub struct ChatError(#[from] rusqlite::Error);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tool {
    Slack,
    Teams,
}

impl Tool {
    /// The tool an address posts to; `None` when it is not one a chat tool gives.
    #[must_use]
    pub fn of(address: &str) -> Option<Self> {
        let url = url::Url::parse(address)
            .ok()
            .filter(|_| address.len() <= 2000)?;
        if url.scheme() != "https"
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return None;
        }
        let host = url.host_str()?;
        if host == "hooks.slack.com" && url.path().starts_with("/services/") {
            return Some(Self::Slack);
        }
        [".api.powerplatform.com", ".logic.azure.com"]
            .iter()
            .any(|end| host.ends_with(end))
            .then_some(Self::Teams)
    }

    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Slack => "slack",
            Self::Teams => "teams",
        }
    }
}

/// The name of a channel's address in the Vault.
#[must_use]
pub fn secret(channel: &str) -> String {
    format!("{SECRET}{channel}")
}

/// The channel whose address a secret of the Vault is.
#[must_use]
pub fn channel_of(secret: &str) -> Option<&str> {
    secret.strip_prefix(SECRET)
}

/// Whether an app can name a channel so.
#[must_use]
pub fn is_channel(name: &str) -> bool {
    name.len() <= 40
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn text<'a>(of: &'a Value, key: &str) -> Option<&'a str> {
    of.get(key).and_then(Value::as_str)
}

/// The name and the value of each field, in their order.
fn fields(message: &Value) -> Vec<(&str, &str)> {
    let list = message.get("fields").and_then(Value::as_array);
    list.into_iter()
        .flatten()
        .filter_map(|f| Some((text(f, "name")?, text(f, "value")?)))
        .collect()
}

/// The three characters Slack reads as its own marks.
fn slack_text(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn slack_body(message: &Value, link: Option<(&str, String)>) -> Value {
    // `plain_text`: what an app read from someone can neither call the channel nor hide a link.
    let plain = |value: &str| json!({ "type": "plain_text", "text": value, "emoji": false });
    let (title, said) = (text(message, "title"), text(message, "text"));
    let fields = fields(message);
    let mut blocks = Vec::new();
    if let Some(title) = title {
        blocks.push(json!({ "type": "header", "text": plain(title) }));
    }
    if let Some(said) = said {
        blocks.push(json!({ "type": "section", "text": plain(said) }));
    }
    if !fields.is_empty() {
        let fields: Vec<_> = fields
            .iter()
            .map(|(name, value)| plain(&format!("{name}\n{value}")))
            .collect();
        blocks.push(json!({ "type": "section", "fields": fields }));
    }
    if let Some((label, url)) = link {
        let opens = format!("<{}|{}>", slack_text(&url), slack_text(label));
        blocks.push(json!({ "type": "section", "text": { "type": "mrkdwn", "text": opens } }));
    }
    json!({
        // What the notification of the message shows.
        "text": slack_text(title.or(said).unwrap_or_default()),
        "unfurl_links": false,
        "blocks": blocks,
    })
}

fn teams_body(message: &Value, link: Option<(&str, String)>) -> Value {
    // Runs of text: a `TextBlock` would read Markdown, links included.
    let line = |inlines: Value| json!({ "type": "RichTextBlock", "inlines": inlines });
    let run = |text: &str| json!({ "type": "TextRun", "text": text });
    let bold = |text: &str| json!({ "type": "TextRun", "text": text, "weight": "Bolder" });
    let mut body = Vec::new();
    if let Some(title) = text(message, "title") {
        body.push(line(json!([
            { "type": "TextRun", "text": title, "size": "Large", "weight": "Bolder" }
        ])));
    }
    let said = text(message, "text").unwrap_or_default();
    body.extend(
        said.split('\n')
            .filter(|l| !l.trim().is_empty())
            .map(|l| line(json!([run(l)]))),
    );
    body.extend(
        fields(message)
            .iter()
            .map(|(name, value)| line(json!([bold(&format!("{name}: ")), run(value)]))),
    );
    let mut card = Map::from_iter([
        (
            "$schema".to_owned(),
            json!("http://adaptivecards.io/schemas/adaptive-card.json"),
        ),
        ("type".to_owned(), json!("AdaptiveCard")),
        ("version".to_owned(), json!("1.2")),
        ("body".to_owned(), json!(body)),
    ]);
    if let Some((label, url)) = link {
        card.insert(
            "actions".to_owned(),
            json!([{ "type": "Action.OpenUrl", "title": label, "url": url }]),
        );
    }
    json!({
        "type": "message",
        "attachments": [{
            "contentType": "application/vnd.microsoft.card.adaptive",
            "contentUrl": null,
            "content": card,
        }],
    })
}

/// The body to post for a message (the arguments of `chat.send`); `origin` is the app's own
/// address, which its link opens.
fn body(tool: Tool, message: &Value, origin: Option<&str>) -> Value {
    let link = message
        .get("link")
        .and_then(|link| Some((text(link, "text")?, text(link, "path")?)))
        .zip(origin)
        .map(|((label, path), origin)| (label, format!("{origin}{path}")));
    match tool {
        Tool::Slack => slack_body(message, link),
        Tool::Teams => teams_body(message, link),
    }
}

/// What a chat tool says of one message.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Answer {
    Posted,
    /// `retry`: the same message may pass later; `after`: not before these seconds.
    Refused {
        retry: bool,
        after: Option<i64>,
        reason: String,
    },
}

/// Slack says why it refuses in one word (`no_service`), kept as the reason; anything longer is
/// left out, since it could hold a part of the address.
fn answer(status: u16, retry_after: Option<&str>, body: &str) -> Answer {
    if (200..300).contains(&status) {
        return Answer::Posted;
    }
    let word = body.trim();
    let said =
        (1..=40).contains(&word.len()) && word.chars().all(|c| c.is_ascii_lowercase() || c == '_');
    Answer::Refused {
        retry: status == 408 || status == 429 || status >= 500,
        after: (status == 429).then(|| {
            retry_after
                .and_then(|s| s.trim().parse().ok())
                .unwrap_or(60)
                .clamp(1, 3600)
        }),
        reason: if said {
            word.to_owned()
        } else {
            format!("HTTP {status}")
        },
    }
}

fn post(network: &Network, address: &str, body: &Value) -> Answer {
    let request = OutsideRequest {
        url: address.to_owned(),
        method: "POST".to_owned(),
        headers: vec![("content-type".to_owned(), "application/json".to_owned())],
        body: Some(body.to_string().into_bytes()),
    };
    match network.call(&request) {
        Ok(reply) => {
            let after = reply
                .headers
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case("retry-after"))
                .map(|(_, value)| value.as_str());
            answer(reply.status, after, &String::from_utf8_lossy(&reply.body))
        }
        Err(_) => Answer::Refused {
            retry: true,
            after: None,
            reason: "unreachable".to_owned(),
        },
    }
}

/// Posts one message in the channel of `address` now, for an admin who tries it.
///
/// # Errors
/// Why the tool did not take it.
pub fn try_channel(address: &str, tool: Tool, channel: &str) -> Result<(), String> {
    let said = format!("This is a test: the channel `{channel}` of the app is connected here.");
    let network = Network::within(ANSWER, ANSWER_BYTES);
    match post(
        &network,
        address,
        &body(tool, &json!({ "text": said }), None),
    ) {
        Answer::Posted => Ok(()),
        Answer::Refused { reason, .. } => Err(reason),
    }
}

/// A message an app posted, without its text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sent {
    pub id: String,
    pub channel: String,
    pub tag: Option<String>,
    /// Milliseconds since 1970.
    pub at: i64,
    /// `queued`, `sent`, `failed`, or `not_connected`: no admin gave the channel an address when
    /// it was its turn.
    pub status: String,
    pub attempts: i64,
    pub reason: Option<String>,
}

/// What the apps of a server posted lately, the latest first; of one app when it is named.
///
/// # Errors
/// When the queue cannot be read.
pub fn read(state_dir: &Path, app: &str, limit: usize) -> Result<Vec<Sent>, ChatError> {
    let file = state_dir.join(DB_FILE);
    if !file.is_file() {
        return Ok(Vec::new());
    }
    let db = Connection::open(file)?;
    db.busy_timeout(Duration::from_secs(5))?;
    let mut statement = db.prepare(
        "SELECT id, channel, tag, at, state, attempts, reason FROM chat WHERE app = ?1
         ORDER BY at DESC, seq DESC LIMIT ?2",
    )?;
    let limit = i64::try_from(limit).unwrap_or(i64::MAX);
    let rows = statement.query_map(params![app, limit], |r| {
        Ok(Sent {
            id: r.get(0)?,
            channel: r.get(1)?,
            tag: r.get(2)?,
            at: r.get(3)?,
            status: r.get(4)?,
            attempts: r.get(5)?,
            reason: r.get(6)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// A message whose turn has come.
struct Due {
    seq: i64,
    app: String,
    channel: String,
    attempts: i64,
    message: String,
    origin: Option<String>,
}

pub(crate) struct ChatQueue {
    db: Mutex<Connection>,
    vault: Arc<Vault>,
    wake: Notify,
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// The messages that wait, each with when its turn comes at the earliest.
const TURNS: &str = "SELECT c.*, max(c.next_at, coalesce(h.until, 0)) AS turn
   FROM chat c LEFT JOIN hold h ON h.app = c.app AND h.channel = c.channel
   WHERE c.state = 'queued' AND c.app NOT IN (SELECT app FROM quiet)";

/// The apps whose messages wait, since they are paused.
pub(crate) const QUIET: &str = "CREATE TABLE IF NOT EXISTS quiet (
   app TEXT PRIMARY KEY, digest TEXT NOT NULL, forgeron INTEGER NOT NULL);";

/// Says whether `app`, whose live version is `digest`, is paused: its messages in `table`, whose
/// text `erase` takes off, then wait. Those of a version that Forgeron stopped never leave once another one took its place.
pub(crate) fn quiet(
    db: &mut Connection,
    (table, erase): (&str, &str),
    (app, digest): (&str, &str),
    paused_by_forgeron: Option<bool>,
) -> rusqlite::Result<()> {
    let tx = db.transaction()?;
    tx.execute(
        &format!(
            "UPDATE {table} SET state = 'failed', {erase}, reason = 'its version was stopped'
             WHERE app = ?1 AND state = 'queued'
               AND EXISTS (SELECT 1 FROM quiet WHERE app = ?1 AND forgeron = 1 AND digest <> ?2)"
        ),
        params![app, digest],
    )?;
    match paused_by_forgeron {
        Some(forgeron) => tx.execute(
            "INSERT OR REPLACE INTO quiet (app, digest, forgeron) VALUES (?1, ?2, ?3)",
            params![app, digest, forgeron],
        )?,
        None => tx.execute("DELETE FROM quiet WHERE app = ?1", params![app])?,
    };
    tx.commit()
}

impl ChatQueue {
    pub(crate) fn open(state_dir: &Path, vault: Arc<Vault>) -> Result<Self, ChatError> {
        let db = Connection::open(state_dir.join(DB_FILE))?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA secure_delete = ON;
             CREATE TABLE IF NOT EXISTS chat (
               seq INTEGER PRIMARY KEY, app TEXT NOT NULL, id TEXT NOT NULL,
               channel TEXT NOT NULL, tag TEXT, at INTEGER NOT NULL, next_at INTEGER NOT NULL,
               attempts INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL DEFAULT 'queued',
               message TEXT, origin TEXT, reason TEXT, UNIQUE (app, id));
             CREATE TABLE IF NOT EXISTS hold (
               app TEXT NOT NULL, channel TEXT NOT NULL, until INTEGER NOT NULL,
               PRIMARY KEY (app, channel));",
        )?;
        db.execute_batch(QUIET)?;
        Ok(Self {
            db: Mutex::new(db),
            vault,
            wake: Notify::new(),
        })
    }

    fn db(&self) -> MutexGuard<'_, Connection> {
        self.db.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Keeps a message of `app` until it is posted, once for each id. False: too many wait.
    fn push(
        &self,
        app: &str,
        id: &str,
        message: &Value,
        origin: Option<&str>,
    ) -> Result<bool, ChatError> {
        let at = now();
        let waiting: i64 = self.db().query_row(
            "SELECT count(*) FROM chat WHERE app = ?1 AND state = 'queued'",
            params![app],
            |r| r.get(0),
        )?;
        if waiting >= WAITING {
            return Ok(false);
        }
        self.db().execute(
            "INSERT OR IGNORE INTO chat (app, id, channel, tag, at, next_at, message, origin)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6, ?7)",
            params![
                app,
                id,
                text(message, "channel"),
                text(message, "tag"),
                at,
                message.to_string(),
                origin
            ],
        )?;
        self.wake.notify_one();
        Ok(true)
    }

    /// Whether `app` is paused: see [`quiet`].
    pub(crate) fn pause(
        &self,
        live: (&str, &str),
        paused_by_forgeron: Option<bool>,
    ) -> Result<(), ChatError> {
        let table = ("chat", "message = NULL");
        quiet(&mut self.db(), table, live, paused_by_forgeron)?;
        self.wake.notify_one();
        Ok(())
    }

    fn due(&self, now: i64) -> Result<Option<Due>, ChatError> {
        Ok(self
            .db()
            .query_row(
                &format!(
                    "SELECT seq, app, channel, attempts, message, origin FROM ({TURNS})
                     WHERE turn <= ?1 ORDER BY seq LIMIT 1"
                ),
                params![now],
                |r| {
                    Ok(Due {
                        seq: r.get(0)?,
                        app: r.get(1)?,
                        channel: r.get(2)?,
                        attempts: r.get(3)?,
                        message: r.get(4)?,
                        origin: r.get(5)?,
                    })
                },
            )
            .optional()?)
    }

    fn settle(&self, seq: i64, state: &str, reason: Option<&str>) -> Result<(), ChatError> {
        self.db().execute(
            "UPDATE chat SET state = ?2, reason = ?3, message = NULL WHERE seq = ?1",
            params![seq, state, reason],
        )?;
        Ok(())
    }

    fn hold(&self, due: &Due, until: i64) -> Result<(), ChatError> {
        self.db().execute(
            "INSERT OR REPLACE INTO hold (app, channel, until) VALUES (?1, ?2, ?3)",
            params![due.app, due.channel, until],
        )?;
        Ok(())
    }

    /// Posts what is due at `now`; blocks on the network.
    fn post_due(&self, now: i64, post: &impl Fn(&str, &Value) -> Answer) -> Result<(), ChatError> {
        self.db().execute(
            "DELETE FROM chat WHERE state <> 'queued' AND at < ?1",
            params![now.saturating_sub(TRACE)],
        )?;
        while let Some(due) = self.due(now)? {
            let address = self.vault.get(&due.app, None, &secret(&due.channel));
            // A Vault that cannot be read now is not a channel nobody connected.
            let Ok(address) = address else {
                self.hold(&due, now.saturating_add(60_000))?;
                continue;
            };
            let Some((address, tool)) = address.and_then(|a| Tool::of(&a).map(|tool| (a, tool)))
            else {
                self.settle(due.seq, "not_connected", None)?;
                continue;
            };
            let attempts = due.attempts.saturating_add(1);
            self.db().execute(
                "UPDATE chat SET attempts = ?2 WHERE seq = ?1",
                params![due.seq, attempts],
            )?;
            let message = serde_json::from_str(&due.message).unwrap_or_default();
            let answer = post(&address, &body(tool, &message, due.origin.as_deref()));
            self.hold(&due, now.saturating_add(PACE))?;
            let Answer::Refused {
                retry,
                after,
                reason,
            } = answer
            else {
                self.settle(due.seq, "sent", None)?;
                continue;
            };
            let wait = usize::try_from(due.attempts)
                .ok()
                .and_then(|n| RETRIES.get(n))
                .filter(|_| retry);
            let Some(wait) = wait else {
                self.settle(due.seq, "failed", Some(&reason))?;
                continue;
            };
            let again = match after {
                Some(seconds) => {
                    let until = now.saturating_add(seconds.saturating_mul(1000));
                    self.hold(&due, until)?;
                    until
                }
                None => now.saturating_add(*wait),
            };
            self.db().execute(
                "UPDATE chat SET next_at = ?2, reason = ?3 WHERE seq = ?1",
                params![due.seq, again, reason],
            )?;
        }
        Ok(())
    }

    /// Posts the messages until the task is aborted: at once when one arrives, else when the
    /// turn of the next one comes.
    pub(crate) async fn run(self: Arc<Self>) {
        let network = Arc::new(Network::within(ANSWER, ANSWER_BYTES));
        loop {
            let (queue, network) = (Arc::clone(&self), Arc::clone(&network));
            let done = tokio::task::spawn_blocking(move || {
                queue.post_due(now(), &|address, body| post(&network, address, body))?;
                let turns = format!("SELECT min(turn) FROM ({TURNS})");
                let next: Option<i64> = queue.db().query_row(&turns, [], |r| r.get(0))?;
                Ok::<_, ChatError>(next)
            })
            .await;
            // The disk is full or locked: looked at again in a minute.
            let next = done.ok().and_then(Result::ok).flatten();
            let wait = next.map_or(60_000, |n| n.saturating_sub(now()).clamp(0, 60_000));
            let wait = Duration::from_millis(u64::try_from(wait).unwrap_or(60_000));
            let _woken = tokio::time::timeout(wait, self.wake.notified()).await;
        }
    }
}

/// The chat channels of one app.
pub(crate) struct AppChat {
    pub app: String,
    pub queue: Arc<ChatQueue>,
    /// Where the links of its messages open.
    pub origin: Option<String>,
}

impl sf_host::Chat for AppChat {
    fn queue(&self, id: &str, message: &Value) -> Result<(), HostError> {
        match self
            .queue
            .push(&self.app, id, message, self.origin.as_deref())
        {
            Ok(true) => Ok(()),
            Ok(false) => {
                let mut error = HostError::new(
                    ErrorKind::RateLimited,
                    format!("{WAITING} messages already wait to be posted."),
                );
                error.retry_after = Some(60);
                Err(error)
            }
            Err(error) => Err(HostError::new(ErrorKind::Unavailable, error.to_string())),
        }
    }
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    const SLACK: &str = "https://hooks.slack.com/services/T0/B0/x";

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../../fixtures/chat/cases.json")).unwrap()
    }

    #[test]
    fn the_bodies_and_the_answers_are_those_of_the_cloud() {
        let cases = cases();
        for case in cases["tools"].as_array().unwrap() {
            let address = case["address"].as_str().unwrap();
            let tool = Tool::of(address).map(Tool::name);
            assert_eq!(tool, case["tool"].as_str(), "{address}");
        }
        for case in cases["bodies"].as_array().unwrap() {
            let origin = case["origin"].as_str();
            let of = |tool| body(tool, &case["message"], origin);
            assert_eq!(of(Tool::Slack), case["slack"], "{}", case["name"]);
            assert_eq!(of(Tool::Teams), case["teams"], "{}", case["name"]);
        }
        for case in cases["answers"].as_array().unwrap() {
            let status = u16::try_from(case["status"].as_u64().unwrap()).unwrap();
            let got = match answer(
                status,
                case["retry_after"].as_str(),
                case["body"].as_str().unwrap(),
            ) {
                Answer::Posted => json!({ "posted": true }),
                Answer::Refused {
                    retry,
                    after,
                    reason,
                } => {
                    json!({ "posted": false, "retry": retry, "after": after, "reason": reason })
                }
            };
            assert_eq!(got, case["answer"], "{status}");
        }
    }

    fn queue(name: &str) -> (std::path::PathBuf, ChatQueue) {
        let dir = std::env::temp_dir().join(format!("sf-chat-{name}-{}", std::process::id()));
        let _absent = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let vault = Arc::new(Vault::open_with(&dir, None).unwrap());
        vault
            .set("billing", None, &secret("sales"), SLACK, "admin")
            .unwrap();
        let queue = ChatQueue::open(&dir, vault).unwrap();
        (dir, queue)
    }

    fn refused(after: Option<i64>, retry: bool) -> Answer {
        Answer::Refused {
            retry,
            after,
            reason: "no".to_owned(),
        }
    }

    #[test]
    fn a_message_is_posted_once_at_the_pace_of_its_channel() {
        let (dir, queue) = queue("pace");
        for id in ["cht_1", "cht_1", "cht_2"] {
            let message = json!({ "channel": "sales", "text": id });
            assert!(queue.push("billing", id, &message, None).unwrap());
        }
        let lost = json!({ "channel": "nowhere", "text": "lost" });
        assert!(queue.push("billing", "cht_3", &lost, None).unwrap());
        let posted = RefCell::new(Vec::new());
        let answers = RefCell::new(vec![Answer::Posted, refused(Some(30), true)]);
        let post = |address: &str, body: &Value| {
            assert_eq!(address, SLACK);
            posted
                .borrow_mut()
                .push(body["text"].as_str().unwrap().to_owned());
            answers.borrow_mut().pop().unwrap_or(Answer::Posted)
        };
        let start = now();
        // The first one is told to wait 30 seconds: the second one of the channel waits too.
        queue.post_due(start, &post).unwrap();
        queue.post_due(start + 29_000, &post).unwrap();
        assert_eq!(*posted.borrow(), ["cht_1"]);
        queue.post_due(start + 30_000, &post).unwrap();
        assert_eq!(*posted.borrow(), ["cht_1", "cht_1"]);
        queue.post_due(start + 31_000, &post).unwrap();
        assert_eq!(*posted.borrow(), ["cht_1", "cht_1", "cht_2"]);
        let mut states: Vec<_> = read(&dir, "billing", 10)
            .unwrap()
            .into_iter()
            .map(|s| (s.id, s.status))
            .collect();
        states.sort();
        let state = |id: &str, status: &str| (id.to_owned(), status.to_owned());
        assert_eq!(
            states,
            [
                state("cht_1", "sent"),
                state("cht_2", "sent"),
                state("cht_3", "not_connected")
            ]
        );
        let kept: i64 = queue
            .db()
            .query_row("SELECT count(message) FROM chat", [], |r| r.get(0))
            .unwrap();
        assert_eq!(kept, 0, "no text is left");
    }

    #[test]
    fn the_messages_of_a_paused_app_wait_and_those_of_a_stopped_version_never_leave() {
        let (dir, queue) = queue("quiet");
        let say = |id: &str| {
            let message = json!({ "channel": "sales", "text": id });
            assert!(queue.push("billing", id, &message, None).unwrap());
        };
        let posted = RefCell::new(0);
        let post = |_: &str, _: &Value| {
            *posted.borrow_mut() += 1;
            Answer::Posted
        };
        say("cht_1");
        // Read after: what is said is due at once, not a millisecond later.
        let start = now();
        queue.pause(("billing", "sha256:1"), Some(false)).unwrap();
        queue.post_due(start, &post).unwrap();
        assert_eq!(*posted.borrow(), 0);
        queue.pause(("billing", "sha256:1"), None).unwrap();
        queue.post_due(start, &post).unwrap();
        assert_eq!(*posted.borrow(), 1);

        say("cht_2");
        queue.pause(("billing", "sha256:1"), Some(true)).unwrap();
        queue.pause(("billing", "sha256:2"), None).unwrap();
        queue.post_due(start + 10_000, &post).unwrap();
        assert_eq!(*posted.borrow(), 1);
        let last = read(&dir, "billing", 10).unwrap().remove(0);
        assert_eq!(
            (last.id.as_str(), last.status.as_str()),
            ("cht_2", "failed")
        );
    }

    #[test]
    fn a_tool_that_is_down_is_tried_again_and_a_refusal_is_not() {
        let (dir, queue) = queue("retry");
        let message = json!({ "channel": "sales", "text": "x" });
        assert!(queue.push("billing", "cht_1", &message, None).unwrap());
        let tries = RefCell::new(0);
        let down = |_: &str, _: &Value| {
            *tries.borrow_mut() += 1;
            refused(None, true)
        };
        let start = now();
        for day in 0..10 {
            queue.post_due(start + day * 86_400_000, &down).unwrap();
        }
        assert_eq!(*tries.borrow(), 8);
        assert!(queue.push("billing", "cht_2", &message, None).unwrap());
        let later = start + 20 * 86_400_000;
        queue.post_due(later, &|_, _| refused(None, false)).unwrap();
        let sent = read(&dir, "billing", 10).unwrap();
        assert!(sent.iter().all(|s| s.status == "failed"), "{sent:?}");
        assert_eq!(sent.first().map(|s| s.attempts), Some(1));
    }
}
