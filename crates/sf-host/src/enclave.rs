//! The Enclave fields of an app: the host closes their values with a key that it alone has, and
//! opens them row by row, for a person who says why. AES-256-GCM, with the app, the table and the
//! field as associated data: a value copied to another field does not open.
//! `packages/host-core/src/enclave.ts` writes the same: `fixtures/enclave/sealed.json`.

use std::collections::{BTreeMap, VecDeque};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, HostError, canonical_json};
use sha2::{Digest as _, Sha256};

use crate::store::Rate;
use crate::{Clock, Host, Integrity, OpResult, audit, check, lock};

/// Ops that may take a value out of the Organization.
const LEAVING: &[&str] = &[
    "email.send",
    "http.fetch",
    "webhook.send",
    "chat.send",
    "sms.send",
    "ai.generate",
    "connector.fetch",
    "connector.query",
];
/// A ticket lives minutes: the last ones are enough.
const REMEMBERED: usize = 10_000;

/// Who knows what the Organization agreed to, now.
pub trait Agreements: Send + Sync {
    /// The agreement on a data domain.
    fn on(&self, domain: &str) -> Option<EnclaveUse>;
}

/// The Enclave fields an app asks for in a data domain (`data` of its manifest), or those that an
/// agreement of the Organization opens to it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnclaveUse {
    pub domain: String,
    pub read_only: bool,
    /// `employees.iban`
    pub fields: Vec<String>,
    /// When the agreement ends. A manifest says nothing of it, nor of `per_day`.
    pub until: Option<String>,
    /// The most rows opened in a day, by everybody.
    pub per_day: Option<i64>,
}

impl EnclaveUse {
    /// The uses of a `data` list, of a manifest or of a recording; an entry that does not read is
    /// left out (the schemas refuse it first).
    #[must_use]
    pub fn list(data: &Value) -> Vec<Self> {
        let text = |of: &Value, key: &str| of.get(key).and_then(Value::as_str).map(str::to_owned);
        data.as_array()
            .into_iter()
            .flatten()
            .filter_map(|one| {
                let fields = one.get("fields")?.as_array()?.iter();
                Some(Self {
                    domain: text(one, "domain")?,
                    read_only: text(one, "mode").as_deref() != Some("write"),
                    fields: fields
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect(),
                    until: text(one, "until"),
                    per_day: one.get("per_day").and_then(Value::as_i64),
                })
            })
            .collect()
    }
}

/// The key of an app's fields.
pub(crate) struct Sealer {
    key: LessSafeKey,
    id: String,
}

fn lost() -> HostError {
    HostError::new(
        ErrorKind::Internal,
        "An Enclave field does not open: its key or value changed.",
    )
}

impl Sealer {
    pub(crate) fn new(raw: &[u8; 32]) -> Option<Self> {
        let key = LessSafeKey::new(UnboundKey::new(&AES_256_GCM, raw).ok()?);
        let id = crate::hex(Sha256::digest(raw).get(..4)?);
        Some(Self { key, id })
    }

    fn seal(&self, name: &[&str; 3], value: &str) -> Result<String, HostError> {
        let mut nonce = [0_u8; NONCE_LEN];
        getrandom::fill(&mut nonce).map_err(|_| lost())?;
        self.seal_with(name, value, nonce)
    }

    fn seal_with(
        &self,
        name: &[&str; 3],
        value: &str,
        nonce: [u8; NONCE_LEN],
    ) -> Result<String, HostError> {
        let mut closed = value.as_bytes().to_vec();
        self.key
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(canonical_json(&json!(name))),
                &mut closed,
            )
            .map_err(|_| lost())?;
        let all = [nonce.as_slice(), &closed].concat();
        Ok(format!("sfe1.{}.{}", self.id, URL_SAFE_NO_PAD.encode(all)))
    }

    fn open(&self, name: &[&str; 3], sealed: &str) -> Result<String, HostError> {
        let text = sealed
            .strip_prefix("sfe1.")
            .and_then(|rest| rest.strip_prefix(self.id.as_str()))
            .and_then(|rest| rest.strip_prefix('.'))
            .ok_or_else(lost)?;
        let all = URL_SAFE_NO_PAD.decode(text).map_err(|_| lost())?;
        let (nonce, closed) = all.split_at_checked(NONCE_LEN).ok_or_else(lost)?;
        let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| lost())?;
        let mut value = closed.to_vec();
        let opened = self
            .key
            .open_in_place(nonce, Aad::from(canonical_json(&json!(name))), &mut value)
            .map_err(|_| lost())?;
        String::from_utf8(opened.to_vec()).map_err(|_| lost())
    }
}

/// What a column holds: `{ masked, sealed }`, as the SDK stores it.
fn sealed_in(cell: &Value) -> Result<String, HostError> {
    cell.as_str()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .and_then(|value| value.get("sealed")?.as_str().map(str::to_owned))
        .ok_or_else(lost)
}

/// What a host knows of the Enclave fields of its app.
#[derive(Default)]
pub(crate) struct Enclave {
    pub uses: Vec<EnclaveUse>,
    pub sealer: Option<Sealer>,
    pub agreements: Option<std::sync::Arc<dyn Agreements>>,
    /// The tickets that opened a field, the last ones.
    pub opened: std::sync::Mutex<VecDeque<String>>,
}

impl Host {
    fn agreed(&self, domain: &str) -> Option<EnclaveUse> {
        self.enclave.agreements.as_ref()?.on(domain)
    }

    /// Whether this call would take outside what its run opened.
    pub(crate) fn leaves_with_opened(&self, call: &check::Call) -> bool {
        // A notification leaves once it shows on a device.
        let pushes = call.op == "notification.send" && call.args.get("push").is_some();
        (pushes || LEAVING.contains(&call.op.as_str()))
            && call
                .ticket
                .as_ref()
                .is_some_and(|ticket| lock(&self.enclave.opened).contains(ticket))
    }

    /// `enclave.seal` and `enclave.open`: the checks, then the audit event, then the work.
    pub(crate) fn enclave_op(&self, call: &check::Call, actor: &Actor) -> OpResult {
        let args = &call.args;
        let text = |key: &str| args.get(key).and_then(Value::as_str).unwrap_or_default();
        let table = text("table");
        let sealing = args.get("values").and_then(Value::as_object);
        let fields: Vec<&str> = match sealing {
            Some(values) => values.keys().map(String::as_str).collect(),
            None => {
                let named = args.get("fields").and_then(Value::as_array);
                named
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect()
            }
        };
        let (uses, refused) = self.may_use(table, &fields, sealing.is_some(), actor);
        let details = match sealing {
            Some(_) => json!({ "fields": fields }),
            None => json!({ "fields": fields, "row": text("id"), "why": text("why") }),
        };
        self.note_enclave(call, actor, table, &uses, refused.as_ref(), &details);
        if let Some(error) = refused {
            return Err(error);
        }
        self.simulated(call, || {
            let sealer = self.enclave.sealer.as_ref().ok_or_else(|| {
                HostError::new(ErrorKind::Unavailable, "This host keeps no Enclave fields.")
            })?;
            if let Some(values) = sealing {
                let sealed = values.iter().map(|(field, value)| {
                    let name = [self.setup.app_id.as_str(), table, field];
                    let value = value.as_str().unwrap_or_default();
                    Ok((field.clone(), sealer.seal(&name, value)?))
                });
                let sealed = sealed.collect::<Result<BTreeMap<_, _>, HostError>>()?;
                return Ok(json!({ "sealed": sealed }));
            }
            if let Some(ticket) = &call.ticket {
                let mut opened = lock(&self.enclave.opened);
                if !opened.contains(ticket) {
                    opened.push_back(ticket.clone());
                }
                if opened.len() > REMEMBERED {
                    opened.pop_front();
                }
            }
            self.count_opened(&uses)?;
            self.open_row(sealer, table, text("id"), &fields)
        })
    }

    fn count_opened(&self, uses: &[EnclaveUse]) -> Result<(), HostError> {
        let now = self.setup.clock.now();
        for EnclaveUse { domain, .. } in uses {
            let Some(max) = self.agreed(domain).and_then(|given| given.per_day) else {
                continue;
            };
            let key = format!("enclave:{domain}");
            let taken = lock(&self.store).rate_take(&key, max, 1, 86_400, &now)?;
            if !matches!(taken, Rate::Taken { .. }) {
                return Err(HostError::new(
                    ErrorKind::RateLimited,
                    format!("The agreement on `{domain}` opens {max} rows a day at most."),
                ));
            }
        }
        Ok(())
    }

    fn open_row(&self, sealer: &Sealer, table: &str, id: &str, fields: &[&str]) -> OpResult {
        let quoted = |name: &str| format!("\"{}\"", name.replace('"', "\"\""));
        let columns: Vec<_> = fields.iter().map(|field| quoted(field)).collect();
        let sql = format!(
            "SELECT {} FROM {} WHERE \"id\" = ?",
            columns.join(", "),
            quoted(table)
        );
        let database = self
            .databases
            .get(crate::WORK_DATABASE)
            .ok_or_else(|| HostError::new(ErrorKind::Unavailable, "This app has no database."))?;
        let clock: &Clock = &self.setup.clock;
        let args = json!({ "sql": sql, "params": [id] });
        let found = lock(database).query(&args, clock, clock.started(), None)?;
        let row = found.pointer("/rows/0").and_then(Value::as_array);
        let mut values = serde_json::Map::new();
        for (field, cell) in fields.iter().zip(row.into_iter().flatten()) {
            let value = if cell.is_null() {
                Value::Null
            } else {
                let name = [self.setup.app_id.as_str(), table, field];
                Value::String(sealer.open(&name, &sealed_in(cell)?)?)
            };
            values.insert((*field).to_owned(), value);
        }
        Ok(json!({ "values": values }))
    }

    /// The agreements these fields come under, and why they are not used.
    fn may_use(
        &self,
        table: &str,
        fields: &[&str],
        write: bool,
        actor: &Actor,
    ) -> (Vec<EnclaveUse>, Option<HostError>) {
        let mut uses: Vec<EnclaveUse> = Vec::new();
        for field in fields {
            let name = format!("{table}.{field}");
            let Some(one) = self.enclave.uses.iter().find(|u| u.fields.contains(&name)) else {
                let why = format!("`{name}` is in no `data` of the manifest.");
                return (
                    Vec::new(),
                    Some(HostError::new(ErrorKind::ResourceNotDeclared, why)),
                );
            };
            if !uses.iter().any(|known| known.domain == one.domain) {
                uses.push(one.clone());
            }
        }
        let now = self.setup.clock.now();
        for EnclaveUse {
            domain,
            read_only,
            fields: declared,
            ..
        } in &uses
        {
            let given = self.agreed(domain).filter(|given| {
                let mut asked = fields.iter().map(|field| format!("{table}.{field}"));
                let ended = |until: &String| crate::expired(until, &now);
                !given.until.as_ref().is_some_and(ended)
                    && asked.all(|name| !declared.contains(&name) || given.fields.contains(&name))
            });
            let read_only = *read_only || given.as_ref().is_some_and(|given| given.read_only);
            let refused = if given.is_none() {
                (
                    ErrorKind::DataAgreementMissing,
                    format!(
                        "No agreement of the Organization covers these fields of the data domain `{domain}`."
                    ),
                )
            } else if write && read_only {
                (
                    ErrorKind::PermissionDenied,
                    format!("The data domain `{domain}` is granted for reading only."),
                )
            } else {
                continue;
            };
            let error = HostError::new(refused.0, refused.1).with_data_domain(domain.clone());
            return (uses, Some(error));
        }
        let refused = if !write && self.setup.people.person_of(actor).is_err() {
            Some((
                ErrorKind::PersonUnknown,
                "Enclave fields open for a person who is signed in.",
            ))
        } else if self.integrity() == Integrity::Modified {
            Some((
                ErrorKind::IntegrityDegraded,
                "This installation was modified: sensitive data is paused.",
            ))
        } else {
            None
        };
        (uses, refused.map(|(kind, why)| HostError::new(kind, why)))
    }

    fn note_enclave(
        &self,
        call: &check::Call,
        actor: &Actor,
        table: &str,
        uses: &[EnclaveUse],
        refused: Option<&HostError>,
        details: &Value,
    ) {
        let details = canonical_json(details);
        let domains: Vec<Option<&str>> = if uses.is_empty() {
            vec![None]
        } else {
            uses.iter().map(|one| Some(one.domain.as_str())).collect()
        };
        for domain in domains {
            self.append(&audit::Entry {
                at: self.setup.clock.now(),
                app_id: &self.setup.app_id,
                app_version: &self.setup.app_version,
                op: &call.op,
                resource: Some(table),
                decision: if refused.is_some() { "deny" } else { "allow" },
                reason: refused.map(|error| error.kind.as_str()),
                actor,
                request_id: call.request_id.as_deref(),
                data_domain: domain,
                permission: None,
                details: Some(&details),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closes_and_opens_as_host_core() {
        let file = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/enclave/sealed.json"
        );
        let case: Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        let text = |key: &str| case[key].as_str().unwrap();
        let bytes = |key: &str| URL_SAFE_NO_PAD.decode(text(key)).unwrap();
        let key: [u8; 32] = serde_json::from_value(case["keyBytes"].clone()).unwrap();
        let sealer = Sealer::new(&key).unwrap();
        let name = ["acme.people", "employees", "iban"];
        let nonce = bytes("nonce").try_into().unwrap();
        let sealed = sealer.seal_with(&name, text("value"), nonce).unwrap();
        assert_eq!(sealed, text("sealed"));
        assert_eq!(sealer.open(&name, &sealed).unwrap(), text("value"));
        assert!(
            sealer
                .open(&["acme.people", "employees", "phone"], &sealed)
                .is_err()
        );
        assert!(Sealer::new(&[1; 32]).unwrap().open(&name, &sealed).is_err());
    }
}
