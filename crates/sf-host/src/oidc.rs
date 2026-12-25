//! Sign-in with the company's own accounts (OpenID Connect Core 1.0, code flow with PKCE): what
//! the service says of itself, the way there and back, and the checks of the identity token.
//!
//! The same rules as `packages/host-core/src/oidc.ts`; `fixtures/oidc/` holds both to the same
//! answers.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::signature::{
    ECDSA_P256_SHA256_FIXED, ED25519, RSA_PKCS1_2048_8192_SHA256, RSA_PSS_2048_8192_SHA256,
    RsaParameters, RsaPublicKeyComponents, UnparsedPublicKey,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use url::Url;

use crate::connectors::ClientAuth;
use crate::http::{Outside, OutsideReply, OutsideRequest};
use crate::oauth::{OAuthService, read_tokens};

/// Where people come back from their company's service, on the sign-in site.
pub const COMPANY_PATH: &str = "/company/callback";

const GOOGLE: &str = "https://accounts.google.com";
/// How far the clocks of the service and of this host may be apart, in seconds.
pub(crate) const SKEW: i64 = 60;

/// What a service says of itself (OpenID Connect Discovery 1.0).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompanyService {
    pub issuer: String,
    pub authorize: String,
    pub token: String,
    /// Where its keys are.
    pub keys: String,
    /// How it takes the secret.
    pub auth: ClientAuth,
}

/// The service, and the application the Organization declared there.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompanyClient {
    pub service: CompanyService,
    pub id: String,
    /// Google: the Workspace whose accounts sign in.
    pub domain: Option<String>,
}

/// Who the company vouches for.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompanyPerson {
    /// Theirs for good, at this issuer.
    pub subject: String,
    /// Their address, when the company proved it is theirs.
    pub email: Option<String>,
    pub name: Option<String>,
    /// When they signed in there, in seconds.
    pub at: i64,
}

/// Why the company vouched for nobody.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CompanyRefusal {
    /// Later may be better.
    Unreachable(String),
    /// The service gave nothing for this code.
    Refused(String),
    /// Its identity token is not taken.
    Identity(&'static str),
}

/// A person who comes back, and what was kept here of their leaving.
#[derive(Debug, Clone, Copy)]
pub struct CameBack<'a> {
    pub code: &'a str,
    pub verifier: &'a str,
    pub nonce: &'a str,
    pub redirect: &'a str,
}

pub(crate) type Claims = Map<String, Value>;

pub(crate) fn read_object(reply: &OutsideReply) -> Option<Claims> {
    (reply.status == 200)
        .then(|| serde_json::from_slice(&reply.body).ok())
        .flatten()
}

pub(crate) fn read(url: &str) -> OutsideRequest {
    OutsideRequest {
        url: url.to_owned(),
        method: "GET".to_owned(),
        headers: vec![("accept".to_owned(), "application/json".to_owned())],
        body: None,
    }
}

fn microsoft(issuer: &str) -> bool {
    ["com", "us"].iter().any(|end| {
        let tenant = issuer
            .strip_prefix(&format!("https://login.microsoftonline.{end}/"))
            .and_then(|rest| rest.strip_suffix("/v2.0"));
        tenant.is_some_and(|tenant| !tenant.is_empty() && !tenant.contains('/'))
    })
}

/// The name people know a service by; `None` for one of the company's own.
#[must_use]
pub fn company_name(issuer: &str) -> Option<&'static str> {
    if issuer == GOOGLE {
        return Some("Google");
    }
    microsoft(issuer).then_some("Microsoft")
}

/// Why this issuer, with this domain, would let in more people than the company's; or `None`.
#[must_use]
pub fn refused_issuer(issuer: &str, domain: Option<&str>) -> Option<&'static str> {
    if issuer == GOOGLE {
        let reads = |domain: &str| {
            let fits = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || ".-".contains(c);
            domain.chars().all(fits)
                && domain.rsplit_once('.').is_some_and(|(name, end)| {
                    !name.is_empty()
                        && !end.is_empty()
                        && end.chars().all(|c| c.is_ascii_lowercase())
                })
        };
        return (!domain.is_some_and(reads)).then_some(
            "Google signs in anyone with an account: give the main domain of your Workspace too (example.com).",
        );
    }
    if domain.is_some() {
        return Some("A domain goes with Google only: this issuer is your company's alone.");
    }
    let everyone = issuer
        .strip_prefix("https://login.microsoftonline.")
        .and_then(|rest| rest.split('/').nth(1))
        .is_some_and(|tenant| ["common", "organizations", "consumers"].contains(&tenant));
    everyone.then_some(
        "This Microsoft address signs in the accounts of every company: write the id of your tenant in it.",
    )
}

/// Where an issuer says what it is.
pub(crate) fn described(issuer: &str) -> String {
    let base = issuer.strip_suffix('/').unwrap_or(issuer);
    format!("{base}/.well-known/openid-configuration")
}

/// Reads what the service says of itself.
///
/// # Errors
/// Why it signs nobody in, in a sentence for the admin.
pub fn discover(outside: &dyn Outside, issuer: &str) -> Result<CompanyService, String> {
    let path = described(issuer);
    let found = outside.call(&read(&path)).ok();
    let found = found
        .as_ref()
        .and_then(read_object)
        .ok_or_else(|| format!("Nothing that signs people in answers at {path}."))?;
    let text = |name: &str| found.get(name).and_then(Value::as_str);
    if text("issuer") != Some(issuer) {
        return Err(format!(
            "This service calls itself {}: give that address.",
            text("issuer").unwrap_or("nothing")
        ));
    }
    let address = |name: &str| {
        text(name)
            .filter(|url| {
                Url::parse(url).is_ok_and(|url| ["http", "https"].contains(&url.scheme()))
            })
            .map(str::to_owned)
            .ok_or_else(|| format!("What answers at {path} does not say how to sign people in."))
    };
    let basic = found
        .get("token_endpoint_auth_methods_supported")
        .and_then(Value::as_array)
        .is_none_or(|auths| auths.iter().any(|auth| auth == "client_secret_basic"));
    Ok(CompanyService {
        issuer: issuer.to_owned(),
        authorize: address("authorization_endpoint")?,
        token: address("token_endpoint")?,
        keys: address("jwks_uri")?,
        auth: if basic {
            ClientAuth::Basic
        } else {
            ClientAuth::Body
        },
    })
}

impl CompanyClient {
    fn as_oauth(&self, secret: &str, nonce: &str) -> OAuthService {
        OAuthService::of_company(
            (&self.service.authorize, &self.service.token),
            (&self.id, secret),
            self.service.auth,
            vec![
                ("nonce", nonce.to_owned()),
                ("hd", self.domain.clone().unwrap_or_default()),
            ],
        )
    }

    /// Where a person signs in at their company. `challenge`: the S256 of the verifier kept
    /// here. `None`: the address of the service does not read.
    #[must_use]
    pub fn address(
        &self,
        redirect: &str,
        state: &str,
        nonce: &str,
        challenge: &str,
    ) -> Option<String> {
        self.as_oauth("", nonce)
            .authorize_address(&[], redirect, state, challenge)
    }

    /// A person comes back with a code: who the company says they are. `now` in seconds.
    ///
    /// # Errors
    /// When the company vouches for nobody.
    pub fn person(
        &self,
        outside: &dyn Outside,
        secret: &str,
        given: CameBack<'_>,
        now: i64,
    ) -> Result<CompanyPerson, CompanyRefusal> {
        let call = |request: &OutsideRequest| {
            outside
                .call(request)
                .map_err(|e| CompanyRefusal::Unreachable(e.message))
        };
        let oauth = self.as_oauth(secret, given.nonce);
        let reply = call(&oauth.code_call(given.code, given.verifier, given.redirect))?;
        let tokens = read_tokens(&reply, now.saturating_mul(1000))
            .map_err(|refusal| CompanyRefusal::Refused(refusal.code))?;
        // Read each time: a key the service took back signs nobody in.
        let keys = read_object(&call(&read(&self.service.keys))?)
            .ok_or_else(|| CompanyRefusal::Unreachable("its keys do not read".to_owned()))?;
        let keys = keys
            .get("keys")
            .and_then(Value::as_array)
            .map_or(&[][..], Vec::as_slice);
        let token = tokens.identity.unwrap_or_default();
        check_identity(&token, self, given.nonce, keys, now).map_err(CompanyRefusal::Identity)
    }
}

/// One of the first two parts of a token, as it reads; it proves nothing.
pub(crate) fn part(text: &str) -> Option<Claims> {
    serde_json::from_slice(&URL_SAFE_NO_PAD.decode(text).ok()?).ok()
}

/// A signature taken. Never `none`, nor one made with the client's own secret.
#[derive(Clone, Copy)]
enum Algorithm {
    Rsa(&'static RsaParameters),
    Es256,
    EdDsa,
}

impl Algorithm {
    fn of(name: &str) -> Option<(Self, &'static str)> {
        match name {
            "RS256" => Some((Self::Rsa(&RSA_PKCS1_2048_8192_SHA256), "RSA")),
            "PS256" => Some((Self::Rsa(&RSA_PSS_2048_8192_SHA256), "RSA")),
            "ES256" => Some((Self::Es256, "EC")),
            "EdDSA" => Some((Self::EdDsa, "OKP")),
            _ => None,
        }
    }

    /// Whether `key` signed `message`; `None`: the key does not read.
    fn signed(self, key: &Claims, message: &[u8], signature: &[u8]) -> Option<bool> {
        let bytes = |name: &str| URL_SAFE_NO_PAD.decode(key.get(name)?.as_str()?).ok();
        let curve = |name: &str| key.get("crv").and_then(Value::as_str) == Some(name);
        Some(match self {
            Self::Rsa(parameters) => {
                let (n, e) = (bytes("n")?, bytes("e")?);
                if n.len() < 256 {
                    return None;
                }
                RsaPublicKeyComponents { n, e }
                    .verify(parameters, message, signature)
                    .is_ok()
            }
            Self::Es256 => {
                let (x, y) = (bytes("x")?, bytes("y")?);
                if x.len() != 32 || y.len() != 32 || !curve("P-256") {
                    return None;
                }
                let point = [&[4][..], &x, &y].concat();
                UnparsedPublicKey::new(&ECDSA_P256_SHA256_FIXED, point)
                    .verify(message, signature)
                    .is_ok()
            }
            Self::EdDsa => {
                let x = bytes("x").filter(|x| x.len() == 32 && curve("Ed25519"))?;
                UnparsedPublicKey::new(&ED25519, x)
                    .verify(message, signature)
                    .is_ok()
            }
        })
    }
}

/// The one key of `keys` that can have signed; `None` for none, or when several could have.
fn key_for<'a>(keys: &'a [Value], header: &Claims, kty: &str) -> Option<&'a Claims> {
    let mut fit = keys.iter().filter_map(Value::as_object).filter(|key| {
        key.get("kty").and_then(Value::as_str) == Some(kty)
            && key.get("use").is_none_or(|used| used == "sig")
            && key
                .get("alg")
                .is_none_or(|alg| Some(alg) == header.get("alg"))
            && header
                .get("kid")
                .is_none_or(|kid| key.get("kid") == Some(kid))
    });
    let first = fit.next()?;
    fit.next().is_none().then_some(first)
}

/// Whole seconds of a time in a token.
#[expect(
    clippy::cast_possible_truncation,
    reason = "a time out of range is refused like any other wrong one"
)]
pub(crate) fn seconds(claims: &Claims, name: &str) -> Option<i64> {
    claims
        .get(name)
        .and_then(Value::as_f64)
        .map(|time| time.floor() as i64)
}

/// What a token says, once its signature, its issuer and its times are checked; and when it was
/// made.
pub(crate) fn check_token(
    token: &str,
    issuer: &str,
    keys: &[Value],
    now: i64,
    audience: impl Fn(&Claims) -> bool,
) -> Result<(Claims, i64), &'static str> {
    let mut parts = token.split('.');
    let (head, body, sealed) = match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(head), Some(body), Some(sealed), None) if !sealed.is_empty() => (head, body, sealed),
        _ => return Err("malformed"),
    };
    let header = part(head).ok_or("malformed")?;
    let claims = part(body).ok_or("malformed")?;
    let signature = URL_SAFE_NO_PAD.decode(sealed).map_err(|_| "malformed")?;
    // `crit` names what a reader has to know of: nothing here does.
    let (algorithm, kty) = header
        .get("alg")
        .and_then(Value::as_str)
        .and_then(Algorithm::of)
        .filter(|_| !header.contains_key("crit"))
        .ok_or("algorithm")?;
    let key = key_for(keys, &header, kty).ok_or("key")?;
    let message = format!("{head}.{body}");
    if !algorithm
        .signed(key, message.as_bytes(), &signature)
        .ok_or("key")?
    {
        return Err("signature");
    }
    if claims.get("iss").and_then(Value::as_str) != Some(issuer) {
        return Err("issuer");
    }
    if !audience(&claims) {
        return Err("audience");
    }
    let latest = now.saturating_add(SKEW);
    seconds(&claims, "exp")
        .filter(|exp| *exp > now.saturating_sub(SKEW))
        .ok_or("time")?;
    let made = seconds(&claims, "iat")
        .filter(|iat| *iat <= latest)
        .ok_or("time")?;
    if claims.contains_key("nbf") && seconds(&claims, "nbf").is_none_or(|nbf| nbf > latest) {
        return Err("time");
    }
    Ok((claims, made))
}

/// Whether a token is for `wanted`, and whether it is for others too.
pub(crate) fn is_for(claims: &Claims, wanted: &str) -> (bool, bool) {
    match claims.get("aud") {
        Some(Value::Array(all)) => (all.iter().any(|one| one == wanted), all.len() > 1),
        one => (one.is_some_and(|one| one == wanted), false),
    }
}

/// Who an identity token names, or why it is not taken.
fn check_identity(
    token: &str,
    client: &CompanyClient,
    nonce: &str,
    keys: &[Value],
    now: i64,
) -> Result<CompanyPerson, &'static str> {
    let issuer = client.service.issuer.as_str();
    let (claims, made) = check_token(token, issuer, keys, now, |claims| {
        let (ours, several) = is_for(claims, &client.id);
        let party = claims.get("azp");
        ours && (!(several || party.is_some()) || party.is_some_and(|azp| *azp == client.id))
    })?;
    if claims.get("nonce").and_then(Value::as_str) != Some(nonce) {
        return Err("nonce");
    }
    person_in(&claims, made, client, now)
}

/// The person whom a checked token of the company, made at `made`, names.
pub(crate) fn person_in(
    claims: &Claims,
    made: i64,
    client: &CompanyClient,
    now: i64,
) -> Result<CompanyPerson, &'static str> {
    let issuer = client.service.issuer.as_str();
    let text = |name: &str| {
        let value = claims.get(name).and_then(Value::as_str);
        value.filter(|value| !value.is_empty())
    };
    let microsoft = microsoft(issuer);
    // `sub` changes with the application at Microsoft; `oid` is the person's in the tenant.
    let subject = text(if microsoft { "oid" } else { "sub" })
        .filter(|subject| subject.chars().count() <= 255)
        .ok_or("subject")?;
    if issuer == GOOGLE && text("hd") != client.domain.as_deref() {
        return Err("directory");
    }
    // Microsoft's `email` is what anyone wrote there. The sign-in name is on a domain the tenant
    // proved, but for a guest, whom another directory names.
    let proven = if microsoft {
        text("preferred_username").filter(|_| !claims.contains_key("idp"))
    } else {
        text("email").filter(|_| {
            claims
                .get("email_verified")
                .is_some_and(|proven| *proven == true || *proven == "true")
        })
    };
    let name: String = text("name")
        .unwrap_or("")
        .trim()
        .chars()
        .take(100)
        .collect();
    Ok(CompanyPerson {
        subject: subject.to_owned(),
        email: proven.filter(|address| reads(address)).map(str::to_owned),
        name: (!name.is_empty()).then_some(name),
        at: seconds(claims, "auth_time").unwrap_or(made).min(now),
    })
}

fn reads(address: &str) -> bool {
    address.split_once('@').is_some_and(|(name, domain)| {
        [(name, 64), (domain, 255)].iter().all(|(half, most)| {
            (1..=*most).contains(&half.chars().count())
                && !half.contains(|c: char| c == '@' || c.is_whitespace())
        })
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use serde_json::json;
    use sf_core::host::HostError;

    use super::*;

    fn text(of: &Value, key: &str) -> String {
        of[key].as_str().unwrap().to_owned()
    }

    #[test]
    fn identities_read_as_in_typescript() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../../fixtures/oidc/identity.json")).unwrap();
        for case in cases {
            let parts = ["header", "claims"].map(|part| URL_SAFE_NO_PAD.encode(text(&case, part)));
            let token = format!("{}.{}", parts.join("."), text(&case, "signature"));
            let client = CompanyClient {
                service: CompanyService {
                    issuer: text(&case, "issuer"),
                    authorize: String::new(),
                    token: String::new(),
                    keys: String::new(),
                    auth: ClientAuth::Basic,
                },
                id: text(&case, "client"),
                domain: case["domain"].as_str().map(str::to_owned),
            };
            let keys = case["keys"].as_array().unwrap();
            let now = case["now"].as_i64().unwrap();
            let found = check_identity(&token, &client, &text(&case, "nonce"), keys, now);
            let found = found.map_or_else(|why| json!(why), |person| json!(person));
            assert_eq!(found, case["expect"], "{}", case["name"]);
        }
    }

    struct Answering {
        status: u16,
        body: String,
        asked: Mutex<Vec<String>>,
    }

    impl Outside for Answering {
        fn call(&self, request: &OutsideRequest) -> Result<OutsideReply, HostError> {
            self.asked.lock().unwrap().push(request.url.clone());
            Ok(OutsideReply {
                status: self.status,
                headers: Vec::new(),
                body: self.body.clone().into_bytes(),
            })
        }
    }

    #[test]
    fn services_are_found_and_reached_as_in_typescript() {
        let services: Value =
            serde_json::from_str(include_str!("../../../fixtures/oidc/services.json")).unwrap();
        for case in services["discovery"].as_array().unwrap() {
            let outside = Answering {
                status: u16::try_from(case["status"].as_u64().unwrap()).unwrap(),
                body: case["document"].to_string(),
                asked: Mutex::default(),
            };
            let found = discover(&outside, case["issuer"].as_str().unwrap())
                .map_or_else(|why| json!({ "refused": why }), |service| json!(service));
            assert_eq!(found, case["expect"], "{}", case["name"]);
            assert_eq!(json!(*outside.asked.lock().unwrap()), json!([case["at"]]));
        }
        for case in services["addresses"].as_array().unwrap() {
            let client: CompanyClient = serde_json::from_value(case["client"].clone()).unwrap();
            let [redirect, state, nonce, challenge] =
                ["redirect", "state", "nonce", "challenge"].map(|key| text(&case["ask"], key));
            let address = client.address(&redirect, &state, &nonce, &challenge);
            assert_eq!(json!(address), case["expect"]);
        }
        for case in services["issuers"].as_array().unwrap() {
            let refused = refused_issuer(case["issuer"].as_str().unwrap(), case["domain"].as_str());
            assert_eq!(json!(refused.is_some()), case["refused"], "{case}");
        }
    }
}
