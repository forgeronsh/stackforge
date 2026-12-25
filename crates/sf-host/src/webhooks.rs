//! Webhooks: what another service posts at `/_sf/hooks/<name>` of an app. The host checks who
//! sent it before anything of the app runs, on the bytes as they came, and keeps the delivery as
//! a run (`work.rs`): the service gets its answer once it cannot be lost any more.
//!
//! `packages/host-core/src/webhooks.ts` is the same in TypeScript; `fixtures/webhooks/` holds
//! both to the same answers.

use std::collections::BTreeMap;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use hmac::{Hmac, KeyInit as _, Mac as _};
use serde::Deserialize;
use serde_json::{Map, Value};
use sha2::Sha256;

/// The largest delivery taken, in bytes.
pub const WEBHOOK_BYTES: usize = 1_048_576;

/// A webhook as the manifest declares it (`webhooks.<name>`).
#[derive(Debug, Clone, Deserialize)]
pub struct Webhook {
    pub provider: String,
    pub secret: String,
    pub events: Option<Vec<String>>,
    pub signature: Option<Signature>,
}

/// Where the provider `hmac` puts its signature.
#[derive(Debug, Clone, Deserialize)]
pub struct Signature {
    pub header: String,
    pub encoding: String,
    pub prefix: Option<String>,
    pub id: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct Delivery {
    pub method: String,
    /// Of the address, without the `?`.
    pub query: String,
    /// By lowercase name.
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

/// What a trigger gets of a delivery.
#[derive(Debug, Clone, PartialEq)]
pub struct Received {
    /// The service's own id of the delivery: the same one sent again starts nothing.
    pub id: Option<String>,
    /// What happened, in the service's words: `invoice.paid`, `issues.opened`.
    pub event: Option<String>,
    pub data: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct WebhookAnswer {
    pub status: u16,
    /// Plain text: a sentence, or what the service asked to hear back.
    pub text: String,
    /// Present: to keep as a run before answering.
    pub received: Option<Received>,
}

impl WebhookAnswer {
    pub(crate) fn new(status: u16, text: impl Into<String>) -> Self {
        Self {
            status,
            text: text.into(),
            received: None,
        }
    }
}

/// How old a signed delivery may be, and how far ahead its clock: a copy sent later is refused.
const TOLERANCE_MS: i64 = 300_000;

impl Delivery {
    fn header(&self, name: &str) -> &str {
        self.headers.get(name).map_or("", String::as_str)
    }
}

/// Checks one delivery: who sent it, and what to do with it. `now` is in milliseconds.
#[must_use]
pub fn receive(webhook: &Webhook, secret: &str, delivery: &Delivery, now: i64) -> WebhookAnswer {
    let provider = webhook.provider.as_str();
    if provider == "microsoft-graph" {
        // Asked when the subscription is made, before anything can be signed.
        let token = url::form_urlencoded::parse(delivery.query.as_bytes())
            .find(|(name, _)| name == "validationToken");
        if let Some((_, token)) = token {
            return WebhookAnswer::new(200, token);
        }
    }
    if delivery.method != "POST" {
        return WebhookAnswer::new(405, "Send a webhook with POST.");
    }
    if delivery.body.len() > WEBHOOK_BYTES {
        return WebhookAnswer::new(
            413,
            format!("A webhook holds at most {WEBHOOK_BYTES} bytes."),
        );
    }
    let data = parse(&delivery.body, delivery.header("content-type"));
    let known = if provider == "microsoft-graph" {
        from_graph(data.as_ref(), secret)
    } else {
        is_signed(webhook, secret, delivery, now)
    };
    if !known {
        return WebhookAnswer::new(
            401,
            "The signature of this webhook is missing, wrong or too old.",
        );
    }
    let Some(data) = data else {
        return WebhookAnswer::new(400, "This webhook is neither JSON nor a form.");
    };

    let of = |field: &str| {
        let value = data.get(field).and_then(Value::as_str);
        value.filter(|v| !v.is_empty()).map(str::to_owned)
    };
    let header = |name: &str| Some(delivery.header(name).to_owned());
    let (id, event) = match provider {
        "stripe" => (of("id"), of("type")),
        "github" => {
            let name = delivery.header("x-github-event");
            // Sent once, when the webhook is made.
            if name == "ping" {
                return WebhookAnswer::new(200, "Ready.");
            }
            let event = match of("action") {
                Some(action) => format!("{name}.{action}"),
                None => name.to_owned(),
            };
            (header("x-github-delivery"), Some(event))
        }
        "slack" => {
            if of("type").as_deref() == Some("url_verification")
                && let Some(challenge) = of("challenge")
            {
                return WebhookAnswer::new(200, challenge);
            }
            let inner = data.pointer("/event/type").and_then(Value::as_str);
            (
                of("event_id"),
                inner.map(str::to_owned).or_else(|| of("type")),
            )
        }
        "shopify" => (header("x-shopify-webhook-id"), header("x-shopify-topic")),
        "microsoft-graph" => (None, None),
        "hmac" => {
            let id = webhook.signature.as_ref().and_then(|s| s.id.as_deref());
            (id.and_then(header), of("type"))
        }
        _ => (header("webhook-id"), of("type")),
    };
    let id = id
        .filter(|id| !id.is_empty())
        .map(|id| id.chars().take(256).collect());
    let event = event.filter(|event| !event.is_empty());
    if !is_wanted(webhook.events.as_deref(), event.as_deref()) {
        return WebhookAnswer::new(200, "Not an event this app listens to.");
    }
    WebhookAnswer {
        received: Some(Received { id, event, data }),
        ..WebhookAnswer::new(200, "Received.")
    }
}

/// `issues` names every `issues.<action>` as well.
pub(crate) fn is_wanted(events: Option<&[String]>, event: Option<&str>) -> bool {
    let Some(events) = events else {
        return true;
    };
    event.is_some_and(|event| {
        events.iter().any(|name| {
            event
                .strip_prefix(name.as_str())
                .is_some_and(|rest| rest.is_empty() || rest.starts_with('.'))
        })
    })
}

fn is_signed(webhook: &Webhook, secret: &str, delivery: &Delivery, now: i64) -> bool {
    let fresh = |seconds: &str| {
        (1..=12).contains(&seconds.len())
            && seconds.bytes().all(|b| b.is_ascii_digit())
            && seconds
                .parse::<i64>()
                .is_ok_and(|at| (now - at * 1000).abs() <= TOLERANCE_MS)
    };
    let signed = |key: &[u8], before: &str, given: &[Option<Vec<u8>>]| {
        matches(key, before.as_bytes(), &delivery.body, given)
    };
    let key = secret.as_bytes();
    match webhook.provider.as_str() {
        "stripe" => {
            let parts: Vec<(&str, &str)> = delivery
                .header("stripe-signature")
                .split(',')
                .filter_map(|part| part.trim().split_once('='))
                .collect();
            let at = parts
                .iter()
                .find(|(name, _)| *name == "t")
                .map_or("", |(_, at)| *at);
            let given: Vec<_> = parts
                .iter()
                .filter(|(name, _)| *name == "v1")
                .map(|(_, value)| hex(value))
                .collect();
            fresh(at) && signed(key, &format!("{at}."), &given)
        }
        "github" => {
            let given = hex(after(delivery.header("x-hub-signature-256"), "sha256="));
            signed(key, "", &[given])
        }
        "slack" => {
            let at = delivery.header("x-slack-request-timestamp");
            let given = hex(after(delivery.header("x-slack-signature"), "v0="));
            fresh(at) && signed(key, &format!("v0:{at}:"), &[given])
        }
        "shopify" => signed(key, "", &[base64(delivery.header("x-shopify-hmac-sha256"))]),
        "hmac" => webhook.signature.as_ref().is_some_and(|signature| {
            let prefix = signature.prefix.as_deref().unwrap_or_default();
            let given = after(delivery.header(&signature.header), prefix);
            let given = match signature.encoding.as_str() {
                "base64" => base64(given),
                _ => hex(given),
            };
            signed(key, "", &[given])
        }),
        "standard" => {
            let (id, at) = (
                delivery.header("webhook-id"),
                delivery.header("webhook-timestamp"),
            );
            let given: Vec<_> = delivery
                .header("webhook-signature")
                .split(' ')
                .map(|part| base64(after(part, "v1,")))
                .collect();
            let own = base64(secret.strip_prefix("whsec_").unwrap_or(secret));
            own.is_some_and(|own| {
                !id.is_empty() && fresh(at) && signed(&own, &format!("{id}.{at}."), &given)
            })
        }
        _ => false,
    }
}

/// Microsoft Graph signs nothing: every notification repeats the secret of the subscription.
fn from_graph(data: Option<&Value>, secret: &str) -> bool {
    let list = data.and_then(|d| d.get("value")).and_then(Value::as_array);
    list.is_some_and(|list| {
        !secret.is_empty()
            && !list.is_empty()
            && list.iter().all(|one| {
                one.get("clientState")
                    .and_then(Value::as_str)
                    .is_some_and(|state| same(state.as_bytes(), secret.as_bytes()))
            })
    })
}

fn matches(key: &[u8], before: &[u8], body: &[u8], given: &[Option<Vec<u8>>]) -> bool {
    if key.is_empty() {
        return false;
    }
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(key) else {
        return false;
    };
    mac.update(before);
    mac.update(body);
    let wanted = mac.finalize().into_bytes();
    given.iter().flatten().any(|one| same(one, &wanted))
}

/// In a time that does not tell where they differ.
fn same(a: &[u8], b: &[u8]) -> bool {
    let differs = a.iter().zip(b).fold(0, |differs, (x, y)| differs | (x ^ y));
    a.len() == b.len() && differs == 0
}

/// What follows `prefix`; nothing when it is not there.
fn after<'a>(value: &'a str, prefix: &str) -> &'a str {
    value.strip_prefix(prefix).unwrap_or_default()
}

fn hex(value: &str) -> Option<Vec<u8>> {
    if value.is_empty() || value.len() % 2 == 1 || !value.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    value
        .as_bytes()
        .chunks(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok())
        .collect()
}

fn base64(value: &str) -> Option<Vec<u8>> {
    STANDARD.decode(value).ok().filter(|b| !b.is_empty())
}

/// The body as data: JSON, or the fields of a form (Slack's commands).
fn parse(body: &[u8], content_type: &str) -> Option<Value> {
    let text = std::str::from_utf8(body).ok()?;
    if content_type
        .to_ascii_lowercase()
        .starts_with("application/x-www-form-urlencoded")
    {
        let fields: Map<String, Value> = url::form_urlencoded::parse(text.as_bytes())
            .map(|(name, value)| (name.into_owned(), Value::String(value.into_owned())))
            .collect();
        return Some(Value::Object(fields));
    }
    serde_json::from_str(text).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        name: String,
        webhook: Webhook,
        secret: String,
        method: String,
        query: String,
        headers: BTreeMap<String, String>,
        body: String,
        now: i64,
        expect: Value,
    }

    #[test]
    fn every_fixture_gets_its_answer() {
        let text = include_str!("../../../fixtures/webhooks/deliveries.json");
        let cases: Vec<Case> = serde_json::from_str(text).unwrap();
        assert!(cases.len() > 20);
        for case in cases {
            let delivery = Delivery {
                method: case.method,
                query: case.query,
                headers: case.headers,
                body: case.body.into_bytes(),
            };
            let answer = receive(&case.webhook, &case.secret, &delivery, case.now);
            let mut got = serde_json::json!({ "status": answer.status, "text": answer.text });
            if let Some(r) = answer.received {
                got["received"] =
                    serde_json::json!({ "id": r.id, "event": r.event, "data": r.data });
            }
            assert_eq!(got, case.expect, "{}", case.name);
        }
    }
}
