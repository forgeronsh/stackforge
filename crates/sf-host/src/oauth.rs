//! OAuth 2.0 (RFC 6749) with PKCE (RFC 7636), as a client: the address a person says yes at, the
//! two calls that give tokens, and how their answer reads. No I/O here: the runtime makes the
//! calls and keeps the tokens.
//!
//! The same rules as `packages/host-core/src/oauth.ts`; `fixtures/connectors/oauth.json` holds
//! both to the same answers.

use std::collections::BTreeSet;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::{Url, form_urlencoded};

use crate::connectors::{ClientAuth, Connection, ConnectionAuth};
use crate::http::{OutsideReply, OutsideRequest};

/// The services whose addresses the host knows: an admin gives a client only.
pub const OAUTH_PROVIDERS: &[&str] = &["google", "microsoft"];

/// The client an admin registered at a provider, for every app of the Organization.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OAuthClient {
    pub client_id: String,
    pub client_secret: String,
    /// Microsoft: the tenant whose accounts connect. Absent, any work or school account.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tenant: Option<String>,
}

/// A service accounts are connected at, and the client the Organization has there.
#[derive(Clone)]
pub struct OAuthService {
    authorize: String,
    token: String,
    pub client_id: String,
    client_secret: String,
    client_auth: ClientAuth,
    /// Where the calls of the app go.
    pub url: String,
    /// The other hosts its tokens open.
    pub hosts: Vec<String>,
    /// Asked on top of the app's scopes: to be told whose account it is, and to be renewed.
    scopes: &'static [&'static str],
    /// What this service needs in the address a person says yes at.
    params: Vec<(&'static str, String)>,
    /// Whether its answer names the scopes as they were asked, so that a missing one shows.
    names_scopes: bool,
}

impl OAuthService {
    /// Google or Microsoft, with the Organization's client; `None` for any other name.
    #[must_use]
    pub fn of_provider(provider: &str, client: OAuthClient) -> Option<Self> {
        let service = Self {
            authorize: String::new(),
            token: String::new(),
            client_id: client.client_id,
            client_secret: client.client_secret,
            client_auth: ClientAuth::Body,
            url: String::new(),
            hosts: Vec::new(),
            scopes: &[],
            params: Vec::new(),
            names_scopes: true,
        };
        match provider {
            "google" => Some(Self {
                authorize: "https://accounts.google.com/o/oauth2/v2/auth".into(),
                token: "https://oauth2.googleapis.com/token".into(),
                url: "https://www.googleapis.com".into(),
                hosts: vec!["*.googleapis.com".into()],
                scopes: &["openid", "email"],
                // Google gives a token to renew with only when it asks again.
                params: vec![
                    ("access_type", "offline".into()),
                    ("prompt", "consent".into()),
                ],
                ..service
            }),
            "microsoft" => {
                let tenant = client.tenant.as_deref().unwrap_or("organizations");
                let address =
                    |end: &str| format!("https://login.microsoftonline.com/{tenant}/{end}");
                Some(Self {
                    authorize: address("oauth2/v2.0/authorize"),
                    token: address("oauth2/v2.0/token"),
                    url: "https://graph.microsoft.com/v1.0".into(),
                    hosts: vec!["graph.microsoft.com".into()],
                    scopes: &["openid", "email", "profile", "offline_access"],
                    params: vec![("prompt", "select_account".into())],
                    ..service
                })
            }
            _ => None,
        }
    }

    /// A service of the admin's choice, or `None` when the connection is no OAuth one.
    #[must_use]
    pub fn of_connection(connection: Connection) -> Option<Self> {
        let ConnectionAuth::OAuth2 {
            authorize_url,
            token_url,
            client_id,
            client_secret,
            client_auth,
        } = connection.auth
        else {
            return None;
        };
        Some(Self {
            authorize: authorize_url,
            token: token_url,
            client_id,
            client_secret,
            client_auth,
            url: connection.url,
            hosts: Vec::new(),
            scopes: &[],
            params: Vec::new(),
            names_scopes: false,
        })
    }

    /// The company's own service, which people sign in at: it gives no address to call.
    pub(crate) fn of_company(
        (authorize, token): (&str, &str),
        (client_id, client_secret): (&str, &str),
        client_auth: ClientAuth,
        params: Vec<(&'static str, String)>,
    ) -> Self {
        Self {
            authorize: authorize.to_owned(),
            token: token.to_owned(),
            client_id: client_id.to_owned(),
            client_secret: client_secret.to_owned(),
            client_auth,
            url: String::new(),
            hosts: Vec::new(),
            scopes: &["openid", "email", "profile"],
            params,
            names_scopes: false,
        }
    }

    /// Where a person says yes. `challenge`: the S256 of the verifier that stays here. `None`:
    /// the address of the service does not read.
    #[must_use]
    pub fn authorize_address(
        &self,
        scopes: &[String],
        redirect: &str,
        state: &str,
        challenge: &str,
    ) -> Option<String> {
        let mut url = Url::parse(&self.authorize).ok()?;
        let mut asked: Vec<&str> = Vec::new();
        for scope in self
            .scopes
            .iter()
            .copied()
            .chain(scopes.iter().map(String::as_str))
        {
            if !asked.contains(&scope) {
                asked.push(scope);
            }
        }
        let scope = asked.join(" ");
        let mut params = vec![
            ("response_type", "code"),
            ("client_id", self.client_id.as_str()),
            ("redirect_uri", redirect),
            ("scope", scope.as_str()),
            ("state", state),
            ("code_challenge", challenge),
            ("code_challenge_method", "S256"),
        ];
        params.extend(
            self.params
                .iter()
                .map(|(name, value)| (*name, value.as_str())),
        );
        params.retain(|(_, value)| !value.is_empty());
        let own: Vec<(String, String)> = url
            .query_pairs()
            .filter(|(name, _)| !params.iter().any(|(ours, _)| ours == name))
            .map(|(name, value)| (name.into_owned(), value.into_owned()))
            .collect();
        url.query_pairs_mut()
            .clear()
            .extend_pairs(own)
            .extend_pairs(params);
        Some(url.into())
    }

    /// The call that trades the code a person came back with.
    #[must_use]
    pub fn code_call(&self, code: &str, verifier: &str, redirect: &str) -> OutsideRequest {
        self.token_call(&[
            ("grant_type", "authorization_code"),
            ("code", code),
            ("redirect_uri", redirect),
            ("code_verifier", verifier),
        ])
    }

    /// The call that renews an access.
    #[must_use]
    pub fn renewal_call(&self, refresh_token: &str) -> OutsideRequest {
        self.token_call(&[
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh_token),
        ])
    }

    fn token_call(&self, form: &[(&str, &str)]) -> OutsideRequest {
        let mut body = form_urlencoded::Serializer::new(String::new());
        body.extend_pairs(form);
        let mut headers = vec![
            ("accept".to_owned(), "application/json".to_owned()),
            (
                "content-type".to_owned(),
                "application/x-www-form-urlencoded".to_owned(),
            ),
        ];
        match self.client_auth {
            ClientAuth::Body => {
                body.append_pair("client_id", &self.client_id);
                body.append_pair("client_secret", &self.client_secret);
            }
            ClientAuth::Basic => {
                // RFC 6749, 2.3.1: each half written as in a form, then together in base64.
                let half = |text: &str| -> String {
                    form_urlencoded::byte_serialize(text.as_bytes()).collect()
                };
                let pair = format!("{}:{}", half(&self.client_id), half(&self.client_secret));
                headers.push((
                    "authorization".to_owned(),
                    format!("Basic {}", STANDARD.encode(pair)),
                ));
            }
        }
        OutsideRequest {
            url: self.token.clone(),
            method: "POST".to_owned(),
            headers,
            body: Some(body.finish().into_bytes()),
        }
    }

    /// The scopes the person left out, when the service says what they gave.
    #[must_use]
    pub fn missing_scopes(&self, asked: &[String], given: Option<&[String]>) -> Vec<String> {
        let Some(given) = given.filter(|_| self.names_scopes) else {
            return Vec::new();
        };
        let had: BTreeSet<String> = given.iter().map(|scope| short(scope)).collect();
        asked
            .iter()
            .filter(|scope| short(scope) != ".default" && !had.contains(&short(scope)))
            .cloned()
            .collect()
    }
}

/// `https://graph.microsoft.com/Mail.Read` and `Mail.Read` are the same scope.
fn short(scope: &str) -> String {
    scope.rsplit('/').next().unwrap_or(scope).to_lowercase()
}

/// What a service gave.
#[derive(Clone, PartialEq, Eq)]
pub struct Tokens {
    pub access: String,
    /// `None`: the one in use goes on, or there is none.
    pub refresh: Option<String>,
    /// Milliseconds since the epoch.
    pub expires: Option<i64>,
    /// The scopes given, when the service says them.
    pub scopes: Option<Vec<String>>,
    /// The identity token as it came, for who checks it.
    pub identity: Option<String>,
}

/// A service gave no token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TokenRefusal {
    /// The person has to say yes again; otherwise the same call may work later.
    pub over: bool,
    pub code: String,
}

/// What the token address answered. `now` in milliseconds.
///
/// # Errors
/// When the answer holds no bearer token.
pub fn read_tokens(reply: &OutsideReply, now: i64) -> Result<Tokens, TokenRefusal> {
    let body: Value = serde_json::from_slice(&reply.body).unwrap_or(Value::Null);
    let text = |key: &str| {
        let value = body.get(key).and_then(Value::as_str);
        value.filter(|v| !v.is_empty()).map(str::to_owned)
    };
    let bearer = text("token_type").is_none_or(|kind| kind.eq_ignore_ascii_case("bearer"));
    // A refusal may come with a 200 (GitHub). What the host adds to a header stays on one line.
    let access = text("access_token")
        .filter(|_| reply.status == 200 && bearer)
        .filter(|token| token.bytes().all(|b| (b' '..=b'~').contains(&b)));
    let Some(access) = access else {
        let code = text("error").unwrap_or_else(|| format!("http_{}", reply.status));
        // The refusals a new call never lifts: only the person does.
        let over = matches!(
            code.as_str(),
            "invalid_grant" | "interaction_required" | "consent_required"
        );
        let code = code.chars().take(100).collect();
        return Err(TokenRefusal { over, code });
    };
    let seconds = body.get("expires_in").and_then(|value| {
        let written = value.as_str().and_then(|text| text.trim().parse().ok());
        value.as_i64().or(written)
    });
    Ok(Tokens {
        access,
        refresh: text("refresh_token"),
        expires: seconds
            .filter(|s| *s > 0)
            .map(|s| now.saturating_add(s.saturating_mul(1000))),
        scopes: text("scope").map(|scopes| {
            let parts = scopes.split(|c: char| c.is_whitespace() || c == ',');
            parts
                .filter(|scope| !scope.is_empty())
                .map(str::to_owned)
                .collect()
        }),
        identity: text("id_token"),
    })
}

/// Whose account it is, from the identity token. Its signature is not checked: it came from the
/// token address itself, over TLS, and only names the account to people.
#[must_use]
pub fn account_label(identity: Option<&str>) -> Option<String> {
    let part = identity?.split('.').nth(1)?.trim_end_matches('=');
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(part).ok()?).ok()?;
    let label = claims
        .get("email")
        .or_else(|| claims.get("preferred_username"))?
        .as_str()?;
    (!label.is_empty() && label.chars().count() <= 320).then(|| label.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(value: &Value) -> Option<Vec<String>> {
        serde_json::from_value(value.clone()).unwrap()
    }

    #[test]
    fn a_service_is_asked_and_read_as_the_fixtures_say() {
        let fixtures: Value =
            serde_json::from_str(include_str!("../../../fixtures/connectors/oauth.json")).unwrap();
        let ask = &fixtures["ask"];
        let asked = list(&ask["scopes"]).unwrap();
        let text = |key: &str| ask[key].as_str().unwrap();
        for case in fixtures["services"].as_array().unwrap() {
            let service = match case["provider"].as_str() {
                Some(provider) => {
                    let client = serde_json::from_value(case["client"].clone()).unwrap();
                    OAuthService::of_provider(provider, client)
                }
                None => OAuthService::of_connection(
                    serde_json::from_value(case["connection"].clone()).unwrap(),
                ),
            }
            .unwrap();
            let address = service
                .authorize_address(&asked, text("redirect"), text("state"), text("challenge"))
                .unwrap();
            assert_eq!(address, case["authorize"].as_str().unwrap());
            for (call, body) in [
                (service.code_call("c/1", "v-1", text("redirect")), "code"),
                (service.renewal_call("r-1"), "renewal"),
            ] {
                assert_eq!(call.url, case["token"].as_str().unwrap());
                assert_eq!(
                    String::from_utf8(call.body.unwrap()).unwrap(),
                    case[body].as_str().unwrap()
                );
                let proof = call
                    .headers
                    .iter()
                    .find(|(name, _)| name == "authorization");
                assert_eq!(
                    proof.map(|(_, value)| value.as_str()),
                    case["authorization"].as_str()
                );
            }
        }
        for case in fixtures["answers"].as_array().unwrap() {
            let reply = OutsideReply {
                status: u16::try_from(case["status"].as_u64().unwrap()).unwrap(),
                headers: Vec::new(),
                body: case["body"].as_str().unwrap().into(),
            };
            match read_tokens(&reply, 1000) {
                Ok(tokens) => {
                    let wanted = &case["tokens"];
                    assert_eq!(tokens.access, wanted["access"], "{case}");
                    assert_eq!(tokens.refresh.as_deref(), wanted["refresh"].as_str());
                    assert_eq!(tokens.expires, wanted["expires"].as_i64());
                    assert_eq!(tokens.scopes, list(&wanted["scopes"]));
                    assert_eq!(tokens.identity.as_deref(), wanted["identity"].as_str());
                }
                Err(refusal) => {
                    assert_eq!(refusal.over, case["over"], "{case}");
                    assert_eq!(refusal.code, case["code"], "{case}");
                }
            }
        }
        let client = serde_json::from_value(fixtures["services"][0]["client"].clone()).unwrap();
        let service = OAuthService::of_provider("google", client).unwrap();
        for case in fixtures["missing"].as_array().unwrap() {
            let given = list(&case["given"]);
            let missing = service.missing_scopes(&list(&case["asked"]).unwrap(), given.as_deref());
            assert_eq!(Some(missing), list(&case["missing"]), "{case}");
        }
        for case in fixtures["labels"].as_array().unwrap() {
            let label = account_label(case["identity"].as_str());
            assert_eq!(label.as_deref(), case["label"].as_str(), "{case}");
        }
    }
}
