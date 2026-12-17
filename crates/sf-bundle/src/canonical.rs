//! RFC 8785 (JSON Canonicalization Scheme), the port of `packages/contracts/src/canonical.ts`:
//! keys sorted by UTF-16 code units, no whitespace, strings and numbers as ECMAScript's
//! `JSON.stringify` writes them.

use serde_json::Value;

#[derive(Debug, thiserror::Error, Eq, PartialEq)]
pub enum CanonicalError {
    /// A number whose ECMAScript form this port does not write (an exponent form).
    #[error("the number {0} has no portable canonical form here")]
    Number(String),
}

/// The canonical text of a JSON value.
///
/// # Errors
/// For a fraction smaller than 1e-6 or a number of 1e21 or more, which ECMAScript writes with an
/// exponent: no contract holds one, so this port refuses them rather than guess.
pub fn canonical_json(value: &Value) -> Result<String, CanonicalError> {
    let mut out = String::new();
    write(value, &mut out)?;
    Ok(out)
}

fn write(value: &Value, out: &mut String) -> Result<(), CanonicalError> {
    match value {
        Value::Null => out.push_str("null"),
        Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        Value::Number(n) => out.push_str(&number(n)?),
        Value::String(s) => out.push_str(&string(s)),
        Value::Array(items) => {
            out.push('[');
            for (i, item) in items.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write(item, out)?;
            }
            out.push(']');
        }
        Value::Object(map) => {
            let mut entries: Vec<(&String, &Value)> = map.iter().collect();
            entries.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
            out.push('{');
            for (i, (key, item)) in entries.into_iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                out.push_str(&string(key));
                out.push(':');
                write(item, out)?;
            }
            out.push('}');
        }
    }
    Ok(())
}

fn string(s: &str) -> String {
    // serde_json escapes the same characters as JSON.stringify: `"`, `\` and the controls
    // below U+0020 (\b \f \n \r \t, the rest as lowercase \u00xx).
    Value::String(s.to_owned()).to_string()
}

fn number(n: &serde_json::Number) -> Result<String, CanonicalError> {
    if n.is_i64() || n.is_u64() {
        return Ok(n.to_string());
    }
    let Some(f) = n.as_f64() else {
        return Err(CanonicalError::Number(n.to_string()));
    };
    if f == f.trunc() && f.abs() < 1e21 {
        // 2.0 is written 2, as JSON.stringify does.
        return Ok(format!("{f:.0}"));
    }
    if f.abs() >= 1e-6 && f.abs() < 1e21 {
        // Rust writes the shortest digits that round-trip, without an exponent in this range:
        // what ECMAScript's Number::toString writes.
        return Ok(format!("{f}"));
    }
    Err(CanonicalError::Number(n.to_string()))
}

#[cfg(test)]
mod tests {
    use super::canonical_json;
    use crate::{digest, index, read_dir};

    #[test]
    fn matches_the_typescript_digests() {
        // Computed by packages/contracts/src/canonical.ts on the same values.
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/bundle/valid");
        for (name, expected) in [
            (
                "crm",
                "sha256:0124a75b1b59c2782e7b7f8791584746ae1a56810a2f5582eb0a7e7d06ff6910",
            ),
            (
                "notes",
                "sha256:6ef2c57ae18483d86306fb2a3cb4de9f701a210e93a33c51a47ca0b46573276a",
            ),
        ] {
            let files = read_dir(&std::path::Path::new(dir).join(name)).unwrap();
            assert_eq!(digest(&index(&files).unwrap()).unwrap(), expected, "{name}");
        }
        let mixed = serde_json::json!({
            "é": 1, "z": [true, null, "a\u{1}\"b"], "a": { "b": 2.5, "€": "x" }, "😀": 0
        });
        assert_eq!(
            digest(&mixed).unwrap(),
            "sha256:95487398f9bdec471f3e8dd7b4f5ae9741227e8ac7729a5fa508dcb078ad6b09"
        );
    }

    #[test]
    fn sorts_by_utf16_and_drops_whitespace() {
        let value = serde_json::json!({ "b": [1, 2.0], "a": "x\n", "😀": 0, "\u{ff61}": 1 });
        assert_eq!(
            canonical_json(&value).unwrap(),
            "{\"a\":\"x\\n\",\"b\":[1,2],\"😀\":0,\"\u{ff61}\":1}"
        );
    }

    #[test]
    fn refuses_exponent_numbers() {
        assert!(canonical_json(&serde_json::json!(1e-7)).is_err());
    }
}
