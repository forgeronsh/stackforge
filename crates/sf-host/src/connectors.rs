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

/// Where a database is: what the address of its connector says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DatabaseAddress {
    /// `postgres` or `mysql`.
    pub engine: &'static str,
    pub host: String,
    pub port: u16,
    pub database: String,
}

/// One statement of an app, once the host checked where it goes.
pub struct DatabaseQuery<'a> {
    pub address: &'a DatabaseAddress,
    pub user: &'a str,
    pub password: &'a str,
    /// Whether the connector declares `write`.
    pub write: bool,
    pub sql: &'a str,
    pub params: &'a [serde_json::Value],
}

/// Whether a connector of this type leads to a database.
#[must_use]
pub fn is_database(kind: &str) -> bool {
    matches!(kind, "postgres" | "mysql")
}

fn usual_port(engine: &str) -> u16 {
    if engine == "mysql" { 3306 } else { 5432 }
}

/// Where the address of a database leads (`postgres://db.example.com:5432/sales`). The name and
/// the password go apart.
pub(crate) fn database(text: &str) -> Option<DatabaseAddress> {
    let (scheme, rest) = text.split_once("://")?;
    let engine = match scheme.to_lowercase().as_str() {
        "postgres" | "postgresql" => "postgres",
        "mysql" => "mysql",
        _ => return None,
    };
    let (place, name) = rest.split_once('/')?;
    let plain = |part: &str| {
        !part.is_empty()
            && !part.contains(['/', '?', '#', '@'])
            && !part.contains(char::is_whitespace)
    };
    if !plain(place) || !plain(name) {
        return None;
    }
    // Read as an address of a scheme with no usual port, so that a host is written one way only.
    let read = Url::parse(&format!("https://{place}")).ok()?;
    let port = match read.port() {
        Some(port) => port,
        None if place.ends_with(":443") => 443,
        None => usual_port(engine),
    };
    let database = percent_decoded(name)?;
    Some(DatabaseAddress {
        engine,
        host: read.host_str()?.to_owned(),
        port,
        database,
    })
}

/// The address of a database without the name and the password in it, and these, as a developer
/// writes them in one line. What follows a `?` is for other clients.
#[must_use]
pub fn split_login(text: &str) -> (String, Option<(String, String)>) {
    let text = text.split('?').next().unwrap_or_default();
    let parts = text
        .split_once("://")
        .and_then(|(scheme, rest)| Some((scheme, rest.rsplit_once('@')?)));
    let Some((scheme, (login, place))) = parts else {
        return (text.to_owned(), None);
    };
    let (user, password) = login.split_once(':').unwrap_or((login, ""));
    let plain = |part: &str| percent_decoded(part).unwrap_or_else(|| part.to_owned());
    (
        format!("{scheme}://{place}"),
        Some((plain(user), plain(password))),
    )
}

fn percent_decoded(text: &str) -> Option<String> {
    let mut bytes = Vec::new();
    let mut rest = text.as_bytes();
    while let Some((first, after)) = rest.split_first() {
        rest = after;
        if *first == b'%' {
            let (digits, after) = rest.split_at_checked(2)?;
            bytes.push(u8::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()?);
            rest = after;
        } else {
            bytes.push(*first);
        }
    }
    String::from_utf8(bytes).ok()
}

/// Why no app may reach a database there, or `None`.
pub(crate) fn refused_database(
    address: &DatabaseAddress,
    development: bool,
    private: impl Fn(&str) -> bool,
) -> Option<String> {
    match Url::parse(&format!("https://{}:{}", address.host, address.port)) {
        Ok(url) => refused(&url, development, private),
        Err(_) => Some("This address cannot be read.".to_owned()),
    }
}

/// Why an admin cannot connect to this address, or `None` when they can. `private`: the
/// operator of the server lets the apps reach it inside the network.
#[must_use]
pub fn refused_connection(
    kind: &str,
    text: &str,
    development: bool,
    private: impl Fn(&str) -> bool,
) -> Option<String> {
    if text.starts_with("agent://") {
        return Some(
            "This host has no agents: it reaches the network it is in by itself. Write the address of the service or of the database."
                .to_owned(),
        );
    }
    if is_database(kind) {
        return match database(text).filter(|address| address.engine == kind) {
            Some(address) => refused_database(&address, development, private),
            None => Some(format!(
                "Write an address such as `{kind}://db.example.com:{}/sales`: the name and the password go apart.",
                usual_port(kind)
            )),
        };
    }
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
            let refused = refused_connection(
                case["type"].as_str().unwrap_or("http"),
                case["url"].as_str().unwrap(),
                false,
                |_| false,
            );
            assert_eq!(refused.is_none(), case["accepted"] == true, "{case}");
        }
    }

    #[test]
    fn a_database_is_where_the_fixtures_say() {
        let fixtures: serde_json::Value =
            serde_json::from_str(include_str!("../../../fixtures/connectors/addresses.json"))
                .unwrap();
        for case in fixtures["databases"].as_array().unwrap() {
            let found = database(case["url"].as_str().unwrap()).map(|a| {
                serde_json::json!({
                    "engine": a.engine, "host": a.host, "port": a.port, "database": a.database
                })
            });
            assert_eq!(found.unwrap_or_default(), case["address"], "{case}");
        }
    }

    #[test]
    fn a_login_leaves_the_address_of_a_database() {
        let (url, login) = split_login("postgres://me:p%40ss@localhost:5432/shop?sslmode=disable");
        assert_eq!(url, "postgres://localhost:5432/shop");
        assert_eq!(login, Some(("me".into(), "p@ss".into())));
        assert_eq!(
            split_login("mysql://db/shop"),
            ("mysql://db/shop".into(), None)
        );
    }

    #[test]
    fn the_operator_opens_an_address_inside_the_network() {
        let open = |host: &str| host == "erp.local";
        assert_eq!(
            refused_connection("http", "http://erp.local:8069", false, open),
            None
        );
        assert!(refused_connection("http", "http://other.local", false, open).is_some());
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
