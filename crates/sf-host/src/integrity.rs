//! Integrity v1 (C9, D-038): the runtime checks itself, offline, at start and every hour. It
//! hashes its own executable and compares it with the official release, a `runtime-release`
//! document signed by the `runtime` key of the trust root. Deterrence, not a fortress: a
//! modified runtime gets a banner and its sensitive data paused, never its data deleted or its
//! export blocked; a build from source without a release is "community".
//!
//! [`verify_envelope`] is the Rust side of `verifyTrustEnvelope` (`verify.ts`): the installer
//! uses it for Clearances and revocation lists too.

use std::io::Read as _;
use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use ed25519_dalek::{Verifier as _, VerifyingKey};
use serde_json::Value;
use sha2::{Digest as _, Sha256};

use crate::Integrity;

/// Why an envelope is not believed (`EnvelopeProblem` of `verify.ts`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnvelopeProblem {
    /// Not a TrustEnvelope or not a TrustRoot, as the contract reads them.
    Malformed,
    NoTrustedSignature,
    AuthorityNotValidNow,
}

/// The DER prefix of an Ed25519 SubjectPublicKeyInfo: the 32 bytes of the key follow.
const ED25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

/// DSSE pre-authentication encoding: what every signature of an envelope covers.
#[must_use]
pub fn pre_auth_encoding(payload_type: &str, payload: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "DSSEv1 {} {payload_type} {} ",
        payload_type.len(),
        payload.len()
    )
    .into_bytes();
    out.extend_from_slice(payload);
    out
}

fn ed25519_key(spki: &str) -> Option<VerifyingKey> {
    let der = B64.decode(spki).ok()?;
    let raw = der.strip_prefix(&ED25519_SPKI_PREFIX[..])?;
    VerifyingKey::from_bytes(&<[u8; 32]>::try_from(raw).ok()?).ok()
}

/// Whether an authority of `root` with one of `roles` signed `envelope`, valid at `now`
/// (RFC 3339); gives back the decoded payload, as `verifyTrustEnvelope` does.
///
/// # Errors
/// The problem, as `verify.ts` names it.
pub fn verify_envelope(
    envelope: &Value,
    root: &Value,
    roles: &[&str],
    now: &str,
) -> Result<Value, EnvelopeProblem> {
    serde_json::from_value::<sf_contract::trust_envelope::TrustEnvelope>(envelope.clone())
        .map_err(|_| EnvelopeProblem::Malformed)?;
    serde_json::from_value::<sf_contract::trust_root::TrustRoot>(root.clone())
        .map_err(|_| EnvelopeProblem::Malformed)?;
    let text = |v: &Value, k: &str| v.get(k).and_then(Value::as_str).map(str::to_owned);
    let payload_type = text(envelope, "payloadType").unwrap_or_default();
    let payload = B64
        .decode(text(envelope, "payload").unwrap_or_default())
        .map_err(|_| EnvelopeProblem::Malformed)?;
    let message = pre_auth_encoding(&payload_type, &payload);
    let now = now
        .parse::<jiff::Timestamp>()
        .map_err(|_| EnvelopeProblem::Malformed)?;
    let authorities = root
        .get("authorities")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut out_of_window = false;
    for signature in envelope
        .get("signatures")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let keyid = text(signature, "keyid");
        let Some(authority) = authorities.iter().find(|a| text(a, "id") == keyid) else {
            continue;
        };
        let role = text(authority, "role").unwrap_or_default();
        if !roles.contains(&role.as_str()) {
            continue;
        }
        let key = authority.get("key");
        if key.and_then(|k| text(k, "alg")).as_deref() != Some("ed25519") {
            continue;
        }
        let Some(public) = key
            .and_then(|k| text(k, "spki"))
            .as_deref()
            .and_then(ed25519_key)
        else {
            continue;
        };
        let Some(sig) = text(signature, "sig")
            .and_then(|s| B64.decode(s).ok())
            .and_then(|b| ed25519_dalek::Signature::from_slice(&b).ok())
        else {
            continue;
        };
        if public.verify(&message, &sig).is_err() {
            continue;
        }
        let time = |k: &str| text(authority, k).and_then(|t| t.parse::<jiff::Timestamp>().ok());
        let from = time("validFrom");
        let until = time("validUntil");
        if from.is_none_or(|f| f > now) || until.is_some_and(|u| u <= now) {
            out_of_window = true;
            continue;
        }
        return serde_json::from_slice(&payload).map_err(|_| EnvelopeProblem::Malformed);
    }
    Err(if out_of_window {
        EnvelopeProblem::AuthorityNotValidNow
    } else {
        EnvelopeProblem::NoTrustedSignature
    })
}

/// The platform of this build, as `runtime-release` names it, when it is one of them.
#[must_use]
pub fn platform() -> Option<&'static str> {
    Some(match (std::env::consts::OS, std::env::consts::ARCH) {
        ("linux", "x86_64") => "linux-x64",
        ("linux", "aarch64") => "linux-arm64",
        ("macos", "aarch64") => "darwin-arm64",
        ("macos", "x86_64") => "darwin-x64",
        ("windows", "x86_64") => "windows-x64",
        _ => return None,
    })
}

/// The size, SHA-256 and BLAKE3 of a file, in the forms of `runtime-release`.
///
/// # Errors
/// When the file cannot be read.
pub fn fingerprint(path: &Path) -> std::io::Result<(u64, String, String)> {
    let mut file = std::fs::File::open(path)?;
    let mut sha = Sha256::new();
    let mut blake = blake3::Hasher::new();
    let mut buffer = vec![0_u8; 1 << 16];
    let mut size = 0_u64;
    loop {
        let read = file.read(&mut buffer)?;
        let Some(chunk) = buffer.get(..read).filter(|c| !c.is_empty()) else {
            break;
        };
        sha.update(chunk);
        blake.update(chunk);
        size += u64::try_from(read).unwrap_or(0);
    }
    Ok((
        size,
        format!("sha256:{}", crate::hex(&sha.finalize())),
        format!("blake3:{}", blake.finalize().to_hex()),
    ))
}

/// What the runtime found about itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SelfCheck {
    pub status: Integrity,
    /// The codes that explain a status other than official (SF6012, SF6013).
    pub reasons: Vec<&'static str>,
    /// The release it compared with, when one was believed.
    pub release: Option<String>,
}

impl SelfCheck {
    fn community(reason: &'static str) -> Self {
        Self {
            status: Integrity::Community,
            reasons: vec![reason],
            release: None,
        }
    }
}

/// Checks the executable at `exe` against the official release `release` (a TrustEnvelope of a
/// `runtime-release`), believed only if the `runtime` key of `root` signed it at `now`.
///
/// - no release, a release not signed by the runtime key, or none for this platform: community,
///   SF6012;
/// - a signed release whose executable for this platform does not match the file: modified,
///   SF6013;
/// - otherwise official.
#[must_use]
pub fn check_runtime(
    exe: &Path,
    release: Option<&Value>,
    root: Option<&Value>,
    platform: Option<&str>,
    now: &str,
) -> SelfCheck {
    const NOT_OFFICIAL: &str = "SF6012";
    const SELF_CHECK_FAILED: &str = "SF6013";
    let (Some(release), Some(root)) = (release, root) else {
        return SelfCheck::community(NOT_OFFICIAL);
    };
    let Ok(document) = verify_envelope(release, root, &["runtime"], now) else {
        return SelfCheck::community(NOT_OFFICIAL);
    };
    if serde_json::from_value::<sf_contract::runtime_release::RuntimeRelease>(document.clone())
        .is_err()
    {
        return SelfCheck::community(NOT_OFFICIAL);
    }
    let version = document
        .get("version")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let Some(artifact) = document
        .get("artifacts")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .find(|a| platform.is_some() && a.get("platform").and_then(Value::as_str) == platform)
    else {
        return SelfCheck::community(NOT_OFFICIAL);
    };
    // Version 2: the executable once unpacked, not the archive it came in.
    let expected = artifact.get("executable");
    let field = |name: &str| expected.and_then(|e| e.get(name));
    let matches = fingerprint(exe).is_ok_and(|(size, sha, blake)| {
        field("size").and_then(Value::as_u64) == Some(size)
            && field("digest").and_then(Value::as_str) == Some(sha.as_str())
            && field("blake3").and_then(Value::as_str) == Some(blake.as_str())
    });
    if matches {
        SelfCheck {
            status: Integrity::Official,
            reasons: Vec::new(),
            release: version,
        }
    } else {
        SelfCheck {
            status: Integrity::Modified,
            reasons: vec![SELF_CHECK_FAILED],
            release: version,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(path: &str) -> Value {
        let path = format!("{}/../../fixtures/{path}", env!("CARGO_MANIFEST_DIR"));
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    const NOW: &str = "2026-12-18T00:00:00Z";

    #[test]
    fn verifies_what_verify_ts_verifies() {
        let root = fixture("trust-root/valid/forgeron.json");
        let clearance = fixture("trust-envelope/valid/clearance.json");
        let payload = verify_envelope(&clearance, &root, &["review"], NOW).unwrap();
        assert_eq!(payload["app"], "moreau.payroll");
        assert_eq!(
            verify_envelope(&clearance, &root, &["identity-ca"], NOW),
            Err(EnvelopeProblem::NoTrustedSignature)
        );
        assert_eq!(
            verify_envelope(&clearance, &root, &["review"], "2026-11-01T00:00:00Z"),
            Err(EnvelopeProblem::AuthorityNotValidNow)
        );
        let mut changed = clearance.clone();
        let text = String::from_utf8(B64.decode(changed["payload"].as_str().unwrap()).unwrap())
            .unwrap()
            .replace("T-201", "T-202");
        changed["payload"] = Value::String(B64.encode(text));
        assert_eq!(
            verify_envelope(&changed, &root, &["review"], NOW),
            Err(EnvelopeProblem::NoTrustedSignature)
        );
        let countersign = fixture("trust-envelope/valid/countersign.json");
        assert_eq!(
            verify_envelope(&countersign, &root, &["identity-ca"], NOW).unwrap()["organization"],
            "moreau"
        );
    }

    #[test]
    fn without_a_believed_release_the_runtime_is_community() {
        let exe = tempfile::NamedTempFile::new().unwrap();
        let root = fixture("trust-root/valid/forgeron.json");
        let check = check_runtime(exe.path(), None, Some(&root), Some("linux-x64"), NOW);
        assert_eq!(check.status, Integrity::Community);
        assert_eq!(check.reasons, vec!["SF6012"]);
        // A Clearance is not a release: not signed by the runtime key.
        let other = fixture("trust-envelope/valid/clearance.json");
        let check = check_runtime(
            exe.path(),
            Some(&other),
            Some(&root),
            Some("linux-x64"),
            NOW,
        );
        assert_eq!(check.status, Integrity::Community);
    }

    #[test]
    fn fingerprints_as_runtime_release_writes_them() {
        let mut exe = tempfile::NamedTempFile::new().unwrap();
        std::io::Write::write_all(&mut exe, b"abc").unwrap();
        let (size, sha, blake) = fingerprint(exe.path()).unwrap();
        assert_eq!(size, 3);
        assert_eq!(
            sha,
            "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            blake,
            "blake3:6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85"
        );
    }
}
