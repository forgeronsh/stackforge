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

/// The cron the SDK answers for the apps with a trash (`tables.*.trash`).
const NIGHTLY_CRON: &str = "_sf.nightly";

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
    /// Its mark (`app.icon`): a file of `assets/`, when the bundle has it.
    pub icon: Option<PathBuf>,
    /// The module the launcher imports (`entry.worker`).
    pub entry: PathBuf,
    pub assets: Option<PathBuf>,
    pub resources: Vec<Resource>,
    pub crons: Vec<CronJob>,
    /// What other services may post to it, by name (`webhooks`): none without the permission.
    pub webhooks: BTreeMap<String, sf_host::Webhook>,
    /// The heavy work it may ask for, by name: none without the permission.
    pub computes: BTreeMap<String, sf_host::Compute>,
    /// The events that leave the app for the addresses an owner gives (`events.emits`, marked
    /// `webhook`).
    pub leaving: Vec<String>,
    /// What it does of the mails it receives and of what became of those it sent (`mail`), as
    /// far as it asks for the permission.
    pub mail_triggers: BTreeMap<String, sf_host::MailTrigger>,
    /// The Trust permissions the manifest asks for (`email.send`), by id.
    pub permissions: Vec<String>,
    /// The access levels and profiles the app declares (`access`).
    pub access: AppAccess,
    /// The operations of other apps it calls (`bridges.consumes`, Bridges v1).
    pub consumes: BTreeMap<String, sf_host::Consumed>,
    /// The operations it publishes for other apps (`bridges.provides`).
    pub provides: Value,
    /// The realtime channels (`resources.realtime`), as the front checks a join against them.
    pub realtime: BTreeMap<String, sf_front::realtime::Channel>,
    /// The hosts `network.fetch` names (`targets`): what `http.fetch` may reach.
    pub network: Vec<String>,
    /// What it opens to anyone, at its public address (the targets of `public.expose`).
    pub open: Vec<String>,
    /// How its guests come in (`guests`); `None`: it takes none.
    pub guests: Option<GuestRules>,
    /// The secrets it declares, the app's (`resources.secrets`) then each person's
    /// (`resources.personSecrets`), with what the Administration and the account show of them.
    pub secrets: Vec<SecretDecl>,
    /// The connectors it declares (`connectors`): the APIs it reaches with an account it never
    /// sees.
    pub connectors: Vec<ConnectorDecl>,
    /// Its settings and flags (`declared_settings`); `None` when it has none.
    pub settings: Option<Value>,
    /// The Enclave fields it asks for (`data`); null when it has none.
    pub data: Value,
}

/// The guests of an app, as its manifest says.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuestRules {
    /// Whoever asks may come (`signUp: "open"`); otherwise only who is invited.
    pub open: bool,
    /// What it opens to them (the targets of `guests.sign-in`).
    pub targets: Vec<String>,
}

/// A connector an app declares, as the Administration shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectorDecl {
    pub name: String,
    pub kind: String,
    /// Why the app needs it.
    pub why: String,
    /// Each person connects an account of their own (`mode: "delegated"`).
    pub per_person: bool,
    /// What the app asks to do with an account.
    pub scopes: Vec<String>,
    /// For a database: its statements may change something.
    pub write: bool,
}

impl ConnectorDecl {
    /// Whether an admin gives its whole connection: an address, and what proves who calls.
    pub(crate) fn is_given_whole(&self) -> bool {
        self.kind == "http" || sf_host::is_database(&self.kind)
    }

    /// Whether the host knows its service: an admin gives a client for the Organization only.
    pub(crate) fn is_provider(&self) -> bool {
        sf_host::oauth::OAUTH_PROVIDERS.contains(&self.kind.as_str())
    }
}

fn connector_decls(manifest: &Value) -> Vec<ConnectorDecl> {
    let connectors = manifest.get("connectors").and_then(Value::as_object);
    connectors
        .into_iter()
        .flatten()
        .map(|(name, decl)| {
            let text = |key: &str| {
                let value = decl.get(key).and_then(Value::as_str);
                value.unwrap_or_default().to_owned()
            };
            ConnectorDecl {
                name: name.clone(),
                kind: text("type"),
                why: text("why"),
                per_person: text("mode") == "delegated",
                write: decl.get("write") == Some(&Value::Bool(true)),
                scopes: decl
                    .get("scopes")
                    .and_then(Value::as_array)
                    .map(|scopes| {
                        let scopes = scopes.iter().filter_map(Value::as_str);
                        scopes.map(str::to_owned).collect()
                    })
                    .unwrap_or_default(),
            }
        })
        .collect()
}

/// A secret an app declares, as the Vault's screens show it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecretDecl {
    pub name: String,
    /// Each person gives their own value.
    pub per_person: bool,
    /// Why the app needs it.
    pub why: String,
    /// For a person secret: the label of its field, a help line and the kind of value.
    pub label: Option<String>,
    pub help: Option<String>,
    pub kind: Option<String>,
}

fn secret_decls(resources: Option<&Value>) -> Vec<SecretDecl> {
    let mut out = Vec::new();
    for (key, per_person) in [("secrets", false), ("personSecrets", true)] {
        let Some(map) = resources
            .and_then(|r| r.get(key))
            .and_then(Value::as_object)
        else {
            continue;
        };
        for (name, decl) in map {
            let text = |field: &str| decl.get(field).and_then(Value::as_str).map(str::to_owned);
            out.push(SecretDecl {
                name: name.clone(),
                per_person,
                why: text("why").unwrap_or_default(),
                label: text("label"),
                help: text("help"),
                kind: text("kind"),
            });
        }
    }
    out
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

/// The file an `app.icon` names under the bundle's `assets/`: SVG, PNG or WebP, no way out of
/// the folder.
fn icon_file(dir: &Path, icon: &str) -> Option<PathBuf> {
    let relative = icon.strip_prefix("assets/").unwrap_or(icon);
    let safe = !relative.is_empty()
        && !relative.contains('\\')
        && relative
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != "..");
    let kind = relative
        .rsplit_once('.')
        .map(|(_, ext)| ext.to_ascii_lowercase());
    let image = matches!(kind.as_deref(), Some("svg" | "png" | "webp"));
    let file = dir.join("assets").join(relative);
    (safe && image && file.is_file()).then_some(file)
}

fn names(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_object)
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default()
}

/// What a permission of the manifest names.
fn targets(manifest: &Value, permission: &str) -> Vec<String> {
    let found = manifest
        .get("permissions")
        .and_then(|p| p.get(permission)?.get("targets")?.as_array());
    let named = found.into_iter().flatten();
    named.filter_map(Value::as_str).map(str::to_owned).collect()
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
        // Every app has one, declared or not: its runs live there.
        let mut database = Resource::new(ResourceKind::Database, SINGLE);
        database.migrations = migrations;
        database.history = history_rules(&manifest);
        database.retain = retain_rules(&manifest);
        resources.push(database);
        if declared("kv") {
            resources.push(Resource::new(ResourceKind::Kv, SINGLE));
        }
        if declared("blob") {
            let mut files = Resource::new(ResourceKind::Blob, SINGLE);
            files.files = resources_of.and_then(|r| r.get("blob")).and_then(|blob| {
                let types: Vec<String> = blob
                    .get("types")?
                    .as_array()?
                    .iter()
                    .filter_map(|t| t.as_str().map(str::to_owned))
                    .collect();
                sf_host::FileLimits::parse(blob.get("maxSize")?.as_str()?, &types)
            });
            resources.push(files);
        }
        // A handler of mode `queue` waits in the app's queue, which need not be declared.
        let queued = manifest
            .pointer("/events/handlers")
            .and_then(Value::as_object)
            .is_some_and(|handlers| {
                handlers
                    .values()
                    .any(|h| h.get("mode").and_then(Value::as_str) == Some("queue"))
            });
        if declared("queue") || queued {
            resources.push(Resource::new(ResourceKind::Queue, SINGLE));
            resources.push(Resource::new(ResourceKind::Job, SINGLE));
        }
        for name in names(resources_of.and_then(|r| r.get("schedules"))) {
            resources.push(Resource::new(ResourceKind::Schedule, name.clone()));
            resources.push(Resource::new(ResourceKind::Job, name));
        }
        for name in names(resources_of.and_then(|r| r.get("workflows"))) {
            resources.push(Resource::new(ResourceKind::Job, name));
        }
        for name in names(resources_of.and_then(|r| r.get("secrets"))) {
            resources.push(Resource::new(ResourceKind::Secret, name));
        }
        for name in names(resources_of.and_then(|r| r.get("personSecrets"))) {
            resources.push(Resource::person_secret(name));
        }
        let realtime = sf_front::realtime::Channel::from_manifest(
            resources_of.and_then(|r| r.get("realtime")),
        );
        for name in realtime.keys() {
            resources.push(Resource::new(ResourceKind::Realtime, name.clone()));
        }
        let connectors = connector_decls(&manifest);
        for connector in &connectors {
            let mut resource = Resource::new(ResourceKind::Connector, connector.name.clone());
            resource.per_person = connector.per_person;
            resource.write = connector.write;
            resources.push(resource);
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
        let webhooks = manifest
            .get("webhooks")
            .filter(|_| manifest.pointer("/permissions/webhooks.receive").is_some())
            .map(|webhooks| serde_json::from_value(webhooks.clone()))
            .transpose()
            .map_err(|e| invalid(&manifest_path, &format!("webhooks: {e}")))?
            .unwrap_or_default();
        let mut computes: BTreeMap<String, sf_host::Compute> = manifest
            .pointer("/resources/computes")
            .filter(|_| manifest.pointer("/permissions/compute.run").is_some())
            .map(|computes| serde_json::from_value(computes.clone()))
            .transpose()
            .map_err(|e| invalid(&manifest_path, &format!("computes: {e}")))?
            .unwrap_or_default();
        for compute in computes.values_mut() {
            let inside = compute
                .script
                .components()
                .all(|part| matches!(part, std::path::Component::Normal(_)));
            compute.script = dir.join(&compute.script);
            if !inside || !compute.script.is_file() {
                return Err(invalid(
                    &compute.script,
                    "the script of a compute is missing",
                ));
            }
        }
        let leaving = manifest
            .pointer("/events/emits")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
            .filter(|(_, event)| event.get("webhook") == Some(&Value::Bool(true)))
            .map(|(name, _)| name.clone())
            .collect();
        let mut mail_triggers: BTreeMap<String, sf_host::MailTrigger> = manifest
            .get("mail")
            .map(|mail| serde_json::from_value(mail.clone()))
            .transpose()
            .map_err(|e| invalid(&manifest_path, &format!("mail: {e}")))?
            .unwrap_or_default();
        let asks = |permission: &str| {
            manifest
                .get("permissions")
                .is_some_and(|all| all.get(permission).is_some())
        };
        mail_triggers.retain(|_, trigger| match trigger.on.as_str() {
            "received" => asks("email.receive"),
            _ => asks("email.send"),
        });
        let guests = manifest
            .get("guests")
            .filter(|_| manifest.pointer("/permissions/guests.sign-in").is_some())
            .map(|guests| GuestRules {
                open: guests.get("signUp").and_then(Value::as_str) == Some("open"),
                targets: targets(&manifest, "guests.sign-in"),
            });
        // Each night, the SDK deletes what stayed long enough in a trash, a history or a removed
        // custom field, and the guests who no longer come.
        let nightly = guests.is_some()
            || manifest
                .get("tables")
                .and_then(Value::as_object)
                .is_some_and(|tables| {
                    tables.values().any(|t| {
                        ["trash", "retain", "history", "customFields"]
                            .iter()
                            .any(|k| t.get(k).is_some())
                    })
                });
        if nightly {
            resources.push(Resource::new(ResourceKind::Job, NIGHTLY_CRON));
            crons.push(CronJob {
                name: NIGHTLY_CRON.to_owned(),
                expression: "17 3 * * *".to_owned(),
                timezone: "UTC".to_owned(),
            });
        }
        let assets = Some(dir.join("assets")).filter(|a| a.is_dir());
        let permissions = names(manifest.get("permissions"));
        let open = targets(&manifest, "public.expose");
        let network = targets(&manifest, "network.fetch");
        let access = manifest
            .get("access")
            .map(AppAccess::from_manifest)
            .unwrap_or_default();
        let name = text("/app/name").unwrap_or_else(|| id.clone());
        let summary = text("/app/summary");
        let icon = text("/app/icon").and_then(|icon| icon_file(dir, &icon));
        let consumes = sf_host::Consumed::from_manifest(&manifest);
        let provides = manifest
            .pointer("/bridges/provides")
            .cloned()
            .unwrap_or_else(|| Value::Object(serde_json::Map::new()));
        Ok(Self {
            id,
            version,
            name,
            summary,
            icon,
            entry,
            assets,
            resources,
            crons,
            webhooks,
            computes,
            leaving,
            mail_triggers,
            permissions,
            access,
            secrets: secret_decls(resources_of),
            connectors,
            settings: sf_members::declared_settings(&manifest),
            data: manifest.get("data").cloned().unwrap_or_default(),
            consumes,
            provides,
            realtime,
            network,
            open,
            guests,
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
            vault: None,
            grants: self.permissions.clone(),
            people,
            integrity: Integrity::Development,
            clock: Clock::System,
            network: self.network.clone(),
        }
    }
}

/// The tables that keep a history, as the host makes their triggers.
fn history_rules(manifest: &Value) -> sf_host::HistoryRules {
    let tables = manifest.get("tables").and_then(Value::as_object);
    tables
        .into_iter()
        .flatten()
        .filter_map(|(name, table)| {
            let except = table
                .get("history")?
                .get("except")
                .and_then(Value::as_array);
            let fields = except.into_iter().flatten();
            Some((
                name.clone(),
                fields
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect(),
            ))
        })
        .collect()
}

/// How long the tables that say so keep their rows.
fn retain_rules(manifest: &Value) -> sf_host::RetainRules {
    let tables = manifest.get("tables").and_then(Value::as_object);
    tables
        .into_iter()
        .flatten()
        .filter_map(|(name, table)| {
            let retain = table.get("retain")?;
            let after = retain.get("after").and_then(Value::as_str);
            let days = retain.get("days").and_then(Value::as_i64)?;
            Some((
                name.clone(),
                (after.unwrap_or("createdAt").to_owned(), days),
            ))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_icon_is_an_image_inside_assets() {
        let dir = std::env::temp_dir().join(format!("sf-icon-{}", std::process::id()));
        std::fs::create_dir_all(dir.join("assets/marks")).unwrap();
        for name in ["icon.svg", "marks/m.PNG", "page.html"] {
            std::fs::write(dir.join("assets").join(name), "x").unwrap();
        }
        std::fs::write(dir.join("secret.svg"), "x").unwrap();
        assert_eq!(
            icon_file(&dir, "assets/icon.svg"),
            Some(dir.join("assets/icon.svg"))
        );
        assert!(icon_file(&dir, "icon.svg").is_some());
        assert!(icon_file(&dir, "assets/marks/m.PNG").is_some());
        for bad in [
            "assets/page.html",
            "assets/../secret.svg",
            "assets/missing.svg",
            "",
            "assets/",
        ] {
            assert_eq!(icon_file(&dir, bad), None, "{bad}");
        }
        let _cleaned = std::fs::remove_dir_all(&dir).is_ok();
    }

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

    #[test]
    fn a_table_with_a_trash_gets_its_cron() {
        let from =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/bundle/valid/crm");
        assert!(
            AppBundle::read(&from)
                .unwrap()
                .crons
                .iter()
                .all(|c| c.name != NIGHTLY_CRON)
        );
        let dir = std::env::temp_dir().join(format!("sf-trash-{}", std::process::id()));
        copy(&from, &dir);
        let path = dir.join("manifest.json");
        let mut manifest: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        for table in manifest["tables"].as_object_mut().unwrap().values_mut() {
            table["trash"] = serde_json::json!({ "days": 30 });
            table["retain"] = serde_json::json!({ "days": 9, "after": "leftAt" });
        }
        std::fs::write(&path, manifest.to_string()).unwrap();
        let bundle = AppBundle::read(&dir).unwrap();
        let rules = super::retain_rules(&manifest);
        assert_eq!(rules.values().next().unwrap(), &("leftAt".to_owned(), 9));
        assert_eq!(
            bundle
                .crons
                .iter()
                .filter(|c| c.name == NIGHTLY_CRON)
                .count(),
            1
        );
        let _cleaned = std::fs::remove_dir_all(&dir).is_ok();
    }

    fn copy(from: &Path, to: &Path) {
        std::fs::create_dir_all(to).unwrap();
        for entry in std::fs::read_dir(from).unwrap() {
            let entry = entry.unwrap();
            let target = to.join(entry.file_name());
            if entry.path().is_dir() {
                copy(&entry.path(), &target);
            } else {
                std::fs::copy(entry.path(), target).unwrap();
            }
        }
    }
}
