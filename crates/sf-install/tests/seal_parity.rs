//! The seal checks of an install, as shared cases: `fixtures/install/seal-parity.json` holds
//! each case and what C9 says of it, and both runtimes read it: this file for sf-install (local
//! and self-hosted), `seal.test.ts` of host-core for Forgeron Cloud's Organization Host. Run
//! with `SF_REGENERATE=1` to write the file again from the cases below; without it, the file is
//! the reference and this test checks the Rust side against it.

#![cfg(test)]

use std::collections::BTreeSet;
use std::path::PathBuf;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{Value, json};
use sf_install::Policy;
use sf_install::seal::{Asks, ed25519_spki, pre_auth_encoding, verify};

const ORG: &str = "moreau";
/// A system app: exceptional access goes to Forgeron's own apps only (phase 2).
const APP: &str = "forgeron.notes";
const DIGEST: &str = "sha256:5f3a9a1c0b8e7d6f4a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f";
const NOW: &str = "2026-12-17T12:00:00Z";

fn key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn org_key() -> SigningKey {
    key(7)
}
fn build_key() -> SigningKey {
    key(9)
}
fn review_key() -> SigningKey {
    key(11)
}
fn official_key() -> SigningKey {
    key(15)
}
fn stranger_key() -> SigningKey {
    key(13)
}

fn authority(id: &str, role: &str, signer: &SigningKey, from: &str, until: Option<&str>) -> Value {
    let mut a = json!({
        "id": id,
        "role": role,
        "key": { "alg": "ed25519", "spki": ed25519_spki(&signer.verifying_key()) },
        "validFrom": from
    });
    if role == "organization" {
        a["owner"] = json!(ORG);
    }
    if let Some(until) = until {
        a["validUntil"] = json!(until);
    }
    a
}

fn root(extra: Vec<Value>) -> Value {
    let mut authorities = vec![
        authority(
            "moreau-root",
            "organization",
            &org_key(),
            "2026-12-17T09:00:00Z",
            None,
        ),
        authority(
            "forgeron-release-test",
            "release-ca",
            &build_key(),
            "2026-12-01T00:00:00Z",
            None,
        ),
        authority(
            "forgeron-review-test",
            "review",
            &review_key(),
            "2026-12-01T00:00:00Z",
            None,
        ),
    ];
    authorities.extend(extra);
    json!({
        "format": "stackforge.trust-root/1",
        "version": 1,
        "issuedAt": "2026-12-17T09:00:00Z",
        "expiresAt": "2027-12-17T09:00:00Z",
        "authorities": authorities,
        "logs": []
    })
}

struct Seal<'a> {
    role: &'a str,
    hint: &'a str,
    signer: SigningKey,
    app: &'a str,
    version: &'a str,
    distribution: &'a str,
    signed_for: Option<&'a str>,
    expires_at: Option<&'a str>,
    subject: &'a str,
    /// The account behind the signature: what a Partner approval names as its publisher.
    identity: &'a str,
}

impl Default for Seal<'_> {
    fn default() -> Self {
        Self {
            role: "publisher",
            hint: "moreau-root",
            signer: org_key(),
            app: APP,
            version: "1.0.0",
            distribution: "internal",
            signed_for: Some(ORG),
            expires_at: None,
            subject: DIGEST,
            identity: "moreau-root",
        }
    }
}

fn entry(s: &Seal<'_>) -> Value {
    let mut predicate = json!({
        "app": { "id": s.app, "version": s.version },
        "distribution": s.distribution,
        "owner": { "kind": "organization", "handle": ORG },
        "signer": { "identity": s.identity, "via": "workstation" },
        "manifest": {
            "digest": "sha256:1111111111111111111111111111111111111111111111111111111111111111",
            "permissions": "sha256:2222222222222222222222222222222222222222222222222222222222222222"
        },
        "grants": []
    });
    if let Some(org) = s.signed_for {
        predicate["signedFor"] = json!(org);
    }
    if let Some(at) = s.expires_at {
        predicate["expiresAt"] = json!(at);
    }
    let statement = json!({
        "_type": "https://in-toto.io/Statement/v1",
        "subject": [{ "name": "bundle.json", "digest": { "sha256": s.subject.trim_start_matches("sha256:") } }],
        "predicateType": "https://github.com/forgeronsh/stackforge/attestation/release/v1",
        "predicate": predicate
    });
    let payload = serde_json::to_vec(&statement).unwrap();
    let sig = s
        .signer
        .sign(&pre_auth_encoding("application/vnd.in-toto+json", &payload));
    json!({
        "role": s.role,
        "mediaType": "application/vnd.dev.sigstore.bundle.v0.3+json",
        "verificationMaterial": { "publicKey": { "hint": s.hint }, "tlogEntries": [] },
        "dsseEnvelope": {
            "payload": STANDARD.encode(&payload),
            "payloadType": "application/vnd.in-toto+json",
            "signatures": [{ "sig": STANDARD.encode(sig.to_bytes()), "keyid": s.hint }]
        }
    })
}

fn envelope(entries: Vec<Value>) -> Value {
    json!({ "format": "stackforge.signature/1", "subject": DIGEST, "signatures": entries })
}

fn clearance(org: Option<&str>, permission: &str, versions: Option<Value>) -> Value {
    let mut c = json!({
        "format": "stackforge.clearance/1",
        "id": "clr_01JFXAAAAAAAAAAAAAAAAAAAAA",
        "app": APP,
        "permissions": [permission],
        "submission": "sub_01JFXAAAAAAAAAAAAAAAAAAAAA",
        "outcome": "T-201",
        "issuedAt": "2026-12-17T09:00:00Z"
    });
    if let Some(org) = org {
        c["organization"] = json!(org);
    }
    if let Some(v) = versions {
        c["versions"] = v;
    }
    let payload = serde_json::to_vec(&c).unwrap();
    let sig = review_key().sign(&pre_auth_encoding(
        "application/vnd.stackforge.clearance+json",
        &payload,
    ));
    json!({
        "payloadType": "application/vnd.stackforge.clearance+json",
        "payload": STANDARD.encode(&payload),
        "signatures": [{ "keyid": "forgeron-review-test", "sig": STANDARD.encode(sig.to_bytes()) }]
    })
}

const PUBLISHER: &str = "acct_01JFXAAAAAAAAAAAAAAAAAAAAA";
const PARTNER_APP: &str = "nordlys.crm";

/// A Partner approval of `PARTNER_APP`, signed by `signer` as `keyid`.
fn approval(
    app: &str,
    publisher: &str,
    ceiling: &[&str],
    expires_at: &str,
    signer: &SigningKey,
) -> Value {
    let a = json!({
        "format": "stackforge.partner-approval/1",
        "id": "pap_01JFXAAAAAAAAAAAAAAPARTNER",
        "app": app,
        "publisher": { "account": publisher, "handle": "nordlys" },
        "permissionCeiling": ceiling,
        "submission": "sub_01JFXAAAAAAAAAAAAAAAAAAAAA",
        "issuedAt": "2026-12-01T09:00:00Z",
        "expiresAt": expires_at
    });
    let payload = serde_json::to_vec(&a).unwrap();
    let sig = signer.sign(&pre_auth_encoding(
        "application/vnd.stackforge.partner-approval+json",
        &payload,
    ));
    json!({
        "payloadType": "application/vnd.stackforge.partner-approval+json",
        "payload": STANDARD.encode(&payload),
        "signatures": [{ "keyid": "forgeron-review-test", "sig": STANDARD.encode(sig.to_bytes()) }]
    })
}

/// A partner's own release, sealed by the key its identity holds.
fn partner_seal() -> Option<Value> {
    sealed(&[Seal {
        app: PARTNER_APP,
        identity: PUBLISHER,
        ..Seal::default()
    }])
}

fn official_root() -> Value {
    root(vec![authority(
        "forgeron-official-test",
        "official",
        &official_key(),
        "2026-12-01T00:00:00Z",
        None,
    )])
}

struct Case {
    name: &'static str,
    app: &'static str,
    signature: Option<Value>,
    permissions: Vec<&'static str>,
    clearances: Vec<Value>,
    root: Value,
    revoked: Vec<String>,
    developer_mode: bool,
    only_trusted: bool,
}

impl Case {
    fn new(name: &'static str, signature: Option<Value>) -> Self {
        Self {
            name,
            app: APP,
            signature,
            permissions: vec!["db.notes"],
            clearances: vec![],
            root: root(vec![]),
            revoked: vec![],
            developer_mode: false,
            only_trusted: false,
        }
    }
}

fn sealed(seals: &[Seal<'_>]) -> Option<Value> {
    Some(envelope(seals.iter().map(entry).collect()))
}

fn cases() -> Vec<Case> {
    let internal = sealed(&[Seal::default()]);
    let mut out = vec![
        Case::new("sealed-by-the-organization", internal.clone()),
        Case::new(
            "sealed-by-the-build-and-the-publisher",
            sealed(&[
                Seal::default(),
                Seal {
                    role: "build",
                    hint: "forgeron-release-test",
                    signer: build_key(),
                    ..Seal::default()
                },
            ]),
        ),
        Case::new(
            "two-seals-disagree",
            sealed(&[
                Seal::default(),
                Seal {
                    role: "build",
                    hint: "forgeron-release-test",
                    signer: build_key(),
                    distribution: "catalog",
                    ..Seal::default()
                },
            ]),
        ),
        Case::new(
            "a-build-seal-by-the-organization-key-is-not-recognized",
            sealed(&[Seal {
                role: "build",
                ..Seal::default()
            }]),
        ),
        Case::new(
            "seal-signs-another-bundle",
            Some(
                json!({ "format": "stackforge.signature/1", "subject": "sha256:0000000000000000000000000000000000000000000000000000000000000000", "signatures": [entry(&Seal::default())] }),
            ),
        ),
        Case::new(
            "statement-names-another-bundle",
            sealed(&[Seal {
                subject: "sha256:0000000000000000000000000000000000000000000000000000000000000000",
                ..Seal::default()
            }]),
        ),
        Case::new(
            "seal-by-a-key-that-did-not-sign",
            sealed(&[Seal {
                signer: stranger_key(),
                ..Seal::default()
            }]),
        ),
        Case::new(
            "seal-for-another-app",
            sealed(&[Seal {
                app: "moreau.crm",
                ..Seal::default()
            }]),
        ),
        Case::new(
            "seal-for-another-version",
            sealed(&[Seal {
                version: "1.0.1",
                ..Seal::default()
            }]),
        ),
        Case::new(
            "sealed-for-another-organization",
            sealed(&[Seal {
                signed_for: Some("dupont"),
                ..Seal::default()
            }]),
        ),
        Case::new("no-signature", None),
        Case {
            developer_mode: true,
            ..Case::new("no-signature-in-developer-mode", None)
        },
        Case {
            developer_mode: true,
            permissions: vec!["db.notes", "system.usage.manage"],
            ..Case::new("no-signature-asking-system-access", None)
        },
        Case::new(
            "an-unknown-key",
            sealed(&[Seal {
                hint: "somebody",
                signer: stranger_key(),
                ..Seal::default()
            }]),
        ),
        Case {
            revoked: vec![format!("bundle:{DIGEST}")],
            ..Case::new("revoked-bundle", internal.clone())
        },
        Case {
            revoked: vec!["authority:moreau-root".into()],
            ..Case::new("revoked-key", internal.clone())
        },
        Case {
            root: root(vec![authority(
                "moreau-old",
                "organization",
                &stranger_key(),
                "2026-01-01T00:00:00Z",
                Some("2026-06-01T00:00:00Z"),
            )]),
            ..Case::new(
                "a-key-outside-its-window",
                sealed(&[Seal {
                    hint: "moreau-old",
                    signer: stranger_key(),
                    ..Seal::default()
                }]),
            )
        },
        Case::new(
            "a-certificate-seal",
            Some(envelope(vec![{
                let mut e = entry(&Seal::default());
                e["verificationMaterial"] = json!({ "certificate": { "rawBytes": "AAAA" }, "tlogEntries": [{ "logIndex": "1", "logId": { "keyId": "AAAA" }, "integratedTime": "1797508800" }] });
                e
            }])),
        ),
        Case::new(
            "development-without-developer-mode",
            sealed(&[Seal {
                distribution: "development",
                expires_at: Some("2026-12-24T12:00:00Z"),
                ..Seal::default()
            }]),
        ),
        Case {
            developer_mode: true,
            ..Case::new(
                "development-in-developer-mode",
                sealed(&[Seal {
                    distribution: "development",
                    expires_at: Some("2026-12-24T12:00:00Z"),
                    ..Seal::default()
                }]),
            )
        },
        Case {
            developer_mode: true,
            ..Case::new(
                "development-expired",
                sealed(&[Seal {
                    distribution: "development",
                    expires_at: Some("2026-12-17T11:59:59Z"),
                    ..Seal::default()
                }]),
            )
        },
        Case {
            permissions: vec!["db.notes", "system.usage.manage"],
            ..Case::new("system-access-without-clearance", internal.clone())
        },
        Case {
            permissions: vec!["db.notes", "system.usage.manage"],
            clearances: vec![clearance(Some(ORG), "system.usage.manage", None)],
            ..Case::new("system-access-with-clearance", internal.clone())
        },
        Case {
            app: "moreau.notes",
            permissions: vec!["db.notes", "system.usage.manage"],
            clearances: vec![clearance(Some(ORG), "system.usage.manage", None)],
            ..Case::new(
                "system-access-for-an-app-of-the-organization",
                sealed(&[Seal {
                    app: "moreau.notes",
                    ..Seal::default()
                }]),
            )
        },
        Case {
            permissions: vec!["db.notes", "feature.ai"],
            clearances: vec![clearance(None, "feature.ai", None)],
            ..Case::new("a-clearance-for-every-organization", internal.clone())
        },
        Case {
            permissions: vec!["db.notes", "system.usage.manage"],
            clearances: vec![clearance(Some("dupont"), "system.usage.manage", None)],
            ..Case::new("a-clearance-for-another-organization", internal.clone())
        },
        Case {
            permissions: vec!["db.notes", "system.usage.manage"],
            clearances: vec![clearance(
                Some(ORG),
                "system.usage.manage",
                Some(json!({ "from": "1.1.0" })),
            )],
            ..Case::new("a-clearance-for-later-versions", internal.clone())
        },
        Case {
            permissions: vec!["db.notes", "system.usage.manage"],
            clearances: vec![clearance(Some(ORG), "system.usage.manage", None)],
            revoked: vec!["clearance:clr_01JFXAAAAAAAAAAAAAAAAAAAAA".into()],
            ..Case::new("a-revoked-clearance", internal.clone())
        },
        Case {
            root: official_root(),
            ..Case::new(
                "an-official-seal",
                sealed(&[Seal {
                    role: "build",
                    hint: "forgeron-official-test",
                    signer: official_key(),
                    ..Seal::default()
                }]),
            )
        },
        Case {
            root: official_root(),
            ..Case::new(
                "the-forgeron-prefix-without-the-official-seal",
                internal.clone(),
            )
        },
        Case {
            root: official_root(),
            developer_mode: true,
            ..Case::new("the-forgeron-prefix-unsigned-in-developer-mode", None)
        },
        Case {
            app: PARTNER_APP,
            permissions: vec!["data.read", "email.send"],
            clearances: vec![approval(
                PARTNER_APP,
                PUBLISHER,
                &["data.read", "email.send"],
                "2027-12-01T09:00:00Z",
                &review_key(),
            )],
            ..Case::new("a-partner-approval", partner_seal())
        },
        Case {
            app: PARTNER_APP,
            permissions: vec!["data.read", "data.delete"],
            clearances: vec![approval(
                PARTNER_APP,
                PUBLISHER,
                &["data.read"],
                "2027-12-01T09:00:00Z",
                &review_key(),
            )],
            ..Case::new("a-partner-app-above-its-ceiling", partner_seal())
        },
        Case {
            app: PARTNER_APP,
            permissions: vec!["data.read"],
            clearances: vec![approval(
                PARTNER_APP,
                PUBLISHER,
                &["data.read"],
                "2026-12-10T09:00:00Z",
                &review_key(),
            )],
            ..Case::new("an-expired-partner-approval", partner_seal())
        },
        Case {
            app: PARTNER_APP,
            permissions: vec!["data.read"],
            clearances: vec![approval(
                PARTNER_APP,
                PUBLISHER,
                &["data.read"],
                "2027-12-01T09:00:00Z",
                &review_key(),
            )],
            revoked: vec!["partner-approval:pap_01JFXAAAAAAAAAAAAAAPARTNER".into()],
            ..Case::new("a-revoked-partner-approval", partner_seal())
        },
        Case {
            app: PARTNER_APP,
            permissions: vec!["data.read"],
            clearances: vec![approval(
                PARTNER_APP,
                "acct_01JFXAAAAAAAAAAAAAAAAAAAAB",
                &["data.read"],
                "2027-12-01T09:00:00Z",
                &review_key(),
            )],
            ..Case::new("a-partner-approval-for-another-publisher", partner_seal())
        },
        Case {
            app: PARTNER_APP,
            permissions: vec!["data.read"],
            clearances: vec![approval(
                PARTNER_APP,
                PUBLISHER,
                &["data.read"],
                "2027-12-01T09:00:00Z",
                &stranger_key(),
            )],
            ..Case::new("a-partner-approval-not-signed-by-review", partner_seal())
        },
        Case {
            app: PARTNER_APP,
            permissions: vec!["data.read"],
            clearances: vec![approval(
                "nordlys.other",
                PUBLISHER,
                &["data.read"],
                "2027-12-01T09:00:00Z",
                &review_key(),
            )],
            ..Case::new("a-partner-approval-for-another-app", partner_seal())
        },
    ];
    out.sort_by_key(|c| c.name);
    out
}

fn path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/install/seal-parity.json")
}

/// What sf-install says of a case, in the file's words.
fn run(case: &Value) -> Value {
    let policy = Policy {
        root: serde_json::from_value(case["policy"]["root"].clone()).unwrap(),
        revoked: case["policy"]["revoked"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_owned())
            .collect::<BTreeSet<_>>(),
        organization: case["policy"]["organization"].as_str().unwrap().into(),
        developer_mode: case["policy"]["developerMode"].as_bool().unwrap(),
        only_trusted: case["policy"]["onlyTrusted"].as_bool().unwrap_or(false),
    };
    let permissions: Vec<String> = case["asks"]["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect();
    let asks = Asks {
        app_id: case["asks"]["appId"].as_str().unwrap(),
        version: case["asks"]["version"].as_str().unwrap(),
        permissions: &permissions,
    };
    let signature =
        (!case["signature"].is_null()).then(|| serde_json::to_vec(&case["signature"]).unwrap());
    let clearances: Vec<sf_contract::trust_envelope::TrustEnvelope> =
        serde_json::from_value(case["clearances"].clone()).unwrap();
    let now = DateTime::parse_from_rfc3339(case["now"].as_str().unwrap())
        .unwrap()
        .with_timezone(&Utc);
    match verify(
        case["digest"].as_str().unwrap(),
        signature.as_deref(),
        &asks,
        &clearances,
        &policy,
        now,
    ) {
        Ok(v) => json!({ "ok": {
            "distribution": v.distribution.as_str(),
            "sealedBy": v.sealed_by,
            "expiresAt": v.expires_at,
            "level": v.level.as_str(),
            "levelNote": v.level_note,
        } }),
        Err(r) => json!({ "refused": r.code }),
    }
}

#[test]
fn both_runtimes_check_seals_alike() {
    if std::env::var_os("SF_REGENERATE").is_some() {
        let mut written = Vec::new();
        for c in cases() {
            let mut case = json!({
                "name": c.name,
                "digest": DIGEST,
                "signature": c.signature,
                "asks": { "appId": c.app, "version": "1.0.0", "permissions": c.permissions },
                "clearances": c.clearances,
                "policy": {
                    "root": c.root,
                    "revoked": c.revoked,
                    "organization": ORG,
                    "developerMode": c.developer_mode,
                    "onlyTrusted": c.only_trusted
                },
                "now": NOW,
            });
            case["expected"] = run(&case);
            written.push(case);
        }
        let file = json!({
            "description": "Seal checks at install (C9), the same in sf-install and the Organization Host. Regenerate with SF_REGENERATE=1 cargo test -p sf-install --test seal_parity.",
            "cases": written
        });
        std::fs::create_dir_all(path().parent().unwrap()).unwrap();
        std::fs::write(
            path(),
            format!("{}\n", serde_json::to_string_pretty(&file).unwrap()),
        )
        .unwrap();
    }
    let file: Value = serde_json::from_slice(&std::fs::read(path()).unwrap()).unwrap();
    let cases = file["cases"].as_array().unwrap();
    assert!(cases.len() >= 35);
    for case in cases {
        assert_eq!(run(case), case["expected"], "{}", case["name"]);
    }
}
