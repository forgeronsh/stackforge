//! The realtime of an app (realtime/1, M03): the WebSocket at [`REALTIME_PATH`] a page opens,
//! shared by every channel it joins. The same answers as host-core's `RealtimeHub`, which
//! Forgeron Cloud's App Host runs: the front checks each join against the channels the manifest
//! declares (the level that may listen, the level that may send from a page, presence, and the
//! app's `authorize` action for one instance), and says itself who sent a message.

use std::collections::{BTreeMap, HashMap};
use std::future::Future;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError, RwLock};

use axum::extract::ws::{Message, WebSocket};
use serde_json::{Map, Value, json};
use tokio::sync::mpsc;

/// The path of the socket, on the app's own address.
pub const REALTIME_PATH: &str = "/_sf/realtime";

/// realtime/1's limits, the same as the contract's `realtimeLimits`.
pub mod limits {
    pub const FRAME_BYTES: usize = 40_960;
    pub const MESSAGE_BYTES: usize = 32_768;
    pub const PRESENCE_BYTES: usize = 1024;
    pub const JOINED: usize = 100;
}

/// A channel as the manifest declares it (`resources.realtime.<name>`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Channel {
    pub access: String,
    pub send: Option<String>,
    pub presence: bool,
    pub authorize: Option<String>,
}

impl Channel {
    /// The channels of a manifest's `resources.realtime`.
    #[must_use]
    pub fn from_manifest(realtime: Option<&Value>) -> BTreeMap<String, Self> {
        let Some(channels) = realtime.and_then(Value::as_object) else {
            return BTreeMap::new();
        };
        let text = |c: &Value, key: &str| c.get(key).and_then(Value::as_str).map(str::to_owned);
        channels
            .iter()
            .filter_map(|(name, c)| {
                Some((
                    name.clone(),
                    Self {
                        access: text(c, "access")?,
                        send: text(c, "send"),
                        presence: c.get("presence").and_then(Value::as_bool) == Some(true),
                        authorize: text(c, "authorize"),
                    },
                ))
            })
            .collect()
    }
}

/// Who a socket belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Person {
    pub id: String,
    pub name: Option<String>,
    pub levels: Vec<String>,
}

impl Person {
    /// The person of an `x-stackforge-actor` header: a user, with their levels.
    #[must_use]
    pub fn from_actor_header(header: &str) -> Option<Self> {
        let actor: Value = serde_json::from_str(header).ok()?;
        if actor.get("kind").and_then(Value::as_str) != Some("user") {
            return None;
        }
        Some(Self {
            id: actor.get("id")?.as_str()?.to_owned(),
            name: actor.get("name").and_then(Value::as_str).map(str::to_owned),
            levels: actor
                .get("levels")
                .and_then(Value::as_array)
                .map(|l| {
                    l.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default(),
        })
    }
}

struct Joined {
    ch: String,
    key: Option<String>,
    state: Value,
}

struct Peer {
    person: Person,
    joined: BTreeMap<String, Joined>,
    tx: mpsc::UnboundedSender<String>,
}

/// The open sockets of one app, and the channels each joined.
pub struct Hub {
    channels: RwLock<BTreeMap<String, Channel>>,
    peers: Mutex<HashMap<u64, Peer>>,
    next: AtomicU64,
}

/// The reasons a frame is refused.
#[derive(Debug, Clone, Copy)]
enum Refusal {
    NotDeclared,
    Forbidden,
    Malformed,
    TooLarge,
    TooMany,
    NotJoined,
    Unavailable,
}

impl Refusal {
    const fn code(self) -> &'static str {
        match self {
            Self::NotDeclared => "not_declared",
            Self::Forbidden => "forbidden",
            Self::Malformed => "malformed",
            Self::TooLarge => "too_large",
            Self::TooMany => "too_many",
            Self::NotJoined => "not_joined",
            Self::Unavailable => "unavailable",
        }
    }

    const fn message(self) -> &'static str {
        match self {
            Self::NotDeclared => "This channel is not declared by the app.",
            Self::Forbidden => "You may not do this on this channel.",
            Self::Malformed => "The frame is not one of realtime/1.",
            Self::TooLarge => "This is larger than realtime/1 allows.",
            Self::TooMany => "A connection joins at most 100 channels.",
            Self::NotJoined => "Join the channel first.",
            Self::Unavailable => "The app could not decide; try again.",
        }
    }
}

/// `^[a-z][a-z0-9-]{0,39}$`
fn channel_name(text: &str) -> bool {
    let mut chars = text.chars();
    text.len() <= 40
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// `^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$`
fn instance_key(text: &str) -> bool {
    let mut chars = text.chars();
    text.len() <= 128
        && chars.next().is_some_and(|c| c.is_ascii_alphanumeric())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'))
}

/// `^[a-z][a-zA-Z0-9_.-]{0,63}$`
fn event_name(text: &str) -> bool {
    let mut chars = text.chars();
    text.len() <= 64
        && chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
}

fn topic_of(ch: &str, key: Option<&str>) -> String {
    key.map_or_else(|| ch.to_owned(), |k| format!("{ch}:{k}"))
}

/// `{ ch, key? }` of a frame.
fn place(frame: &mut Map<String, Value>, ch: &str, key: Option<&str>) {
    frame.insert("ch".into(), json!(ch));
    if let Some(key) = key {
        frame.insert("key".into(), json!(key));
    }
}

fn frame_with(t: &str, ch: &str, key: Option<&str>, rest: Value) -> String {
    let mut frame = Map::new();
    frame.insert("t".into(), json!(t));
    place(&mut frame, ch, key);
    if let Value::Object(rest) = rest {
        frame.extend(rest);
    }
    Value::Object(frame).to_string()
}

fn json_len(value: &Value) -> usize {
    value.to_string().len()
}

/// A frame a page sent, checked.
struct Frame {
    t: String,
    ch: String,
    key: Option<String>,
    body: Map<String, Value>,
}

fn parse(text: &str) -> Result<Option<Frame>, Refusal> {
    if text.len() > limits::FRAME_BYTES {
        return Err(Refusal::TooLarge);
    }
    let Ok(Value::Object(body)) = serde_json::from_str::<Value>(text) else {
        return Err(Refusal::Malformed);
    };
    let t = body
        .get("t")
        .and_then(Value::as_str)
        .ok_or(Refusal::Malformed)?
        .to_owned();
    if t == "ping" {
        return if body.len() == 1 {
            Ok(None)
        } else {
            Err(Refusal::Malformed)
        };
    }
    let allowed: &[&str] = match t.as_str() {
        "join" => &["t", "ch", "key", "presence"],
        "leave" => &["t", "ch", "key"],
        "presence" => &["t", "ch", "key", "state"],
        "send" => &["t", "ch", "key", "event", "data"],
        _ => return Err(Refusal::Malformed),
    };
    if body.keys().any(|k| !allowed.contains(&k.as_str())) {
        return Err(Refusal::Malformed);
    }
    let ch = body
        .get("ch")
        .and_then(Value::as_str)
        .filter(|c| channel_name(c))
        .ok_or(Refusal::Malformed)?
        .to_owned();
    let key = match body.get("key") {
        None => None,
        Some(k) => Some(
            k.as_str()
                .filter(|k| instance_key(k))
                .ok_or(Refusal::Malformed)?
                .to_owned(),
        ),
    };
    if t == "presence" && !body.contains_key("state") {
        return Err(Refusal::Malformed);
    }
    if t == "send"
        && !body
            .get("event")
            .and_then(Value::as_str)
            .is_some_and(event_name)
    {
        return Err(Refusal::Malformed);
    }
    Ok(Some(Frame { t, ch, key, body }))
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Hub {
    #[must_use]
    pub fn new(channels: BTreeMap<String, Channel>) -> Self {
        Self {
            channels: RwLock::new(channels),
            peers: Mutex::new(HashMap::new()),
            next: AtomicU64::new(1),
        }
    }

    /// Replaces the channels (a rebuild changed the manifest). Sockets already in a channel the
    /// manifest no longer declares stay until they leave.
    pub fn set_channels(&self, channels: BTreeMap<String, Channel>) {
        *self
            .channels
            .write()
            .unwrap_or_else(PoisonError::into_inner) = channels;
    }

    fn channel(&self, name: &str) -> Option<Channel> {
        self.channels
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(name)
            .cloned()
    }

    /// A new socket: its frames go to `tx`. Returns its id.
    pub fn connect(&self, person: Person, tx: mpsc::UnboundedSender<String>) -> u64 {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        lock(&self.peers).insert(
            id,
            Peer {
                person,
                joined: BTreeMap::new(),
                tx,
            },
        );
        id
    }

    /// A socket closed: the others see the person leave the channels they were present on.
    pub fn disconnect(&self, id: u64) {
        let mut peers = lock(&self.peers);
        let Some(peer) = peers.remove(&id) else {
            return;
        };
        for (topic, joined) in &peer.joined {
            if self.channel(&joined.ch).is_some_and(|c| c.presence) {
                let members = members(&peers, topic);
                let frame = frame_with(
                    "presence",
                    &joined.ch,
                    joined.key.as_deref(),
                    json!({ "members": members }),
                );
                broadcast(&peers, topic, &frame, None);
            }
        }
    }

    /// Closes every socket: the app is paused.
    pub fn close_all(&self) {
        // A socket ends once nothing can send to it any more.
        lock(&self.peers).clear();
    }

    /// The app's own message (host-api/1 `realtime.publish`): how many sockets it reached.
    pub fn publish(&self, ch: &str, key: Option<&str>, event: &str, data: &Value) -> usize {
        let frame = frame_with(
            "message",
            ch,
            key,
            json!({ "event": event, "data": data, "from": null }),
        );
        broadcast(&lock(&self.peers), &topic_of(ch, key), &frame, None)
    }

    fn send_to(&self, id: u64, frame: String) {
        if let Some(peer) = lock(&self.peers).get(&id) {
            let _gone = peer.tx.send(frame);
        }
    }

    fn refuse(&self, id: u64, refusal: Refusal, place_of: Option<(&str, Option<&str>)>) {
        let mut frame = Map::new();
        frame.insert("t".into(), json!("error"));
        if let Some((ch, key)) = place_of {
            place(&mut frame, ch, key);
        }
        frame.insert("code".into(), json!(refusal.code()));
        frame.insert("message".into(), json!(refusal.message()));
        self.send_to(id, Value::Object(frame).to_string());
    }

    /// Answers one frame of the socket `id`. `authorize` asks the app's action whether this
    /// person may join one instance (`action`, channel, key); `None`: it could not answer.
    pub async fn receive<F, Fut>(&self, id: u64, text: &str, authorize: F)
    where
        F: FnOnce(String, String, Option<String>) -> Fut,
        Fut: Future<Output = Option<bool>>,
    {
        let frame = match parse(text) {
            Ok(Some(frame)) => frame,
            Ok(None) => return self.send_to(id, json!({ "t": "pong" }).to_string()),
            Err(refusal) => return self.refuse(id, refusal, None),
        };
        let (ch, key) = (frame.ch.as_str(), frame.key.as_deref());
        let at = Some((ch, key));
        let Some(rule) = self.channel(ch) else {
            return self.refuse(id, Refusal::NotDeclared, at);
        };
        let topic = topic_of(ch, key);
        let Some(person) = lock(&self.peers).get(&id).map(|p| p.person.clone()) else {
            return;
        };
        match frame.t.as_str() {
            "join" => {
                if !person.levels.contains(&rule.access) {
                    return self.refuse(id, Refusal::Forbidden, at);
                }
                let state = if rule.presence {
                    frame
                        .body
                        .get("presence")
                        .cloned()
                        .unwrap_or_else(|| json!({}))
                } else {
                    Value::Null
                };
                if json_len(&state) > limits::PRESENCE_BYTES {
                    return self.refuse(id, Refusal::TooLarge, at);
                }
                if let Some(peer) = lock(&self.peers).get(&id)
                    && !peer.joined.contains_key(&topic)
                    && peer.joined.len() >= limits::JOINED
                {
                    return self.refuse(id, Refusal::TooMany, at);
                }
                if let Some(action) = &rule.authorize {
                    match authorize(action.clone(), ch.to_owned(), key.map(str::to_owned)).await {
                        Some(true) => {}
                        Some(false) => return self.refuse(id, Refusal::Forbidden, at),
                        None => return self.refuse(id, Refusal::Unavailable, at),
                    }
                }
                let mut peers = lock(&self.peers);
                let Some(peer) = peers.get_mut(&id) else {
                    return;
                };
                peer.joined.insert(
                    topic.clone(),
                    Joined {
                        ch: ch.to_owned(),
                        key: key.map(str::to_owned),
                        state,
                    },
                );
                if !rule.presence {
                    let _gone = peer.tx.send(frame_with("joined", ch, key, json!({})));
                    return;
                }
                let members = members(&peers, &topic);
                if let Some(peer) = peers.get(&id) {
                    let _gone =
                        peer.tx
                            .send(frame_with("joined", ch, key, json!({ "members": members })));
                }
                let news = frame_with("presence", ch, key, json!({ "members": members }));
                broadcast(&peers, &topic, &news, Some(id));
            }
            "leave" => {
                let mut peers = lock(&self.peers);
                let left = peers
                    .get_mut(&id)
                    .and_then(|p| p.joined.remove(&topic))
                    .is_some();
                if left && rule.presence {
                    let members = members(&peers, &topic);
                    let news = frame_with("presence", ch, key, json!({ "members": members }));
                    broadcast(&peers, &topic, &news, None);
                }
            }
            "presence" => {
                let joined = lock(&self.peers)
                    .get(&id)
                    .is_some_and(|p| p.joined.contains_key(&topic));
                if !joined {
                    return self.refuse(id, Refusal::NotJoined, at);
                }
                if !rule.presence {
                    return self.refuse(id, Refusal::Forbidden, at);
                }
                let state = frame.body.get("state").cloned().unwrap_or(Value::Null);
                if json_len(&state) > limits::PRESENCE_BYTES {
                    return self.refuse(id, Refusal::TooLarge, at);
                }
                let mut peers = lock(&self.peers);
                let Some(joined) = peers.get_mut(&id).and_then(|p| p.joined.get_mut(&topic)) else {
                    drop(peers);
                    return self.refuse(id, Refusal::NotJoined, at);
                };
                joined.state = state;
                let members = members(&peers, &topic);
                let news = frame_with("presence", ch, key, json!({ "members": members }));
                broadcast(&peers, &topic, &news, None);
            }
            _ => {
                // send
                let joined = lock(&self.peers)
                    .get(&id)
                    .is_some_and(|p| p.joined.contains_key(&topic));
                if !joined {
                    return self.refuse(id, Refusal::NotJoined, at);
                }
                if !rule
                    .send
                    .as_ref()
                    .is_some_and(|s| person.levels.contains(s))
                {
                    return self.refuse(id, Refusal::Forbidden, at);
                }
                let data = frame.body.get("data").cloned().unwrap_or(Value::Null);
                if json_len(&data) > limits::MESSAGE_BYTES {
                    return self.refuse(id, Refusal::TooLarge, at);
                }
                let event = frame.body.get("event").cloned().unwrap_or(Value::Null);
                let news = frame_with(
                    "message",
                    ch,
                    key,
                    json!({
                        "event": event,
                        "data": data,
                        "from": { "id": person.id, "name": person.name },
                    }),
                );
                broadcast(&lock(&self.peers), &topic, &news, Some(id));
            }
        }
    }
}

/// Who is present on a topic: one entry per person (their latest state), by name then id.
fn members(peers: &HashMap<u64, Peer>, topic: &str) -> Vec<Value> {
    let mut by_person: BTreeMap<String, (Option<String>, Value, u64)> = BTreeMap::new();
    for (id, peer) in peers {
        if let Some(joined) = peer.joined.get(topic) {
            let state = if joined.state.is_null() {
                json!({})
            } else {
                joined.state.clone()
            };
            // The latest socket's state wins, as the cloud's last writer does.
            let entry = by_person.entry(peer.person.id.clone()).or_insert((
                peer.person.name.clone(),
                state.clone(),
                *id,
            ));
            if *id >= entry.2 {
                *entry = (peer.person.name.clone(), state, *id);
            }
        }
    }
    let mut list: Vec<(String, Option<String>, Value)> = by_person
        .into_iter()
        .map(|(id, (name, state, _))| (id, name, state))
        .collect();
    // Any case, then by id: the same order on every host.
    list.sort_by_cached_key(|(id, name, _)| {
        (name.as_deref().unwrap_or(id).to_lowercase(), id.clone())
    });
    list.into_iter()
        .map(|(id, name, state)| json!({ "id": id, "name": name, "state": state }))
        .collect()
}

fn broadcast(peers: &HashMap<u64, Peer>, topic: &str, frame: &str, except: Option<u64>) -> usize {
    peers
        .iter()
        .filter(|(id, p)| Some(**id) != except && p.joined.contains_key(topic))
        .filter(|(_, p)| p.tx.send(frame.to_owned()).is_ok())
        .count()
}

/// Runs one socket until it closes: frames in go to the hub, frames out to the page.
pub async fn serve<F, Fut>(
    mut socket: WebSocket,
    hub: std::sync::Arc<Hub>,
    person: Person,
    authorize: F,
) where
    F: Fn(String, String, Option<String>) -> Fut + Send + Sync,
    Fut: Future<Output = Option<bool>> + Send,
{
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let id = hub.connect(person, tx);
    loop {
        tokio::select! {
            out = rx.recv() => match out {
                Some(text) => {
                    if socket.send(Message::Text(text.into())).await.is_err() {
                        break;
                    }
                }
                None => break,
            },
            incoming = socket.recv() => match incoming {
                Some(Ok(Message::Text(text))) => {
                    hub.receive(id, text.as_str(), &authorize).await;
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Binary(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => break,
            },
        }
    }
    hub.disconnect(id);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hub() -> Hub {
        let channel =
            |access: &str, presence: bool, send: Option<&str>, authorize: Option<&str>| Channel {
                access: access.into(),
                presence,
                send: send.map(str::to_owned),
                authorize: authorize.map(str::to_owned),
            };
        Hub::new(BTreeMap::from([
            ("issues".to_owned(), channel("read", false, None, None)),
            (
                "issue".to_owned(),
                channel("read", true, Some("write"), None),
            ),
            ("secret".to_owned(), channel("admin", false, None, None)),
            (
                "note".to_owned(),
                channel("read", false, None, Some("notes.canJoin")),
            ),
        ]))
    }

    fn person(id: &str, levels: &[&str]) -> Person {
        Person {
            id: id.into(),
            name: Some(id.to_uppercase()),
            levels: levels.iter().map(|l| (*l).to_owned()).collect(),
        }
    }

    fn drain(rx: &mut mpsc::UnboundedReceiver<String>) -> Vec<Value> {
        let mut got = Vec::new();
        while let Ok(text) = rx.try_recv() {
            got.push(serde_json::from_str(&text).unwrap());
        }
        got
    }

    async fn say(hub: &Hub, id: u64, frame: Value) {
        hub.receive(id, &frame.to_string(), |_, _, key| async move {
            Some(key.as_deref() == Some("n1"))
        })
        .await;
    }

    #[tokio::test]
    async fn hands_the_apps_message_to_whoever_joined() {
        let hub = hub();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let ada = hub.connect(person("ada", &["read"]), tx);
        say(&hub, ada, json!({ "t": "join", "ch": "issues" })).await;
        assert_eq!(
            hub.publish("issues", None, "changed", &json!({ "key": "OPS-1" })),
            1
        );
        assert_eq!(
            hub.publish("issue", Some("OPS-1"), "changed", &Value::Null),
            0
        );
        assert_eq!(
            drain(&mut rx),
            vec![
                json!({ "t": "joined", "ch": "issues" }),
                json!({ "t": "message", "ch": "issues", "event": "changed", "data": { "key": "OPS-1" }, "from": null }),
            ]
        );
    }

    #[tokio::test]
    async fn refuses_what_the_manifest_or_the_level_does_not_allow() {
        let hub = hub();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let ada = hub.connect(person("ada", &["read"]), tx);
        say(&hub, ada, json!({ "t": "join", "ch": "nope" })).await;
        say(&hub, ada, json!({ "t": "join", "ch": "secret" })).await;
        say(&hub, ada, json!({ "t": "join", "ch": "note", "key": "n2" })).await;
        say(&hub, ada, json!({ "t": "join", "ch": "note", "key": "n1" })).await;
        say(&hub, ada, json!({ "t": "wave" })).await;
        say(&hub, ada, json!({ "t": "ping" })).await;
        let codes: Vec<String> = drain(&mut rx)
            .iter()
            .map(|f| {
                f["code"]
                    .as_str()
                    .unwrap_or(f["t"].as_str().unwrap_or(""))
                    .to_owned()
            })
            .collect();
        assert_eq!(
            codes,
            [
                "not_declared",
                "forbidden",
                "forbidden",
                "joined",
                "malformed",
                "pong"
            ]
        );
    }

    #[tokio::test]
    async fn shows_who_is_present_and_signs_what_a_page_sends() {
        let hub = hub();
        let (tx_a, mut rx_a) = mpsc::unbounded_channel();
        let (tx_b, mut rx_b) = mpsc::unbounded_channel();
        let ada = hub.connect(person("ada", &["read"]), tx_a);
        let bob = hub.connect(person("bob", &["read", "write"]), tx_b);
        say(
            &hub,
            ada,
            json!({ "t": "join", "ch": "issue", "key": "OPS-1", "presence": { "typing": false } }),
        )
        .await;
        say(
            &hub,
            bob,
            json!({ "t": "join", "ch": "issue", "key": "OPS-1" }),
        )
        .await;
        assert_eq!(
            drain(&mut rx_b),
            vec![
                json!({ "t": "joined", "ch": "issue", "key": "OPS-1", "members": [
                { "id": "ada", "name": "ADA", "state": { "typing": false } },
                { "id": "bob", "name": "BOB", "state": {} },
            ] })
            ]
        );
        drain(&mut rx_a);
        say(
            &hub,
            bob,
            json!({ "t": "send", "ch": "issue", "key": "OPS-1", "event": "typing", "data": true }),
        )
        .await;
        say(
            &hub,
            ada,
            json!({ "t": "send", "ch": "issue", "key": "OPS-1", "event": "typing", "data": true }),
        )
        .await;
        let got = drain(&mut rx_a);
        assert_eq!(
            got.first(),
            Some(
                &json!({ "t": "message", "ch": "issue", "key": "OPS-1", "event": "typing", "data": true, "from": { "id": "bob", "name": "BOB" } })
            )
        );
        assert_eq!(
            got.get(1).map(|f| f["code"].clone()),
            Some(json!("forbidden"))
        );
        assert!(drain(&mut rx_b).is_empty(), "no echo to the sender");
        hub.disconnect(bob);
        assert_eq!(
            drain(&mut rx_a),
            vec![
                json!({ "t": "presence", "ch": "issue", "key": "OPS-1", "members": [
                { "id": "ada", "name": "ADA", "state": { "typing": false } },
            ] })
            ]
        );
    }

    #[test]
    fn reads_the_channels_of_a_manifest_and_the_person_of_a_header() {
        let channels = Channel::from_manifest(Some(&json!({
            "issues": { "access": "read", "presence": false },
            "issue": { "access": "read", "presence": true, "send": "write", "authorize": "issues.canJoin" },
            "broken": { "presence": true },
        })));
        assert_eq!(channels.len(), 2);
        assert_eq!(
            channels.get("issue").and_then(|c| c.send.as_deref()),
            Some("write")
        );
        let p = Person::from_actor_header(
            r#"{"kind":"user","id":"ada","levels":["read"],"name":"Ada"}"#,
        );
        assert_eq!(p.map(|p| p.levels), Some(vec!["read".to_owned()]));
        assert!(Person::from_actor_header(r#"{"kind":"job","id":"x"}"#).is_none());
    }
}
