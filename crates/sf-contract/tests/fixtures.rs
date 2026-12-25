//! Every fixture of `fixtures/` against the committed JSON Schemas and the generated types: a
//! valid fixture passes both and comes back unchanged from the types; an invalid one is refused
//! by both, except where a Rust type cannot hold the rule (`TYPE_GAPS`), and then the JSON Schema
//! still refuses it. A schema with no line in `CONTRACTS` fails the test, so that a new contract
//! is read here from its first fixture.

#![cfg(test)]

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

/// Reads a document into the contract's root type and writes it back.
type RoundTrip = fn(&str) -> Result<Value, String>;

fn round_trip<T: serde::de::DeserializeOwned + serde::Serialize>(
    text: &str,
) -> Result<Value, String> {
    let value: T = serde_json::from_str(text).map_err(|e| e.to_string())?;
    serde_json::to_value(&value).map_err(|e| e.to_string())
}

/// Every contract with a schema: its name (schema file and fixtures folder) and its root type.
const CONTRACTS: &[(&str, RoundTrip)] = &[
    ("api-error", round_trip::<sf_contract::api_error::ApiError>),
    ("clearance", round_trip::<sf_contract::clearance::Clearance>),
    (
        "countersign",
        round_trip::<sf_contract::countersign::Countersign>,
    ),
    ("deploy", round_trip::<sf_contract::deploy::Deploy>),
    (
        "partner-approval",
        round_trip::<sf_contract::partner_approval::PartnerApproval>,
    ),
    (
        "deploy-confirm",
        round_trip::<sf_contract::deploy_confirm::DeployConfirm>,
    ),
    (
        "deploy-event",
        round_trip::<sf_contract::deploy_event::DeployEvent>,
    ),
    (
        "deploy-request",
        round_trip::<sf_contract::deploy_request::DeployRequest>,
    ),
    (
        "deploy-seal",
        round_trip::<sf_contract::deploy_seal::DeploySeal>,
    ),
    (
        "stop-order",
        round_trip::<sf_contract::stop_order::StopOrder>,
    ),
    ("stop-lift", round_trip::<sf_contract::stop_lift::StopLift>),
    ("identity", round_trip::<sf_contract::identity::Identity>),
    (
        "install-package",
        round_trip::<sf_contract::install_package::InstallPackage>,
    ),
    (
        "integrity-report",
        round_trip::<sf_contract::integrity_report::IntegrityReport>,
    ),
    (
        "integrity-verdict",
        round_trip::<sf_contract::integrity_verdict::IntegrityVerdict>,
    ),
    (
        "revocations",
        round_trip::<sf_contract::revocations::Revocations>,
    ),
    (
        "rollback-request",
        round_trip::<sf_contract::rollback_request::RollbackRequest>,
    ),
    (
        "runtime-release",
        round_trip::<sf_contract::runtime_release::RuntimeRelease>,
    ),
    (
        "ticket-claims",
        round_trip::<sf_contract::ticket_claims::TicketClaims>,
    ),
    (
        "trust-envelope",
        round_trip::<sf_contract::trust_envelope::TrustEnvelope>,
    ),
    (
        "trust-root",
        round_trip::<sf_contract::trust_root::TrustRoot>,
    ),
    ("bundle", round_trip::<sf_contract::bundle::Bundle>),
    (
        "diagnostics",
        round_trip::<sf_contract::diagnostics::DiagnosticsReport>,
    ),
    (
        "host-api-audit-checkpoint",
        round_trip::<sf_contract::host_api_audit_checkpoint::AuditCheckpoint>,
    ),
    (
        "host-api-audit-event",
        round_trip::<sf_contract::host_api_audit_event::AuditEvent>,
    ),
    (
        "host-api-call",
        round_trip::<sf_contract::host_api_call::HostCall>,
    ),
    (
        "host-api-callback-replies",
        round_trip::<sf_contract::host_api_callback_replies::HostCallbackReply>,
    ),
    (
        "host-api-callbacks",
        round_trip::<sf_contract::host_api_callbacks::HostCallback>,
    ),
    (
        "host-api-ops",
        round_trip::<sf_contract::host_api_ops::HostOps>,
    ),
    (
        "host-api-recording",
        round_trip::<sf_contract::host_api_recording::HostRecordingLine>,
    ),
    (
        "host-api-reply",
        round_trip::<sf_contract::host_api_reply::HostReply>,
    ),
    ("manifest", round_trip::<sf_contract::manifest::Manifest>),
    (
        "release-statement",
        round_trip::<sf_contract::release_statement::ReleaseStatement>,
    ),
    (
        "review-statement",
        round_trip::<sf_contract::review_statement::ReviewStatement>,
    ),
    (
        "signature",
        round_trip::<sf_contract::signature::SignatureEnvelope>,
    ),
    (
        "worker-message",
        round_trip::<sf_contract::worker_message::WorkerMessage>,
    ),
    (
        "worker-recording",
        round_trip::<sf_contract::worker_recording::WorkerRecordingLine>,
    ),
    (
        "worker-shell-message",
        round_trip::<sf_contract::worker_shell_message::ShellMessage>,
    ),
];

/// The recordings of C4 and C5 (`fixtures/<folder>/valid/*.jsonl`): each line is a document of
/// the recording's contract, and parts of it are documents of other contracts. A recording
/// leaves defaults out, so a line comes back with its defaults added (`contains`).
type Parts = fn(&Value) -> Vec<Value>;

const RECORDINGS: &[(&str, &str, Parts)] = &[
    ("host-api", "host-api-recording", |line| vec![line.clone()]),
    ("host-api", "host-api-reply", |line| {
        line.get("reply").into_iter().cloned().collect()
    }),
    ("worker", "worker-recording", |line| vec![line.clone()]),
    ("worker", "worker-message", |line| {
        line.get("from_worker").into_iter().cloned().collect()
    }),
];

/// The file of a contract inside a bundle folder (`fixtures/bundle/valid/<name>/`): a bundle
/// fixture is a folder, and its manifest and signature are fixtures of their contracts too.
const IN_BUNDLE: &[(&str, &str)] = &[
    ("bundle", "bundle.json"),
    ("manifest", "manifest.json"),
    ("signature", "signature.json"),
];

/// Invalid fixtures the generated types accept, with the rule they cannot hold. The JSON Schema
/// refuses them; a reader that must refuse them validates against it.
const TYPE_GAPS: &[(&str, &str)] = &[
    (
        "clearance/invalid/nobody-named.json",
        "typify does not carry minItems: sf-install refuses the empty lists",
    ),
    (
        "diagnostics/invalid/fix-without-edits.json",
        "typify does not carry minItems: a fix with no edit reads",
    ),
    (
        "stop-order/invalid/no-version.json",
        "typify does not carry minItems: an order that names no version stops nothing",
    ),
];

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

/// The valid fixtures of a contract: its `valid/*.json`, and its file in each bundle folder.
fn valid_fixtures(name: &str) -> Vec<PathBuf> {
    let mut files = json_files(&root().join(format!("fixtures/{name}/valid")));
    if let Some((_, file)) = IN_BUNDLE.iter().find(|(n, _)| *n == name) {
        let bundles = root().join("fixtures/bundle/valid");
        let mut dirs: Vec<PathBuf> = fs::read_dir(&bundles)
            .map(|entries| {
                entries
                    .map(|e| e.unwrap().path())
                    .filter(|p| p.is_dir())
                    .collect()
            })
            .unwrap_or_default();
        dirs.sort();
        files.extend(dirs.iter().map(|d| d.join(file)).filter(|p| p.is_file()));
    }
    files
}

/// The `.json` files of a folder, sorted; none when it does not exist.
fn json_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "json"))
        .collect();
    files.sort();
    files
}

fn validator(name: &str) -> jsonschema::Validator {
    let path = root().join(format!("schemas/{name}.schema.json"));
    let schema: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
    jsonschema::validator_for(&schema).unwrap()
}

fn label(path: &Path) -> String {
    let fixtures = root().join("fixtures");
    path.strip_prefix(&fixtures)
        .unwrap_or(path)
        .display()
        .to_string()
}

#[test]
fn every_schema_is_read_here() {
    let mut names: Vec<String> = json_files(&root().join("schemas"))
        .iter()
        .filter_map(|p| {
            p.file_name()?
                .to_str()?
                .strip_suffix(".schema.json")
                .map(str::to_owned)
        })
        .collect();
    names.sort();
    let mut listed: Vec<String> = CONTRACTS.iter().map(|(n, _)| (*n).to_owned()).collect();
    listed.sort();
    assert_eq!(
        names, listed,
        "add the contract to CONTRACTS in tests/fixtures.rs"
    );
}

#[test]
fn valid_fixtures_pass_and_come_back_unchanged() {
    let mut read = 0;
    for (name, round_trip) in CONTRACTS {
        let schema = validator(name);
        for path in valid_fixtures(name) {
            let text = fs::read_to_string(&path).unwrap();
            let original: Value = serde_json::from_str(&text).unwrap();
            let errors: Vec<String> = schema
                .iter_errors(&original)
                .map(|e| e.to_string())
                .collect();
            assert!(
                errors.is_empty(),
                "{}: schema refuses it: {errors:?}",
                label(&path)
            );
            let back = round_trip(&text).unwrap_or_else(|e| panic!("{}: {e}", label(&path)));
            assert_eq!(
                back,
                original,
                "{}: changed on the way through Rust",
                label(&path)
            );
            read += 1;
        }
    }
    assert!(read > 0, "no valid fixture read");
}

#[test]
fn invalid_fixtures_are_refused() {
    let mut read = 0;
    let mut gaps_seen = Vec::new();
    for (name, round_trip) in CONTRACTS {
        let schema = validator(name);
        for path in json_files(&root().join(format!("fixtures/{name}/invalid"))) {
            let text = fs::read_to_string(&path).unwrap();
            let value: Value = serde_json::from_str(&text).unwrap();
            let id = label(&path);
            assert!(!schema.is_valid(&value), "{id}: the schema accepts it");
            let gap = TYPE_GAPS.iter().find(|(file, _)| *file == id);
            match (round_trip(&text), gap) {
                (Err(_), None) => {}
                (Ok(_), Some(_)) => gaps_seen.push(id),
                (Ok(_), None) => panic!("{id}: the Rust types accept it"),
                (Err(_), Some(_)) => {
                    panic!("{id}: now refused by the types, remove it from TYPE_GAPS")
                }
            }
            read += 1;
        }
    }
    assert!(read > 0, "no invalid fixture read");
    assert_eq!(
        gaps_seen.len(),
        TYPE_GAPS.len(),
        "a TYPE_GAPS entry names no fixture"
    );
}

/// The lines of the `.jsonl` files of a folder, with their label, sorted by file.
fn jsonl_lines(dir: &Path) -> Vec<(String, Value)> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .collect();
    files.sort();
    let mut lines = Vec::new();
    for path in files {
        let text = fs::read_to_string(&path).unwrap();
        for (n, line) in text
            .lines()
            .enumerate()
            .filter(|(_, l)| !l.trim().is_empty())
        {
            let value: Value = serde_json::from_str(line).unwrap();
            lines.push((format!("{}:{}", label(&path), n + 1), value));
        }
    }
    lines
}

/// `big` holds everything `small` holds, unchanged; an object of `big` may have more keys: a
/// recording leaves out the fields that have a default, and the Rust types write the default.
/// The other way, typify leaves out a defaulted list or map that is empty.
fn contains(big: &Value, small: &Value) -> bool {
    match (big, small) {
        (Value::Object(b), Value::Object(s)) => s.iter().all(|(k, v)| match b.get(k) {
            Some(bv) => contains(bv, v),
            None => is_empty_default(v),
        }),
        (Value::Array(b), Value::Array(s)) => {
            b.len() == s.len() && b.iter().zip(s).all(|(bv, sv)| contains(bv, sv))
        }
        _ => big == small,
    }
}

fn is_empty_default(value: &Value) -> bool {
    value.as_array().is_some_and(Vec::is_empty) || value.as_object().is_some_and(|o| o.is_empty())
}

#[test]
fn recordings_pass_and_come_back_unchanged() {
    for (folder, name, parts) in RECORDINGS {
        let schema = validator(name);
        let (_, round_trip) = CONTRACTS.iter().find(|(n, _)| n == name).unwrap();
        let mut read = 0;
        for (id, line) in jsonl_lines(&root().join(format!("fixtures/{folder}/valid"))) {
            for original in parts(&line) {
                let errors: Vec<String> = schema
                    .iter_errors(&original)
                    .map(|e| e.to_string())
                    .collect();
                assert!(
                    errors.is_empty(),
                    "{id} ({name}): schema refuses it: {errors:?}"
                );
                let back = round_trip(&original.to_string())
                    .unwrap_or_else(|e| panic!("{id} ({name}): {e}"));
                assert!(
                    contains(&back, &original),
                    "{id} ({name}): changed on the way through Rust:\n{back}\n{original}"
                );
                assert!(
                    schema.is_valid(&back),
                    "{id} ({name}): what Rust writes is refused"
                );
                read += 1;
            }
        }
        assert!(read > 0, "{name}: no line read in fixtures/{folder}/valid");
    }
}
