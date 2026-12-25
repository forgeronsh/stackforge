//! Reading JSON whose form is already known, without a panic when it is not.

use serde_json::Value;

/// A field, or null.
pub(crate) fn field<'a>(value: &'a Value, key: &str) -> &'a Value {
    value.get(key).unwrap_or(&Value::Null)
}

/// A field as a text, or "".
pub(crate) fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    field(value, key).as_str().unwrap_or_default()
}

/// A field as an array, or none.
pub(crate) fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    field(value, key)
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// A field as a count.
pub(crate) fn count(value: &Value, key: &str) -> Option<u64> {
    field(value, key).as_u64()
}
