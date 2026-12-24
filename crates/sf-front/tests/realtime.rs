//! The realtime/1 conformance suite (`packages/conformance/guarantees/realtime`) against the
//! Rust front's hub: the same frames in, the same frames out as host-core's.

#![cfg(test)]

use std::collections::BTreeMap;
use std::path::PathBuf;

use serde_json::{Value, json};
use sf_front::realtime::{Channel, Hub, Person};
use tokio::sync::mpsc::{UnboundedReceiver, unbounded_channel};

/// `<x*1000>`: a thousand times `x`, as in `match.ts`.
fn expanded(value: &Value) -> Value {
    match value {
        Value::String(s) => s
            .strip_prefix('<')
            .and_then(|s| s.strip_suffix('>'))
            .and_then(|s| s.split_once('*'))
            .and_then(|(what, times)| Some(json!(what.repeat(times.parse().ok()?))))
            .unwrap_or_else(|| value.clone()),
        Value::Object(map) => map.iter().map(|(k, v)| (k.clone(), expanded(v))).collect(),
        other => other.clone(),
    }
}

fn frames(rx: &mut UnboundedReceiver<String>) -> Vec<Value> {
    let mut got = Vec::new();
    while let Ok(text) = rx.try_recv() {
        let mut frame: Value = serde_json::from_str(&text).unwrap();
        // For people, never part of the contract.
        frame.as_object_mut().unwrap().remove("message");
        got.push(frame);
    }
    got
}

#[tokio::test]
async fn the_rust_front_keeps_every_guarantee_of_realtime_1() {
    let file = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/conformance/guarantees/realtime/pages.json");
    let suite: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
    let mut failures = Vec::new();
    for guarantee in suite["guarantees"].as_array().unwrap() {
        let id = guarantee["id"].as_str().unwrap();
        let hub = Hub::new(Channel::from_manifest(Some(&suite["channels"])));
        let mut peers = BTreeMap::new();
        for (peer, person) in guarantee["peers"].as_object().unwrap() {
            let (tx, rx) = unbounded_channel();
            let person = Person {
                id: peer.split('#').next().unwrap().to_owned(),
                name: person["name"].as_str().map(str::to_owned),
                levels: serde_json::from_value(person["levels"].clone()).unwrap(),
            };
            peers.insert(peer.clone(), (hub.connect(person, tx), rx));
        }
        for (n, step) in guarantee["steps"].as_array().unwrap().iter().enumerate() {
            if let Some(publish) = step.get("publish") {
                let delivered = hub.publish(
                    publish["ch"].as_str().unwrap(),
                    publish["key"].as_str(),
                    publish["event"].as_str().unwrap(),
                    &publish["data"],
                );
                if json!(delivered) != step["delivered"] {
                    failures.push(format!("{id} step {}: delivered {delivered}", n + 1));
                }
            } else if let Some(peer) = step["close"].as_str() {
                hub.disconnect(peers.remove(peer).unwrap().0);
            } else {
                let text = step["text"]
                    .as_str()
                    .map_or_else(|| expanded(&step["frame"]).to_string(), str::to_owned);
                let answers = &suite["authorize"];
                hub.receive(
                    peers[step["from"].as_str().unwrap()].0,
                    &text,
                    |_, _, key| async move { answers[key.unwrap_or_default()].as_bool() },
                )
                .await;
            }
            for (peer, (_, rx)) in &mut peers {
                let expected = step["expect"].get(peer).cloned().unwrap_or(json!([]));
                let got = json!(frames(rx));
                if got != expected {
                    failures.push(format!("{id} step {}: {peer} got {got}", n + 1));
                }
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
