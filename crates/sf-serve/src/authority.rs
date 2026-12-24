//! The exchanges with a certificate authority (ACME, RFC 8555): an account, an order per
//! address, its proof over plain HTTP, the certificate. Only what [`crate::acme`] needs, over
//! ureq and ring, the runtime's own HTTP client and cryptography.
//!
//! Every request but the directory and the nonces is a JWS signed by the account's key (ES256),
//! and carries a nonce the authority gave; a refused nonce is replaced and the request sent
//! again, as the protocol asks.

use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use ring::rand::SystemRandom;
use ring::signature::{ECDSA_P256_SHA256_FIXED_SIGNING, EcdsaKeyPair, KeyPair as _};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// How long the authority may take to check an address, then to issue.
const PATIENCE: Duration = Duration::from_secs(90);
/// The largest answer read.
const ANSWER_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Directory {
    new_nonce: String,
    new_account: String,
    new_order: String,
}

/// An account as it is kept on disk.
#[derive(Serialize, Deserialize)]
pub(crate) struct Kept {
    /// Its private key, PKCS#8 in base64url.
    key: String,
    /// Its address at the authority.
    id: String,
}

#[derive(Debug, Default, Deserialize)]
struct Order {
    status: String,
    #[serde(default)]
    authorizations: Vec<String>,
    #[serde(default)]
    finalize: String,
    #[serde(default)]
    certificate: Option<String>,
    #[serde(default)]
    error: Option<Value>,
}

#[derive(Debug, Deserialize)]
struct Authorization {
    status: String,
    #[serde(default)]
    challenges: Vec<Challenge>,
}

#[derive(Debug, Deserialize)]
struct Challenge {
    #[serde(rename = "type")]
    kind: String,
    url: String,
    #[serde(default)]
    token: String,
    #[serde(default)]
    error: Option<Value>,
}

struct Answer {
    location: Option<String>,
    retry_after: Option<u64>,
    body: Vec<u8>,
}

impl Answer {
    fn json<T: serde::de::DeserializeOwned>(&self) -> Result<T, String> {
        serde_json::from_slice(&self.body)
            .map_err(|e| format!("the authority's answer cannot be read: {e}"))
    }
}

/// The HTTP client, believing the system's authorities and `ca`.
fn agent(ca: Option<&Path>) -> Result<ureq::Agent, String> {
    let mut roots: Vec<_> = rustls_native_certs::load_native_certs()
        .certs
        .iter()
        .map(|der| ureq::tls::Certificate::from_der(der.as_ref()).to_owned())
        .collect();
    if let Some(path) = ca {
        let pem = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let own = ureq::tls::Certificate::from_pem(&pem).map_err(|e| e.to_string())?;
        roots.push(own.to_owned());
    }
    let tls = ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::Rustls)
        .unversioned_rustls_crypto_provider(crate::door::crypto())
        .root_certs(ureq::tls::RootCerts::Specific(Arc::new(roots)))
        .build();
    Ok(ureq::Agent::config_builder()
        .tls_config(tls)
        .http_status_as_error(false)
        .timeout_global(Some(Duration::from_secs(20)))
        .user_agent(concat!("stackforge/", env!("CARGO_PKG_VERSION")))
        .build()
        .new_agent())
}

/// An account at an authority.
pub(crate) struct Authority {
    agent: ureq::Agent,
    directory: Directory,
    key: EcdsaKeyPair,
    /// Its address at the authority, once made.
    id: Option<String>,
    nonce: Mutex<Option<String>>,
}

impl Authority {
    /// Opens the account kept in `kept`, or makes one, given back to be kept. Blocks.
    pub(crate) fn open(
        directory: &str,
        ca: Option<&Path>,
        contact: Option<&str>,
        kept: Option<&[u8]>,
    ) -> Result<(Self, Option<Kept>), String> {
        let agent = agent(ca)?;
        let mut answer = agent.get(directory).call().map_err(|e| e.to_string())?;
        let directory: Directory = answer
            .body_mut()
            .with_config()
            .limit(ANSWER_BYTES)
            .read_to_vec()
            .map_err(|e| e.to_string())
            .and_then(|body| {
                serde_json::from_slice(&body).map_err(|e| format!("not an ACME directory: {e}"))
            })?;
        let random = SystemRandom::new();
        let read = |pkcs8: &[u8]| {
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, pkcs8, &random)
                .map_err(|e| format!("the account's key cannot be read: {e}"))
        };
        if let Some(kept) = kept {
            let kept: Kept =
                serde_json::from_slice(kept).map_err(|e| format!("the account is damaged: {e}"))?;
            let pkcs8 = B64.decode(&kept.key).map_err(|e| e.to_string())?;
            let account = Self {
                agent,
                directory,
                key: read(&pkcs8)?,
                id: Some(kept.id),
                nonce: Mutex::new(None),
            };
            return Ok((account, None));
        }
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &random)
            .map_err(|_| "the system has no randomness to give".to_owned())?;
        let mut account = Self {
            agent,
            directory,
            key: read(pkcs8.as_ref())?,
            id: None,
            nonce: Mutex::new(None),
        };
        let mut asked = json!({ "termsOfServiceAgreed": true });
        if let (Some(contact), Some(fields)) = (contact, asked.as_object_mut()) {
            fields.insert("contact".into(), json!([format!("mailto:{contact}")]));
        }
        let url = account.directory.new_account.clone();
        let id = account
            .post(&url, Some(&asked))?
            .location
            .ok_or("the authority gave the account no address")?;
        account.id = Some(id.clone());
        Ok((
            account,
            Some(Kept {
                key: B64.encode(pkcs8.as_ref()),
                id,
            }),
        ))
    }

    /// The account's public key, its members in the order its thumbprint needs.
    fn jwk(&self) -> String {
        // An uncompressed point: 0x04, then x and y, 32 bytes each.
        let point = self.key.public_key().as_ref();
        let part = |from: usize, to: usize| B64.encode(point.get(from..to).unwrap_or_default());
        format!(
            r#"{{"crv":"P-256","kty":"EC","x":"{}","y":"{}"}}"#,
            part(1, 33),
            part(33, 65)
        )
    }

    /// What answers the challenge `token`.
    fn proof(&self, token: &str) -> String {
        let thumbprint = <sha2::Sha256 as sha2::Digest>::digest(self.jwk().as_bytes());
        format!("{token}.{}", B64.encode(thumbprint))
    }

    fn take_nonce(&self) -> Result<String, String> {
        let kept = self
            .nonce
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(nonce) = kept {
            return Ok(nonce);
        }
        let answer = self
            .agent
            .head(&self.directory.new_nonce)
            .call()
            .map_err(|e| e.to_string())?;
        header(&answer, "replay-nonce").ok_or_else(|| "the authority gave no nonce".to_owned())
    }

    /// A signed request; `None` reads (`POST-as-GET`).
    fn post(&self, url: &str, payload: Option<&Value>) -> Result<Answer, String> {
        let payload = payload.map_or_else(String::new, |p| B64.encode(p.to_string()));
        let mut refused = String::new();
        for _ in 0..5 {
            let mut protected = json!({ "alg": "ES256", "nonce": self.take_nonce()?, "url": url });
            let (member, who) = match &self.id {
                Some(id) => ("kid", json!(id)),
                None => (
                    "jwk",
                    serde_json::from_str(&self.jwk()).map_err(|e| e.to_string())?,
                ),
            };
            if let Some(fields) = protected.as_object_mut() {
                fields.insert(member.to_owned(), who);
            }
            let protected = B64.encode(protected.to_string());
            let signature = self
                .key
                .sign(
                    &SystemRandom::new(),
                    format!("{protected}.{payload}").as_bytes(),
                )
                .map_err(|_| "the request cannot be signed".to_owned())?;
            let body = json!({
                "protected": protected,
                "payload": payload,
                "signature": B64.encode(signature.as_ref()),
            });
            let mut answer = self
                .agent
                .post(url)
                .header("content-type", "application/jose+json")
                .send(body.to_string())
                .map_err(|e| e.to_string())?;
            *self.nonce.lock().unwrap_or_else(PoisonError::into_inner) =
                header(&answer, "replay-nonce");
            let (location, retry_after) = (
                header(&answer, "location"),
                header(&answer, "retry-after").and_then(|v| v.parse().ok()),
            );
            let ok = answer.status().is_success();
            let body = answer
                .body_mut()
                .with_config()
                .limit(ANSWER_BYTES)
                .read_to_vec()
                .map_err(|e| e.to_string())?;
            if ok {
                return Ok(Answer {
                    location,
                    retry_after,
                    body,
                });
            }
            let problem: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            refused = told(&problem);
            if problem.get("type").and_then(Value::as_str)
                != Some("urn:ietf:params:acme:error:badNonce")
            {
                break;
            }
        }
        Err(refused)
    }

    /// Asks for a certificate for `name`: its chain and its private key, in PEM. Each proof is
    /// given to `show` (token, answer) before the authority is told to read it. Blocks, up to a
    /// few minutes; `stopped` ends the wait.
    pub(crate) fn certificate(
        &self,
        name: &str,
        show: &dyn Fn(&str, &str),
        stopped: &dyn Fn() -> bool,
    ) -> Result<(String, String), String> {
        let asked = json!({ "identifiers": [{ "type": "dns", "value": name }] });
        let answer = self.post(&self.directory.new_order, Some(&asked))?;
        let url = answer
            .location
            .clone()
            .ok_or("the authority gave the order no address")?;
        let order: Order = answer.json()?;
        for authorization in &order.authorizations {
            let found: Authorization = self.post(authorization, None)?.json()?;
            if found.status == "valid" {
                continue;
            }
            let challenge = found
                .challenges
                .iter()
                .find(|c| c.kind == "http-01")
                .ok_or("the authority offers no check over HTTP (http-01)")?;
            show(&challenge.token, &self.proof(&challenge.token));
            self.post(&challenge.url, Some(&json!({})))?;
        }
        let ready = self.wait(&url, &["ready", "valid"], stopped)?;
        if ready.status == "invalid" {
            return Err(self.refusal(&order, name));
        }
        let key = rcgen::KeyPair::generate().map_err(|e| e.to_string())?;
        let mut wanted =
            rcgen::CertificateParams::new(vec![name.to_owned()]).map_err(|e| e.to_string())?;
        wanted.distinguished_name = rcgen::DistinguishedName::new();
        let request = wanted.serialize_request(&key).map_err(|e| e.to_string())?;
        self.post(
            &order.finalize,
            Some(&json!({ "csr": B64.encode(request.der()) })),
        )?;
        let done = self.wait(&url, &["valid"], stopped)?;
        let Some(certificate) = done.certificate else {
            let why = done.error.as_ref().map(told).unwrap_or_default();
            return Err(format!("the authority did not issue {name}: {why}"));
        };
        let chain = String::from_utf8(self.post(&certificate, None)?.body)
            .map_err(|_| "the certificate is not text (PEM)".to_owned())?;
        Ok((chain, key.serialize_pem()))
    }

    /// Reads the order until its status is one of `wanted`, or `invalid`.
    fn wait(
        &self,
        url: &str,
        wanted: &[&str],
        stopped: &dyn Fn() -> bool,
    ) -> Result<Order, String> {
        let started = Instant::now();
        let mut pause = Duration::from_millis(500);
        loop {
            let answer = self.post(url, None)?;
            let order: Order = answer.json()?;
            if order.status == "invalid" || wanted.contains(&order.status.as_str()) {
                return Ok(order);
            }
            if started.elapsed() > PATIENCE {
                return Err("the authority took too long".to_owned());
            }
            let asked = answer.retry_after.map(|s| Duration::from_secs(s.min(10)));
            let until = Instant::now() + asked.unwrap_or(pause);
            while Instant::now() < until {
                if stopped() {
                    return Err("the server is stopping".to_owned());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            pause = (pause * 2).min(Duration::from_secs(5));
        }
    }

    /// Why the authority could not check the address, in its own words.
    fn refusal(&self, order: &Order, name: &str) -> String {
        let why = order.authorizations.iter().find_map(|url| {
            let found: Authorization = self.post(url, None).ok()?.json().ok()?;
            found
                .challenges
                .iter()
                .find_map(|c| c.error.as_ref().map(told))
        });
        why.map_or_else(
            || {
                format!(
                    "the authority could not check {name}: does its DNS point here, with port 80 open?"
                )
            },
            |why| format!("the authority could not check {name}: {why}"),
        )
    }
}

fn header<T>(answer: &axum::http::Response<T>, name: &str) -> Option<String> {
    answer
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
}

/// A problem document (RFC 9457) as a sentence.
fn told(problem: &Value) -> String {
    let text = |key: &str| problem.get(key).and_then(Value::as_str);
    match (text("detail"), text("type")) {
        (Some(detail), Some(kind)) => format!("{detail} ({kind})"),
        (Some(detail), None) => detail.to_owned(),
        (None, Some(kind)) => kind.to_owned(),
        (None, None) => "the authority refused without a reason".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_problem_is_told_in_the_authoritys_words() {
        let problem = json!({ "type": "urn:ietf:params:acme:error:dns", "detail": "no A record" });
        assert_eq!(
            told(&problem),
            "no A record (urn:ietf:params:acme:error:dns)"
        );
        assert_eq!(told(&Value::Null), "the authority refused without a reason");
    }
}
