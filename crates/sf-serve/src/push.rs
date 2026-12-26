//! Web Push on a server: a notification sent to the browsers a person added, through the push
//! service of each one (Google, Mozilla, Microsoft, Apple). The message is encrypted for the
//! browser (RFC 8291, RFC 8188) and signed with the Organization's own key (RFC 8292), kept in its
//! Vault: the service carries it without reading it, and no account is needed anywhere.
//! `push.ts` of `@stackforge/host-core` does the same; `fixtures/push/` says what is expected of
//! both.
//!
//! A normal push waits a minute, and goes only when its person has not seen the notification in
//! the app by then; an urgent one goes at once. Neither the text nor the address of a browser is
//! ever logged.

use std::collections::BTreeMap;
use std::collections::btree_map::Entry;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as BASE64;
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair as _};
use ring::{aead, agreement, hkdf};
use serde_json::{Value, json};
use sf_host::{Outside as _, OutsideRequest};
use sf_members::{Told, WaitingPush};

use crate::outside::Network;
use crate::sign_in::{Org, SIGN_IN_LABEL};
use crate::vault::Vault;

/// How long a person has to see the notification in the app before their devices show it.
const WAIT: i64 = MINUTE;
const MINUTE: i64 = 60_000;
/// How long after each failed try the next one comes, in minutes: past it, it is old news.
const RETRIES: [i64; 5] = [1, 5, 15, 60, 180];
/// How long a service keeps a message for a device that is off, in seconds.
const TTL: u32 = 86_400;
/// How long a signature serves, in seconds: Apple refuses one made anew more than once an hour,
/// or past a day.
const SIGNED: i64 = 12 * 3600;
/// How many pushes leave together.
const TOGETHER: usize = 6;
const ANSWER: Duration = Duration::from_secs(15);
const ANSWER_BYTES: u64 = 64 * 1024;
/// The largest address of a device that is kept.
const ENDPOINT_MAX: usize = 1024;
/// Where the key is in the Vault: no app has an empty name.
const KEY: &str = "push.key";

/// Why a push could not be prepared. Never says for whom.
#[derive(Debug, thiserror::Error)]
pub(crate) enum PushError {
    #[error(transparent)]
    Members(#[from] sf_members::MemberError),
    #[error(transparent)]
    Vault(#[from] crate::vault::VaultError),
    #[error("the push could not be signed or encrypted")]
    Crypto,
}

impl From<ring::error::Unspecified> for PushError {
    fn from(_: ring::error::Unspecified) -> Self {
        Self::Crypto
    }
}

/// Whether an address is one of a push service of a browser. A device gives its own, and the
/// server calls it: anything else could make the server call a machine of its network.
fn is_endpoint(address: &str) -> bool {
    let Some(url) = url::Url::parse(address)
        .ok()
        .filter(|_| address.len() <= ENDPOINT_MAX)
    else {
        return false;
    };
    let services = [
        ".push.services.mozilla.com",
        ".notify.windows.com",
        ".push.apple.com",
    ];
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.host_str().is_some_and(|host| {
            host == "fcm.googleapis.com" || services.iter().any(|end| host.ends_with(end))
        })
}

/// Whether what a browser gave can be sent to; its key is used, not only counted.
pub(crate) fn is_target(endpoint: &str, p256dh: &str, auth: &str) -> bool {
    is_endpoint(endpoint)
        && BASE64.decode(auth).is_ok_and(|auth| auth.len() == 16)
        && seal(p256dh, auth, "").is_ok()
}

/// A device by the name of its browser and system, for its person to know it in a list.
pub(crate) fn device_label(agent: &str) -> String {
    let first = |names: &[(&str, &'static str)]| {
        names
            .iter()
            .find(|(mark, _)| agent.contains(mark))
            .map(|(_, name)| *name)
    };
    let browser = first(&[
        ("Edg", "Edge"),
        ("OPR/", "Opera"),
        ("Firefox/", "Firefox"),
        ("FxiOS/", "Firefox"),
        ("Chrome/", "Chrome"),
        ("CriOS/", "Chrome"),
        ("Safari/", "Safari"),
        // An app of the home screen says nothing more.
        ("AppleWebKit/", "Safari"),
    ]);
    let system = first(&[
        ("iPhone", "iPhone"),
        ("iPad", "iPad"),
        ("Android", "Android"),
        ("CrOS", "ChromeOS"),
        ("Windows", "Windows"),
        ("Mac OS X", "Mac"),
        ("Linux", "Linux"),
    ]);
    match (browser, system) {
        (Some(browser), Some(system)) => format!("{browser} on {system}"),
        (one, other) => one.or(other).unwrap_or("Browser").to_owned(),
    }
}

/// The text of a message: the declarative format (`web_push: 8030`), which Safari shows by itself
/// and the sign-in site's service worker reads elsewhere.
fn text_of(title: &str, body: Option<&str>, navigate: &str, tag: Option<&str>) -> String {
    let mut shown = json!({ "title": title, "navigate": navigate });
    for (name, value) in [("body", body), ("tag", tag)] {
        if let (Some(value), Some(shown)) = (value, shown.as_object_mut()) {
            shown.insert(name.to_owned(), json!(value));
        }
    }
    json!({ "web_push": 8030, "notification": shown }).to_string()
}

/// The name under which a service keeps one message only for a device that is off, the last one:
/// the same for the same tag of the same app, and it says neither.
fn topic(app: &str, tag: &str) -> String {
    let digest = ring::digest::digest(&ring::digest::SHA256, format!("{app}\n{tag}").as_bytes());
    let mut topic = BASE64.encode(digest);
    topic.truncate(32);
    topic
}

struct Length(usize);
impl hkdf::KeyType for Length {
    fn len(&self) -> usize {
        self.0
    }
}

fn derived<const N: usize>(
    salt: &[u8],
    secret: &[u8],
    info: &[&[u8]],
) -> Result<[u8; N], ring::error::Unspecified> {
    let mut out = [0; N];
    hkdf::Salt::new(hkdf::HKDF_SHA256, salt)
        .extract(secret)
        .expand(info, Length(N))?
        .fill(&mut out)?;
    Ok(out)
}

/// Encrypts a text for a device, with a key and a salt of this message alone.
fn seal(p256dh: &str, auth: &str, text: &str) -> Result<Vec<u8>, PushError> {
    let theirs = BASE64.decode(p256dh).map_err(|_| PushError::Crypto)?;
    let auth = BASE64.decode(auth).map_err(|_| PushError::Crypto)?;
    let random = SystemRandom::new();
    let pair = agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &random)?;
    let ours = pair.compute_public_key()?;
    let salt: [u8; 16] = ring::rand::generate(&random)?.expose();
    let other = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, &theirs);
    let body = agreement::agree_ephemeral(pair, &other, |shared| {
        sealed(shared, (&theirs, ours.as_ref()), &auth, salt, text)
    })?;
    Ok(body?)
}

fn sealed(
    shared: &[u8],
    (theirs, ours): (&[u8], &[u8]),
    auth: &[u8],
    salt: [u8; 16],
    text: &str,
) -> Result<Vec<u8>, ring::error::Unspecified> {
    let secret: [u8; 32] = derived(auth, shared, &[b"WebPush: info\0", theirs, ours])?;
    let key: [u8; 16] = derived(&salt, &secret, &[b"Content-Encoding: aes128gcm\0"])?;
    let nonce: [u8; 12] = derived(&salt, &secret, &[b"Content-Encoding: nonce\0"])?;
    // One record, the last (2).
    let mut record = [text.as_bytes(), &[2]].concat();
    aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_128_GCM, &key)?)
        .seal_in_place_append_tag(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::empty(),
            &mut record,
        )?;
    // The salt, the size of a record (4096), then our key and its length.
    Ok([&salt[..], &[0, 0, 16, 0, 65], ours, &record].concat())
}

/// The key the Organization signs its messages with: the browsers are bound to it.
pub(crate) struct PushKey {
    pair: EcdsaKeyPair,
    /// As `applicationServerKey` takes it.
    pub(crate) public: String,
}

impl PushKey {
    /// The key kept in the Vault, made the first time.
    pub(crate) fn of(vault: &Vault) -> Result<Self, PushError> {
        // Two pages may ask at once: a browser is bound to the key it was given.
        static MAKING: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _alone = MAKING
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let pkcs8 = match vault.get("", None, KEY)? {
            Some(kept) => BASE64.decode(kept).map_err(|_| PushError::Crypto)?,
            None => {
                let made = EcdsaKeyPair::generate_pkcs8(
                    &ECDSA_P256_SHA256_FIXED_SIGNING,
                    &SystemRandom::new(),
                )?;
                vault.set("", None, KEY, &BASE64.encode(&made), "server")?;
                made.as_ref().to_vec()
            }
        };
        let pair = EcdsaKeyPair::from_pkcs8(
            &ECDSA_P256_SHA256_FIXED_SIGNING,
            &pkcs8,
            &SystemRandom::new(),
        )
        .map_err(|_| PushError::Crypto)?;
        let public = BASE64.encode(pair.public_key());
        Ok(Self { pair, public })
    }

    /// Signs for the push service at `audience` (an origin); `subject` is the sign-in site's.
    fn sign(&self, audience: &str, subject: &str, now: i64) -> Result<String, PushError> {
        let part = |value: Value| BASE64.encode(value.to_string());
        let claims = json!({ "aud": audience, "exp": now.saturating_add(SIGNED), "sub": subject });
        let said = format!(
            "{}.{}",
            part(json!({ "typ": "JWT", "alg": "ES256" })),
            part(claims)
        );
        let signature = self.pair.sign(&SystemRandom::new(), said.as_bytes())?;
        Ok(format!(
            "vapid t={said}.{}, k={}",
            BASE64.encode(signature),
            self.public
        ))
    }
}

/// What an answer of a push service means.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Answer {
    Sent,
    /// The browser is no longer subscribed.
    Gone,
    /// The same push may pass later, not before these seconds.
    Later(i64),
    Refused(u16),
}

fn answer(status: u16, retry_after: Option<&str>) -> Answer {
    match status {
        200..=299 => Answer::Sent,
        404 | 410 => Answer::Gone,
        429 => {
            let asked = retry_after.and_then(|s| s.parse().ok());
            Answer::Later(asked.filter(|s| *s != 0).unwrap_or(60).clamp(1, 3600))
        }
        408 | 500.. => Answer::Later(0),
        _ => Answer::Refused(status),
    }
}

/// The way to the push services. The tests answer in their place.
type Post<'a> = &'a (dyn Fn(&OutsideRequest) -> Answer + Sync);

fn post(network: &Network, request: &OutsideRequest) -> Answer {
    let Ok(reply) = network.call(request) else {
        return Answer::Later(0);
    };
    let after = reply
        .headers
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("retry-after"));
    answer(reply.status, after.map(|(_, value)| value.as_str()))
}

/// Keeps a push of the notification `id` for the browsers of its person, and says so to [`run`].
pub(crate) fn queue(
    org: &Org,
    person: &str,
    id: i64,
    push: &sf_host::Push,
) -> Result<(), sf_members::MemberError> {
    let due = now().saturating_add(if push.urgent { 0 } else { WAIT });
    let kept = json!({
        "title": push.title,
        "body": push.body,
        "tag": push.tag,
        "urgent": push.urgent,
    });
    org.members().queue_push(person, id, &kept, due)?;
    org.pushes.notify_one();
    Ok(())
}

/// The request that hands a push to the service of its device; `None` when things changed since
/// it was sent: the app closed to its person, or their own choice.
fn request(
    org: &Org,
    waiting: &WaitingPush,
    signature: &str,
) -> Result<Option<OutsideRequest>, PushError> {
    let WaitingPush {
        person, app, push, ..
    } = waiting;
    let off = org
        .members()
        .chosen(Told::Push, person, app, waiting.message.as_deref())?
        .is_some_and(|choice| choice == "off");
    let Some(name) = org.app_name(app).filter(|_| !off && org.opens(person, app)) else {
        return Ok(None);
    };
    let given = |key: &str| push.get(key).and_then(Value::as_str);
    let (title, body) = if waiting.hidden {
        (name.as_str(), None)
    } else {
        (given("title").unwrap_or_default(), given("body"))
    };
    let tag = given("tag");
    let text = text_of(
        title,
        body,
        &format!(
            "{}{}/open/{}",
            org.origin(SIGN_IN_LABEL),
            crate::push_page::PUSH_PATH,
            waiting.notification
        ),
        // Two apps may name the same thing.
        tag.map(|tag| format!("{app}/{tag}")).as_deref(),
    );
    let urgent = push.get("urgent") == Some(&Value::Bool(true));
    let mut headers = vec![
        ("authorization", signature.to_owned()),
        ("content-encoding", "aes128gcm".to_owned()),
        ("content-type", "application/octet-stream".to_owned()),
        ("ttl", TTL.to_string()),
        ("urgency", if urgent { "high" } else { "normal" }.to_owned()),
    ];
    headers.extend(tag.map(|tag| ("topic", topic(app, tag))));
    Ok(Some(OutsideRequest {
        url: waiting.endpoint.clone(),
        method: "POST".to_owned(),
        headers: headers
            .into_iter()
            .map(|(name, value)| (name.to_owned(), value))
            .collect(),
        body: Some(seal(&waiting.p256dh, &waiting.auth, &text)?),
    }))
}

/// The signatures of the services, each kept for half its life: its end, and itself.
type Signatures = BTreeMap<String, (i64, String)>;

/// Sends one push; why it never will, when a service refuses it.
fn send(
    org: &Org,
    waiting: &WaitingPush,
    signature: &str,
    now: i64,
    post: Post<'_>,
) -> Result<Option<u16>, PushError> {
    let Some(request) = request(org, waiting, signature)? else {
        org.members().push_done(waiting.seq)?;
        return Ok(None);
    };
    let mut refused = None;
    match post(&request) {
        Answer::Later(seconds) => {
            if let Some(minutes) = RETRIES.get(waiting.attempts) {
                let wait = minutes
                    .saturating_mul(MINUTE)
                    .max(seconds.saturating_mul(1000));
                org.members()
                    .push_again(waiting.seq, now.saturating_add(wait))?;
                return Ok(None);
            }
        }
        Answer::Gone => {
            org.members()
                .remove_device(&waiting.person, &waiting.device)?;
        }
        Answer::Refused(status) => refused = Some(status),
        Answer::Sent => {}
    }
    org.members().push_done(waiting.seq)?;
    Ok(refused)
}

/// Sends what is due at `now`; blocks on the network. What the services refused, for the log.
fn send_due(
    org: &Org,
    signatures: &mut Signatures,
    now: i64,
    post: Post<'_>,
) -> Result<Vec<(String, u16)>, PushError> {
    let mut refused = Vec::new();
    loop {
        let due = org.members().pushes_due(now)?;
        if due.is_empty() {
            return Ok(refused);
        }
        let key = PushKey::of(&*org.vault()?)?;
        let subject = org.origin(SIGN_IN_LABEL);
        let seconds = now / 1000;
        signatures.retain(|_, (until, kept)| *until > seconds && kept.ends_with(&key.public));
        let audience = |push: &WaitingPush| {
            url::Url::parse(&push.endpoint)
                .map(|url| url.origin().ascii_serialization())
                .unwrap_or_default()
        };
        for push in &due {
            if let Entry::Vacant(place) = signatures.entry(audience(push)) {
                let signed = key.sign(place.key(), &subject, seconds)?;
                place.insert((seconds.saturating_add(SIGNED / 2), signed));
            }
        }
        for together in due.chunks(TOGETHER) {
            let answers = std::thread::scope(|scope| {
                let sending: Vec<_> = together
                    .iter()
                    .map(|push| {
                        let signature = signatures
                            .get(&audience(push))
                            .map_or("", |(_, signed)| signed.as_str());
                        scope.spawn(move || send(org, push, signature, now, post))
                    })
                    .collect();
                sending
                    .into_iter()
                    .map(|one| one.join().unwrap_or(Err(PushError::Crypto)))
                    .collect::<Vec<_>>()
            });
            for (push, answer) in together.iter().zip(answers) {
                refused.extend(answer?.map(|status| (push.app.clone(), status)));
            }
        }
    }
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Sends the pushes until the task is aborted: at once when an urgent one comes, else when the
/// turn of the next one comes. `warn` is told what could not be sent.
pub(crate) async fn run(org: Arc<Org>, warn: impl Fn(String)) {
    let network = Arc::new(Network::within(ANSWER, ANSWER_BYTES));
    let mut signatures = Signatures::new();
    loop {
        let (sender, network) = (Arc::clone(&org), Arc::clone(&network));
        let done = tokio::task::spawn_blocking(move || {
            let sent = send_due(&sender, &mut signatures, now(), &|request| {
                post(&network, request)
            });
            let next = sender.members().next_push().ok().flatten();
            (sent, next, signatures)
        })
        .await;
        let (sent, next, kept) =
            done.unwrap_or_else(|_| (Err(PushError::Crypto), None, Signatures::new()));
        signatures = kept;
        let mut wait = next.map_or(MINUTE, |n| n.saturating_sub(now()).clamp(0, MINUTE));
        match sent {
            Ok(refused) => {
                for (app, status) in refused {
                    warn(format!(
                        "{app}: a push service refused a notification ({status})"
                    ));
                }
            }
            // The disk is full, or the Vault cannot be read: looked at again in a minute.
            Err(error) => {
                warn(format!("the pushes wait: {error}"));
                wait = MINUTE;
            }
        }
        let wait = Duration::from_millis(u64::try_from(wait).unwrap_or(60_000));
        let _woken = tokio::time::timeout(wait, org.pushes.notified()).await;
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use ring::signature::{ECDSA_P256_SHA256_FIXED, UnparsedPublicKey};
    use sf_core::access::{ADMIN_TEAM, AppAccess, Method};
    use sf_members::{NewDevice, Notice};

    use super::*;
    use crate::sign_in::{AppInfo, SignInConfig};

    /// The example of RFC 8291, section 5: nobody else has these keys.
    const THEIRS: &str =
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
    const SIXTEEN: &str = "BTBZMqHH6r4Tts7J_aSIgg";
    const ENDPOINT: &str = "https://web.push.apple.com/abc";

    fn cases() -> Value {
        serde_json::from_str(include_str!("../../../fixtures/push/cases.json")).unwrap()
    }

    fn list<'a>(cases: &'a Value, key: &str) -> &'a Vec<Value> {
        cases[key].as_array().unwrap()
    }

    fn bytes(text: &str) -> Vec<u8> {
        BASE64.decode(text).unwrap()
    }

    #[test]
    fn the_push_services_are_written_to_and_read_as_in_the_cloud() {
        let cases = cases();
        for case in list(&cases, "endpoints") {
            let known = is_endpoint(case["address"].as_str().unwrap());
            assert_eq!(Some(known), case["known"].as_bool(), "{case}");
        }
        for case in list(&cases, "labels") {
            assert_eq!(device_label(case["agent"].as_str().unwrap()), case["label"]);
        }
        for case in list(&cases, "topics") {
            let of = |key: &str| case[key].as_str().unwrap();
            assert_eq!(topic(of("app"), of("tag")), of("topic"));
        }
        let json = |text: &str| serde_json::from_str::<Value>(text).unwrap();
        for case in list(&cases, "texts") {
            let of = |key: &str| case["note"][key].as_str();
            let text = text_of(
                of("title").unwrap(),
                of("body"),
                of("navigate").unwrap(),
                of("tag"),
            );
            assert_eq!(json(&text), json(case["text"].as_str().unwrap()));
        }
        for case in list(&cases, "answers") {
            let status = u16::try_from(case["status"].as_u64().unwrap()).unwrap();
            let expected = &case["answer"];
            let is = |key: &str| expected[key] == true;
            let wanted = match (is("sent"), is("gone"), is("retry")) {
                (true, _, _) => Answer::Sent,
                (_, true, _) => Answer::Gone,
                (_, _, true) => Answer::Later(expected["after"].as_i64().unwrap_or(0)),
                _ => Answer::Refused(status),
            };
            assert_eq!(answer(status, case["after"].as_str()), wanted, "{case}");
        }
    }

    #[test]
    fn a_message_is_encrypted_as_rfc_8291_says() {
        let ours = bytes(
            "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
        );
        let salt = bytes("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        // What the two private keys of the example agree on.
        let shared = bytes("kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs");
        let text = "When I grow up, I want to be a watermelon";
        let body = sealed(
            &shared,
            (&bytes(THEIRS), &ours),
            &bytes(SIXTEEN),
            salt,
            text,
        )
        .unwrap();
        assert_eq!(
            BASE64.encode(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
        assert!(is_target(ENDPOINT, THEIRS, SIXTEEN));
        // 65 bytes, but no point of the curve.
        assert!(!is_target(
            ENDPOINT,
            &format!("B{}", "A".repeat(86)),
            SIXTEEN
        ));
        assert!(!is_target(ENDPOINT, THEIRS, "short"));
    }

    struct Fixture {
        org: Org,
        ada: String,
        device: String,
        private: agreement::EphemeralPrivateKey,
        public: Vec<u8>,
    }

    /// Ada, who may open Notes, with one browser.
    fn fixture(name: &str) -> Fixture {
        let dir = std::env::temp_dir().join(format!("sf-push-{name}-{}", std::process::id()));
        let _clean = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let info = AppInfo {
            access: AppAccess::from_manifest(&Value::Null),
            name: "Notes".to_owned(),
            summary: None,
            icon: None,
            secrets: Vec::new(),
            leaving: Vec::new(),
            connectors: Vec::new(),
            settings: None,
        };
        let apps = [("notes".to_owned(), info)].into();
        let org = Org::open(&dir, "acme.test", SignInConfig::default(), apps, |_| {}).unwrap();
        let private =
            agreement::EphemeralPrivateKey::generate(&agreement::ECDH_P256, &SystemRandom::new())
                .unwrap();
        let public = private.compute_public_key().unwrap().as_ref().to_vec();
        let members = org.members();
        let ada = members.add_person("ada@acme.test", None, false, 0).unwrap();
        members.add_to_team(ADMIN_TEAM, &ada).unwrap();
        let (session, _) = members.start_session(&ada, Method::EmailCode, 1).unwrap();
        let device = NewDevice {
            label: "Safari on Mac",
            endpoint: ENDPOINT,
            p256dh: &BASE64.encode(&public),
            auth: SIXTEEN,
        };
        let device = members.add_device(&ada, &session, device, 1).unwrap();
        drop(members);
        Fixture {
            org,
            ada,
            device,
            private,
            public,
        }
    }

    impl Fixture {
        fn tell(&self, urgent: bool) -> i64 {
            let notice = Notice {
                app: "notes",
                person: &self.ada,
                title: "Late",
                body: None,
                link: Some("/n/1"),
                by: None,
                tag: None,
                message: None,
                pushed: true,
            };
            let id = self.org.members().notify(&notice, 1).unwrap();
            let push = sf_host::Push {
                title: "Quote is late".to_owned(),
                body: Some("Roof".to_owned()),
                tag: Some("quote".to_owned()),
                urgent,
            };
            queue(&self.org, &self.ada, id, &push).unwrap();
            id
        }

        /// What left at `now`, each answered with `status`.
        fn sent(&self, now: i64, status: u16) -> (Vec<OutsideRequest>, Vec<(String, u16)>) {
            let requests = Mutex::new(Vec::new());
            let refused = send_due(&self.org, &mut Signatures::new(), now, &|request| {
                requests.lock().unwrap().push(request.clone());
                answer(status, None)
            });
            (requests.into_inner().unwrap(), refused.unwrap())
        }
    }

    #[test]
    fn a_push_waits_a_minute_and_only_its_browser_reads_it() {
        let f = fixture("one");
        let id = f.tell(false);
        assert!(f.sent(now(), 201).0.is_empty());
        let (requests, _) = f.sent(now() + WAIT, 201);
        assert_eq!(requests.len(), 1);
        assert!(f.sent(now() + 2 * WAIT, 201).0.is_empty());
        let request = &requests[0];
        assert_eq!(request.url, ENDPOINT);
        let headers: BTreeMap<_, _> = request.headers.iter().cloned().collect();
        assert_eq!(headers["urgency"], "normal");
        assert_eq!(headers["topic"], topic("notes", "quote"));

        // The signature is the Organization's, for this service only.
        let (said, key) = headers["authorization"]
            .strip_prefix("vapid t=")
            .and_then(|rest| rest.split_once(", k="))
            .unwrap();
        let (said, signature) = said.rsplit_once('.').unwrap();
        UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, bytes(key))
            .verify(said.as_bytes(), &bytes(signature))
            .unwrap();
        let claims: Value =
            serde_json::from_slice(&bytes(said.split_once('.').unwrap().1)).unwrap();
        assert_eq!(claims["aud"], "https://web.push.apple.com");
        assert_eq!(claims["sub"], f.org.origin(SIGN_IN_LABEL));

        // The browser opens it with its own key.
        let body = request.body.clone().unwrap();
        let (salt, ours) = (&body[..16], &body[21..86]);
        let mut record = body[86..].to_vec();
        let peer = agreement::UnparsedPublicKey::new(&agreement::ECDH_P256, ours);
        let text = agreement::agree_ephemeral(f.private, &peer, |shared| {
            let info: [&[u8]; 3] = [b"WebPush: info\0", &f.public, ours];
            let secret: [u8; 32] = derived(&bytes(SIXTEEN), shared, &info).unwrap();
            let key: [u8; 16] =
                derived(salt, &secret, &[b"Content-Encoding: aes128gcm\0"]).unwrap();
            let nonce: [u8; 12] = derived(salt, &secret, &[b"Content-Encoding: nonce\0"]).unwrap();
            let key =
                aead::LessSafeKey::new(aead::UnboundKey::new(&aead::AES_128_GCM, &key).unwrap());
            let nonce = aead::Nonce::assume_unique_for_key(nonce);
            let text = key
                .open_in_place(nonce, aead::Aad::empty(), &mut record)
                .unwrap();
            serde_json::from_slice::<Value>(text.strip_suffix(&[2]).unwrap()).unwrap()
        })
        .unwrap();
        let shown = &text["notification"];
        assert_eq!(shown["title"], "Quote is late");
        assert_eq!(shown["tag"], "notes/quote");
        let opens = format!("{}/_sf/push/open/{id}", f.org.origin(SIGN_IN_LABEL));
        assert_eq!(shown["navigate"], opens);
    }

    #[test]
    fn a_push_seen_or_turned_off_never_leaves_and_a_failed_one_comes_back() {
        let f = fixture("many");
        let id = f.tell(false);
        f.org.members().mark_read(&f.ada, Some(id), 2).unwrap();
        assert!(f.sent(now() + WAIT, 201).0.is_empty());

        f.tell(true);
        let choose = |choice| {
            let members = f.org.members();
            let app = (Some("notes"), None);
            members
                .choose(Told::Push, Some(&f.ada), app, choice)
                .unwrap();
        };
        choose(Some("off"));
        assert!(f.sent(now(), 201).0.is_empty());
        choose(None);
        assert!(f.sent(now(), 201).0.is_empty(), "it was dropped");

        // A service that is down is asked again, each time later, then no more.
        f.tell(true);
        let mut at = now();
        for minutes in RETRIES {
            assert_eq!(f.sent(at, 503).0.len(), 1);
            assert!(f.sent(at + minutes * MINUTE - 1, 503).0.is_empty());
            at += minutes * MINUTE;
        }
        assert_eq!(f.sent(at, 503).0.len(), 1);
        assert_eq!(f.org.members().next_push().unwrap(), None);

        f.tell(true);
        assert_eq!(f.sent(now(), 413).1, [("notes".to_owned(), 413)]);
        // The browser is no longer subscribed.
        f.tell(true);
        assert_eq!(f.sent(now(), 410).0.len(), 1);
        assert!(f.org.members().devices_of(&f.ada).unwrap().is_empty());
        assert!(!f.org.members().remove_device(&f.ada, &f.device).unwrap());
    }
}
