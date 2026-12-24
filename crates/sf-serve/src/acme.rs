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
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use tokio::sync::Notify;

use crate::authority::Authority;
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
        let mut account: Option<Arc<Authority>> = None;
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
    async fn account(&self) -> Result<Arc<Authority>, String> {
        // One account per authority: another directory does not know this one.
        let digest = <sha2::Sha256 as sha2::Digest>::digest(self.config.directory.as_bytes());
        let tag: String = digest.iter().take(6).map(|b| format!("{b:02x}")).collect();
        let path = self.dir.join(format!("account-{tag}.json"));
        let config = self.config.clone();
        blocking(move || {
            let kept = std::fs::read(&path).ok();
            let (account, made) = Authority::open(
                &config.directory,
                config.ca.as_deref(),
                config.contact.as_deref(),
                kept.as_deref(),
            )
            .map_err(|e| format!("{}: {e}", config.directory))?;
            if let Some(made) = made {
                let made = serde_json::to_vec(&made).map_err(|e| e.to_string())?;
                crate::private::write(&path, &made)
                    .map_err(|e| format!("{}: {e}", path.display()))?;
            }
            Ok(Arc::new(account))
        })
        .await
    }

    /// Gets a certificate for `name`, keeps it and serves it. Gives back when it ends.
    async fn issue(&self, account: &Arc<Authority>, name: &str) -> Result<i64, String> {
        let account = Arc::clone(account);
        let (dir, asked) = (self.dir.join(name), name.to_owned());
        let challenges = Arc::clone(&self.challenges);
        // Dropped with this task when the server stops: the wait ends with it.
        let alive = Arc::new(());
        let watch = Arc::downgrade(&alive);
        let loaded = blocking(move || {
            let shown = Mutex::new(Vec::new());
            let show = |token: &str, answer: &str| {
                challenges.put(token, answer);
                shown
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .push(token.to_owned());
            };
            let result = account.certificate(&asked, &show, &|| watch.strong_count() == 0);
            for token in shown.into_inner().unwrap_or_else(PoisonError::into_inner) {
                challenges.remove(&token);
            }
            let (chain, key) = result?;
            let loaded = load(chain.as_bytes(), key.as_bytes()).map_err(|e| e.to_string())?;
            let kept = |e: std::io::Error| format!("cannot keep the certificate: {e}");
            crate::private::folder(&dir).map_err(kept)?;
            // The key first: a crash between the two leaves a pair that does not match, which
            // `restore` skips and this asks for again.
            crate::private::write(&dir.join("key.pem"), key.as_bytes()).map_err(kept)?;
            crate::private::write(&dir.join("cert.pem"), chain.as_bytes()).map_err(kept)?;
            Ok(loaded)
        })
        .await?;
        drop(alive);
        let not_after = loaded.not_after;
        self.certs.put(name, loaded);
        Ok(not_after)
    }
}

/// Runs an exchange with the authority off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .unwrap_or_else(|e| Err(e.to_string()))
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
