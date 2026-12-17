//! The conformance test of host-api/1: every recording of `fixtures/host-api/valid` replays
//! against the Rust host (sf-host with sf-jobs, in memory, fixed clock) and gives the same
//! replies, message and host version aside, and the same audit entries. `@stackforge/testing`
//! replays the same files against its in-memory host.

#![cfg(test)]

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_core::host::{Actor, ResourceKind, reply_json};
use sf_host::{Clock, Host, Integrity, Migration, Resource, Setup, Storage, TicketBook};
use sf_jobs::Jobs;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/host-api/valid")
}

fn host_for(header: &Value) -> Host {
    let resources = header["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| {
            let mut resource = Resource::new(
                ResourceKind::parse(r["kind"].as_str().unwrap()).unwrap(),
                r["name"].as_str().unwrap(),
            );
            resource.data_domain = r["data_domain"].as_str().map(str::to_owned);
            resource.read_only = r["data_mode"].as_str() == Some("read");
            resource.migrations = r["migrations"]
                .as_array()
                .map(|m| {
                    m.iter()
                        .enumerate()
                        .map(|(i, sql)| Migration {
                            name: format!("{i:04}"),
                            sql: sql.as_str().unwrap().to_owned(),
                        })
                        .collect()
                })
                .unwrap_or_default();
            resource
        })
        .collect();
    let tickets = header["tickets"].as_object().cloned().unwrap_or_default();
    let tickets = TicketBook::with(tickets.into_iter().map(|(ticket, actor)| {
        let id = actor["id"].as_str().unwrap().to_owned();
        let actor = if actor["kind"] == "user" {
            Actor::User(id)
        } else {
            Actor::Job(id)
        };
        (ticket, actor)
    }));
    let setup = Setup {
        app_id: header["app"]["id"].as_str().unwrap().to_owned(),
        app_version: header["app"]["version"].as_str().unwrap().to_owned(),
        host_version: "0.0.0".to_owned(),
        resources,
        agreements: header["agreements"]
            .as_array()
            .map(|a| a.iter().map(|d| d.as_str().unwrap().to_owned()).collect())
            .unwrap_or_default(),
        secrets: header["secrets"]
            .as_object()
            .map(|s| {
                s.iter()
                    .map(|(k, v)| (k.clone(), v.as_str().unwrap().to_owned()))
                    .collect()
            })
            .unwrap_or_default(),
        integrity: Integrity::parse(header["integrity"].as_str().unwrap_or("development")).unwrap(),
        clock: Clock::Fixed(header["now"].as_str().unwrap().to_owned()),
    };
    let jobs = Arc::new(Jobs::memory().unwrap());
    Host::open(setup, &Storage::Memory, Arc::new(tickets), Some(jobs))
        .unwrap()
        .0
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
