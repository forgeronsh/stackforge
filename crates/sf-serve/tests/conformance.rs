//! The host-api/1 conformance suite (`packages/conformance/guarantees/host-api`) against the
//! Rust host: each guarantee on a fresh host (sf-host and sf-jobs, in memory, clock fixed),
//! called through the HTTP binding of sf-serve on a Unix socket, as an app's process calls it in
//! the Local Runtime and on a server. The TypeScript runner replays the same files against
//! HostFake; the matching rules are the same (`packages/conformance/src/match.ts`).

#![cfg(test)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::io::{Read as _, Write as _};
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{Map, Value, json};
use sf_serve::host_http::{self, HostHttp};

mod common;
use common::host_for;

const TOKEN: &str = "sfh_conformance";

fn guarantees_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../packages/conformance/guarantees/host-api")
}

/// Where `actual` differs from `expected`, as in `match.ts`.
fn mismatches(
    expected: &Value,
    actual: Option<&Value>,
    saved: &Map<String, Value>,
    path: &str,
) -> Vec<String> {
    let here = if path.is_empty() { "/" } else { path };
    match expected {
        Value::String(s) if s == "<any>" => {
            if actual.is_none() {
                vec![format!("{here}: missing")]
            } else {
                vec![]
            }
        }
        Value::String(s) if s == "<string>" => {
            if actual.is_some_and(Value::is_string) {
                vec![]
            } else {
                vec![format!("{here}: not a string")]
            }
        }
        Value::String(s) if s.starts_with('$') && saved.contains_key(&s[1..]) => {
            mismatches(&saved[&s[1..]], actual, saved, path)
        }
        Value::Array(items) => match actual {
            Some(Value::Array(got)) if got.len() == items.len() => items
                .iter()
                .zip(got)
                .enumerate()
                .flat_map(|(i, (e, a))| mismatches(e, Some(a), saved, &format!("{path}/{i}")))
                .collect(),
            other => vec![format!(
                "{here}: expected {} items, got {}",
                items.len(),
                shown(other)
            )],
        },
        Value::Object(fields) => match actual {
            Some(Value::Object(got)) => fields
                .iter()
                .flat_map(|(k, e)| mismatches(e, got.get(k), saved, &format!("{path}/{k}")))
                .collect(),
            other => vec![format!("{here}: expected an object, got {}", shown(other))],
        },
        scalar => {
            if actual == Some(scalar) {
                vec![]
            } else {
                vec![format!("{here}: expected {scalar}, got {}", shown(actual))]
            }
        }
    }
}

fn shown(value: Option<&Value>) -> String {
    value.map_or_else(|| "undefined".to_owned(), Value::to_string)
}

/// `<x*1000>`: a thousand times `x`, as in `match.ts`.
fn repeated(text: &str) -> Option<String> {
    let (what, times) = text.strip_prefix('<')?.strip_suffix('>')?.split_once('*')?;
    (what.chars().count() == 1).then_some(what.repeat(times.parse().ok()?))
}

fn substitute(value: &Value, saved: &Map<String, Value>) -> Value {
    match value {
        Value::String(s) if repeated(s).is_some() => Value::String(repeated(s).unwrap()),
        Value::String(s) if s.starts_with('$') && saved.contains_key(&s[1..]) => {
            saved[&s[1..]].clone()
        }
        Value::Array(items) => Value::Array(items.iter().map(|v| substitute(v, saved)).collect()),
        Value::Object(map) => Value::Object(
            map.iter()
                .map(|(k, v)| (k.clone(), substitute(v, saved)))
                .collect(),
        ),
        other => other.clone(),
    }
}

/// One host-api/1 call over the HTTP binding: `POST /host-api/1/{op}`.
fn call_over_http(socket: &Path, call: &Value) -> Value {
    let op = call["op"].as_str().unwrap_or_default();
    let mut body = call.as_object().cloned().unwrap_or_default();
    body.remove("op");
    let body = Value::Object(body).to_string();
    let mut stream = UnixStream::connect(socket).unwrap();
    write!(
        stream,
        "POST /host-api/1/{op} HTTP/1.1\r\nHost: host\r\nConnection: close\r\nAuthorization: Bearer {TOKEN}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let (_, text) = response.split_once("\r\n\r\n").unwrap();
    serde_json::from_str(text).unwrap_or_else(|_| panic!("not JSON: {response}"))
}

struct Outcome {
    id: String,
    title: String,
    failures: Vec<String>,
}

fn run_guarantee(
    runtime: &tokio::runtime::Runtime,
    dir: &Path,
    header: &Value,
    guarantee: &Value,
) -> Outcome {
    let id = guarantee["id"].as_str().unwrap().to_owned();
    let host = Arc::new(host_for(header));
    let socket = dir.join(format!("{id}.sock"));
    let _removed = std::fs::remove_file(&socket);
    let state = Arc::new(HostHttp {
        host: Arc::clone(&host),
        token: TOKEN.to_owned(),
        on_call: Box::new(|_| {}),
    });
    let listener = runtime.block_on(async { tokio::net::UnixListener::bind(&socket).unwrap() });
    let server = runtime.spawn(async move {
        let _ended = axum::serve(listener, host_http::router(state)).await;
    });
    let mut failures = Vec::new();
    let mut saved = Map::new();
    for (index, step) in guarantee["steps"].as_array().unwrap().iter().enumerate() {
        let where_ = format!(
            "step {} ({})",
            index + 1,
            step["call"]["op"].as_str().unwrap_or("?")
        );
        let before = host.audit().unwrap().len();
        let mut reply = call_over_http(&socket, &substitute(&step["call"], &saved));
        if let Some(error) = reply.get_mut("error").and_then(Value::as_object_mut) {
            error.remove("message");
        }
        for problem in mismatches(&step["expect"], Some(&reply), &saved, "") {
            failures.push(format!("{where_}: reply {problem}"));
        }
        if let Some(save) = step.get("save").and_then(Value::as_object) {
            for (name, pointer) in save {
                let value = reply
                    .pointer(pointer.as_str().unwrap())
                    .cloned()
                    .unwrap_or(Value::Null);
                saved.insert(name.clone(), value);
            }
        }
        let audit = host.audit().unwrap();
        if let Some(expected) = step.get("audit") {
            let added: Vec<Value> = audit[before..]
                .iter()
                .map(|e| {
                    json!({
                        "op": e.0["op"], "decision": e.0["decision"], "reason": e.0["reason"],
                        "data_domain": e.0["data_domain"], "actor_id": e.0["actor"]["id"],
                        "resource": e.0["resource"], "details": e.0["details"],
                    })
                })
                .collect();
            for problem in mismatches(expected, Some(&Value::Array(added)), &Map::new(), "") {
                failures.push(format!("{where_}: audit {problem}"));
            }
        }
        if let Some(text) = step.get("audit_excludes").and_then(Value::as_str)
            && audit.iter().any(|e| e.0.to_string().contains(text))
        {
            failures.push(format!("{where_}: the audit holds {text:?}"));
        }
        if step.get("audit_chain") == Some(&json!(true))
            && (audit.is_empty() || !sf_host::verify_audit(&audit))
        {
            failures.push(format!("{where_}: the audit events do not chain"));
        }
    }
    server.abort();
    let _removed = std::fs::remove_file(&socket);
    Outcome {
        id,
        title: guarantee["title"].as_str().unwrap_or_default().to_owned(),
        failures,
    }
}

#[test]
fn the_rust_host_keeps_every_guarantee_of_host_api_1() {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let dir = std::env::temp_dir().join(format!("sf-conformance-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut files: Vec<PathBuf> = std::fs::read_dir(guarantees_dir())
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.extension().is_some_and(|x| x == "json"))
        .collect();
    files.sort();
    let mut outcomes = Vec::new();
    let mut ids = BTreeMap::new();
    for file in files {
        let group: Value = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
        for guarantee in group["guarantees"].as_array().unwrap() {
            let mut header = group["header"].clone();
            if let (Some(base), Some(over)) = (
                header.as_object_mut(),
                guarantee.get("header").and_then(Value::as_object),
            ) {
                base.extend(over.clone());
            }
            let outcome = run_guarantee(&runtime, &dir, &header, guarantee);
            assert!(
                ids.insert(outcome.id.clone(), ()).is_none(),
                "{} twice",
                outcome.id
            );
            outcomes.push(outcome);
        }
    }
    let _removed = std::fs::remove_dir_all(&dir);
    let passed = outcomes.iter().filter(|o| o.failures.is_empty()).count();
    let mut report = format!(
        "host-api/1 conformance, Rust host over HTTP: {passed}/{}\n",
        outcomes.len()
    );
    for o in &outcomes {
        let mark = if o.failures.is_empty() {
            "pass"
        } else {
            "FAIL"
        };
        let _ok = writeln!(report, "{mark}  {:<13} {}", o.id, o.title);
        for f in &o.failures {
            let _ok = writeln!(report, "        {f}");
        }
    }
    println!("{report}");
    assert!(outcomes.len() >= 50, "{report}");
    assert_eq!(passed, outcomes.len(), "{report}");
}
