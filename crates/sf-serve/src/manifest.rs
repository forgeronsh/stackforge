//! Reads a folder Bundle (C1) for the host: the entry module, the assets, the migrations, and
//! from the manifest (C2) the resources the app declared. A manifest declares one database, one
//! kv, one blob store and one queue at most: the host names each `main`. Schedules and secrets
//! keep their names; every cron, schedule and queue is also a `job`, whose runs hold durable
//! steps.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::Value;
use sf_core::access::AppAccess;
use sf_core::host::ResourceKind;
use sf_host::{Clock, Integrity, Migration, People, Resource, Setup};
use sf_jobs::CronJob;

/// The name the host gives the app's single database, kv, blob store and queue.
pub const SINGLE: &str = "main";

/// Why a bundle could not be read.
#[derive(Debug, thiserror::Error)]
pub enum BundleError {
    #[error("cannot read {path}: {source}")]
    Read {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("{path} is not valid JSON: {source}")]
    Json {
        path: PathBuf,
        source: serde_json::Error,
    },
    #[error("{path}: {reason}")]
    Invalid { path: PathBuf, reason: String },
}

/// What the host needs of a bundle.
#[derive(Debug, Clone)]
pub struct AppBundle {
    pub id: String,
    pub version: String,
    /// The name people see (`app.name`), and its one line (`app.summary`).
    pub name: String,
    pub summary: Option<String>,
    /// The module the launcher imports (`entry.worker`).
    pub entry: PathBuf,
    pub assets: Option<PathBuf>,
    pub resources: Vec<Resource>,
    pub crons: Vec<CronJob>,
    /// The Trust permissions the manifest asks for (`email.send`), by id.
    pub permissions: Vec<String>,
    /// The access levels and profiles the app declares (`access`).
    pub access: AppAccess,
}

fn read_json(path: &Path) -> Result<Value, BundleError> {
    let text = std::fs::read_to_string(path).map_err(|source| BundleError::Read {
        path: path.to_path_buf(),
        source,
    })?;
    serde_json::from_str(&text).map_err(|source| BundleError::Json {
        path: path.to_path_buf(),
        source,
    })
}

fn names(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_object)
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default()
}

impl AppBundle {
    /// Reads `bundle.json`, `manifest.json` and `migrations/` of a folder Bundle.
    ///
    /// # Errors
    /// When a file is missing or does not hold what the contracts say.
    pub fn read(dir: &Path) -> Result<Self, BundleError> {
        let bundle_path = dir.join("bundle.json");
        let bundle = read_json(&bundle_path)?;
        let invalid = |path: &Path, reason: &str| BundleError::Invalid {
            path: path.to_path_buf(),
            reason: reason.to_owned(),
        };
        let entry = bundle
            .pointer("/entry/worker")
            .and_then(Value::as_str)
            .filter(|e| {
                e.starts_with("worker/") && !e.split('/').any(|s| s == ".." || s.is_empty())
            })
            .ok_or_else(|| {
                invalid(
                    &bundle_path,
                    "no entry.worker under worker/ (an app bundle names its entry module)",
                )
            })?;
        let entry = dir.join(entry);
        if !entry.is_file() {
            return Err(invalid(
                &entry,
                "the entry module named by bundle.json is missing",
            ));
        }
        let manifest_path = dir.join("manifest.json");
        let manifest = read_json(&manifest_path)?;
        let text = |pointer: &str| {
            manifest
                .pointer(pointer)
                .and_then(Value::as_str)
                .map(str::to_owned)
        };
        let id = text("/app/id").ok_or_else(|| invalid(&manifest_path, "no app.id"))?;
        let version =
            text("/app/version").ok_or_else(|| invalid(&manifest_path, "no app.version"))?;

        let migrations_dir = dir.join("migrations");
        let migrations: Vec<Migration> =
            sf_host::read_migrations(&migrations_dir).map_err(|source| BundleError::Read {
                path: migrations_dir.clone(),
                source,
            })?;
        let resources_of = manifest.get("resources");
        let declared = |key: &str| {
            resources_of
                .and_then(|r| r.get(key))
                .is_some_and(|v| !v.is_null())
        };
        let mut resources = Vec::new();
        if declared("database") {
            let mut database = Resource::new(ResourceKind::Database, SINGLE);
            database.migrations = migrations;
            resources.push(database);
        }
        for (key, kind) in [("kv", ResourceKind::Kv), ("blob", ResourceKind::Blob)] {
            if declared(key) {
                resources.push(Resource::new(kind, SINGLE));
            }
        }
        if declared("queue") {
            resources.push(Resource::new(ResourceKind::Queue, SINGLE));
            resources.push(Resource::new(ResourceKind::Job, SINGLE));
        }
        for name in names(resources_of.and_then(|r| r.get("schedules"))) {
            resources.push(Resource::new(ResourceKind::Schedule, name.clone()));
            resources.push(Resource::new(ResourceKind::Job, name));
        }
        for name in names(resources_of.and_then(|r| r.get("secrets"))) {
            resources.push(Resource::new(ResourceKind::Secret, name));
        }
        let mut crons = Vec::new();
        if let Some(jobs) = manifest.get("jobs").and_then(Value::as_object) {
            for (name, job) in jobs {
                resources.push(Resource::new(ResourceKind::Job, name.clone()));
                crons.push(CronJob {
                    name: name.clone(),
                    expression: job
                        .get("cron")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                    timezone: job
                        .get("timezone")
                        .and_then(Value::as_str)
                        .unwrap_or("UTC")
                        .to_owned(),
                });
            }
        }
        let assets = Some(dir.join("assets")).filter(|a| a.is_dir());
        let permissions = names(manifest.get("permissions"));
        let access = manifest
            .get("access")
            .map(AppAccess::from_manifest)
            .unwrap_or_default();
        let name = text("/app/name").unwrap_or_else(|| id.clone());
        let summary = text("/app/summary");
        Ok(Self {
            id,
            version,
            name,
            summary,
            entry,
            assets,
            resources,
            crons,
            permissions,
            access,
        })
    }

    /// The host's setup for this bundle in the Local Runtime: a development host, no data
    /// domain bound (there is no organization on a developer's machine), every permission the
    /// manifest asks for granted, and mails kept on the machine. `people`: the project's
    /// `.stackforge/people.json`, or anyone.
    #[must_use]
    pub fn setup(&self, secrets: &BTreeMap<String, String>, people: People) -> Setup {
        Setup {
            app_id: self.id.clone(),
            app_version: self.version.clone(),
            host_version: format!("{} (Local Runtime)", sf_core::version()),
            resources: self.resources.clone(),
            agreements: Vec::new(),
            secrets: secrets.clone(),
            grants: self.permissions.clone(),
            people,
            integrity: Integrity::Development,
            clock: Clock::System,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_crm_fixture() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/bundle/valid/crm");
        let bundle = AppBundle::read(&dir).unwrap();
        assert_eq!(bundle.id, "moreau.crm");
        let kinds: Vec<String> = bundle
            .resources
            .iter()
            .map(|r| format!("{}:{}", r.kind.as_str(), r.name))
            .collect();
        assert!(kinds.contains(&"database:main".to_owned()), "{kinds:?}");
        assert!(
            kinds.contains(&"schedule:deal-followup".to_owned()),
            "{kinds:?}"
        );
        assert!(kinds.contains(&"job:stale-deals".to_owned()), "{kinds:?}");
        assert!(
            kinds.contains(&"secret:PAPPERS_API_KEY".to_owned()),
            "{kinds:?}"
        );
        assert_eq!(
            bundle
                .resources
                .iter()
                .find(|r| r.kind == ResourceKind::Database)
                .map(|r| r.migrations.len()),
            Some(3)
        );
        assert_eq!(bundle.crons[0].timezone, "Europe/Paris");
        assert!(bundle.assets.is_some());
        assert!(
            bundle.permissions.contains(&"email.send".to_owned()),
            "{:?}",
            bundle.permissions
        );
    }
}
