//! What the installer reads of a bundle: its digest, its manifest, its migrations.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sf_bundle::Files;

use crate::Refusal;

/// A migration as the install package and the state know it: its file name and its digest.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MigrationRef {
    /// `20261217090000_drop_legacy_stage.sql`
    pub name: String,
    /// `sha256:…` of its content, as bundle.json lists it.
    pub digest: String,
}

/// The `migrations` digest of an install package (C7): `sha256:` of the canonical JSON of the
/// list `[{ "name", "digest" }]`, in order. It says which schema a version expects.
///
/// # Errors
/// Never in practice: the list holds only strings.
pub fn migrations_digest(migrations: &[MigrationRef]) -> Result<String, Refusal> {
    let list: Vec<Value> = migrations
        .iter()
        .map(|m| json!({ "name": m.name, "digest": m.digest }))
        .collect();
    sf_bundle::canonical_json(&Value::Array(list))
        .map(|text| sf_bundle::sha256(text.as_bytes()))
        .map_err(|e| {
            Refusal::new("SF7009", "The migrations cannot be digested.").detail(e.to_string())
        })
}

/// The parts of a received bundle the installer works with.
pub(crate) struct Parsed {
    pub digest: String,
    pub app_id: String,
    pub version: String,
    pub manifest: Value,
    pub migrations: Vec<MigrationRef>,
}

/// Checks the files against bundle.json (C1) and reads the rest. A broken bundle is SF6003: its
/// seal, which signs bundle.json, no longer matches what arrived.
pub(crate) fn parse(files: &Files) -> Result<Parsed, Refusal> {
    let broken = |message: &str| Refusal::new("SF6003", message.to_owned());
    let index = sf_bundle::index(files)
        .map_err(|e| broken("The bundle cannot be read.").detail(e.to_string()))?;
    let problems = sf_bundle::verify(&index, files);
    if !problems.is_empty() {
        let mut refusal =
            broken("The bundle does not match its index: it was altered or is incomplete.");
        for problem in problems {
            refusal = refusal.detail(problem.describe());
        }
        return Err(refusal);
    }
    if index.get("kind").and_then(Value::as_str) != Some("app") {
        return Err(Refusal::new(
            "SF7009",
            "Only an app bundle installs on a server.",
        ));
    }
    let digest = sf_bundle::digest(&index)
        .map_err(|e| broken("The bundle has no digest.").detail(e.to_string()))?;
    let manifest: Value = files
        .get("manifest.json")
        .and_then(|bytes| serde_json::from_slice(bytes).ok())
        .ok_or_else(|| broken("manifest.json is not valid JSON."))?;
    let text = |pointer: &str| {
        manifest
            .pointer(pointer)
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    let app_id = text("/app/id").ok_or_else(|| broken("manifest.json has no app.id."))?;
    let version =
        text("/app/version").ok_or_else(|| broken("manifest.json has no app.version."))?;
    let migrations = index
        .get("files")
        .and_then(Value::as_array)
        .map(|files| {
            files
                .iter()
                .filter_map(|f| {
                    let path = f.get("path")?.as_str()?;
                    let name = path.strip_prefix("migrations/")?;
                    Some(MigrationRef {
                        name: name.to_owned(),
                        digest: f.get("digest")?.as_str()?.to_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(Parsed {
        digest,
        app_id,
        version,
        manifest,
        migrations,
    })
}

/// The manifest's permissions, by id, with what each declares (level, targets…).
pub(crate) fn permissions(manifest: &Value) -> BTreeMap<String, Value> {
    manifest
        .get("permissions")
        .and_then(Value::as_object)
        .map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
        .unwrap_or_default()
}

/// The access a new version asks for beyond the live one: each new or widened permission whose
/// level is not `standard` (as an extension update with no new warning installs alone), and the
/// bridges it consumes when they change: what it publishes for other apps asks for nothing.
pub(crate) fn added_access(
    live: &BTreeMap<String, Value>,
    live_bridges: &Value,
    next: &BTreeMap<String, Value>,
    next_bridges: &Value,
) -> Vec<String> {
    let mut added: Vec<String> = next
        .iter()
        .filter(|(id, value)| {
            let standard = value.get("level").and_then(Value::as_str) == Some("standard");
            !standard && live.get(*id) != Some(value)
        })
        .map(|(id, _)| id.clone())
        .collect();
    if live_bridges.get("consumes") != next_bridges.get("consumes")
        && next_bridges
            .get("consumes")
            .and_then(Value::as_object)
            .is_some_and(|c| !c.is_empty())
    {
        added.push("bridges".to_owned());
    }
    added
}

#[cfg(test)]
mod tests {
    use super::{MigrationRef, added_access, migrations_digest};
    use serde_json::{Value, json};
    use std::collections::BTreeMap;

    fn perms(value: Value) -> BTreeMap<String, Value> {
        value
            .as_object()
            .map(|o| o.iter().map(|(k, v)| (k.clone(), v.clone())).collect())
            .unwrap_or_default()
    }

    #[test]
    fn a_new_sensitive_permission_or_wider_targets_need_an_admin() {
        let live = perms(json!({ "network.fetch": { "level": "sensitive", "targets": ["a.fr"] } }));
        let next = perms(json!({
            "network.fetch": { "level": "sensitive", "targets": ["a.fr", "b.fr"] },
            "email.send": { "level": "sensitive" },
            "notifications.in-app": { "level": "standard" }
        }));
        assert_eq!(
            added_access(&live, &Value::Null, &next, &Value::Null),
            ["email.send", "network.fetch"]
        );
        assert!(added_access(&next, &Value::Null, &next, &Value::Null).is_empty());
    }

    #[test]
    fn only_new_consumed_bridges_need_an_admin() {
        let none = perms(json!({}));
        let provides =
            json!({ "provides": { "file-issue": { "action": "issues.file" } }, "consumes": {} });
        assert!(added_access(&none, &Value::Null, &none, &provides).is_empty());
        let consumes =
            json!({ "provides": {}, "consumes": { "file-issue": { "app": "forgeron.tasks" } } });
        assert_eq!(
            added_access(&none, &provides, &none, &consumes),
            ["bridges"]
        );
        assert!(added_access(&none, &consumes, &none, &consumes).is_empty());
    }

    #[test]
    fn the_migrations_digest_is_stable() {
        // The same vector is checked by packages/contracts (deploy.test.ts).
        let list = [MigrationRef {
            name: "20261201090000_notes.sql".into(),
            digest: "sha256:0000000000000000000000000000000000000000000000000000000000000000"
                .into(),
        }];
        assert_eq!(
            migrations_digest(&list).ok().as_deref(),
            Some("sha256:93104ee8f20da9ebf5338860ad2ff1780c76f87acd1fc436520f87d08a1e9a20")
        );
    }
}
