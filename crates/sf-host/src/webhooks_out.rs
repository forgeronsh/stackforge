//! Webhooks an app sends: an event of the manifest marked `webhook`, to the addresses an admin
//! gave for it. In the format of Standard Webhooks, so that who receives them has a library to
//! check them, and another Stackforge app needs only `on.webhook({ secret })`.
//!
//! `packages/host-core/src/webhooks-out.ts` is the same in TypeScript; `fixtures/webhooks/sent.json`
//! holds both to the same bytes.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use hmac::{Hmac, KeyInit as _, Mac as _};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sf_core::host::{ErrorKind, HostError};
use sha2::Sha256;

use crate::connectors;
use crate::http::{OutsideRequest, call_address};

/// How long the secret before still signs, once an admin replaced it, in seconds.
pub const OLD_SECRET_SECONDS: i64 = 86_400;
const SECRET_PREFIX: &str = "whsec_";

/// Where a webhook goes.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct WebhookTarget {
    pub url: String,
    /// The one in use, then the one before while it still signs.
    pub secrets: Vec<String>,
}

/// The addresses an admin gave for the events of one app, kept by its Organization.
pub trait WebhookTargets: Send + Sync {
    /// The ids of those that listen to `event`.
    ///
    /// # Errors
    /// When the store fails.
    fn listening(&self, event: &str) -> Result<Vec<String>, HostError>;
    /// `None`: removed, stopped, or no longer listening to it.
    ///
    /// # Errors
    /// When the store fails.
    fn open(&self, id: &str, event: &str) -> Result<Option<WebhookTarget>, HostError>;
    /// Keeps the last try; `status` is `None` when nobody answered. A 410 says that nobody will
    /// listen there again: it is stopped.
    ///
    /// # Errors
    /// When the store fails.
    fn tried(&self, id: &str, at: &str, status: Option<u16>) -> Result<(), HostError>;
}

/// What an app sends, whatever the address.
#[derive(Debug, Deserialize)]
pub(crate) struct WebhookMessage {
    pub event: String,
    pub id: String,
    pub at: String,
    pub payload: Value,
}

/// What the request carries, in this order.
#[derive(Serialize)]
struct Body<'a> {
    #[serde(rename = "type")]
    event: &'a str,
    timestamp: &'a str,
    data: &'a Value,
}

/// The secret of 32 random bytes, given by the caller.
#[must_use]
pub fn webhook_secret(random: [u8; 32]) -> String {
    format!("{SECRET_PREFIX}{}", STANDARD.encode(random))
}

/// Why an admin cannot give this address, or `None` when they can. `private`: the operator of the
/// server lets the apps reach it inside the network.
#[must_use]
pub fn refused_webhook(text: &str, private: impl Fn(&str) -> bool) -> Option<String> {
    match call_address(text) {
        None => Some("Give the whole address, https://..., without a password in it.".to_owned()),
        Some(url) => connectors::refused(&url, false, private),
    }
}

/// The request that carries `message` to `target`, signed at `now` (milliseconds).
pub(crate) fn request(
    target: &WebhookTarget,
    message: &WebhookMessage,
    now: i64,
) -> Result<OutsideRequest, HostError> {
    let internal = || HostError::new(ErrorKind::Internal, "A webhook could not be signed.");
    let body = serde_json::to_string(&Body {
        event: &message.event,
        timestamp: &message.at,
        data: &message.payload,
    })
    .map_err(|_| internal())?;
    let seconds = now.div_euclid(1000).to_string();
    let signatures = target
        .secrets
        .iter()
        .map(|secret| {
            let key = secret.strip_prefix(SECRET_PREFIX).unwrap_or(secret);
            let key = STANDARD.decode(key).map_err(|_| internal())?;
            let mut mac = Hmac::<Sha256>::new_from_slice(&key).map_err(|_| internal())?;
            mac.update(format!("{}.{seconds}.{body}", message.id).as_bytes());
            Ok(format!(
                "v1,{}",
                STANDARD.encode(mac.finalize().into_bytes())
            ))
        })
        .collect::<Result<Vec<_>, HostError>>()?;
    let headers = [
        ("content-type", "application/json".to_owned()),
        ("user-agent", "Stackforge".to_owned()),
        ("webhook-id", message.id.clone()),
        ("webhook-timestamp", seconds),
        ("webhook-signature", signatures.join(" ")),
    ];
    Ok(OutsideRequest {
        url: target.url.clone(),
        method: "POST".to_owned(),
        headers: headers.map(|(name, value)| (name.to_owned(), value)).into(),
        body: Some(body.into_bytes()),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Deserialize)]
    struct Case {
        target: WebhookTarget,
        message: WebhookMessage,
        now: i64,
        headers: Vec<(String, String)>,
        body: String,
    }

    #[test]
    fn a_webhook_is_written_and_signed_as_in_typescript() {
        let cases: Vec<Case> =
            serde_json::from_str(include_str!("../../../fixtures/webhooks/sent.json")).unwrap();
        assert!(cases.len() > 1);
        for case in cases {
            let sent = request(&case.target, &case.message, case.now).unwrap();
            assert_eq!(sent.url, case.target.url);
            assert_eq!(sent.headers, case.headers);
            assert_eq!(String::from_utf8(sent.body.unwrap()).unwrap(), case.body);
        }
    }

    #[test]
    fn an_address_is_public_unless_the_operator_opens_it() {
        let refused = |text: &str| refused_webhook(text, |host| host == "erp.internal").is_some();
        assert!(!refused("https://hooks.example.com/a?key=1"));
        assert!(!refused("http://erp.internal:8080/hook"));
        for wrong in [
            "hooks.example.com",
            "http://hooks.example.com",
            "https://me:pw@hooks.example.com",
            "https://10.0.0.8",
            "https://printer.local",
        ] {
            assert!(refused(wrong), "{wrong}");
        }
    }
}
