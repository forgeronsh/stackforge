//! The model that is not one: an answer made up from the call, the same each time, to try an app
//! without a key.

use serde_json::{Map, Value, json};

use crate::json::{field, list, text};

/// The text a simulated model answers.
#[must_use]
pub fn simulated(args: &Value) -> String {
    if let Some(output) = args.get("output") {
        let schema = field(output, "schema");
        return sample(schema, schema, 0).to_string();
    }
    let asked = list(args, "messages")
        .iter()
        .rfind(|m| text(m, "role") == "user");
    let question = asked
        .map(|message| {
            list(message, "content")
                .iter()
                .filter(|part| text(part, "type") == "text")
                .map(|part| text(part, "text"))
                .collect::<Vec<_>>()
                .join(" ")
        })
        .unwrap_or_default();
    let short: String = question.chars().take(200).collect();
    format!("Simulated answer to: {short}")
}

/// A value the schema accepts, as far as its types, choices and required fields go.
fn sample(schema: &Value, root: &Value, depth: u8) -> Value {
    if depth > 12 {
        return Value::Null;
    }
    if let Some(path) = schema.get("$ref").and_then(Value::as_str) {
        let target = path
            .trim_start_matches('#')
            .split('/')
            .filter(|key| !key.is_empty())
            .fold(root, |at, key| field(at, key));
        return sample(target, root, depth + 1);
    }
    if let Some(given) = schema.get("const").or_else(|| schema.get("default")) {
        return given.clone();
    }
    if let Some(choices) = schema.get("enum").and_then(Value::as_array) {
        return choices.first().cloned().unwrap_or_default();
    }
    let choices = schema.get("anyOf").or_else(|| schema.get("oneOf"));
    if let Some(choices) = choices.and_then(Value::as_array) {
        let first = choices.first().unwrap_or(&Value::Null);
        return sample(first, root, depth + 1);
    }
    let kind = match field(schema, "type") {
        Value::Array(kinds) => kinds.first().unwrap_or(&Value::Null),
        kind => kind,
    };
    match kind.as_str().unwrap_or_default() {
        "object" => {
            let fields = schema.get("properties").and_then(Value::as_object);
            let made: Map<_, _> = fields
                .into_iter()
                .flatten()
                .map(|(key, value)| (key.clone(), sample(value, root, depth + 1)))
                .collect();
            Value::Object(made)
        }
        "array" => json!([sample(field(schema, "items"), root, depth + 1)]),
        "string" => json!(match text(schema, "format") {
            "date-time" => "2026-01-01T00:00:00Z",
            "date" => "2026-01-01",
            "time" => "00:00:00Z",
            "email" => "person@example.com",
            "uri" => "https://example.com",
            "uuid" => "00000000-0000-4000-8000-000000000000",
            _ => "text",
        }),
        "integer" | "number" => schema
            .get("minimum")
            .filter(|least| least.is_number())
            .cloned()
            .unwrap_or_else(|| json!(1)),
        "boolean" => json!(true),
        _ => Value::Null,
    }
}
