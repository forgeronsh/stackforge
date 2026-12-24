//! Certificates the server gets and renews by itself (ACME, RFC 8555), from Let's Encrypt or any
//! authority that speaks it.
//!
//! One certificate per address (`notes.acme.com`, `sign-in.acme.com`…), proved over plain HTTP
//! (`http-01`): an app added later gets its own without touching the others, and an address
//! whose DNS is not ready stops only itself. A certificate is renewed once a third of its life is
//! left. After a failure the address waits longer and longer (5 minutes to a day), well under
//! the authority's limit of 5 failures an hour.
//!
//! Kept in `<state>/tls/`: the account's key, then `<name>/cert.pem` and `<name>/key.pem`,
//! readable by the owner only.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use bytes::Bytes;
use http_body_util::{BodyExt as _, Full};
use instant_acme::{
    Account, AuthorizationStatus, BodyWrapper, BytesResponse, ChallengeType, Error as AcmeError,
    HttpClient, Identifier, NewAccount, NewOrder, OrderStatus, RetryPolicy,
};
use tokio::sync::Notify;

use crate::door::{Certs, load, load_files};

/// Where the authority reads the proof.
pub(crate) const CHALLENGE_PREFIX: &str = "/.well-known/acme-challenge/";
/// Let's Encrypt.
pub const LETS_ENCRYPT: &str = "https://acme-v02.api.letsencrypt.org/directory";
/// The waits after a failure, in seconds.
const BACKOFF: [i64; 6] = [300, 1_800, 3_600, 10_800, 43_200, 86_400];
/// How often the certificates are looked at.
const LOOK_EVERY: Duration = Duration::from_secs(600);

/// How the server asks for its certificates.
#[derive(Debug, Clone)]
pub struct AcmeConfig {
    /// The authority's directory ([`LETS_ENCRYPT`]).
    pub directory: String,
    /// Where the authority writes to the operator.
    pub contact: Option<String>,
    /// An authority to believe for the directory's own HTTPS, beside the system's, in PEM (a
    /// company's own ACME server).
    pub ca: Option<PathBuf>,
}

/// The proofs in progress: a token and what the authority must read.
#[derive(Default)]
pub(crate) struct Challenges(Mutex<BTreeMap<String, String>>);

impl Challenges {
    pub(crate) fn put(&self, token: &str, answer: &str) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(token.to_owned(), answer.to_owned());
    }

    fn remove(&self, token: &str) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(token);
    }

    pub(crate) fn answer(&self, token: &str) -> Option<String> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(token)
            .cloned()
    }
}

/// What happened to a certificate, for the server's logs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CertEvent {
    /// Issued or renewed; until when, in seconds since the epoch.
    Issued { name: String, not_after: i64 },
    /// Not issued: tried again in `retry_in` seconds.
    Failed {
        name: String,
        error: String,
        retry_in: i64,
    },
}

/// The HTTP client of the ACME exchanges: ureq, the runtime's own.
struct Client(ureq::Agent);

impl Client {
    fn new(ca: Option<&Path>) -> Result<Self, String> {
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
        Ok(Self(
            ureq::Agent::config_builder()
                .tls_config(tls)
                .http_status_as_error(false)
                .timeout_global(Some(Duration::from_secs(30)))
                .user_agent(concat!("stackforge/", env!("CARGO_PKG_VERSION")))
                .build()
                .new_agent(),
        ))
    }
}

type Answer = Pin<Box<dyn Future<Output = Result<BytesResponse, AcmeError>> + Send>>;

impl HttpClient for Client {
    fn request(&self, request: axum::http::Request<BodyWrapper<Bytes>>) -> Answer {
        let agent = self.0.clone();
        Box::pin(async move {
            let other = |e: Box<dyn std::error::Error + Send + Sync>| AcmeError::Other(e);
            let (parts, body) = request.into_parts();
            let body = body
                .collect()
                .await
                .map_err(|e| other(Box::new(e)))?
                .to_bytes();
            let answer = tokio::task::spawn_blocking(move || {
                let request = axum::http::Request::from_parts(parts, body.to_vec());
                let (parts, mut body) = agent.run(request)?.into_parts();
                let bytes = body.with_config().limit(1024 * 1024).read_to_vec()?;
                Ok::<_, ureq::Error>(axum::http::Response::from_parts(
                    parts,
                    Full::new(Bytes::from(bytes)),
                ))
            })
            .await
            .map_err(|e| other(Box::new(e)))?
            .map_err(|e| other(Box::new(e)))?;
            Ok(BytesResponse::from(answer))
        })
    }
}

/// Keeps a certificate for every address of the server.
pub(crate) struct Keeper {
    pub config: AcmeConfig,
    /// `<state>/tls`.
    pub dir: PathBuf,
    pub certs: Arc<Certs>,
    pub challenges: Arc<Challenges>,
    /// The addresses the server answers at, now.
    pub names: Box<dyn Fn() -> Vec<String> + Send + Sync>,
    /// Told when an address is added.
    pub wake: Arc<Notify>,
}

impl Keeper {
    /// Puts back the certificates kept on disk, before the door opens.
    pub(crate) fn restore(&self) {
        for name in (self.names)() {
            let dir = self.dir.join(&name);
            if let Ok(loaded) = load_files(&dir.join("cert.pem"), &dir.join("key.pem")) {
                self.certs.put(&name, loaded);
            }
        }
    }

    /// Asks for what is missing or nearly over, until the task is aborted.
    pub(crate) async fn run(self, on_event: impl Fn(CertEvent) + Send) {
        // Each address that failed: how many times in a row, and when to try it again.
        let mut failures: BTreeMap<String, (usize, i64)> = BTreeMap::new();
        let mut account: Option<Account> = None;
        loop {
            for name in (self.names)() {
                let now = crate::sign_in::now();
                let waiting = failures.get(&name).is_some_and(|(_, at)| *at > now);
                if waiting || !due(self.certs.validity(&name), now) {
                    continue;
                }
                let result = match &account {
                    Some(account) => self.issue(account, &name).await,
                    None => match self.account().await {
                        Ok(opened) => {
                            let result = self.issue(&opened, &name).await;
                            account = Some(opened);
                            result
                        }
                        Err(e) => Err(e),
                    },
                };
                match result {
                    Ok(not_after) => {
                        failures.remove(&name);
                        on_event(CertEvent::Issued { name, not_after });
                    }
                    Err(error) => {
                        let count = failures.get(&name).map_or(0, |(count, _)| *count);
                        let retry_in = BACKOFF
                            .get(count)
                            .or(BACKOFF.last())
                            .copied()
                            .unwrap_or(86_400);
                        failures.insert(
                            name.clone(),
                            (count.saturating_add(1), now.saturating_add(retry_in)),
                        );
                        on_event(CertEvent::Failed {
                            name,
                            error,
                            retry_in,
                        });
                    }
                }
            }
            let now = crate::sign_in::now();
            let soonest = failures
                .values()
                .map(|(_, at)| at.saturating_sub(now).max(1))
                .min()
                .and_then(|s| u64::try_from(s).ok())
                .map_or(LOOK_EVERY, Duration::from_secs);
            let _woken = tokio::time::timeout(soonest.min(LOOK_EVERY), self.wake.notified()).await;
        }
    }

    /// The account at the authority: the one kept, or a new one.
    async fn account(&self) -> Result<Account, String> {
        let client = || Client::new(self.config.ca.as_deref()).map(Box::new);
        let text = |e: AcmeError| e.to_string();
        // One account per authority: another directory does not know this one.
        let digest = <sha2::Sha256 as sha2::Digest>::digest(self.config.directory.as_bytes());
        let tag: String = digest.iter().take(6).map(|b| format!("{b:02x}")).collect();
        let path = self.dir.join(format!("account-{tag}.json"));
        if let Ok(kept) = std::fs::read(&path) {
            let credentials =
                serde_json::from_slice(&kept).map_err(|e| format!("{}: {e}", path.display()))?;
            return Account::builder_with_http(client()?)
                .from_credentials(credentials)
                .await
                .map_err(text);
        }
        let contact = self.config.contact.as_ref().map(|c| format!("mailto:{c}"));
        let contact: Vec<&str> = contact.iter().map(String::as_str).collect();
        let (account, credentials) = Account::builder_with_http(client()?)
            .create(
                &NewAccount {
                    contact: &contact,
                    terms_of_service_agreed: true,
                    only_return_existing: false,
                },
                self.config.directory.clone(),
                None,
            )
            .await
            .map_err(text)?;
        let kept = serde_json::to_vec(&credentials).map_err(|e| e.to_string())?;
        crate::private::write(&path, &kept).map_err(|e| format!("{}: {e}", path.display()))?;
        Ok(account)
    }

    /// Gets a certificate for `name`, keeps it and serves it. Gives back when it ends.
    async fn issue(&self, account: &Account, name: &str) -> Result<i64, String> {
        let mut tokens = Vec::new();
        let result = self.order(account, name, &mut tokens).await;
        for token in tokens {
            self.challenges.remove(&token);
        }
        let (chain, key) = result?;
        let loaded = load(chain.as_bytes(), key.as_bytes()).map_err(|e| e.to_string())?;
        let not_after = loaded.not_after;
        let dir = self.dir.join(name);
        let kept = |e: std::io::Error| format!("cannot keep the certificate: {e}");
        crate::private::folder(&dir).map_err(kept)?;
        // The key first: a crash between the two leaves a pair that does not match, which
        // `restore` skips and this asks for again.
        crate::private::write(&dir.join("key.pem"), key.as_bytes()).map_err(kept)?;
        crate::private::write(&dir.join("cert.pem"), chain.as_bytes()).map_err(kept)?;
        self.certs.put(name, loaded);
        Ok(not_after)
    }

    async fn order(
        &self,
        account: &Account,
        name: &str,
        tokens: &mut Vec<String>,
    ) -> Result<(String, String), String> {
        let text = |e: AcmeError| e.to_string();
        let names = [Identifier::Dns(name.to_owned())];
        let mut order = account
            .new_order(&NewOrder::new(&names))
            .await
            .map_err(text)?;
        let mut authorizations = order.authorizations();
        while let Some(authorization) = authorizations.next().await {
            let mut authorization = authorization.map_err(text)?;
            match authorization.status {
                AuthorizationStatus::Valid => continue,
                AuthorizationStatus::Pending => {}
                ref other => return Err(format!("the authority answered {other:?}")),
            }
            let mut challenge = authorization
                .challenge(ChallengeType::Http01)
                .ok_or("the authority offers no check over HTTP (http-01)")?;
            let token = challenge.token.clone();
            self.challenges
                .put(&token, challenge.key_authorization().as_str());
            tokens.push(token);
            challenge.set_ready().await.map_err(text)?;
        }
        let patience = RetryPolicy::new().timeout(Duration::from_secs(90));
        let status = order.poll_ready(&patience).await.map_err(text)?;
        if status != OrderStatus::Ready {
            return Err(refusal(&mut order, name).await);
        }
        let key = order.finalize().await.map_err(text)?;
        let chain = order.poll_certificate(&patience).await.map_err(text)?;
        Ok((chain, key))
    }
}

/// Why the authority could not check the address, in its own words.
async fn refusal(order: &mut instant_acme::Order, name: &str) -> String {
    let mut authorizations = order.authorizations();
    while let Some(Ok(authorization)) = authorizations.next().await {
        if let Some(problem) = authorization
            .challenges
            .iter()
            .find_map(|c| c.error.as_ref())
        {
            return format!("the authority could not check {name}: {problem}");
        }
    }
    format!("the authority could not check {name}: does its DNS point here, with port 80 open?")
}

/// Whether to ask for a certificate: none yet, or less than a third of its life left.
fn due(validity: Option<(i64, i64)>, now: i64) -> bool {
    validity.is_none_or(|(from, until)| {
        let third = until.saturating_sub(from) / 3;
        now >= until.saturating_sub(third)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_certificate_is_renewed_in_its_last_third() {
        let day = 86_400;
        assert!(due(None, 0));
        assert!(!due(Some((0, 90 * day)), 59 * day));
        assert!(due(Some((0, 90 * day)), 60 * day));
        // A six-day certificate too.
        assert!(!due(Some((0, 6 * day)), 3 * day));
        assert!(due(Some((0, 6 * day)), 4 * day));
    }
}
