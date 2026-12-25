//! The revocation list on a server, as shared cases: `fixtures/install/revocations-parity.json`
//! holds each case and what C9 says of it, read by this file for sf-install and by
//! `revocations.test.ts` of host-core for Forgeron Cloud's Organization Host. Run with
//! `SF_REGENERATE=1` to write the file again from the cases below.

#![cfg(test)]

use std::collections::BTreeSet;
use std::path::PathBuf;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signer as _, SigningKey};
use serde_json::{Value, json};
use sf_install::pause::stops_of;
use sf_install::revocations::{Accepted, accept, key_of, revocation_of, shown_level, still_good};
use sf_install::seal::{ed25519_spki, pre_auth_encoding};
use sf_install::{Policy, Release};

const NOW: &str = "2026-12-17T12:00:00Z";
const DIGEST: &str = "sha256:5f3a9a1c0b8e7d6f4a2b1c0d9e8f7a6b5c4d3e2f1a0b9c8d7e6f5a4b3c2d1e0f";
const APPROVAL: &str = "pap_01JFXAAAAAAAAAAAAAAPARTNER";
const REVOCATIONS: &str = "application/vnd.stackforge.revocations+json";

fn key(seed: u8) -> SigningKey {
    SigningKey::from_bytes(&[seed; 32])
}

fn root() -> Value {
    let authority = |id: &str, role: &str, seed: u8, until: Option<&str>| {
        let mut a = json!({
            "id": id,
            "role": role,
            "key": { "alg": "ed25519", "spki": ed25519_spki(&key(seed).verifying_key()) },
            "validFrom": "2026-12-01T00:00:00Z"
        });
        if let Some(until) = until {
            a["validUntil"] = json!(until);
        }
        a
    };
    json!({
        "format": "stackforge.trust-root/1",
        "version": 1,
        "issuedAt": "2026-12-01T00:00:00Z",
        "expiresAt": "2027-12-01T00:00:00Z",
        "authorities": [
            authority("forgeron-revocation-test", "revocation", 25, None),
            authority("forgeron-revocation-old", "revocation", 27, Some("2026-12-10T00:00:00Z")),
            authority("forgeron-review-test", "review", 11, None),
        ],
        "logs": []
    })
}

fn signed(payload: &Value, payload_type: &str, keyid: &str, seed: u8) -> Value {
    let bytes = serde_json::to_vec(payload).unwrap();
    let sig = key(seed).sign(&pre_auth_encoding(payload_type, &bytes));
    json!({
        "payloadType": payload_type,
        "payload": STANDARD.encode(&bytes),
        "signatures": [{ "keyid": keyid, "sig": STANDARD.encode(sig.to_bytes()) }]
    })
}

fn list(sequence: u64, entries: &[(&str, &str, &str)]) -> Value {
    let entries: Vec<Value> = entries
        .iter()
        .map(|(kind, subject, reason)| {
            json!({ "kind": kind, "subject": subject, "reason": reason, "revokedAt": "2026-12-17T11:00:00Z" })
        })
        .collect();
    json!({
        "format": "stackforge.revocations/1",
        "sequence": sequence,
        "issuedAt": "2026-12-17T11:00:00Z",
        "nextUpdate": "2026-12-24T11:00:00Z",
        "entries": entries
    })
}

/// Keys stolen at a date: `(kind, subject, compromisedAt)`.
fn stolen(entries: &[(&str, &str, &str)]) -> Value {
    let named: Vec<_> = entries
        .iter()
        .map(|(kind, subject, _)| (*kind, *subject, "key-compromise"))
        .collect();
    let mut list = list(4, &named);
    for (entry, (_, _, at)) in list["entries"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .zip(entries)
    {
        entry["compromisedAt"] = json!(at);
    }
    signed(&list, REVOCATIONS, "forgeron-revocation-test", 25)
}

fn good(entries: &[(&str, &str, &str)]) -> Value {
    signed(
        &list(4, entries),
        REVOCATIONS,
        "forgeron-revocation-test",
        25,
    )
}

/// A Partner version Forgeron built, with everything it stands on.
fn release() -> Value {
    json!({
        "digest": DIGEST,
        "appId": "nordlys.crm",
        "version": "1.0.0",
        "distribution": "catalog",
        "sealedBy": ["forgeron-release-test"],
        "trustLevel": "partner",
        "partner": {
            "approval": APPROVAL,
            "by": "forgeron-review-test",
            "expiresAt": "2027-06-01T00:00:00Z"
        },
        "relies": [
            format!("bundle:{DIGEST}"),
            "authority:forgeron-release-test",
            "device:dev_01JF0000000000000000000ADA",
        ],
        "migrations": [],
        "permissions": {},
        "receivedAt": "2026-12-16T12:00:00Z"
    })
}

fn with(base: Value, fields: Value) -> Value {
    let mut out = base;
    for (k, v) in fields.as_object().unwrap() {
        if v.is_null() {
            out.as_object_mut().unwrap().remove(k);
        } else {
            out[k] = v.clone();
        }
    }
    out
}

struct Case(&'static str, Value, u64, Value, bool);

const STOP: &str = "stop_01JFXAAAAAAAAAAAAAAAAAAAAA";

/// Forgeron's order to stop the version, not signed yet.
fn order(reason: &str) -> Value {
    json!({
        "format": "stackforge.stop-order/1",
        "id": STOP,
        "app": "nordlys.crm",
        "versions": [{ "version": "1.0.0", "digest": DIGEST }],
        "reason": reason,
        "message": "This version sends your contacts to a stranger.",
        "safeVersion": "1.0.1",
        "issuedAt": "2026-12-17T10:00:00Z"
    })
}

/// A stop order or a lift, signed by each of `keys`: `(keyid, seed)`.
fn stop(kind: &str, payload: &Value, keys: &[(&str, u8)]) -> Value {
    let kind = format!("application/vnd.stackforge.{kind}+json");
    let mut envelope = signed(payload, &kind, "x", 25);
    envelope["signatures"] = keys
        .iter()
        .map(|(id, seed)| signed(payload, &kind, id, *seed)["signatures"][0].clone())
        .collect();
    envelope
}

const BOTH: [(&str, u8); 2] = [
    ("forgeron-revocation-test", 25),
    ("forgeron-review-test", 11),
];

fn stopping(entries: &[(&str, &str, &str)], stops: Value) -> Value {
    let mut list = list(4, entries);
    list["stops"] = stops;
    signed(&list, REVOCATIONS, "forgeron-revocation-test", 25)
}

/// Lists that carry stop orders.
fn stop_cases() -> Vec<Case> {
    let case = |name, envelope| Case(name, envelope, 3, release(), false);
    let lift = json!({
        "format": "stackforge.stop-lift/1", "order": STOP, "issuedAt": "2026-12-17T10:30:00Z"
    });
    let malware = stop("stop-order", &order("malware"), &BOTH);
    let another = with(
        order("malware"),
        json!({ "versions": [{ "version": "1.0.1", "digest": DIGEST.replace("5f3a", "6f3a") }] }),
    );
    let early = with(
        order("malware"),
        json!({ "issuedAt": "2026-11-17T10:00:00Z" }),
    );
    vec![
        case("a-stop-order", stopping(&[], json!([{ "order": malware }]))),
        case(
            "a-stop-order-and-its-lift",
            stopping(
                &[],
                json!([{ "order": malware, "lift": stop("stop-lift", &lift, &BOTH) }]),
            ),
        ),
        case(
            "a-stop-order-and-a-lift-of-one-key",
            stopping(
                &[],
                json!([{ "order": malware, "lift": stop("stop-lift", &lift, &BOTH[..1]) }]),
            ),
        ),
        case(
            "a-stop-order-of-one-key",
            stopping(
                &[],
                json!([{ "order": stop("stop-order", &order("malware"), &BOTH[..1]) }]),
            ),
        ),
        case(
            "a-stop-order-whose-second-key-is-a-stranger",
            stopping(
                &[],
                json!([{ "order": stop("stop-order", &order("malware"), &[BOTH[0], (BOTH[1].0, 13)]) }]),
            ),
        ),
        case(
            "a-stop-order-whose-review-key-was-revoked",
            stopping(
                &[("authority", "forgeron-review-test", "key-compromise")],
                json!([{ "order": malware }]),
            ),
        ),
        case(
            "a-stop-order-from-before-its-keys",
            stopping(&[], json!([{ "order": stop("stop-order", &early, &BOTH) }])),
        ),
        case(
            "a-stop-order-for-another-version",
            stopping(
                &[],
                json!([{ "order": stop("stop-order", &another, &BOTH) }]),
            ),
        ),
        case(
            "a-stop-order-for-a-revoked-bundle",
            stopping(
                &[("bundle", DIGEST, "policy")],
                json!([{ "order": malware }]),
            ),
        ),
        Case(
            "a-stop-order-for-administration",
            stopping(
                &[],
                json!([{ "order": stop(
                    "stop-order",
                    &with(order("malware"), json!({ "app": "forgeron.admin" })),
                    &BOTH,
                ) }]),
            ),
            3,
            with(release(), json!({ "appId": "forgeron.admin" })),
            false,
        ),
    ]
}

/// The orders a case holds from an earlier list.
fn held_orders(name: &str) -> Value {
    match name {
        "a-held-order-the-list-no-longer-carries" | "a-held-order-and-its-lift" => {
            json!([order("vulnerability")])
        }
        _ => json!([]),
    }
}

fn cases() -> Vec<Case> {
    let case = |name, envelope| Case(name, envelope, 3, release(), false);
    let of = |name, envelope, fields| Case(name, envelope, 3, with(release(), fields), false);
    let one = [("device", "dev_01JF0000000000000000000BEN", "policy")];
    let bundle = ("bundle", DIGEST, "malware");
    let development = json!({ "distribution": "development", "expiresAt": "2026-12-20T12:00:00Z" });
    let mut forged = good(&[bundle]);
    forged["payload"] = signed(&list(9, &[]), REVOCATIONS, "x", 25)["payload"].clone();
    // The version came on the 16th at noon; Forgeron built the dated ones on the 10th.
    let ada = ("device", "dev_01JF0000000000000000000ADA");
    let ca = ("authority", "forgeron-release-test");
    let built = |came: &str| json!({ "builtAt": "2026-12-10T00:00:00Z", "receivedAt": came });
    vec![
        case(
            "a-version-that-came-before-the-theft",
            stolen(&[(ada.0, ada.1, "2026-12-16T18:00:00Z")]),
        ),
        case(
            "a-version-that-came-after-the-theft",
            stolen(&[(ada.0, ada.1, "2026-12-16T09:00:00Z")]),
        ),
        case(
            "a-version-that-came-as-the-key-was-stolen",
            stolen(&[(ada.0, ada.1, "2026-12-16T12:00:00Z")]),
        ),
        of(
            "a-version-forgeron-built-before-the-theft",
            stolen(&[(ada.0, ada.1, "2026-12-12T00:00:00Z")]),
            built("2026-12-16T12:00:00Z"),
        ),
        of(
            "a-version-forgeron-built-with-the-stolen-key",
            stolen(&[(ca.0, ca.1, "2026-12-12T00:00:00Z")]),
            built("2026-12-16T12:00:00Z"),
        ),
        of(
            "a-version-here-before-forgerons-key-was-stolen",
            stolen(&[(ca.0, ca.1, "2026-12-12T00:00:00Z")]),
            built("2026-12-11T00:00:00Z"),
        ),
        case(
            "one-of-two-stolen-keys-was-stolen-before",
            stolen(&[
                (ada.0, ada.1, "2026-12-16T18:00:00Z"),
                (ca.0, ca.1, "2026-12-12T00:00:00Z"),
            ]),
        ),
        case(
            "the-earliest-date-of-a-theft-counts",
            stolen(&[
                (ada.0, ada.1, "2026-12-16T18:00:00Z"),
                (ada.0, ada.1, "2026-12-16T09:00:00Z"),
            ]),
        ),
        case("a-list-that-names-something-else", good(&one)),
        case("a-revoked-bundle", good(&[bundle])),
        case(
            "a-revoked-device",
            good(&[("device", "dev_01JF0000000000000000000ADA", "key-compromise")]),
        ),
        case(
            "the-bundle-comes-before-its-key",
            good(&[
                ("authority", "forgeron-release-test", "key-compromise"),
                bundle,
            ]),
        ),
        of(
            "a-version-kept-before-what-it-stands-on-was",
            good(&[("authority", "forgeron-release-test", "superseded")]),
            json!({ "relies": null }),
        ),
        case(
            "a-revoked-partner-approval",
            good(&[("partner-approval", APPROVAL, "policy")]),
        ),
        case(
            "a-revoked-review-key",
            good(&[("authority", "forgeron-review-test", "key-compromise")]),
        ),
        of(
            "a-partner-approval-that-ended",
            good(&[]),
            json!({ "partner": {
                "approval": APPROVAL, "by": "forgeron-review-test", "expiresAt": NOW
            } }),
        ),
        of(
            "a-development-version-without-developer-mode",
            good(&[]),
            development.clone(),
        ),
        Case(
            "a-development-version-in-developer-mode",
            good(&[]),
            3,
            with(release(), development),
            true,
        ),
        Case(
            "a-development-version-that-ended",
            good(&[]),
            3,
            with(
                release(),
                json!({ "distribution": "development", "expiresAt": NOW }),
            ),
            true,
        ),
        of(
            "an-unverified-version-without-developer-mode",
            good(&[]),
            json!({ "distribution": "unverified" }),
        ),
        Case("the-first-list", good(&[]), 0, release(), false),
        Case("the-same-list-again", good(&[]), 4, release(), false),
        Case("an-older-list", good(&[bundle]), 9, release(), false),
        case(
            "a-list-by-a-review-key",
            signed(&list(4, &[]), REVOCATIONS, "forgeron-review-test", 11),
        ),
        case(
            "a-list-by-a-stranger",
            signed(&list(4, &[]), REVOCATIONS, "forgeron-revocation-test", 13),
        ),
        case(
            "a-list-by-a-key-out-of-its-window",
            signed(&list(4, &[]), REVOCATIONS, "forgeron-revocation-old", 27),
        ),
        case("a-list-changed-after-it-was-signed", forged),
        case(
            "another-signed-document",
            signed(
                &list(4, &[]),
                "application/vnd.stackforge.clearance+json",
                "forgeron-revocation-test",
                25,
            ),
        ),
        case(
            "a-malformed-list",
            signed(
                &json!({ "sequence": 4 }),
                REVOCATIONS,
                "forgeron-revocation-test",
                25,
            ),
        ),
        case("not-an-envelope", json!({ "entries": [] })),
        case("a-held-order-the-list-no-longer-carries", good(&[])),
        case(
            "a-held-order-and-its-lift",
            stopping(
                &[],
                json!([{
                    "order": stop("stop-order", &order("vulnerability"), &BOTH),
                    "lift": stop("stop-lift", &json!({
                        "format": "stackforge.stop-lift/1", "order": STOP,
                        "issuedAt": "2026-12-17T10:30:00Z"
                    }), &BOTH)
                }]),
            ),
        ),
    ]
}

fn path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/install/revocations-parity.json")
}

/// What sf-install says of a case, in the file's words.
fn run(root: &Value, case: &Value) -> Value {
    let root: sf_contract::trust_root::TrustRoot = serde_json::from_value(root.clone()).unwrap();
    let now = DateTime::parse_from_rfc3339(case["now"].as_str().unwrap())
        .unwrap()
        .with_timezone(&Utc);
    let orders: Vec<_> = serde_json::from_value(case["orders"].clone()).unwrap();
    let Accepted { list, orders } = match accept(
        &case["envelope"],
        &root,
        case["held"].as_u64().unwrap(),
        &orders,
        now,
    ) {
        Ok(accepted) => accepted,
        Err(refusal) => return json!({ "refused": refusal.code }),
    };
    let release: Release = serde_json::from_value(case["release"].clone()).unwrap();
    let stops: Vec<String> = stops_of(&release, &orders, &root)
        .iter()
        .map(|o| o.id.to_string())
        .collect();
    let policy = Policy {
        root,
        revoked: list.entries.iter().map(key_of).collect::<BTreeSet<_>>(),
        stolen_since: Policy::stolen_from(&list),
        organization: "moreau".into(),
        developer_mode: case["developerMode"].as_bool().unwrap(),
        only_trusted: false,
        official_builds_only: false,
        instance: None,
        isolation: None,
    };
    let by = revocation_of(&release, &list.entries);
    let (level, note) = shown_level(&release, &policy.revoked, now);
    json!({
        "sequence": list.sequence,
        "revokedBy": by.map(key_of),
        "reason": by.map(|e| e.reason.to_string()),
        "goesLive": still_good(&release, &policy, now).map_or_else(|r| r.code.to_string(), |()| "ok".to_owned()),
        "level": level.as_str(),
        "note": note,
        "stops": stops
    })
}

#[test]
fn both_runtimes_read_revocations_alike() {
    if std::env::var_os("SF_REGENERATE").is_some() {
        let root = root();
        let written: Vec<Value> = cases()
            .into_iter()
            .chain(stop_cases())
            .map(|Case(name, envelope, held, release, developer_mode)| {
                let mut case = json!({
                    "name": name,
                    "envelope": envelope,
                    "held": held,
                    "orders": held_orders(name),
                    "now": NOW,
                    "release": release,
                    "developerMode": developer_mode
                });
                case["expected"] = run(&root, &case);
                case
            })
            .collect();
        let file = json!({
            "description": "The revocation list on a server (C9), the same in sf-install and the Organization Host. Regenerate with SF_REGENERATE=1 cargo test -p sf-install --test revocations_parity.",
            "root": root,
            "cases": written
        });
        let text = format!("{}\n", serde_json::to_string_pretty(&file).unwrap());
        std::fs::write(path(), text).unwrap();
    }
    let file: Value = serde_json::from_slice(&std::fs::read(path()).unwrap()).unwrap();
    let cases = file["cases"].as_array().unwrap();
    assert!(cases.len() >= 22);
    for case in cases {
        assert_eq!(
            run(&file["root"], case),
            case["expected"],
            "{}",
            case["name"]
        );
    }
}
