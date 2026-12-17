//! A version keeps the promises of the previous one: the crm manifest of the C2 fixtures, then
//! one change at a time.

#![expect(clippy::unwrap_used, reason = "test helpers outside #[test] functions")]

use serde_json::{Value, json};
use sf_migrate::contracts::{codes, compare};

fn crm() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/manifest/valid/crm.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// The codes of the breaks after `change` is applied to a copy of crm.
fn breaks(change: impl FnOnce(&mut Value)) -> Vec<(&'static str, String)> {
    let previous = crm();
    let mut next = previous.clone();
    change(&mut next);
    compare(&previous, &next)
        .into_iter()
        .map(|b| (b.code, b.message))
        .collect()
}

fn codes_of(change: impl FnOnce(&mut Value)) -> Vec<&'static str> {
    breaks(change).into_iter().map(|(c, _)| c).collect()
}

#[test]
fn the_same_manifest_keeps_every_promise() {
    assert_eq!(compare(&crm(), &crm()), []);
}

#[test]
fn adding_is_fine() {
    let found = codes_of(|m| {
        // A new action, a new optional input field, a new output field, a new event.
        m["actions"]["deal.close"] = m["actions"]["deal.create"].clone();
        m["schemas"]["contact.create.input"]["properties"]["phone"] = json!({ "type": "string" });
        m["schemas"]["Contact"]["properties"]["phone"] = json!({ "type": "string" });
        m["events"]["emits"]["deal.closed"] = json!({ "payload": "Deal" });
        // A required input field becomes optional; a constraint loosens.
        m["schemas"]["contact.create.input"]["required"] = json!([]);
        m["schemas"]["contact.create.input"]["properties"]["siren"] = json!({ "type": "string" });
    });
    assert_eq!(found, Vec::<&str>::new());
}

#[test]
fn a_removed_action_or_event_breaks() {
    assert_eq!(
        codes_of(|m| {
            m["actions"].as_object_mut().unwrap().remove("deal.get");
        }),
        [codes::ACTION_GONE]
    );
    assert_eq!(
        codes_of(|m| {
            m["events"]["emits"]
                .as_object_mut()
                .unwrap()
                .remove("deal.moved");
        }),
        [codes::EVENT_GONE]
    );
}

#[test]
fn an_input_that_takes_less_breaks() {
    let found = breaks(|m| {
        let input = &mut m["schemas"]["contact.create.input"];
        input["required"] = json!(["name", "email"]);
        input["properties"].as_object_mut().unwrap().remove("siren");
    });
    let codes: Vec<_> = found.iter().map(|(c, _)| *c).collect();
    assert_eq!(codes, [codes::TAKES_LESS, codes::TAKES_LESS]);
    assert!(found[0].1.contains("`email` is now required"), "{found:?}");
    assert!(
        found[1].1.contains("`siren` is no longer accepted"),
        "{found:?}"
    );
}

#[test]
fn an_output_that_gives_less_breaks() {
    let found = breaks(|m| {
        let contact = &mut m["schemas"]["Contact"];
        let required = contact["required"].as_array_mut().unwrap();
        let first = required.remove(0);
        contact["properties"][first.as_str().unwrap()] = json!({ "type": "number" });
    });
    let codes: Vec<_> = found.iter().map(|(c, _)| *c).collect();
    assert!(
        !codes.is_empty() && codes.iter().all(|c| *c == codes::GIVES_LESS),
        "{found:?}"
    );
    assert!(
        found.iter().any(|(_, m)| m.contains("may now be missing")),
        "{found:?}"
    );
}

#[test]
fn access_interfaces_and_effect_are_promises_too() {
    let found = codes_of(|m| {
        let action = &mut m["actions"]["deal.create"];
        action["access"] = json!("admin");
        action["interfaces"] = json!(["web"]);
    });
    assert_eq!(found, [codes::TAKES_LESS, codes::TAKES_LESS]);
}

#[test]
fn an_enum_value_may_be_added_to_an_input_not_to_an_output() {
    let previous = json!({
        "actions": { "deal.move": { "effect": "write", "access": "write", "interfaces": ["web"], "input": "in", "output": "out" } },
        "schemas": {
            "in": { "type": "object", "properties": { "stage": { "enum": ["lead", "won"] } } },
            "out": { "type": "object", "properties": { "stage": { "enum": ["lead", "won"] } } }
        }
    });
    let mut next = previous.clone();
    next["schemas"]["in"]["properties"]["stage"] = json!({ "enum": ["lead", "won", "lost"] });
    assert_eq!(compare(&previous, &next), []);
    next["schemas"]["out"]["properties"]["stage"] = json!({ "enum": ["lead", "won", "lost"] });
    let found = compare(&previous, &next);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].code, codes::GIVES_LESS);
    assert!(
        found[0].message.contains("may now be \"lost\""),
        "{found:?}"
    );
}

#[test]
fn a_nullable_field_is_a_union_with_null() {
    let previous = json!({
        "actions": { "a.b": { "effect": "write", "access": "write", "interfaces": [], "input": "in" } },
        "schemas": { "in": { "type": "object", "properties": { "x": { "type": "string" } } } }
    });
    let mut next = previous.clone();
    // Zod 4 writes `.nullable()` as anyOf [T, null]: an input may widen to it.
    next["schemas"]["in"]["properties"]["x"] =
        json!({ "anyOf": [{ "type": "string" }, { "type": "null" }] });
    assert_eq!(compare(&previous, &next), []);
    // And not back.
    assert_eq!(compare(&next, &previous)[0].code, codes::TAKES_LESS);
}

#[test]
fn a_bridge_changes_its_schemas_only_with_a_new_major() {
    let hash = "sha256:0000000000000000000000000000000000000000000000000000000000000000";
    assert_eq!(
        codes_of(|m| m["bridges"]["provides"]["deal-get"]["hash"] = json!(hash)),
        [codes::BRIDGE_BROKEN]
    );
    assert_eq!(
        codes_of(|m| {
            m["bridges"]["provides"]["deal-get"]["hash"] = json!(hash);
            m["bridges"]["provides"]["deal-get"]["version"] = json!("2.0.0");
        }),
        Vec::<&str>::new()
    );
    assert_eq!(
        codes_of(|m| {
            m["bridges"]["provides"]
                .as_object_mut()
                .unwrap()
                .remove("deal-get");
        }),
        [codes::BRIDGE_BROKEN]
    );
}

#[test]
fn every_code_is_registered() {
    let codes_ts = std::fs::read_to_string(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../packages/contracts/src/diagnostics/codes.ts"),
    )
    .unwrap();
    for code in codes::ALL.iter().chain(sf_migrate::codes::ALL) {
        assert!(
            codes_ts.contains(&format!("  {code}: {{")),
            "{code} is not in codes.ts"
        );
    }
}
