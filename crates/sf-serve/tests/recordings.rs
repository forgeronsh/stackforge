//! The conformance test of host-api/1: every recording of `fixtures/host-api/valid` replays
//! against the Rust host (sf-host with sf-jobs, in memory, fixed clock) and gives the same
//! replies, message and host version aside, and the same audit entries. `@stackforge/testing`
//! replays the same files against its in-memory host.

#![cfg(test)]

use std::fs;
use std::path::PathBuf;

use serde_json::{Value, json};
use sf_core::host::reply_json;

mod common;
use common::host_for;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/host-api/valid")
}

/// What is compared: the reply without its message, and without the host's own version.
fn comparable(mut reply: Value) -> Value {
    if let Some(error) = reply.get_mut("error") {
        error["message"] = json!("");
    }
    if let Some(version) = reply.pointer_mut("/result/host_version") {
        *version = json!("");
    }
    reply
}

#[test]
fn every_recording_replays_against_the_rust_host() {
    let mut names: Vec<PathBuf> = fs::read_dir(fixtures())
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "jsonl"))
        .collect();
    names.sort();
    assert!(
        names.len() >= 10,
        "the recordings of fixtures/host-api/valid"
    );
    for path in names {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        let text = fs::read_to_string(&path).unwrap();
        let mut lines = text.lines().filter(|l| !l.trim().is_empty());
        let header: Value = serde_json::from_str(lines.next().unwrap()).unwrap();
        let host = host_for(&header);
        for (index, line) in lines.enumerate() {
            let exchange: Value = serde_json::from_str(line).unwrap();
            let before = host.audit().unwrap().len();
            let reply = reply_json(&host.call(&exchange["call"], true));
            assert_eq!(
                comparable(reply),
                comparable(exchange["reply"].clone()),
                "{name}, exchange {}",
                index + 1
            );
            let audit: Vec<Value> = host.audit().unwrap()[before..]
                .iter()
                .map(|e| {
                    json!({
                        "op": e.0["op"],
                        "decision": e.0["decision"],
                        "reason": e.0["reason"],
                        "data_domain": e.0["data_domain"],
                        "actor_id": e.0["actor"]["id"],
                    })
                })
                .collect();
            let expected = exchange.get("audit").cloned().unwrap_or(json!([]));
            assert_eq!(
                Value::Array(audit),
                expected,
                "{name}, exchange {}: audit",
                index + 1
            );
        }
        assert!(
            sf_host::verify_audit(&host.audit().unwrap()),
            "{name}: audit chain"
        );
    }
}

#[test]
fn an_unauthenticated_call_is_refused_before_its_form_is_read() {
    let header = json!({"app":{"id":"a.b","version":"1.0.0"},"resources":[{"kind":"kv","name":"cache"}],"now":"2026-12-17T09:00:00Z"});
    let host = host_for(&header);
    let reply = reply_json(&host.call(
        &json!({"op":"kv.get","resource":"cache","args":{"key":"a"}}),
        false,
    ));
    assert_eq!(reply["error"]["kind"], "unauthenticated");
    let reply =
        reply_json(&host.call(&json!({"op":"kv.nope","resource":"cache","args":{}}), false));
    assert_eq!(reply["error"]["kind"], "unauthenticated");
}
