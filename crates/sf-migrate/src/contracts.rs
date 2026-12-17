//! What a version promises to whoever calls it: its actions and queries, the events it emits and
//! the Bridge operations it provides (C2). A version that installs itself keeps every promise of
//! the previous one, so that a page left open, an agent, a script or another app keeps working,
//! during the switch and after a return to the previous version.
//!
//! The rule is the one of a schema registry in FULL mode, or of `buf breaking` on JSON: an input
//! may only accept more (a field may become optional, never required; a constraint may loosen),
//! an output may only give as much or more (a field may be added, never removed nor made
//! optional). What the comparison cannot prove compatible counts as a break. A break never stops
//! the build: the version waits for a person to confirm it, as a destructive migration does.

use std::collections::BTreeSet;

use serde_json::{Map, Value};

/// Something the previous version offered that the new one breaks.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Break {
    /// SF2004 to SF2008.
    pub code: &'static str,
    /// The action, event or Bridge operation: `deal.create`, `deal.moved`, `deal-get`.
    pub subject: String,
    pub message: String,
}

/// The codes, in the manifest family (C2).
pub mod codes {
    /// An action or a query of the previous version is gone.
    pub const ACTION_GONE: &str = "SF2004";
    /// An action no longer takes what the previous version took (input, access, interfaces).
    pub const TAKES_LESS: &str = "SF2005";
    /// An action or an event gives less than the previous version gave.
    pub const GIVES_LESS: &str = "SF2006";
    /// An event of the previous version is no longer emitted.
    pub const EVENT_GONE: &str = "SF2007";
    /// A Bridge operation is gone or changed without a new major version.
    pub const BRIDGE_BROKEN: &str = "SF2008";

    pub const ALL: &[&str] = &[
        ACTION_GONE,
        TAKES_LESS,
        GIVES_LESS,
        EVENT_GONE,
        BRIDGE_BROKEN,
    ];
}

/// Compares two manifests (`stackforge.manifest/4`, schemas filled): the previous version's and
/// the new one's. Empty: the new version keeps every promise.
pub fn compare(previous: &Value, next: &Value) -> Vec<Break> {
    let mut out = Vec::new();
    actions(previous, next, &mut out);
    events(previous, next, &mut out);
    bridges(previous, next, &mut out);
    out
}

fn record<'a>(manifest: &'a Value, path: &[&str]) -> Option<&'a Map<String, Value>> {
    path.iter()
        .try_fold(manifest, |v, key| v.get(key))
        .and_then(Value::as_object)
}

fn schema<'a>(manifest: &'a Value, id: Option<&Value>) -> Option<&'a Value> {
    let id = id?.as_str()?;
    manifest.get("schemas")?.get(id)
}

fn strings(value: Option<&Value>) -> BTreeSet<String> {
    value
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn actions(previous: &Value, next: &Value, out: &mut Vec<Break>) {
    let Some(before) = record(previous, &["actions"]) else {
        return;
    };
    let after = record(next, &["actions"]);
    for (name, old) in before {
        let push = |out: &mut Vec<Break>, code, message: String| {
            out.push(Break {
                code,
                subject: name.clone(),
                message,
            });
        };
        let Some(new) = after.and_then(|a| a.get(name)) else {
            push(
                out,
                codes::ACTION_GONE,
                format!("{name} is gone: callers of the previous version get an error"),
            );
            continue;
        };
        if old.get("effect") != new.get("effect") {
            push(
                out,
                codes::TAKES_LESS,
                format!(
                    "{name} changes from a query to an action or back: its HTTP method changes"
                ),
            );
        }
        if old.get("access") != new.get("access") {
            push(
                out,
                codes::TAKES_LESS,
                format!(
                    "{name} asks for access {} instead of {}",
                    new.get("access").unwrap_or(&Value::Null),
                    old.get("access").unwrap_or(&Value::Null)
                ),
            );
        }
        let gone: Vec<String> = strings(old.get("interfaces"))
            .difference(&strings(new.get("interfaces")))
            .cloned()
            .collect();
        if !gone.is_empty() {
            push(
                out,
                codes::TAKES_LESS,
                format!("{name} is no longer offered on {}", gone.join(", ")),
            );
        }
        let (old_in, new_in) = (
            schema(previous, old.get("input")),
            schema(next, new.get("input")),
        );
        if let (Some(old_in), Some(new_in)) = (old_in, new_in) {
            // Whatever the previous version accepted, the new one accepts.
            for reason in accepts(new_in, old_in, Mode::Input, "") {
                push(out, codes::TAKES_LESS, format!("{name} input: {reason}"));
            }
        }
        match (
            schema(previous, old.get("output")),
            schema(next, new.get("output")),
        ) {
            (Some(old_out), Some(new_out)) => {
                // Whatever the new version returns, a reader of the previous one accepts.
                for reason in accepts(old_out, new_out, Mode::Output, "") {
                    push(out, codes::GIVES_LESS, format!("{name} output: {reason}"));
                }
            }
            (Some(_), None) => push(
                out,
                codes::GIVES_LESS,
                format!("{name} no longer returns a value"),
            ),
            _ => {}
        }
    }
}

fn events(previous: &Value, next: &Value, out: &mut Vec<Break>) {
    let Some(before) = record(previous, &["events", "emits"]) else {
        return;
    };
    let after = record(next, &["events", "emits"]);
    for (name, old) in before {
        let Some(new) = after.and_then(|a| a.get(name)) else {
            out.push(Break {
                code: codes::EVENT_GONE,
                subject: name.clone(),
                message: format!("{name} is no longer emitted: its handlers stop receiving it"),
            });
            continue;
        };
        if let (Some(old_p), Some(new_p)) = (
            schema(previous, old.get("payload")),
            schema(next, new.get("payload")),
        ) {
            for reason in accepts(old_p, new_p, Mode::Output, "") {
                out.push(Break {
                    code: codes::GIVES_LESS,
                    subject: name.clone(),
                    message: format!("{name} payload: {reason}"),
                });
            }
        }
    }
}

fn major(version: Option<&Value>) -> Option<&str> {
    version?.as_str()?.split('.').next()
}

fn bridges(previous: &Value, next: &Value, out: &mut Vec<Break>) {
    let Some(before) = record(previous, &["bridges", "provides"]) else {
        return;
    };
    let after = record(next, &["bridges", "provides"]);
    for (name, old) in before {
        let message = match after.and_then(|a| a.get(name)) {
            None => format!("Bridge operation {name} is gone: the apps that consume it break"),
            Some(new)
                if major(old.get("version")) == major(new.get("version"))
                    && old.get("hash") != new.get("hash") =>
            {
                format!(
                    "Bridge operation {name} changed its schemas within major version {}: give it a new major version and keep the old one",
                    major(old.get("version")).unwrap_or("?")
                )
            }
            Some(_) => continue,
        };
        out.push(Break {
            code: codes::BRIDGE_BROKEN,
            subject: name.clone(),
            message,
        });
    }
}

/// The keywords this comparison understands; any other one must be equal on both sides.
const KNOWN: &[&str] = &[
    "$schema",
    "$id",
    "id",
    "title",
    "description",
    "examples",
    "default",
    "deprecated",
    "readOnly",
    "writeOnly",
    "type",
    "enum",
    "const",
    "properties",
    "required",
    "additionalProperties",
    "items",
    "anyOf",
    "format",
    "pattern",
    "minLength",
    "maxLength",
    "minimum",
    "maximum",
    "exclusiveMinimum",
    "exclusiveMaximum",
    "minItems",
    "maxItems",
    "multipleOf",
    "uniqueItems",
];

/// Which side of a contract is compared.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    /// `wide` is the new input, `narrow` the previous one.
    Input,
    /// `wide` is the previous output, `narrow` the new one; a field the reader does not know is
    /// fine: a reader ignores it.
    Output,
}

/// Why `wide` does not accept every value `narrow` accepts, in the words of `mode`; empty when
/// it does.
fn accepts(wide: &Value, narrow: &Value, mode: Mode, path: &str) -> Vec<String> {
    if wide == narrow {
        return Vec::new();
    }
    let at = |what: String| {
        if path.is_empty() {
            what
        } else {
            format!("{path}: {what}")
        }
    };
    let (Some(w), Some(n)) = (wide.as_object(), narrow.as_object()) else {
        // `true`, `false` schemas.
        return match (wide.as_bool(), narrow.as_bool()) {
            (Some(true), _) | (_, Some(false)) => Vec::new(),
            _ => vec![at("cannot be proven compatible".to_owned())],
        };
    };
    // A union on either side: every branch of the narrow one is accepted by the wide one.
    if let Some(branches) = n.get("anyOf").and_then(Value::as_array) {
        return branches
            .iter()
            .flat_map(|b| accepts(wide, b, mode, path))
            .collect();
    }
    if let Some(branches) = w.get("anyOf").and_then(Value::as_array) {
        let fits = branches
            .iter()
            .any(|b| accepts(b, narrow, mode, path).is_empty());
        return if fits {
            Vec::new()
        } else {
            vec![at(match mode {
                Mode::Input => "a value the previous version took fits none of the new choices",
                Mode::Output => "a value may now fit none of the previous choices",
            }
            .to_owned())]
        };
    }
    let mut why = Vec::new();
    for key in w.keys().chain(n.keys()) {
        if !KNOWN.contains(&key.as_str()) && w.get(key) != n.get(key) {
            why.push(at(format!(
                "`{key}` changed and cannot be proven compatible"
            )));
            return why;
        }
    }

    // Types: what the narrow side allows, the wide side allows.
    let types = |m: &Map<String, Value>| -> Option<BTreeSet<String>> {
        match m.get("type")? {
            Value::String(s) => Some(BTreeSet::from([s.clone()])),
            Value::Array(a) => Some(
                a.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect(),
            ),
            _ => None,
        }
    };
    if let Some(wt) = types(w) {
        match types(n) {
            None if n.get("enum").is_none() && n.get("const").is_none() => {
                let only = wt.into_iter().collect::<Vec<_>>().join(" or ");
                why.push(at(match mode {
                    Mode::Input => format!("now only takes {only}"),
                    Mode::Output => format!("was always {only}, may now be anything"),
                }));
            }
            None => {}
            Some(nt) => {
                let missing: Vec<&String> = nt
                    .iter()
                    .filter(|t| {
                        !wt.contains(*t) && !(t.as_str() == "integer" && wt.contains("number"))
                    })
                    .collect();
                if !missing.is_empty() {
                    let missing: Vec<&str> = missing.iter().map(|s| s.as_str()).collect();
                    let missing = missing.join(" or ");
                    why.push(at(match mode {
                        Mode::Input => format!("no longer takes {missing}"),
                        Mode::Output => format!("may now be {missing}"),
                    }));
                }
            }
        }
    }

    // Enumerations and constants.
    let values = |m: &Map<String, Value>| -> Option<Vec<Value>> {
        if let Some(c) = m.get("const") {
            return Some(vec![c.clone()]);
        }
        m.get("enum").and_then(Value::as_array).cloned()
    };
    if let Some(wv) = values(w) {
        match values(n) {
            None => why.push(at(match mode {
                Mode::Input => "now limited to a list of values".to_owned(),
                Mode::Output => "was a list of values, may now be any value".to_owned(),
            })),
            Some(nv) => {
                let gone: Vec<String> = nv
                    .iter()
                    .filter(|v| !wv.contains(v))
                    .map(Value::to_string)
                    .collect();
                if !gone.is_empty() {
                    let gone = gone.join(", ");
                    why.push(at(match mode {
                        Mode::Input => format!("no longer takes {gone}"),
                        Mode::Output => format!("may now be {gone}"),
                    }));
                }
            }
        }
    }

    // Constraints: a lower bound may only go down, an upper bound only up, others stay equal.
    for key in ["minLength", "minimum", "exclusiveMinimum", "minItems"] {
        if let Some(wb) = w.get(key).and_then(Value::as_f64) {
            let fine = n
                .get(key)
                .and_then(Value::as_f64)
                .is_some_and(|nb| wb <= nb);
            if !fine {
                why.push(at(format!("`{key}` is tighter than before")));
            }
        }
    }
    for key in ["maxLength", "maximum", "exclusiveMaximum", "maxItems"] {
        if let Some(wb) = w.get(key).and_then(Value::as_f64) {
            let fine = n
                .get(key)
                .and_then(Value::as_f64)
                .is_some_and(|nb| wb >= nb);
            if !fine {
                why.push(at(format!("`{key}` is tighter than before")));
            }
        }
    }
    for key in ["format", "pattern", "multipleOf", "uniqueItems"] {
        if let Some(wv) = w.get(key)
            && n.get(key) != Some(wv)
        {
            why.push(at(format!("`{key}` changed")));
        }
    }

    // Objects.
    let required = |m: &Map<String, Value>| strings(m.get("required"));
    for field in required(w).difference(&required(n)) {
        why.push(at(match mode {
            Mode::Input => format!("`{field}` is now required"),
            Mode::Output => format!("`{field}` may now be missing"),
        }));
    }
    let empty = Map::new();
    let wp = w
        .get("properties")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let np = n
        .get("properties")
        .and_then(Value::as_object)
        .unwrap_or(&empty);
    let closed = w.get("additionalProperties") == Some(&Value::Bool(false));
    for (field, ns) in np {
        let sub = if path.is_empty() {
            field.clone()
        } else {
            format!("{path}.{field}")
        };
        match wp.get(field) {
            Some(ws) => why.extend(accepts(ws, ns, mode, &sub)),
            None if closed && mode == Mode::Input => {
                why.push(at(format!("`{field}` is no longer accepted")))
            }
            None => {}
        }
    }
    if let (Some(wa), Some(na)) = (w.get("additionalProperties"), n.get("additionalProperties"))
        && wa.is_object()
    {
        why.extend(accepts(wa, na, mode, path));
    }

    // Arrays.
    if let Some(wi) = w.get("items") {
        match n.get("items") {
            Some(ni) => why.extend(accepts(wi, ni, mode, &format!("{path}[]"))),
            None => why.push(at("its items are now constrained".to_owned())),
        }
    }
    why
}
