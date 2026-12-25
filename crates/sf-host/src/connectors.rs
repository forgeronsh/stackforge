//! An app's connectors: where a call through one goes, and what the host adds to it. The app
//! gives a path; the address and the proof of who calls come from the Vault, and the app sees
//! neither. The same rules as `packages/host-core/src/connectors.ts`; `fixtures/connectors/`
//! holds both to the same answers.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::{Deserialize, Serialize};
use url::Url;

use crate::http;

/// The name the Vault keeps a connector under: no secret of an app can be called this.
#[must_use]
pub fn connection_key(connector: &str) -> String {
    format!("connector/{connector}")
}

/// Where a connector leads and how to prove who calls, as the Vault keeps it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Connection {
    pub url: String,
    pub auth: ConnectionAuth,
    /// For an account connected with OAuth: whose it is, and what else its token opens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<ConnectedAccount>,
}

/// The account a [`Connection`] acts with.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectedAccount {
    /// The address of the account, when its service tells it.
    pub label: Option<String>,
    /// The other hosts of the service (`*.googleapis.com`).
    pub hosts: Vec<String>,
}

/// Where the token address of a service reads the client: in the form, or as `basic`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ClientAuth {
    #[default]
    Body,
    Basic,
}

/// What proves to the other side who calls.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum ConnectionAuth {
    None,
    Bearer {
        token: String,
    },
    Basic {
        username: String,
        password: String,
    },
    Header {
        name: String,
        value: String,
    },
    /// An OAuth 2.0 service of the admin's choice, and the client it registered. A connector
    /// never calls with this: an account connected through it has a bearer token of its own.
    OAuth2 {
        authorize_url: String,
        token_url: String,
        client_id: String,
        client_secret: String,
        #[serde(default)]
        client_auth: ClientAuth,
    },
}

impl std::fmt::Debug for Connection {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Connection({}, {})", self.url, self.auth.kind())
    }
}

impl ConnectionAuth {
    #[must_use]
    pub const fn kind(&self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Bearer { .. } => "bearer",
            Self::Basic { .. } => "basic",
            Self::Header { .. } => "header",
            Self::OAuth2 { .. } => "oauth2",
        }
    }

    /// The header that proves who calls, if the service asks for one.
    fn proof(&self) -> Option<(String, String)> {
        let authorization = |value| Some(("authorization".to_owned(), value));
        match self {
            Self::None | Self::OAuth2 { .. } => None,
            Self::Bearer { token } => authorization(format!("Bearer {token}")),
            Self::Basic { username, password } => authorization(format!(
                "Basic {}",
                STANDARD.encode(format!("{username}:{password}"))
            )),
            Self::Header { name, value } => Some((name.to_lowercase(), value.clone())),
        }
    }

    /// The app's headers, with the proof in the place of whatever the app wrote there.
    pub(crate) fn prove(&self, headers: &mut Vec<(String, String)>) {
        if let Some(proof) = self.proof() {
            headers.retain(|(name, _)| *name != proof.0);
            headers.push(proof);
        }
    }

    /// What a run's logs must never show of it.
    pub(crate) fn hidden(&self) -> Vec<String> {
        match self {
            Self::None => Vec::new(),
            Self::Bearer { token } => vec![token.clone()],
            Self::Basic { username, password } => vec![
                password.clone(),
                STANDARD.encode(format!("{username}:{password}")),
            ],
            Self::Header { value, .. } => vec![value.clone()],
            Self::OAuth2 { client_secret, .. } => vec![client_secret.clone()],
        }
    }
}

/// The address of a connector: http(s), with no user name, query or fragment in it.
pub(crate) fn base(text: &str) -> Option<Url> {
    http::call_address(text).filter(|_| !text.contains(['?', '#']))
}

/// Why an admin cannot connect to this address, or `None` when they can. `private`: the
/// operator of the server lets the apps reach it inside the network.
#[must_use]
pub fn refused_connection(
    text: &str,
    development: bool,
    private: impl Fn(&str) -> bool,
) -> Option<String> {
    match base(text).filter(|base| !climbs(base.path())) {
        None => Some(
            "Write an address such as `https://erp.example.com/api`: no user name, query nor fragment."
                .to_owned(),
        ),
        Some(base) => refused(&base, development, private),
    }
}

/// Why no app may reach the address an admin chose, or `None`.
pub(crate) fn refused(
    url: &Url,
    development: bool,
    private: impl Fn(&str) -> bool,
) -> Option<String> {
    if private(url.host_str().unwrap_or_default()) {
        return None;
    }
    http::refused_host(url, development, true)
}

/// Whether a server that decodes a path before it reads it would climb out of a folder.
fn climbs(path: &str) -> bool {
    path.to_lowercase()
        .replace("%2e", ".")
        .replace("%2f", "/")
        .replace("%5c", "/")
        .split('/')
        .any(|part| part == "..")
}

/// Where a call goes: `path` after the connector's address, or a whole address under it. `None`
/// when it would lead anywhere else, whatever its spelling: the proof goes nowhere else.
/// `hosts`: the other hosts the connected account opens, each at any path.
pub(crate) fn address(base: &Url, path: &str, hosts: &[String]) -> Option<Url> {
    let folder = base.path().trim_end_matches('/');
    let origin = base.origin().ascii_serialization();
    // Joined as text: the host is closed by its slash, so nothing in `path` can change it.
    let text = if path.starts_with('/') {
        format!("{origin}{folder}{path}")
    } else {
        path.to_owned()
    };
    let url = http::call_address(&text)?;
    let under = url
        .path()
        .strip_prefix(folder)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'));
    let host = url.host_str().unwrap_or_default();
    let elsewhere = url.scheme() == "https"
        && url.port().is_none()
        && hosts.iter().any(|open| match open.strip_prefix('*') {
            Some(end) => host.ends_with(end),
            None => host == open,
        });
    let within = url.origin() == base.origin() && under;
    ((elsewhere || within) && !climbs(url.path())).then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_stays_under_its_connector_as_the_fixtures_say() {
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../../../fixtures/connectors/addresses.json"))
                .unwrap();
        for case in fixtures["addresses"].as_array().unwrap() {
            let base = base(case["base"].as_str().unwrap()).unwrap();
            let hosts: Vec<String> =
                serde_json::from_value(case["hosts"].clone()).unwrap_or_default();
            let url = address(&base, case["path"].as_str().unwrap(), &hosts).map(|mut url| {
                url.set_fragment(None);
                url.to_string()
            });
            assert_eq!(url.as_deref(), case["url"].as_str(), "{case}");
        }
        for case in fixtures["bases"].as_array().unwrap() {
            let refused = refused_connection(case["url"].as_str().unwrap(), false, |_| false);
            assert_eq!(refused.is_none(), case["accepted"] == true, "{case}");
        }
    }

    #[test]
    fn the_operator_opens_an_address_inside_the_network() {
        let open = |host: &str| host == "erp.local";
        assert_eq!(
            refused_connection("http://erp.local:8069", false, open),
            None
        );
        assert!(refused_connection("http://other.local", false, open).is_some());
    }

    #[test]
    fn the_proof_takes_the_place_of_what_the_app_wrote() {
        let mut headers = vec![("authorization".to_owned(), "Bearer mine".to_owned())];
        let auth: ConnectionAuth =
            serde_json::from_str(r#"{"kind":"basic","username":"é","password":"p"}"#).unwrap();
        auth.prove(&mut headers);
        assert_eq!(
            headers,
            [("authorization".to_owned(), "Basic w6k6cA==".to_owned())]
        );
    }
}
