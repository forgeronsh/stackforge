//! Values, both ways: what `connector.query` takes and gives, as each database writes it.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError};

/// The largest whole number JavaScript holds exactly: past it, a value goes as text.
const EXACT: u64 = (1 << 53) - 1;

pub(crate) fn whole(n: i128) -> Value {
    if n.unsigned_abs() <= u128::from(EXACT) {
        i64::try_from(n).map_or_else(|_| json!(n.to_string()), |n| json!(n))
    } else {
        json!(n.to_string())
    }
}

/// A binary number of the server's, already as text. `NaN` and the infinities stay text.
pub(crate) fn float(text: &str) -> Value {
    match text.parse::<f64>() {
        // `5`, as JavaScript writes it, and not `5.0`.
        Ok(n) if n.fract() == 0.0 => format!("{n}")
            .parse::<i64>()
            .map_or_else(|_| json!(n), |n| json!(n)),
        Ok(n) if n.is_finite() => json!(n),
        _ => json!(text),
    }
}

pub(crate) fn bytes(bytes: &[u8]) -> Value {
    json!({"$blob": STANDARD.encode(bytes)})
}

pub(crate) fn text(bytes: &[u8]) -> Value {
    json!(String::from_utf8_lossy(bytes))
}

pub(crate) fn json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap_or_else(|_| text(bytes))
}

/// A parameter, out of its form in the call.
pub(crate) enum Param<'a> {
    Null,
    Bool(bool),
    Number(&'a serde_json::Number),
    Text(&'a str),
    Json(&'a Value),
    /// An instant, in ISO 8601 and UTC.
    Date(&'a str),
    Bytes(Vec<u8>),
}

pub(crate) fn param(value: &Value) -> Result<Param<'_>, HostError> {
    let tagged = |tag: &str| value.get(tag);
    Ok(match value {
        Value::Null => Param::Null,
        Value::Bool(b) => Param::Bool(*b),
        Value::Number(n) => Param::Number(n),
        Value::String(s) => Param::Text(s),
        Value::Array(_) | Value::Object(_) => {
            if let Some(json) = tagged("$json") {
                Param::Json(json)
            } else if let Some(date) = tagged("$date").and_then(Value::as_str) {
                Param::Date(date)
            } else {
                Param::Bytes(
                    tagged("$blob")
                        .and_then(Value::as_str)
                        .and_then(|b| STANDARD.decode(b).ok())
                        .ok_or_else(|| {
                            HostError::new(
                                ErrorKind::MalformedCall,
                                "Invalid call to connector.query at params.",
                            )
                        })?,
                )
            }
        }
    })
}

/// How many values a statement takes, against how many came.
pub(crate) fn count(takes: usize, given: usize) -> Result<(), HostError> {
    if takes == given {
        return Ok(());
    }
    Err(HostError::new(
        ErrorKind::SqlError,
        format!("The statement takes {takes} values, and {given} were given."),
    ))
}
