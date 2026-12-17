//! Integrity v1: the runtime compares its executable with the official release that the runtime
//! key of the trust root signed. Same file: official. Another file: modified, with a banner and
//! sensitive data paused. No release: community.

#![cfg(test)]

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{Value, json};
use sf_host::Integrity;
use sf_host::integrity::{check_runtime, fingerprint, pre_auth_encoding};

const NOW: &str = "2026-12-18T00:00:00Z";
const PAYLOAD_TYPE: &str = "application/vnd.stackforge.runtime-release+json";

fn spki(key: &SigningKey) -> String {
    let mut der = vec![
        0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
    ];
    der.extend_from_slice(key.verifying_key().as_bytes());
    B64.encode(der)
}

/// A trust root with the five Forgeron roles, all under keys made here.
fn root(runtime: &SigningKey) -> Value {
    let other = SigningKey::from_bytes(&[9; 32]);
    let authority = |id: &str, role: &str, key: &SigningKey| json!({ "id": id, "role": role, "key": { "alg": "ed25519", "spki": spki(key) }, "validFrom": "2026-12-01T00:00:00Z" });
    json!({
        "format": "stackforge.trust-root/1",
        "version": 1,
        "issuedAt": "2026-12-01T00:00:00Z",
        "expiresAt": "2027-06-01T00:00:00Z",
        "authorities": [
            authority("test-release", "release-ca", &other),
            authority("test-identity", "identity-ca", &other),
            authority("test-review", "review", &other),
            authority("test-revocation", "revocation", &other),
            authority("test-runtime", "runtime", runtime),
        ],
        "logs": [],
    })
}

fn release(exe: &std::path::Path, signer: &SigningKey, keyid: &str) -> Value {
    let (size, digest, blake3) = fingerprint(exe).unwrap();
    let document = json!({
        "format": "stackforge.runtime-release/2",
        "version": "0.4.0",
        "channel": "stable",
        "publishedAt": "2026-12-17T09:00:00Z",
        "artifacts": [{
            "platform": "linux-x64",
            "archive": { "file": "forgeron-runtime-0.4.0-linux-x64.tar.zst", "size": 1, "digest": format!("sha256:{}", "0".repeat(64)) },
            "executable": { "path": "forgeron-runtime-0.4.0/bin/stackforge", "size": size, "digest": digest, "blake3": blake3 },
        }],
        "contracts": { "bundle": [1], "manifest": [1], "host-api": [1] },
        "source": { "repository": "https://github.com/forgeronsh/stackforge", "commit": "0123456789abcdef0123456789abcdef01234567" },
    });
    let payload = serde_json::to_vec(&document).unwrap();
    let signature = signer.sign(&pre_auth_encoding(PAYLOAD_TYPE, &payload));
    json!({
        "payloadType": PAYLOAD_TYPE,
        "payload": B64.encode(&payload),
        "signatures": [{ "keyid": keyid, "sig": B64.encode(signature.to_bytes()) }],
    })
}

fn exe(bytes: &[u8]) -> tempfile::NamedTempFile {
    let mut file = tempfile::NamedTempFile::new().unwrap();
    std::io::Write::write_all(&mut file, bytes).unwrap();
    file
}

#[test]
fn the_official_executable_is_official_and_a_changed_one_is_modified() {
    let runtime = SigningKey::from_bytes(&[3; 32]);
    let root = root(&runtime);
    let official = exe(b"the official runtime");
    let release = release(official.path(), &runtime, "test-runtime");

    let check = check_runtime(
        official.path(),
        Some(&release),
        Some(&root),
        Some("linux-x64"),
        NOW,
    );
    assert_eq!(check.status, Integrity::Official);
    assert!(check.reasons.is_empty());
    assert_eq!(check.release.as_deref(), Some("0.4.0"));

    let patched = exe(b"the official runtime, patched");
    let check = check_runtime(
        patched.path(),
        Some(&release),
        Some(&root),
        Some("linux-x64"),
        NOW,
    );
    assert_eq!(check.status, Integrity::Modified);
    assert_eq!(check.reasons, vec!["SF6013"]);

    // No artifact for this platform: not an official build of it.
    let check = check_runtime(
        official.path(),
        Some(&release),
        Some(&root),
        Some("darwin-arm64"),
        NOW,
    );
    assert_eq!(check.status, Integrity::Community);
}

#[test]
fn a_release_not_signed_by_the_runtime_key_is_not_believed() {
    let runtime = SigningKey::from_bytes(&[3; 32]);
    let root = root(&runtime);
    let file = exe(b"a runtime built from source");
    // Signed by the review key: a real authority, the wrong role.
    let forged = release(
        file.path(),
        &SigningKey::from_bytes(&[9; 32]),
        "test-review",
    );
    let check = check_runtime(
        file.path(),
        Some(&forged),
        Some(&root),
        Some("linux-x64"),
        NOW,
    );
    assert_eq!(check.status, Integrity::Community);
    assert_eq!(check.reasons, vec!["SF6012"]);
}
