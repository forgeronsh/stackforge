//! What the admin of a server agreed to for the Enclave fields of its apps (`enclave.rs` of
//! sf-host), in the state folder. It is read at each use, so that an end counts at once. A restore
//! does not replace the file: it must not bring back an agreement that ended.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::{Map, Value, json};
use sf_host::{Agreements, EnclaveUse};

use crate::private;

pub(crate) const FILE: &str = "agreements.json";

/// By app, then by data domain.
type Given = BTreeMap<String, BTreeMap<String, Value>>;

fn read(state: &Path) -> std::io::Result<Given> {
    match std::fs::read(state.join(FILE)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Given::new()),
        Err(e) => Err(e),
    }
}

/// An app that is removed starts without any, even when it is put back.
pub(crate) fn forget_app(state: &Path, app: &str) -> std::io::Result<()> {
    let mut given = read(state)?;
    match given.remove(app) {
        Some(_) => private::write(&state.join(FILE), &serde_json::to_vec(&given)?),
        None => Ok(()),
    }
}

/// What `asked` (`data` of the live manifest of `app`) opens now: each entry with its agreement,
/// null when nothing opens.
pub(crate) fn of(state: &Path, app: &str, asked: &Value) -> std::io::Result<Vec<Value>> {
    let given = read(state)?.remove(app).unwrap_or_default();
    let asked = asked.as_array().into_iter().flatten();
    Ok(asked
        .filter_map(Value::as_object)
        .map(|one| {
            let mut one: Map<String, Value> = one.clone();
            let domain = one.get("domain").and_then(Value::as_str);
            let agreement = domain.and_then(|domain| given.get(domain)).cloned();
            one.insert("app".into(), json!(app));
            one.insert("agreement".into(), agreement.unwrap_or(Value::Null));
            Value::Object(one)
        })
        .collect())
}

/// For how long, and how many rows a day.
pub(crate) struct Terms {
    pub days: Option<u32>,
    pub per_day: Option<u32>,
}

/// Agrees to what `asked` says of `domain`, or no more without terms; false when it says nothing.
pub(crate) fn set(
    state: &Path,
    app: &str,
    asked: &Value,
    domain: &str,
    terms: Option<&Terms>,
) -> std::io::Result<bool> {
    let mut entries = asked.as_array().into_iter().flatten();
    let Some(one) = entries.find(|one| one.get("domain").and_then(Value::as_str) == Some(domain))
    else {
        return Ok(false);
    };
    let mut given = read(state)?;
    let of_app = given.entry(app.to_owned()).or_default();
    match terms {
        None => drop(of_app.remove(domain)),
        Some(terms) => {
            let now = chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now());
            let text = |at: chrono::DateTime<chrono::Utc>| {
                at.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
            };
            let mut agreement = json!({
                "mode": one.get("mode"), "fields": one.get("fields"),
                "by": "admin", "at": text(now),
            });
            if let Some(of) = agreement.as_object_mut() {
                if let Some(days) = terms.days {
                    let until = now + chrono::Duration::days(i64::from(days));
                    of.insert("until".into(), json!(text(until)));
                }
                if let Some(most) = terms.per_day {
                    of.insert("per_day".into(), json!(most));
                }
            }
            of_app.insert(domain.to_owned(), agreement);
        }
    }
    given.retain(|_, domains| !domains.is_empty());
    private::write(&state.join(FILE), &serde_json::to_vec(&given)?)?;
    Ok(true)
}

/// The Enclave of an app: the key of its fields, and who says what is agreed.
pub(crate) struct Keeper {
    pub key: [u8; 32],
    pub agreements: Arc<dyn Agreements>,
}

/// What was agreed for one app of a server.
pub(crate) struct OfApp {
    pub state: PathBuf,
    pub app: String,
}

impl Agreements for OfApp {
    fn on(&self, domain: &str) -> Option<EnclaveUse> {
        // A file that does not read opens nothing.
        let mut one = read(&self.state).ok()?.remove(&self.app)?.remove(domain)?;
        one.as_object_mut()?.insert("domain".into(), json!(domain));
        EnclaveUse::list(&json!([one])).pop()
    }
}

/// `stackforge dev`: the developer agrees to all that the manifest asks for.
pub(crate) struct AllAsked(pub Vec<EnclaveUse>);

impl Agreements for AllAsked {
    fn on(&self, domain: &str) -> Option<EnclaveUse> {
        self.0.iter().find(|one| one.domain == domain).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agreement_covers_what_was_asked_until_it_ends() {
        let folder = tempfile::tempdir().unwrap();
        let state = folder.path();
        let asked = json!([{ "domain": "hr.pay", "mode": "write", "fields": ["people.iban"], "why": "Pay." }]);
        let app = OfApp {
            state: state.to_path_buf(),
            app: "hr".into(),
        };
        assert!(app.on("hr.pay").is_none());
        let terms = Terms {
            days: Some(30),
            per_day: Some(5),
        };
        assert!(!set(state, "hr", &asked, "hr.other", Some(&terms)).unwrap());
        assert!(set(state, "hr", &asked, "hr.pay", Some(&terms)).unwrap());
        let given = app.on("hr.pay").unwrap();
        assert_eq!(given.fields, ["people.iban"]);
        assert_eq!((given.read_only, given.per_day), (false, Some(5)));
        assert!(given.until.is_some());
        // A later version that asks for more waits: the agreement is what it was.
        let more = json!([{ "domain": "hr.pay", "mode": "write", "fields": ["people.iban", "people.ssn"], "why": "Pay." }]);
        let shown = of(state, "hr", &more).unwrap();
        assert_eq!(
            shown[0].pointer("/agreement/fields"),
            Some(&json!(["people.iban"]))
        );

        assert!(set(state, "hr", &asked, "hr.pay", None).unwrap());
        assert!(app.on("hr.pay").is_none());
        set(state, "hr", &asked, "hr.pay", Some(&terms)).unwrap();
        forget_app(state, "hr").unwrap();
        assert!(app.on("hr.pay").is_none());
    }
}
