//! The computes a workflow asks for: kept beside its run, given out once, tried again when the host
//! failed them, and their files kept only at the end.

#![cfg(test)]

use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_core::host::{ErrorKind, ResourceKind};
use sf_host::{
    Clock, Compute, FileLimits, Host, Integrity, LeasedCompute, People, Resource, Setup, Storage,
    TicketBook, set_quota,
};

fn host(folder: &std::path::Path, now: &str) -> Host {
    let mut blob = Resource::new(ResourceKind::Blob, "main");
    blob.files = FileLimits::parse("1KB", &["text/*".to_owned()]);
    let setup = Setup {
        app_id: "lea.sales".into(),
        app_version: "0.1.0".into(),
        host_version: "test".into(),
        resources: vec![
            Resource::new(ResourceKind::Database, "main"),
            Resource::new(ResourceKind::Job, "forecast"),
            blob,
        ],
        agreements: Vec::new(),
        secrets: BTreeMap::new(),
        grants: vec!["jobs.background".into(), "compute.run".into()],
        people: People::Local,
        integrity: Integrity::Development,
        clock: Clock::Fixed(now.into()),
        network: Vec::new(),
        vault: None,
    };
    let tickets = Arc::new(TicketBook::new());
    let mut host = Host::open(setup, &Storage::Folder(folder.into()), tickets, None)
        .unwrap()
        .0;
    let compute: Compute = serde_json::from_value(json!({
        "tools": "python", "script": "worker/compute/forecast.py", "size": "small",
        "timeoutSeconds": 60, "outputs": ["next.csv"],
    }))
    .unwrap();
    host.serve_computes([("sales.forecast".to_owned(), compute)].into(), folder);
    host
}

fn batch(host: &Host, work: &Value) -> Result<Value, sf_core::host::HostError> {
    host.call(
        &json!({ "op": "database.batch", "resource": "main", "args": { "statements": [], "work": work } }),
        true,
    )
}

fn put(host: &Host, key: &str) {
    let args = json!({ "key": key, "body": "ZGF5LDE=", "content_type": "text/csv" });
    host.call(
        &json!({ "op": "blob.put", "resource": "main", "args": args }),
        true,
    )
    .unwrap();
}

/// Starts a workflow that waits for a compute.
fn ask(host: &Host, name: &str) -> Result<Value, sf_core::host::HostError> {
    let start =
        json!({ "start": [{ "id": "wf_1", "kind": "workflow", "name": "forecast", "input": {} }] });
    batch(host, &start)?;
    let run = host.lease_runs()?.remove(0);
    batch(
        host,
        &json!({
            "run": { "id": "wf_1", "attempt": run.attempt },
            "waits": [{ "step": "guess", "compute": {
                "name": name, "input": { "months": 1 },
                "files": { "sales.csv": "in.csv" }, "save": { "next.csv": "out.csv" },
            } }],
            "park": true,
        }),
    )
}

fn left(folder: &std::path::Path, bytes: usize) -> Vec<(String, std::fs::File)> {
    let path = folder.join("next.csv");
    std::fs::write(&path, "x".repeat(bytes)).unwrap();
    vec![("next.csv".to_owned(), std::fs::File::open(path).unwrap())]
}

fn is_there(host: &Host, key: &str) -> bool {
    let reply = host
        .call(
            &json!({ "op": "blob.head", "resource": "main", "args": { "key": key } }),
            true,
        )
        .unwrap();
    !reply["object"].is_null()
}

#[test]
fn a_compute_wakes_its_run_with_its_output_and_its_files() {
    let folder = tempfile::tempdir().unwrap();
    let host = host(folder.path(), "2026-12-25T09:00:00Z");
    put(&host, "in.csv");
    ask(&host, "sales.forecast").unwrap();
    assert!(host.lease_runs().unwrap().is_empty());

    let one = host.lease_computes(4).unwrap().remove(0);
    assert_eq!(one.input, json!({ "months": 1 }));
    assert!(host.lease_computes(4).unwrap().is_empty());
    let copy = folder.path().join("sales.csv");
    host.copy_file_to(&one.files["sales.csv"], &copy).unwrap();
    assert_eq!(std::fs::read_to_string(copy).unwrap(), "day,1");

    assert!(host.wants_compute(&one));
    host.end_compute(&one, &json!({ "next": 5 }), left(folder.path(), 10))
        .unwrap();
    assert!(!host.wants_compute(&one));
    assert!(is_there(&host, "out.csv"));
    let woken = host.lease_runs().unwrap().remove(0);
    assert_eq!(
        woken.steps,
        [json!({ "name": "guess", "kind": "compute", "value": {
            "status": "done", "output": { "next": 5 }, "files": { "next.csv": 10 },
        } })]
    );
}

#[test]
fn a_file_the_app_does_not_take_fails_the_compute_and_keeps_nothing() {
    let folder = tempfile::tempdir().unwrap();
    let host = host(folder.path(), "2026-12-25T09:00:00Z");
    ask(&host, "sales.forecast").unwrap();
    let one = host.lease_computes(1).unwrap().remove(0);
    let absent = host
        .copy_file_to("in.csv", &folder.path().join("a"))
        .unwrap_err();
    assert_eq!(absent.kind, ErrorKind::PreconditionFailed);
    let refused = host
        .end_compute(&one, &Value::Null, left(folder.path(), 2000))
        .unwrap_err();
    assert_eq!(refused.kind, ErrorKind::TooLarge);
    assert!(!is_there(&host, "out.csv"));
    host.fail_compute(&one, "too large", "a log").unwrap();
    let woken = host.lease_runs().unwrap().remove(0);
    assert_eq!(
        woken.steps[0]["value"],
        json!({ "status": "failed", "error": "too large", "log": "a log" })
    );
}

#[test]
fn a_try_the_host_failed_is_done_again_and_an_old_one_changes_nothing() {
    let folder = tempfile::tempdir().unwrap();
    let old: LeasedCompute = {
        let host = host(folder.path(), "2026-12-25T09:00:00Z");
        ask(&host, "sales.forecast").unwrap();
        host.lease_computes(1).unwrap().remove(0)
    };
    // The host stopped during it.
    let host = host(folder.path(), "2026-12-25T09:01:00Z");
    host.reclaim_computes().unwrap();
    let again = host.lease_computes(1).unwrap().remove(0);
    assert!(again.attempt > old.attempt);
    host.end_compute(&old, &Value::Null, left(folder.path(), 5))
        .unwrap();
    assert!(!is_there(&host, "out.csv"));
    assert!(host.lease_runs().unwrap().is_empty());
    assert_eq!(host.retry_compute(&again, "no Docker").unwrap(), Some(30));
    assert!(host.lease_computes(1).unwrap().is_empty());
}

#[test]
fn a_run_that_stops_takes_its_compute_with_it() {
    let folder = tempfile::tempdir().unwrap();
    let host = host(folder.path(), "2026-12-25T09:00:00Z");
    ask(&host, "sales.forecast").unwrap();
    let one = host.lease_computes(1).unwrap().remove(0);
    batch(
        &host,
        &json!({ "cancel": [{ "kind": "workflow", "name": "forecast", "id": "wf_1" }] }),
    )
    .unwrap();
    assert!(!host.wants_compute(&one));
    host.end_compute(&one, &Value::Null, left(folder.path(), 5))
        .unwrap();
    assert!(!is_there(&host, "out.csv"));
}

#[test]
fn only_a_declared_compute_runs_and_within_its_quota() {
    let folder = tempfile::tempdir().unwrap();
    let host = host(folder.path(), "2026-12-25T09:00:00Z");
    let refused = ask(&host, "sales.other").unwrap_err();
    assert_eq!(refused.kind, ErrorKind::ResourceNotDeclared);
    let run = json!({ "id": "wf_1", "attempt": 1 });
    let both = json!({ "run": run, "waits": [{ "step": "a", "at": "2026-12-25T10:00:00Z",
        "compute": { "name": "sales.forecast", "input": null, "files": {}, "save": {} } }] });
    assert_eq!(
        batch(&host, &both).unwrap_err().kind,
        ErrorKind::MalformedCall
    );

    set_quota(folder.path(), "compute_seconds", Some(100)).unwrap();
    host.compute_took(100);
    assert!(host.lease_computes(1).unwrap().is_empty());
}
