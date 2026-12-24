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
fn identity_ca_key() -> SigningKey {
    key(23)
}
/// The key of the developer's device, which `identity-certificates.json` certifies.
fn device_key() -> SigningKey {
    key(21)
}

/// The developer those certificates name, and what they are revoked by.
const DEVELOPER: &str = "acct_01JF0000000000000000000ADA";
const DEVICE: &str = "dev_01JF0000000000000000000ADA";
const SERIAL: &str = "5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a";

/// A certificate the TypeScript issuer made (`certificate.test.ts` of the contracts), base64.
fn certificate(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/install/identity-certificates.json");
    let all: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    all[name].as_str().unwrap().to_owned()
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
        authority(
            "forgeron-identity-test",
            "identity-ca",
            &identity_ca_key(),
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
    via: &'a str,
    /// The owner of the app's identifier.
    owner: &'a str,
    /// Sealed by the developer's device, with this certificate of `identity-certificates.json`.
    certificate: Option<&'a str>,
    /// Who owns the app's identifier: a person or an organization.
    owner_kind: &'a str,
    /// When Forgeron built or checked it.
    built_at: Option<&'a str>,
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
            via: "workstation",
            owner: ORG,
            certificate: None,
            owner_kind: "organization",
            built_at: None,
        }
    }
}

fn entry(s: &Seal<'_>) -> Value {
    let mut predicate = json!({
        "app": { "id": s.app, "version": s.version },
        "distribution": s.distribution,
        "owner": { "kind": s.owner_kind, "handle": s.owner },
        "signer": { "identity": s.identity, "via": s.via },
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
    if let Some(at) = s.built_at {
        predicate["builtAt"] = json!(at);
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
    let material = match s.certificate {
        Some(name) => {
            json!({ "certificate": { "rawBytes": certificate(name) }, "tlogEntries": [] })
        }
        None => json!({ "publicKey": { "hint": s.hint }, "tlogEntries": [] }),
    };
    json!({
        "role": s.role,
        "mediaType": "application/vnd.dev.sigstore.bundle.v0.3+json",
        "verificationMaterial": material,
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

/// The organization's word for `account`, signed by `signer` as `keyid`.
fn countersign(account: &str, scope: &str, keyid: &str, signer: &SigningKey) -> Value {
    let c = json!({
        "format": "stackforge.countersign/1",
        "id": "cs_01JFXAAAAAAAAAAAAAAAMMREAN",
        "organization": ORG,
        "member": { "account": account, "handle": "lea" },
        "scopes": [scope],
        "issuedBy": { "account": PUBLISHER, "credential": "moreau-root" },
        "issuedAt": "2026-12-17T09:00:00Z"
    });
    let payload = serde_json::to_vec(&c).unwrap();
    let sig = signer.sign(&pre_auth_encoding(
        "application/vnd.stackforge.countersign+json",
        &payload,
    ));
    json!({
        "payloadType": "application/vnd.stackforge.countersign+json",
        "payload": STANDARD.encode(&payload),
        "signatures": [{ "keyid": keyid, "sig": STANDARD.encode(sig.to_bytes()) }]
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

/// A development version for the organization, sealed by the developer's device alone.
fn developer_seal() -> Seal<'static> {
    Seal {
        hint: DEVICE,
        signer: device_key(),
        app: "moreau.notes",
        distribution: "development",
        expires_at: Some("2026-12-24T12:00:00Z"),
        identity: DEVELOPER,
        certificate: Some("of-the-organization"),
        ..Seal::default()
    }
}

/// A build Forgeron sealed, and the developer's seal on the same statement.
fn built_and_sealed(app: &'static str, owner: &'static str) -> [Seal<'static>; 2] {
    let build = || Seal {
        app,
        owner,
        identity: "forgeron-build/dep_1",
        via: "build-worker",
        ..Seal::default()
    };
    [
        Seal {
            hint: DEVICE,
            signer: device_key(),
            certificate: Some("of-the-organization"),
            ..build()
        },
        Seal {
            role: "build",
            hint: "forgeron-release-test",
            signer: build_key(),
            ..build()
        },
    ]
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
    stolen_since: Vec<(String, &'static str)>,
    developer_mode: bool,
    only_trusted: bool,
    official_builds_only: bool,
    instance: Option<&'static str>,
    isolation: Option<Vec<&'static str>>,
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
            stolen_since: vec![],
            developer_mode: false,
            only_trusted: false,
            official_builds_only: false,
            instance: None,
            isolation: None,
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
    out.extend(certificate_cases());
    out.extend(two_seal_cases());
    out.extend(partner_release_cases());
    out.extend(admin_choice_cases());
    out.extend(alone_cases());
    out.extend(granted_cases());
    out.extend(isolation_cases());
    out.sort_by_key(|c| c.name);
    out
}

/// Seals by an Identity certificate: with a build seal, and alone in developer mode.
fn certificate_cases() -> Vec<Case> {
    let app = "moreau.notes";
    let alone = |name, seal: Seal<'_>| Case {
        app,
        developer_mode: true,
        ..Case::new(name, sealed(&[seal]))
    };
    let both = |name| Case {
        app,
        ..Case::new(name, sealed(&built_and_sealed(app, ORG)))
    };
    let revoked = |name, what: String| Case {
        revoked: vec![what],
        ..both(name)
    };
    let with = |certificate| Seal {
        certificate: Some(certificate),
        ..developer_seal()
    };
    vec![
        both("a-build-with-its-developer"),
        revoked(
            "a-build-whose-developer-certificate-is-revoked",
            format!("identity-certificate:{SERIAL}"),
        ),
        revoked("a-build-from-a-revoked-device", format!("device:{DEVICE}")),
        revoked(
            "a-developer-of-a-revoked-identity-authority",
            "authority:forgeron-identity-test".into(),
        ),
        Case {
            app,
            ..Case::new(
                "a-build-whose-developer-seal-is-forged",
                sealed(&built_and_sealed(app, ORG).map(|s| Seal {
                    signer: if s.certificate.is_some() {
                        stranger_key()
                    } else {
                        build_key()
                    },
                    ..s
                })),
            )
        },
        alone("a-development-seal-alone", developer_seal()),
        Case {
            developer_mode: false,
            ..alone(
                "a-development-seal-alone-without-developer-mode",
                developer_seal(),
            )
        },
        Case {
            developer_mode: false,
            ..alone(
                "an-internal-release-with-a-developer-seal-alone",
                Seal {
                    distribution: "internal",
                    expires_at: None,
                    ..developer_seal()
                },
            )
        },
        alone(
            "a-development-seal-for-no-organization",
            Seal {
                signed_for: None,
                ..developer_seal()
            },
        ),
        alone(
            "a-development-seal-for-another-organization",
            Seal {
                signed_for: Some("dupont"),
                ..developer_seal()
            },
        ),
        alone(
            "a-development-seal-that-names-another-developer",
            Seal {
                identity: PUBLISHER,
                ..developer_seal()
            },
        ),
        alone(
            "a-development-seal-longer-than-a-week",
            Seal {
                expires_at: Some("2027-01-17T12:00:00Z"),
                ..developer_seal()
            },
        ),
        Case {
            permissions: vec!["db.notes", "system.usage.manage"],
            ..alone("a-development-seal-asking-system-access", developer_seal())
        },
        // In developer mode these run as unverified bundles do: the seal proves nothing.
        Case {
            developer_mode: false,
            ..alone("an-expired-certificate", with("expired"))
        },
        Case {
            developer_mode: false,
            ..alone("a-certificate-not-valid-yet", with("not-yet-valid"))
        },
        Case {
            developer_mode: false,
            ..alone("a-certificate-by-a-stranger", with("by-a-stranger"))
        },
        Case {
            developer_mode: false,
            ..alone(
                "a-certificate-by-an-unknown-authority",
                with("by-an-unknown-authority"),
            )
        },
        Case {
            developer_mode: false,
            ..alone("a-certificate-of-a-ci-job", with("of-a-ci-job"))
        },
        alone("an-expired-certificate-in-developer-mode", with("expired")),
    ]
}

/// The developer's seal and Forgeron's, one without the other, and who the developer acts for.
fn two_seal_cases() -> Vec<Case> {
    let app = "moreau.notes";
    let case = |name, seals: &[Seal<'_>]| Case {
        app,
        ..Case::new(name, sealed(seals))
    };
    // Both seals, the developer's with `certificate`, Forgeron's time in both.
    let both = |certificate: &'static str, built_at: Option<&'static str>| {
        built_and_sealed(app, ORG).map(|s| Seal {
            certificate: s.certificate.map(|_| certificate),
            built_at,
            ..s
        })
    };
    let lea = |kind: &'static str, owner: &'static str| {
        built_and_sealed("lea.todo", owner).map(|s| Seal {
            owner_kind: kind,
            ..s
        })
    };
    let [developer, build] = both("of-the-organization", None);
    let vouched = |name, envelope: Value| Case {
        clearances: vec![envelope],
        ..case(name, &both("developer", None))
    };
    let org = |scope| countersign(DEVELOPER, scope, "moreau-root", &org_key());
    let seal_scope = "seal-for-organization";
    vec![
        case("forgeron-alone", std::slice::from_ref(&build)),
        Case {
            developer_mode: true,
            ..case(
                "forgeron-alone-in-developer-mode",
                std::slice::from_ref(&build),
            )
        },
        case(
            "forgeron-alone-for-a-service-key",
            &[Seal {
                via: "service-key",
                identity: "@lea",
                ..build
            }],
        ),
        Case {
            developer_mode: true,
            ..case("a-developer-alone", &[developer])
        },
        Case::new(
            "a-system-app-forgeron-built",
            sealed(&[Seal {
                role: "build",
                hint: "forgeron-release-test",
                signer: build_key(),
                owner: "forgeron",
                ..Seal::default()
            }]),
        ),
        case("a-developer-nobody-vouches-for", &both("developer", None)),
        case(
            "a-developer-of-another-organization",
            &both("of-another-organization", None),
        ),
        Case {
            revoked: vec!["countersign:cs_01JF0000000000000000000ADA".into()],
            ..case(
                "a-developer-who-left-the-organization",
                &both("of-the-organization", None),
            )
        },
        vouched("a-countersign-by-the-organization-key", org(seal_scope)),
        vouched(
            "a-countersign-by-forgeron",
            countersign(
                DEVELOPER,
                seal_scope,
                "forgeron-identity-test",
                &identity_ca_key(),
            ),
        ),
        vouched("a-countersign-without-the-scope", org("deploy")),
        vouched(
            "a-countersign-for-another-developer",
            countersign(PUBLISHER, seal_scope, "moreau-root", &org_key()),
        ),
        vouched(
            "a-countersign-by-a-stranger",
            countersign(DEVELOPER, seal_scope, "moreau-root", &stranger_key()),
        ),
        Case {
            revoked: vec!["countersign:cs_01JFXAAAAAAAAAAAAAAAMMREAN".into()],
            ..vouched("a-revoked-countersign", org(seal_scope))
        },
        // The certificate was valid when Forgeron built the version, not now.
        case(
            "a-certificate-valid-when-forgeron-built-it",
            &both("of-the-organization-expired", Some("2026-12-05T09:00:00Z")),
        ),
        case(
            "a-certificate-issued-to-seal-the-build",
            &both("of-the-organization-expired", Some("2026-12-01T08:30:00Z")),
        ),
        case(
            "a-certificate-issued-long-after-the-build",
            &both("of-the-organization-expired", Some("2026-12-01T07:30:00Z")),
        ),
        case(
            "a-certificate-expired-when-forgeron-built-it",
            &both("of-the-organization-expired", Some("2026-12-10T09:00:00Z")),
        ),
        case(
            "an-expired-certificate-and-no-forgeron-time",
            &both("of-the-organization-expired", None),
        ),
        Case {
            app: "lea.todo",
            ..case("an-app-of-its-developer", &lea("person", "lea"))
        },
        Case {
            app: "lea.todo",
            ..case(
                "an-app-of-an-organization-with-a-persons-handle",
                &lea("organization", "lea"),
            )
        },
        Case {
            app: "lea.todo",
            ..case("an-app-whose-owner-is-another", &lea("organization", ORG))
        },
    ]
}

/// Partner approvals on what Forgeron Cloud releases: Forgeron built it for the app's owner.
fn partner_release_cases() -> Vec<Case> {
    let given = |publisher| {
        approval(
            PARTNER_APP,
            publisher,
            &["data.read"],
            "2027-12-01T09:00:00Z",
            &review_key(),
        )
    };
    // From a CI job: Forgeron's seal is the only one, so the owner of the identifier decides.
    let from_ci = |owner| {
        let [_, build] = built_and_sealed(PARTNER_APP, owner);
        Seal {
            via: "service-key",
            ..build
        }
    };
    let [developer, _] = built_and_sealed("lea.crm", "lea");
    let case = |name, seals: &[Seal<'_>], publisher| Case {
        app: PARTNER_APP,
        permissions: vec!["data.read"],
        clearances: vec![given(publisher)],
        ..Case::new(name, sealed(seals))
    };
    vec![
        case(
            "a-partner-release-forgeron-built",
            &[from_ci("nordlys")],
            PUBLISHER,
        ),
        case(
            "a-partner-approval-of-another-owner",
            &[from_ci("somebody")],
            PUBLISHER,
        ),
        case(
            "a-partner-proven-by-their-certificate",
            &[Seal {
                distribution: "development",
                expires_at: Some("2026-12-20T12:00:00Z"),
                identity: DEVELOPER,
                owner_kind: "person",
                ..developer
            }],
            DEVELOPER,
        ),
    ]
    .into_iter()
    .map(|c| Case {
        developer_mode: c.name == "a-partner-proven-by-their-certificate",
        ..c
    })
    .map(|c| match c.name {
        "a-partner-proven-by-their-certificate" => Case {
            app: "lea.crm",
            clearances: vec![approval(
                "lea.crm",
                DEVELOPER,
                &["data.read"],
                "2027-12-01T09:00:00Z",
                &review_key(),
            )],
            ..c
        },
        _ => c,
    })
    .chain([Case {
        revoked: vec!["authority:forgeron-review-test".into()],
        ..case(
            "a-partner-approval-by-a-revoked-key",
            &[Seal {
                app: PARTNER_APP,
                identity: PUBLISHER,
                ..Seal::default()
            }],
            PUBLISHER,
        )
    }])
    .collect()
}

/// An internal version its developer alone sealed, for everyday permissions.
fn own_seal(owner_kind: &'static str, owner: &'static str) -> Seal<'static> {
    Seal {
        distribution: "internal",
        expires_at: None,
        owner_kind,
        owner,
        ..developer_seal()
    }
}

/// What the developer's seal is enough for, and what asks for a build made by Forgeron.
fn alone_cases() -> Vec<Case> {
    let app = "moreau.notes";
    let case = |name, seals: &[Seal<'_>]| Case {
        app,
        ..Case::new(name, sealed(seals))
    };
    let own = || own_seal("organization", ORG);
    // Forgeron sealed what the developer built: it dated it, it did not build it.
    let dated = |distribution: &'static str| {
        built_and_sealed(app, ORG).map(|s| Seal {
            via: "workstation",
            distribution,
            built_at: Some("2026-12-17T11:00:00Z"),
            ..s
        })
    };
    // The device, or Forgeron's own key, was stolen at a date; Forgeron's seal says 11:00.
    let stolen = |name, key: String, at, seals: &[Seal<'_>]| Case {
        revoked: vec![key.clone()],
        stolen_since: vec![(key, at)],
        ..case(name, seals)
    };
    let device = || format!("device:{DEVICE}");
    let built = || built_and_sealed(app, ORG);
    let usage = "system.usage.manage";
    let to_app = |permission| granted(json!({ "apps": [app] }), permission);
    vec![
        stolen(
            "dated-by-forgeron-before-the-theft",
            device(),
            "2026-12-17T11:30:00Z",
            &dated("internal"),
        ),
        stolen(
            "dated-by-forgeron-after-the-theft",
            device(),
            "2026-12-17T10:30:00Z",
            &dated("internal"),
        ),
        stolen(
            "no-date-from-forgeron-and-a-theft",
            device(),
            "2026-12-17T11:30:00Z",
            &built(),
        ),
        stolen(
            "dated-with-a-stolen-forgeron-key",
            "authority:forgeron-release-test".into(),
            "2026-12-17T11:30:00Z",
            &dated("internal"),
        ),
        case(
            "a-developer-alone-for-any-organization",
            &[Seal {
                signed_for: None,
                ..own()
            }],
        ),
        case(
            "a-developer-alone-whose-certificate-expired",
            &[Seal {
                certificate: Some("of-the-organization-expired"),
                ..own()
            }],
        ),
        case(
            "a-developer-alone-nobody-vouches-for",
            &[Seal {
                certificate: Some("developer"),
                ..own()
            }],
        ),
        case(
            "a-developer-alone-under-another-name",
            &[Seal {
                identity: PUBLISHER,
                ..own()
            }],
        ),
        case(
            "the-marketplace-without-a-forgeron-build",
            &[Seal {
                distribution: "catalog",
                ..own()
            }],
        ),
        case(
            "the-marketplace-with-a-build-forgeron-only-dated",
            &dated("catalog"),
        ),
        case(
            "the-marketplace-with-a-forgeron-build",
            &built().map(|s| Seal {
                distribution: "catalog",
                ..s
            }),
        ),
        case("a-build-forgeron-only-dated", &dated("internal")),
        Case {
            permissions: vec![usage],
            clearances: vec![to_app(usage)],
            ..case(
                "an-exceptional-permission-without-a-forgeron-build",
                &[own()],
            )
        },
        Case {
            permissions: vec![usage],
            clearances: vec![to_app(usage)],
            ..case(
                "an-exceptional-permission-with-a-build-forgeron-only-dated",
                &dated("internal"),
            )
        },
        Case {
            permissions: vec!["feature.ai"],
            clearances: vec![to_app("feature.ai")],
            ..case("a-feature-without-a-forgeron-build", &[own()])
        },
        Case {
            permissions: vec!["feature.ai"],
            ..case("a-feature-without-a-clearance", &[own()])
        },
    ]
}

const INSTANCE: &str = "inst_01JF0000000000000000000PAR";

/// A version 2 Clearance of `permission`, whose targets are those of `to`.
fn granted(to: Value, permission: &str) -> Value {
    let mut c = json!({
        "format": "stackforge.clearance/2",
        "id": "clr_01JFXAAAAAAAAAAAAAAAGRANTD",
        "permissions": [permission],
        "issuedAt": "2026-12-17T09:00:00Z",
        "expiresAt": "2027-12-17T09:00:00Z"
    });
    c.as_object_mut()
        .unwrap()
        .extend(to.as_object().unwrap().clone());
    let payload = serde_json::to_vec(&c).unwrap();
    let kind = "application/vnd.stackforge.clearance+json";
    let sig = review_key().sign(&pre_auth_encoding(kind, &payload));
    json!({
        "payloadType": kind,
        "payload": STANDARD.encode(&payload),
        "signatures": [{ "keyid": "forgeron-review-test", "sig": STANDARD.encode(sig.to_bytes()) }]
    })
}

/// Rights granted in advance: to a person, an organization, a group, an app, in some places.
fn granted_cases() -> Vec<Case> {
    let app = "moreau.notes";
    let usage = "system.usage.manage";
    let case = |name, to: Value| Case {
        app,
        permissions: vec!["db.notes", usage],
        clearances: vec![granted(to, usage)],
        instance: Some(INSTANCE),
        ..Case::new(name, sealed(&built_and_sealed(app, ORG)))
    };
    let feature = |name, to: Value| Case {
        permissions: vec!["feature.ai"],
        clearances: vec![granted(to, "feature.ai")],
        ..case(name, json!({}))
    };
    let ada = json!({ "kind": "person", "account": DEVELOPER, "handle": "lea" });
    let other = json!({ "kind": "person", "account": PUBLISHER, "handle": "sam" });
    let moreau = json!({ "kind": "organization", "handle": ORG });
    let elsewhere = "inst_01JF0000000000000000000NYC";
    vec![
        case("granted-to-the-developer", json!({ "publishers": [ada] })),
        case("granted-to-a-group", json!({ "publishers": [other, ada] })),
        case(
            "granted-to-another-developer",
            json!({ "publishers": [other] }),
        ),
        case(
            "granted-to-the-organization-that-publishes",
            json!({ "publishers": [moreau] }),
        ),
        case(
            "granted-to-another-organization-that-publishes",
            json!({ "publishers": [{ "kind": "organization", "handle": "dupont" }] }),
        ),
        case("granted-to-the-app", json!({ "apps": [app] })),
        case("granted-to-another-app", json!({ "apps": ["moreau.crm"] })),
        case(
            "granted-to-the-developer-for-another-app",
            json!({ "publishers": [ada], "apps": ["moreau.crm"] }),
        ),
        case(
            "granted-to-the-app-in-this-organization",
            json!({ "apps": [app], "places": [{ "organization": ORG }] }),
        ),
        case(
            "granted-to-the-app-in-this-instance",
            json!({ "apps": [app], "places": [{ "organization": ORG, "instance": INSTANCE }] }),
        ),
        case(
            "granted-to-the-app-in-another-instance",
            json!({ "apps": [app], "places": [{ "organization": ORG, "instance": elsewhere }] }),
        ),
        case(
            "granted-to-the-app-in-another-organization",
            json!({ "apps": [app], "places": [{ "organization": "dupont" }] }),
        ),
        Case {
            instance: None,
            ..case(
                "granted-in-an-instance-to-a-server-that-knows-none",
                json!({ "apps": [app], "places": [{ "organization": ORG, "instance": INSTANCE }] }),
            )
        },
        case(
            "granted-to-a-place-alone",
            json!({ "places": [{ "organization": ORG }] }),
        ),
        feature(
            "a-feature-granted-to-a-place-alone",
            json!({ "places": [{ "organization": ORG }] }),
        ),
        case("granted-to-nobody", json!({})),
        case(
            "granted-to-an-empty-list",
            json!({ "apps": [app], "publishers": [] }),
        ),
        case(
            "granted-until-yesterday",
            json!({ "apps": [app], "expiresAt": "2026-12-16T12:00:00Z", "issuedAt": "2026-12-01T09:00:00Z" }),
        ),
        case(
            "granted-for-more-than-a-year",
            json!({ "apps": [app], "expiresAt": "2028-12-17T09:00:00Z" }),
        ),
        case(
            "granted-from-a-later-version",
            json!({ "apps": [app], "versions": { "from": "2.0.0" } }),
        ),
        Case {
            revoked: vec!["clearance:clr_01JFXAAAAAAAAAAAAAAAGRANTD".into()],
            ..case("granted-then-revoked", json!({ "publishers": [ada] }))
        },
    ]
}

/// An instance in isolation mode: builds made by Forgeron, and the permissions it opens.
fn isolation_cases() -> Vec<Case> {
    let app = "moreau.notes";
    let usage = "system.usage.manage";
    let case = |name, signature| Case {
        app,
        isolation: Some(vec![]),
        ..Case::new(name, signature)
    };
    let built = || sealed(&built_and_sealed(app, ORG));
    let asking = |name, open: Vec<&'static str>| Case {
        permissions: vec![usage],
        clearances: vec![granted(json!({ "apps": [app] }), usage)],
        isolation: Some(open),
        ..case(name, built())
    };
    vec![
        case("isolated-and-a-forgeron-build", built()),
        case(
            "isolated-and-a-developer-alone",
            sealed(&[own_seal("organization", ORG)]),
        ),
        case(
            "isolated-and-the-organization-key",
            sealed(&[Seal {
                app,
                ..Seal::default()
            }]),
        ),
        Case {
            developer_mode: true,
            ..case("isolated-and-no-signature", None)
        },
        Case {
            developer_mode: true,
            ..case(
                "isolated-and-a-development-version",
                sealed(&[developer_seal()]),
            )
        },
        asking("isolated-and-a-permission-it-closes", vec![]),
        asking("isolated-and-a-permission-it-opens", vec![usage]),
        Case {
            app: APP,
            root: official_root(),
            permissions: vec![usage],
            clearances: vec![clearance(None, usage, None)],
            ..case(
                "isolated-and-an-official-app",
                sealed(&[Seal {
                    role: "build",
                    hint: "forgeron-official-test",
                    signer: official_key(),
                    ..Seal::default()
                }]),
            )
        },
    ]
}

/// What an admin asks of every version: Official or Partner ones, built by Forgeron.
fn admin_choice_cases() -> Vec<Case> {
    let app = "moreau.notes";
    let own = || {
        sealed(&[Seal {
            app,
            ..Seal::default()
        }])
    };
    vec![
        Case {
            app,
            only_trusted: true,
            ..Case::new("only-trusted-and-a-developer-app", own())
        },
        Case {
            app,
            official_builds_only: true,
            ..Case::new("official-builds-only-and-a-local-build", own())
        },
        Case {
            app,
            official_builds_only: true,
            ..Case::new(
                "official-builds-only-and-a-forgeron-build",
                sealed(&built_and_sealed(app, ORG)),
            )
        },
        Case {
            app,
            official_builds_only: true,
            developer_mode: true,
            ..Case::new("official-builds-only-and-no-signature", None)
        },
    ]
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
        stolen_since: case["policy"]["stolenSince"]
            .as_object()
            .into_iter()
            .flatten()
            .map(|(key, at)| (key.clone(), at.as_str().unwrap().parse().unwrap()))
            .collect(),
        organization: case["policy"]["organization"].as_str().unwrap().into(),
        developer_mode: case["policy"]["developerMode"].as_bool().unwrap(),
        only_trusted: case["policy"]["onlyTrusted"].as_bool().unwrap_or(false),
        official_builds_only: case["policy"]["officialBuildsOnly"]
            .as_bool()
            .unwrap_or(false),
        instance: case["policy"]["instance"].as_str().map(str::to_owned),
        isolation: case["policy"]["isolation"].as_array().map(|open| {
            open.iter()
                .map(|v| v.as_str().unwrap().to_owned())
                .collect()
        }),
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
            "publisher": v.publisher,
            "relies": v.relies,
            "partner": v.partner,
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
                    "onlyTrusted": c.only_trusted,
                    "officialBuildsOnly": c.official_builds_only
                },
                "now": NOW,
            });
            if let Some(instance) = c.instance {
                case["policy"]["instance"] = json!(instance);
            }
            if !c.stolen_since.is_empty() {
                case["policy"]["stolenSince"] = c
                    .stolen_since
                    .into_iter()
                    .map(|(key, at)| (key, json!(at)))
                    .collect::<serde_json::Map<_, _>>()
                    .into();
            }
            if let Some(open) = c.isolation {
                case["policy"]["isolation"] = json!(open);
            }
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
    assert!(cases.len() >= 85);
    for case in cases {
        assert_eq!(run(case), case["expected"], "{}", case["name"]);
    }
}
