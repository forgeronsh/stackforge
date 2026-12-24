//! The calls of `account.<domain>` under `/v1/`: JSON in, JSON out, over TLS with the
//! platform's roots. A refusal comes back as `{ "ok": false, "reason": ... }`.

use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use ureq::Agent;
use ureq::tls::{Certificate, RootCerts, TlsConfig, TlsProvider};

use crate::{IdentityError, Issued};

/// A call of the deploy API: any method, any body.
pub struct RawCall<'a> {
    /// `GET`, `PUT` or `POST`.
    pub method: &'a str,
    /// With its query, if any; only the part before `?` is signed.
    pub path: &'a str,
    pub body: &'a [u8],
    pub content_type: &'a str,
    /// The most bytes of the answer read.
    pub limit: u64,
}

/// The device flow's first answer (RFC 8628 §3.2).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Started {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Deserialize)]
struct Refusal {
    reason: String,
}

/// rustls with ring. rustls marks it deprecated for its lack of post-quantum key exchange; the
/// provider that has it, aws-lc-rs, builds C code under the OpenSSL licence, which the
/// dependency review refuses. To revisit when ring gains ML-KEM.
#[expect(
    deprecated,
    reason = "ring has no post-quantum key exchange yet; see above"
)]
fn crypto() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// The system's trusted roots (`SSL_CERT_FILE` and `SSL_CERT_DIR` first, as OpenSSL reads them).
/// A root that cannot be read is skipped: TLS then fails on the server it would have trusted.
fn system_roots() -> Vec<Certificate<'static>> {
    rustls_native_certs::load_native_certs()
        .certs
        .iter()
        .map(|der| Certificate::from_der(der.as_ref()).to_owned())
        .collect()
}

/// A client of the account service.
pub struct Client {
    base: String,
    agent: Agent,
}

impl Client {
    /// A client of `base` (`https://account.<domain>`). Plain HTTP only for this machine, which
    /// the tests use.
    ///
    /// # Errors
    /// `Unreachable` for an address that is neither HTTPS nor this machine's.
    pub fn new(base: &str) -> Result<Self, IdentityError> {
        let base = base.trim_end_matches('/').to_owned();
        let local = base.starts_with("http://127.0.0.1:") || base.starts_with("http://localhost:");
        if !base.starts_with("https://") && !local {
            return Err(IdentityError::Unreachable(format!(
                "{base} is not an https:// address"
            )));
        }
        let tls = TlsConfig::builder()
            .provider(TlsProvider::Rustls)
            .unversioned_rustls_crypto_provider(crypto())
            .root_certs(RootCerts::Specific(Arc::new(system_roots())))
            .build();
        let agent = Agent::config_builder()
            .tls_config(tls)
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(30)))
            .user_agent(concat!("stackforge/", env!("CARGO_PKG_VERSION")))
            .build()
            .new_agent();
        Ok(Self { base, agent })
    }

    /// A public document of the service (its trust root), asked for by nobody in particular.
    ///
    /// # Errors
    /// `Unreachable`, for an answer that is not a 200 with JSON too.
    pub fn public(&self, path: &str) -> Result<Value, IdentityError> {
        let response = self
            .agent
            .get(format!("{}{path}", self.base))
            .call()
            .map_err(|e| IdentityError::Unreachable(e.to_string()))?;
        Self::read(path, response)?
            .map_err(|reason| IdentityError::Unreachable(format!("{path} was refused: {reason}")))
    }

    /// One call: the answer, or what the service refused.
    fn call<T: DeserializeOwned>(
        &self,
        path: &str,
        body: &Value,
    ) -> Result<Result<T, String>, IdentityError> {
        let response = self
            .agent
            .post(format!("{}{path}", self.base))
            .send_json(body)
            .map_err(|e| IdentityError::Unreachable(e.to_string()))?;
        Self::read(path, response)
    }

    /// A call signed by the device: the body as sent, and the proof in three headers.
    pub(crate) fn signed(
        &self,
        path: &str,
        raw: String,
        device: &str,
        at: &str,
        signature: &str,
    ) -> Result<Result<Value, String>, IdentityError> {
        // A backup or a restore reads or writes everything an Organization holds.
        let seconds = if path.ends_with("/backup") || path.ends_with("/restore") {
            600
        } else {
            30
        };
        let response = self
            .agent
            .post(format!("{}{path}", self.base))
            .config()
            .timeout_global(Some(Duration::from_secs(seconds)))
            .build()
            .header("x-stackforge-device", device)
            .header("x-stackforge-at", at)
            .header("x-stackforge-signature", signature)
            .content_type("application/json")
            .send(raw)
            .map_err(|e| IdentityError::Unreachable(e.to_string()))?;
        Self::read(path, response)
    }

    /// A call of a CI job, which carries a service key instead of a device's signature.
    pub(crate) fn bearer_raw(
        &self,
        call: &RawCall<'_>,
        token: &str,
    ) -> Result<(u16, Vec<u8>), IdentityError> {
        let url = format!("{}{}", self.base, call.path);
        let unreachable = |e: ureq::Error| IdentityError::Unreachable(e.to_string());
        let auth = format!("Bearer {token}");
        let mut response = match call.method {
            "GET" => self
                .agent
                .get(&url)
                .header("authorization", &auth)
                .call()
                .map_err(unreachable)?,
            "DELETE" => self
                .agent
                .delete(&url)
                .header("authorization", &auth)
                .call()
                .map_err(unreachable)?,
            method => {
                let builder = match method {
                    "PUT" => self.agent.put(&url),
                    _ => self.agent.post(&url),
                };
                builder
                    .header("authorization", &auth)
                    .content_type(call.content_type)
                    .send(call.body)
                    .map_err(unreachable)?
            }
        };
        let status = response.status().as_u16();
        let body = response
            .body_mut()
            .with_config()
            .limit(call.limit)
            .read_to_vec()
            .map_err(unreachable)?;
        Ok((status, body))
    }

    /// Any call signed by the device, whatever its method and body: the status and the body
    /// (at most `limit` bytes), as they came.
    pub(crate) fn signed_raw(
        &self,
        call: &RawCall<'_>,
        device: &str,
        at: &str,
        signature: &str,
    ) -> Result<(u16, Vec<u8>), IdentityError> {
        let url = format!("{}{}", self.base, call.path);
        let unreachable = |e: ureq::Error| IdentityError::Unreachable(e.to_string());
        let response = match call.method {
            "GET" => self
                .agent
                .get(&url)
                .header("x-stackforge-device", device)
                .header("x-stackforge-at", at)
                .header("x-stackforge-signature", signature)
                .call()
                .map_err(unreachable)?,
            "DELETE" => self
                .agent
                .delete(&url)
                .header("x-stackforge-device", device)
                .header("x-stackforge-at", at)
                .header("x-stackforge-signature", signature)
                .call()
                .map_err(unreachable)?,
            method => {
                let builder = match method {
                    "PUT" => self.agent.put(&url),
                    _ => self.agent.post(&url),
                };
                builder
                    .header("x-stackforge-device", device)
                    .header("x-stackforge-at", at)
                    .header("x-stackforge-signature", signature)
                    .content_type(call.content_type)
                    .send(call.body)
                    .map_err(unreachable)?
            }
        };
        let mut response = response;
        let status = response.status().as_u16();
        let body = response
            .body_mut()
            .with_config()
            .limit(call.limit)
            .read_to_vec()
            .map_err(unreachable)?;
        Ok((status, body))
    }

    fn read<T: DeserializeOwned>(
        path: &str,
        mut response: ureq::http::Response<ureq::Body>,
    ) -> Result<Result<T, String>, IdentityError> {
        let status = response.status().as_u16();
        let text = response
            .body_mut()
            .with_config()
            .limit(256 * 1024)
            .read_to_string()
            .map_err(|e| IdentityError::Unreachable(e.to_string()))?;
        if status == 200 {
            return serde_json::from_str(&text)
                .map(Ok)
                .map_err(|e| IdentityError::Unreachable(format!("unexpected answer: {e}")));
        }
        match serde_json::from_str::<Refusal>(&text) {
            Ok(refusal) => Ok(Err(refusal.reason)),
            Err(_) => Err(IdentityError::Unreachable(format!(
                "{path} answered {status}"
            ))),
        }
    }

    pub(crate) fn device_code(
        &self,
        name: &str,
        public_key: &str,
    ) -> Result<Started, IdentityError> {
        self.call(
            "/v1/device/code",
            &json!({ "name": name, "publicKey": public_key }),
        )?
        .map_err(IdentityError::Refused)
    }

    pub(crate) fn device_token(
        &self,
        device_code: &str,
        signature: &str,
    ) -> Result<Result<Issued, String>, IdentityError> {
        self.call(
            "/v1/device/token",
            &json!({ "deviceCode": device_code, "signature": signature }),
        )
    }

    pub(crate) fn renew(
        &self,
        device: &str,
        at: &str,
        signature: &str,
    ) -> Result<Result<Issued, String>, IdentityError> {
        self.call(
            "/v1/identity/renew",
            &json!({ "device": device, "at": at, "signature": signature }),
        )
    }

    pub(crate) fn revoke(
        &self,
        device: &str,
        at: &str,
        signature: &str,
    ) -> Result<Result<Value, String>, IdentityError> {
        self.call(
            "/v1/device/revoke",
            &json!({ "device": device, "at": at, "signature": signature }),
        )
    }
}
