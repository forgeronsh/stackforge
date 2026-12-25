//! An app's calls outside (`http.fetch`): where they may go. The same rules as
//! `packages/host-core/src/http.ts`; the conformance group `http` keeps both in step.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};
use url::{Host as UrlHost, Url};

use crate::connectors::DatabaseQuery;

/// A call that passed the checks: header names in lower case, the connection's own left out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutsideRequest {
    pub url: String,
    pub method: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<Vec<u8>>,
}

/// What an address answered.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutsideReply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Makes the calls outside, without following a redirect.
pub trait Outside: Send + Sync {
    /// Makes one call.
    ///
    /// # Errors
    /// `timeout`, `unavailable` when the address cannot be reached, `too_large` when its answer
    /// passes `http_body_bytes`.
    fn call(&self, request: &OutsideRequest) -> Result<OutsideReply, HostError>;

    /// Runs one statement on a database, and gives `connector.query`'s result.
    ///
    /// # Errors
    /// What the database refuses, `timeout`, `unavailable` when it cannot be reached.
    fn query(&self, _query: &DatabaseQuery<'_>) -> OpResult {
        Err(HostError::new(
            ErrorKind::Unavailable,
            "This host does not reach databases.",
        ))
    }

    /// Whether the operator lets the apps reach this host inside the network.
    fn opens(&self, _host: &str) -> bool {
        false
    }
}

/// Names that only mean something inside a private network: never outside, even declared.
const PRIVATE_SUFFIXES: &[&str] = &[".localhost", ".local", ".internal", ".home.arpa"];

/// The url of a call: an http or https address, without a user name or a password in it.
pub(crate) fn call_address(text: &str) -> Option<Url> {
    let url = Url::parse(text).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none_or(str::is_empty))
    .then_some(url)
}

/// Why the app may not call `url`, or `None` when it may. `targets` are the hosts its manifest
/// names under `network.fetch`, approved by the Organization.
pub(crate) fn refused_address(url: &Url, targets: &[String], development: bool) -> Option<String> {
    let host = url.host_str().unwrap_or_default();
    let declared = targets.iter().any(|target| {
        let target = target.to_lowercase();
        target
            .strip_prefix('*')
            .filter(|suffix| suffix.starts_with('.'))
            .map_or(host == target, |suffix| host.ends_with(suffix))
    });
    if !declared {
        return Some(format!("`{host}` is not among the hosts of network.fetch."));
    }
    refused_host(url, development, false)
}

/// Why no app may reach `url`, whoever chose the address, or `None`. `any_port`: an admin chose
/// it, and says on which port the service listens.
pub(crate) fn refused_host(url: &Url, development: bool, any_port: bool) -> Option<String> {
    let host = url.host_str().unwrap_or_default();
    // A developer's own services: only a development host has a machine of its own to call.
    if development && matches!(host, "localhost" | "127.0.0.1") {
        return None;
    }
    if url.scheme() != "https" {
        return Some("An app calls https addresses only.".to_owned());
    }
    if url.port().is_some() && !any_port {
        return Some("An app calls an address on its usual port only.".to_owned());
    }
    if !matches!(url.host(), Some(UrlHost::Domain(_))) {
        return Some("An app calls a host by its name, never by its IP address.".to_owned());
    }
    // `printer.local.` is `printer.local` for a resolver, not for the check below.
    if host.ends_with('.') {
        return Some("An app calls a host by its name, without a final dot.".to_owned());
    }
    if !host.contains('.') || PRIVATE_SUFFIXES.iter().any(|s| host.ends_with(s)) {
        return Some(format!("`{host}` is a name of a private network."));
    }
    None
}

/// Headers of the connection or of the network in between: the host's to set, never the app's.
fn connection_header(name: &str) -> bool {
    matches!(
        name,
        "accept-encoding"
            | "connection"
            | "content-length"
            | "expect"
            | "host"
            | "keep-alive"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    ) || name.starts_with("proxy-")
        || name.starts_with("cf-")
}

/// The call as it goes out, from arguments already checked.
pub(crate) fn request(mut url: Url, args: &Value) -> Result<OutsideRequest, HostError> {
    url.set_fragment(None);
    let text = |value: &Value, key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
    let body = match args.get("body").and_then(Value::as_str) {
        None => None,
        Some(body) => Some(STANDARD.decode(body).map_err(|_| {
            HostError::new(
                ErrorKind::MalformedCall,
                "Invalid call to http.fetch at body.",
            )
        })?),
    };
    if body
        .as_ref()
        .is_some_and(|b| b.len() > limits::HTTP_BODY_BYTES)
    {
        return Err(HostError::new(
            ErrorKind::TooLarge,
            format!(
                "A call outside sends at most {} bytes of body.",
                limits::HTTP_BODY_BYTES
            ),
        ));
    }
    Ok(OutsideRequest {
        url: url.into(),
        method: text(args, "method").unwrap_or_else(|| "GET".to_owned()),
        headers: args
            .get("headers")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|h| Some((text(h, "name")?.to_lowercase(), text(h, "value")?)))
            .filter(|(name, _)| !connection_header(name))
            .collect(),
        body,
    })
}

/// The answer as host-api/1 gives it.
pub(crate) fn reply(reply: OutsideReply) -> Value {
    json!({
        "status": reply.status,
        "headers": reply
            .headers
            .into_iter()
            .map(|(name, value)| json!({ "name": name, "value": value }))
            .collect::<Vec<_>>(),
        "body": STANDARD.encode(reply.body),
    })
}
