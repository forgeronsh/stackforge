//! The developer's Identity (C9): `stackforge login`, `whoami` and `logout`.
//!
//! `login` makes an Ed25519 key for this device, keeps it in the system's key store, and joins
//! the developer's Forgeron Cloud account by the device flow (RFC 8628): the person approves a
//! code in their browser, and the device, proving its key, receives an Identity certificate of
//! 7 days. Any command that needs the Identity renews the certificate by itself when less than 2
//! days are left; a device unused for 30 days has to log in again. `logout` revokes the device
//! and forgets the key.

mod client;
mod store;

use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signer as _, SigningKey};
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest as _, Sha256};

pub use client::{Client, RawCall};
pub use sf_contract::identity::{Identity, IdentitySubject};
pub use store::KeyStore;

/// Renewed when less than this is left: 2 days of a 7-day certificate.
pub const RENEW_BEFORE: Duration = Duration::from_secs(2 * 24 * 60 * 60);

/// Why the Identity is not there, or not given.
#[derive(Debug, thiserror::Error)]
pub enum IdentityError {
    #[error("not signed in to Forgeron Cloud")]
    NotSignedIn,
    #[error("the Identity expired and could not be renewed: {0}")]
    Expired(String),
    #[error("Forgeron Cloud cannot be reached: {0}")]
    Unreachable(String),
    /// What Forgeron Cloud answered (`access_denied`, `expired_token`, `revoked`, `idle`...).
    #[error("Forgeron Cloud refused: {0}")]
    Refused(String),
    #[error("the key store failed: {0}")]
    Store(String),
    #[error("{0}")]
    Io(#[from] std::io::Error),
    #[error("a saved file is not readable: {0}")]
    Corrupt(String),
    #[error("no random bytes: {0}")]
    Random(#[from] getrandom::Error),
}

/// Where the Identity lives and whom it asks.
pub struct Settings {
    /// The account address of Forgeron Cloud (`https://account.<domain>`).
    pub account_url: String,
    /// The folder of the saved certificate and Identity (and of the key, when it is a file).
    pub home: PathBuf,
    pub store: KeyStore,
}

/// The saved Identity of this device.
#[derive(Debug, Clone)]
pub struct Saved {
    pub identity: Identity,
    /// The certificate, DER.
    pub certificate: Vec<u8>,
    /// Whether it was renewed just now.
    pub renewed: bool,
}

impl Saved {
    /// The device id the certificate names.
    #[must_use]
    pub fn device(&self) -> Option<String> {
        match &self.identity.subject {
            IdentitySubject::Person { device, .. } => Some(device.id.to_string()),
            _ => None,
        }
    }
}

/// What the person has to do in the browser.
#[derive(Debug, Clone)]
pub struct Prompt {
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: String,
    pub expires_in: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Issued {
    certificate: String,
    identity: Identity,
}

fn identity_dir(home: &Path) -> PathBuf {
    home.join("identity")
}

/// An Identity issued by the service: written beside the key, the certificate in DER.
fn save(home: &Path, issued: Issued, renewed: bool) -> Result<Saved, IdentityError> {
    let certificate = STANDARD
        .decode(issued.certificate.as_bytes())
        .map_err(|e| IdentityError::Corrupt(format!("certificate: {e}")))?;
    let dir = identity_dir(home);
    std::fs::create_dir_all(&dir)?;
    let json = serde_json::to_vec_pretty(&issued.identity)
        .map_err(|e| IdentityError::Corrupt(e.to_string()))?;
    write_replacing(&dir.join("certificate.der"), &certificate)?;
    write_replacing(&dir.join("identity.json"), &json)?;
    Ok(Saved {
        identity: issued.identity,
        certificate,
        renewed,
    })
}

/// Writes beside, then renames: a crash never leaves half a file.
fn write_replacing(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let next = path.with_extension("next");
    std::fs::write(&next, bytes)?;
    std::fs::rename(&next, path)
}

fn load(home: &Path) -> Result<Option<Saved>, IdentityError> {
    let dir = identity_dir(home);
    let (Ok(json), Ok(certificate)) = (
        std::fs::read(dir.join("identity.json")),
        std::fs::read(dir.join("certificate.der")),
    ) else {
        return Ok(None);
    };
    let identity: Identity = serde_json::from_slice(&json)
        .map_err(|e| IdentityError::Corrupt(format!("identity.json: {e}")))?;
    Ok(Some(Saved {
        identity,
        certificate,
        renewed: false,
    }))
}

/// The handle of the person signed in on this computer, from the saved Identity: nothing is
/// asked of Forgeron Cloud, so it may have expired. `None` when nobody is signed in.
#[must_use]
pub fn saved_handle(home: &Path) -> Option<String> {
    handle_of(&load(home).ok()??)
}

/// The handle of the person an Identity names, without the `@` it is shown with.
#[must_use]
pub fn handle_of(saved: &Saved) -> Option<String> {
    match &saved.identity.subject {
        IdentitySubject::Person { handle, .. } => {
            Some(handle.as_str().trim_start_matches('@').to_owned())
        }
        _ => None,
    }
}

/// The time now, as the Identity's times are.
#[must_use]
pub fn now() -> DateTime<Utc> {
    std::time::SystemTime::now().into()
}

/// RFC 3339 to the second, as the service reads it.
fn stamp(now: DateTime<Utc>) -> String {
    now.format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

fn signature(key: &SigningKey, message: &str) -> String {
    URL_SAFE_NO_PAD.encode(key.sign(message.as_bytes()).to_bytes())
}

/// `stackforge login`: a new key for this device, approved in the browser. `prompt` shows the
/// code; `sleep` waits between two questions (the tests do not wait).
///
/// # Errors
/// The service refused (denied, the code expired), cannot be reached, or the key store failed.
pub fn login(
    settings: &Settings,
    client: &Client,
    device_name: &str,
    prompt: &mut dyn FnMut(&Prompt),
    sleep: &mut dyn FnMut(Duration),
) -> Result<Saved, IdentityError> {
    let mut secret = [0_u8; 32];
    getrandom::fill(&mut secret)?;
    let key = SigningKey::from_bytes(&secret);
    let public_key = URL_SAFE_NO_PAD.encode(key.verifying_key().as_bytes());
    let started = client.device_code(device_name, &public_key)?;
    prompt(&Prompt {
        user_code: started.user_code.clone(),
        verification_uri: started.verification_uri.clone(),
        verification_uri_complete: started.verification_uri_complete.clone(),
        expires_in: started.expires_in,
    });
    let proof = signature(
        &key,
        &format!("stackforge-device-token\n{}", started.device_code),
    );
    let mut interval = Duration::from_secs(started.interval.max(1));
    let deadline = Duration::from_secs(started.expires_in);
    let mut waited = Duration::ZERO;
    loop {
        sleep(interval);
        waited = waited.saturating_add(interval);
        match client.device_token(&started.device_code, &proof)? {
            Ok(issued) => {
                // The key is kept only once a certificate names it.
                settings.store.save(&secret)?;
                return save(&settings.home, issued, false);
            }
            Err(reason) if reason == "authorization_pending" => {}
            // RFC 8628 §3.5: 5 seconds more from now on.
            Err(reason) if reason == "slow_down" => {
                interval = interval.saturating_add(Duration::from_secs(5));
            }
            Err(reason) => return Err(IdentityError::Refused(reason)),
        }
        if waited >= deadline {
            return Err(IdentityError::Refused("expired_token".to_owned()));
        }
    }
}

/// The Identity of this device, renewed first when it is due. A renewal that fails while the
/// certificate is still valid is not an error: the next command tries again.
///
/// # Errors
/// `NotSignedIn`, or `Expired` when it ran out and could not be renewed.
pub fn current(
    settings: &Settings,
    client: &Client,
    now: DateTime<Utc>,
) -> Result<Saved, IdentityError> {
    let saved = load(&settings.home)?.ok_or(IdentityError::NotSignedIn)?;
    let left = saved.identity.expires_at.signed_duration_since(now);
    let due = left.to_std().map_or(true, |left| left < RENEW_BEFORE);
    if !due {
        return Ok(saved);
    }
    let renewed = renew(settings, client, &saved, now);
    match renewed {
        Ok(fresh) => Ok(fresh),
        Err(error) if left > chrono::Duration::zero() => {
            let _kept = error;
            Ok(saved)
        }
        Err(error) => Err(IdentityError::Expired(error.to_string())),
    }
}

fn renew(
    settings: &Settings,
    client: &Client,
    saved: &Saved,
    now: DateTime<Utc>,
) -> Result<Saved, IdentityError> {
    let device = saved.device().ok_or(IdentityError::NotSignedIn)?;
    let secret = settings.store.load()?.ok_or(IdentityError::NotSignedIn)?;
    let key = SigningKey::from_bytes(&secret);
    let at = stamp(now);
    let proof = signature(&key, &format!("stackforge-identity-renew\n{device}\n{at}"));
    match client.renew(&device, &at, &proof)? {
        Ok(issued) => save(&settings.home, issued, true),
        Err(reason) => Err(IdentityError::Refused(reason)),
    }
}

/// A call of the account service in the name of this device (`/v1/organizations/...`): the
/// Identity is renewed first when it is due, then the method, path and body are signed with the
/// device's key at this time. The answer, without its `ok`.
///
/// # Errors
/// `NotSignedIn`, `Expired`, `Unreachable`, or `Refused` with the service's reason.
pub fn signed_call(
    settings: &Settings,
    client: &Client,
    path: &str,
    body: &Value,
    now: DateTime<Utc>,
) -> Result<Value, IdentityError> {
    let saved = current(settings, client, now)?;
    let device = saved.device().ok_or(IdentityError::NotSignedIn)?;
    let secret = settings.store.load()?.ok_or(IdentityError::NotSignedIn)?;
    let key = SigningKey::from_bytes(&secret);
    let raw = body.to_string();
    let digest: String = Sha256::digest(raw.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let at = stamp(now);
    let proof = signature(
        &key,
        &format!("stackforge-call\nPOST {path}\n{digest}\n{device}\n{at}"),
    );
    client
        .signed(path, raw, &device, &at, &proof)?
        .map_err(IdentityError::Refused)
}

/// A call of the deploy API in the name of this device, whatever its method and body: the path
/// (without its query), the method and the body's SHA-256 are signed as `signed_call` does. The
/// status and the body of the answer, as they came.
///
/// # Errors
/// `NotSignedIn`, `Expired`, or `Unreachable`.
pub fn signed_request(
    settings: &Settings,
    client: &Client,
    call: &RawCall<'_>,
    now: DateTime<Utc>,
) -> Result<(u16, Vec<u8>), IdentityError> {
    let saved = current(settings, client, now)?;
    let device = saved.device().ok_or(IdentityError::NotSignedIn)?;
    let secret = settings.store.load()?.ok_or(IdentityError::NotSignedIn)?;
    let key = SigningKey::from_bytes(&secret);
    let digest: String = Sha256::digest(call.body)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let path = call.path.split_once('?').map_or(call.path, |(p, _)| p);
    let at = stamp(now);
    let proof = signature(
        &key,
        &format!(
            "stackforge-call\n{} {path}\n{digest}\n{device}\n{at}",
            call.method
        ),
    );
    client.signed_raw(call, &device, &at, &proof)
}

/// A call of a CI job: no device, a service key (`sfk_…`) made in the console.
///
/// # Errors
/// The call could not be made.
pub fn bearer_request(
    client: &Client,
    call: &RawCall<'_>,
    token: &str,
) -> Result<(u16, Vec<u8>), IdentityError> {
    client.bearer_raw(call, token)
}

/// Signs `message` with this device's key, for a seal: the device's id and the signature
/// (standard base64, as DSSE writes it).
///
/// # Errors
/// `NotSignedIn`, or the key store failed.
pub fn sign_with_device(
    settings: &Settings,
    client: &Client,
    message: &[u8],
    now: DateTime<Utc>,
) -> Result<(String, String), IdentityError> {
    let saved = current(settings, client, now)?;
    let device = saved.device().ok_or(IdentityError::NotSignedIn)?;
    let secret = settings.store.load()?.ok_or(IdentityError::NotSignedIn)?;
    let key = SigningKey::from_bytes(&secret);
    Ok((device, STANDARD.encode(key.sign(message).to_bytes())))
}

/// `stackforge logout`: the device revokes itself (when the service can be reached), then the
/// key, the certificate and the Identity are deleted. Whether there was anything to forget.
///
/// # Errors
/// When the key store or the files cannot be deleted.
pub fn logout(
    settings: &Settings,
    client: &Client,
    now: DateTime<Utc>,
) -> Result<bool, IdentityError> {
    let saved = load(&settings.home).ok().flatten();
    let secret = settings.store.load().ok().flatten();
    if let (Some(device), Some(secret)) = (saved.as_ref().and_then(Saved::device), secret) {
        let key = SigningKey::from_bytes(&secret);
        let at = stamp(now);
        let proof = signature(&key, &format!("stackforge-device-revoke\n{device}\n{at}"));
        // Offline, the key is forgotten all the same: it can no longer renew from here.
        let _revoked = client.revoke(&device, &at, &proof);
    }
    let had_key = settings.store.delete()?;
    let dir = identity_dir(&settings.home);
    let mut had_files = false;
    for name in ["certificate.der", "identity.json"] {
        match std::fs::remove_file(dir.join(name)) {
            Ok(()) => had_files = true,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    Ok(had_key || had_files)
}
