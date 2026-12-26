//! The versions of one app on one server: receive, wait for approval, switch, roll back.

use std::collections::BTreeMap;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};

use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sf_contract::revocations::Revocation;
use sf_contract::trust_envelope::TrustEnvelope;

use crate::release::{self, MigrationRef};
use crate::revocations::{revocation_of, still_good};
use crate::seal::{self, Asks, Distribution, PartnerGrant, Policy, Publisher, TrustLevel};
use crate::semver;
use crate::{Refusal, data};

/// How many versions an app keeps, the live one included. Workers keeps 100 over 30 days; a
/// self-hosted server has less room.
pub const KEPT_RELEASES: usize = 10;

const STATE_FORMAT: &str = "stackforge.install-state/1";

/// The server's side of the app while the installer works: stop it, then open its data on a
/// version and serve that version.
pub trait Runtime {
    /// Stops the app's process and closes its data, so that its files can be copied or replaced.
    ///
    /// # Errors
    /// A sentence for the person, when the app cannot be stopped.
    fn pause(&mut self) -> Result<(), String>;

    /// Opens the data on `version`, unpacked in `release`, applies its migrations not applied
    /// yet and serves it; a development version stops answering at its `expires_at`. Returns the
    /// names of the migrations it applied.
    ///
    /// # Errors
    /// A sentence for the person, when a migration fails or the version cannot start.
    fn resume(&mut self, release: &Path, version: &Release) -> Result<Vec<String>, String>;

    /// What an admin gave to the settings that a version, by its manifest, would no longer count.
    fn lost_settings(&self, _next: &Value) -> Vec<String> {
        Vec::new()
    }

    /// The versions, by digest, that work not over yet still needs: they are not cleared away.
    fn in_use(&self) -> Vec<String> {
        Vec::new()
    }
}

/// A restore point, taken just before the first migration a version brought.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePoint {
    /// The migration it comes before.
    pub before: String,
    /// RFC 3339.
    pub taken_at: String,
}

/// One version of the app, as the server keeps it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Release {
    /// `sha256:` of bundle.json: what its seals sign.
    pub digest: String,
    pub app_id: String,
    pub version: String,
    pub distribution: Distribution,
    pub sealed_by: Vec<String>,
    /// Official, Partner or Developer (C9); versions kept before the levels existed read as
    /// Developer.
    #[serde(default)]
    pub trust_level: TrustLevel,
    /// SF6017 or SF6018 when a Partner approval did not apply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trust_note: Option<String>,
    /// What it stands on, as revocations name it; empty in versions kept from before.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub relies: Vec<String>,
    /// The developer whose device sealed it, proven by their Identity certificate.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publisher: Option<Publisher>,
    /// Whose app it is ([`seal::Verified::developer`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub developer: Option<String>,
    /// When an admin last said yes to the app: its first install, or a version they approved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub approved_at: Option<String>,
    /// The Partner approval behind its level.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub partner: Option<PartnerGrant>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<String>,
    /// When Forgeron built or dated it, from its own seal.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub built_at: Option<String>,
    pub migrations: Vec<MigrationRef>,
    pub permissions: BTreeMap<String, Value>,
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub bridges: Value,
    pub received_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub live_since: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restore_point: Option<RestorePoint>,
    /// The migrations it brought that were confirmed destructive: going back over them needs
    /// the restore point, since the older code may not run on what they left.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub destructive: Vec<String>,
}

impl Release {
    fn key(&self) -> &str {
        self.digest.strip_prefix("sha256:").unwrap_or(&self.digest)
    }
}

/// A version waiting for an admin because it asks for more access (C7, SF7007).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pending {
    pub release: Release,
    /// The permissions it adds or widens (and `bridges`), and the promises of the live version
    /// it breaks (`SF2004 deal.create: ...`).
    pub added: Vec<String>,
    /// The destructive migrations already confirmed for it.
    pub confirmed: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Switching {
    to: String,
    rollback: bool,
}

/// Everything the server knows of the app's versions (`state.json`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    format: String,
    /// The version that serves.
    pub current: Option<Release>,
    /// Older versions, newest first, ready for a rollback.
    pub kept: Vec<Release>,
    pub pending: Option<Pending>,
    /// The migrations that ran on the data. After a rollback that kept the data, more than the
    /// live version knows: a newer version must still extend them.
    #[serde(default)]
    pub applied: Vec<MigrationRef>,
    /// The last install package applied, by its position in the organization's queue.
    pub last_seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    switching: Option<Switching>,
}

impl Default for State {
    fn default() -> Self {
        Self {
            format: STATE_FORMAT.to_owned(),
            current: None,
            kept: Vec::new(),
            pending: None,
            applied: Vec::new(),
            last_seq: 0,
            switching: None,
        }
    }
}

/// What an install package asks, beside the bundle (C7, `install-package`).
#[derive(Debug, Clone, Default)]
pub struct Update {
    /// Its position in the organization's queue; a package at or before the last one applied is
    /// ignored.
    pub seq: Option<u64>,
    /// The `migrations` digest the package announces; checked against the bundle when given.
    pub migrations: Option<String>,
    /// The admin who approved more access, when the package carries the approval.
    pub approval: Option<String>,
    /// The destructive migrations the developer confirmed.
    pub confirmed: Vec<String>,
    pub clearances: Vec<TrustEnvelope>,
    /// The bundle digest the package announces; checked when given.
    pub digest: Option<String>,
    /// The package's copy of signature.json, used when the archive carries none.
    pub signature: Option<Vec<u8>>,
    /// The account the deploy came from: the bundle must carry its seal, with an Identity
    /// certificate that proves it (SF6004 otherwise).
    pub publisher: Option<String>,
}

/// What a rollback restores (C7, `rollback-request`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rollback {
    /// Only the code: the target version must expect the same schema.
    CodeOnly,
    /// The data from before the first migration the target does not have; what was written
    /// since is lost.
    BeforeMigration,
}

/// How a request ended, when it was not refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// The version serves. `migrated` lists the migrations applied on the way.
    Live {
        release: Box<Release>,
        migrated: Vec<String>,
    },
    /// The version waits for an admin (SF7007); the live one keeps serving.
    WaitingApproval {
        release: Box<Release>,
        added: Vec<String>,
    },
    /// This exact version already serves.
    AlreadyLive,
    /// The package was already applied (its `seq` is not after the last one).
    Skipped,
}

/// The versions of one app: `root` holds `releases/`, `restore/`, `state.json` and
/// `history.ndjson`; `db_dir` is the app's databases (`data/db`).
pub struct Installer {
    root: PathBuf,
    db_dir: PathBuf,
    state: State,
}

fn now_text(now: DateTime<Utc>) -> String {
    now.to_rfc3339_opts(SecondsFormat::Secs, true)
}

impl Installer {
    /// Opens the installer of an app, and finishes backwards a switch that a crash cut short:
    /// an install that did not finish puts the data back as it was and keeps the old version.
    ///
    /// # Errors
    /// When the folders cannot be made or `state.json` is unreadable.
    pub fn open(root: &Path, db_dir: &Path, now: DateTime<Utc>) -> Result<Self, Refusal> {
        for dir in ["releases", "restore"] {
            fs::create_dir_all(root.join(dir))
                .map_err(|e| Refusal::io("create the install folder", &e))?;
        }
        let path = root.join("state.json");
        let state = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| {
                Refusal::new("SF7009", "The install state is unreadable.").detail(e.to_string())
            })?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => State::default(),
            Err(e) => return Err(Refusal::io("read the install state", &e)),
        };
        let mut installer = Self {
            root: root.to_path_buf(),
            db_dir: db_dir.to_path_buf(),
            state,
        };
        if let Some(switching) = installer.state.switching.take() {
            if !switching.rollback {
                let point = installer.root.join("restore").join(&switching.to);
                if point.is_dir() {
                    data::restore(&point, &installer.db_dir)?;
                }
            }
            installer.save()?;
            installer.log(
                now,
                "interrupted",
                &switching.to,
                json!({ "rollback": switching.rollback }),
            );
        }
        Ok(installer)
    }

    /// The versions of the app, for `status`.
    #[must_use]
    pub fn state(&self) -> &State {
        &self.state
    }

    /// Where the live version is unpacked, for the server to start it.
    #[must_use]
    pub fn current_dir(&self) -> Option<PathBuf> {
        self.state.current.as_ref().map(|r| self.release_dir(r))
    }

    fn release_dir(&self, release: &Release) -> PathBuf {
        self.root.join("releases").join(release.key())
    }

    fn point_dir(&self, release: &Release) -> PathBuf {
        self.root.join("restore").join(release.key())
    }

    /// Receives a sealed bundle (`.sfb`) and installs it, or keeps it waiting for an admin.
    ///
    /// # Errors
    /// The refusal of C7 or C9, with its code; the live version keeps serving.
    pub fn receive(
        &mut self,
        sfb: &Path,
        update: &Update,
        policy: &Policy,
        runtime: &mut dyn Runtime,
        now: DateTime<Utc>,
    ) -> Result<Outcome, Refusal> {
        if let Some(seq) = update.seq
            && seq <= self.state.last_seq
        {
            return Ok(Outcome::Skipped);
        }
        let files = sf_bundle::read_sfb(sfb).map_err(|e| {
            Refusal::new("SF6003", "The bundle cannot be read.").detail(e.to_string())
        })?;
        let parsed = release::parse(&files)?;
        if let Some(expected) = &update.digest
            && *expected != parsed.digest
        {
            return Err(Refusal::new(
                "SF6003",
                "The bundle is not the one the package announced.",
            ));
        }
        let permissions = release::permissions(&parsed.manifest);
        let ids: Vec<String> = permissions.keys().cloned().collect();
        let verified = seal::verify(
            &parsed.digest,
            files
                .get(sf_bundle::BUNDLE_SIGNATURE)
                .or(update.signature.as_ref())
                .map(Vec::as_slice),
            &Asks {
                app_id: &parsed.app_id,
                version: &parsed.version,
                permissions: &ids,
            },
            &update.clearances,
            policy,
            now,
        )?;
        if let Some(account) = &update.publisher
            && verified.publisher.as_ref().map(|p| &p.account) != Some(account)
        {
            return Err(Refusal::new(
                "SF6004",
                "The seal of the developer who deploys is missing, or their certificate expired.",
            ));
        }
        if let Some(expected) = &update.migrations
            && *expected != release::migrations_digest(&parsed.migrations)?
        {
            return Err(Refusal::new(
                "SF7009",
                "The migrations of the bundle are not the ones the package announced.",
            ));
        }
        if let Some(current) = &self.state.current {
            if current.digest == parsed.digest {
                self.state.last_seq = update.seq.unwrap_or(self.state.last_seq);
                self.save()?;
                return Ok(Outcome::AlreadyLive);
            }
            if current.app_id != parsed.app_id {
                return Err(Refusal::new(
                    "SF7009",
                    format!(
                        "This place runs {}; {} is another app.",
                        current.app_id, parsed.app_id
                    ),
                ));
            }
            if semver::compare(&parsed.version, &current.version).is_le() {
                return Err(Refusal::new(
                    "SF7009",
                    format!(
                        "{} is not newer than the live {}: going back is a rollback.",
                        parsed.version, current.version
                    ),
                ));
            }
        }
        let destructive = check_migrations(
            &self.state.applied,
            &parsed.migrations,
            &files,
            &update.confirmed,
        )?;
        let release = Release {
            digest: parsed.digest.clone(),
            app_id: parsed.app_id.clone(),
            version: parsed.version.clone(),
            distribution: verified.distribution,
            sealed_by: verified.sealed_by,
            trust_level: verified.level,
            trust_note: verified.level_note.map(str::to_owned),
            relies: verified.relies,
            publisher: verified.publisher,
            developer: verified.developer,
            approved_at: None,
            partner: verified.partner,
            expires_at: verified.expires_at,
            built_at: verified.built_at,
            migrations: parsed.migrations.clone(),
            permissions,
            bridges: parsed
                .manifest
                .get("bridges")
                .cloned()
                .unwrap_or(Value::Null),
            received_at: now_text(now),
            live_since: None,
            restore_point: None,
            destructive,
        };
        self.unpack(&release, &files)?;
        let added = match &self.state.current {
            Some(current) => release::added_access(
                &current.permissions,
                &current.bridges,
                &release.permissions,
                &release.bridges,
            ),
            // The first install of an app is approved when the admin installs it.
            None => Vec::new(),
        };
        // A promise of the live version that this one breaks (an action gone, an input stricter,
        // an output or an event giving less, a Bridge changed): an admin decides, as for access,
        // and as for what they gave to a setting that this version no longer takes.
        let mut added = added;
        added.extend(self.broken_promises(&parsed.manifest));
        if self.state.current.is_some() {
            added.extend(runtime.lost_settings(&parsed.manifest));
        }
        if !added.is_empty() && update.approval.is_none() {
            if let Some(old) = self.state.pending.take() {
                self.log(
                    now,
                    "superseded",
                    &old.release.version,
                    json!({ "digest": old.release.digest }),
                );
            }
            self.state.pending = Some(Pending {
                release: release.clone(),
                added: added.clone(),
                confirmed: update.confirmed.clone(),
                seq: update.seq,
            });
            self.state.last_seq = update.seq.unwrap_or(self.state.last_seq);
            self.save()?;
            self.log(
                now,
                "waiting-approval",
                &release.version,
                json!({ "digest": release.digest, "added": added }),
            );
            return Ok(Outcome::WaitingApproval {
                release: Box::new(release),
                added,
            });
        }
        let outcome = self.activate(release, runtime, now, update.approval.as_deref())?;
        self.state.last_seq = update.seq.unwrap_or(self.state.last_seq);
        self.save()?;
        Ok(outcome)
    }

    /// An admin approves the version waiting for more access: it installs now, unless something
    /// it stands on was revoked, or it expired, while it waited.
    ///
    /// # Errors
    /// When nothing waits, the version may no longer go live, or the install fails (the live
    /// version keeps serving).
    pub fn approve(
        &mut self,
        by: &str,
        policy: &Policy,
        runtime: &mut dyn Runtime,
        now: DateTime<Utc>,
    ) -> Result<Outcome, Refusal> {
        let pending = self
            .state
            .pending
            .clone()
            .ok_or_else(|| Refusal::new("SF7009", "No version is waiting for an approval."))?;
        still_good(&pending.release, policy, now)?;
        let outcome = self.activate(pending.release, runtime, now, Some(by))?;
        self.state.pending = None;
        self.save()?;
        Ok(outcome)
    }

    /// An admin refuses the version waiting for more access: it is dropped.
    ///
    /// # Errors
    /// When nothing waits or the state cannot be written.
    pub fn decline(&mut self, by: &str, now: DateTime<Utc>) -> Result<(), Refusal> {
        let pending = self
            .state
            .pending
            .take()
            .ok_or_else(|| Refusal::new("SF7009", "No version is waiting for an approval."))?;
        self.save()?;
        self.log(
            now,
            "declined",
            &pending.release.version,
            json!({ "by": by }),
        );
        Ok(())
    }

    /// Goes back to a kept version (by version or digest), without rebuilding. If it expects an
    /// older schema, only [`Rollback::BeforeMigration`] goes, by restoring the point taken before
    /// the first migration it lacks (SF7008 otherwise, with what would be lost). Never to a
    /// version that was revoked (SF6005).
    ///
    /// # Errors
    /// The refusal, with its code; on SF7008 and SF7009 before the switch, nothing changed.
    pub fn rollback(
        &mut self,
        to: &str,
        restore: Rollback,
        policy: &Policy,
        runtime: &mut dyn Runtime,
        now: DateTime<Utc>,
    ) -> Result<Outcome, Refusal> {
        let current =
            self.state.current.clone().ok_or_else(|| {
                Refusal::new("SF7009", "No version is live: nothing to roll back.")
            })?;
        let position = self
            .state
            .kept
            .iter()
            .position(|r| r.version == to || r.digest == to)
            .ok_or_else(|| {
                Refusal::new(
                    "SF7009",
                    format!("The server does not keep the version {to}."),
                )
            })?;
        let target = self
            .state
            .kept
            .get(position)
            .cloned()
            .ok_or_else(|| Refusal::new("SF7009", "The version vanished."))?;
        still_good(&target, policy, now)?;
        let applied = self.state.applied.clone();
        if !applied.starts_with(&target.migrations) {
            return Err(Refusal::new(
                "SF7009",
                format!(
                    "{} expects migrations the live data never had: it cannot come back.",
                    target.version
                ),
            ));
        }
        let lost: Vec<&MigrationRef> = applied
            .get(target.migrations.len()..)
            .unwrap_or_default()
            .iter()
            .collect();
        // Migrations that only add leave a schema the older code still runs on (D-054): going
        // back is a code switch. Over a confirmed destructive one, only the restore point goes.
        let destructive: Vec<&str> = lost
            .iter()
            .filter(|m| {
                std::iter::once(&current)
                    .chain(self.state.kept.iter())
                    .any(|r| r.destructive.contains(&m.name))
            })
            .map(|m| m.name.as_str())
            .collect();
        let restore_wanted = restore == Rollback::BeforeMigration && !lost.is_empty();
        if !restore_wanted && !destructive.is_empty() {
            let mut refusal = Refusal::new(
                "SF7008",
                format!(
                    "{} cannot run on what a destructive migration left: going back needs the data from before it, and what was written since is lost. Ask again with restore before-migration.",
                    target.version
                ),
            );
            refusal.details = destructive.iter().map(|m| format!("undoes {m}")).collect();
            return Err(refusal);
        }
        let point = match lost.first() {
            Some(first) if restore_wanted => {
                let owner = std::iter::once(&current)
                    .chain(self.state.kept.iter())
                    .find(|r| {
                        r.restore_point
                            .as_ref()
                            .is_some_and(|p| p.before == first.name)
                    })
                    .ok_or_else(|| {
                        Refusal::new(
                            "SF7009",
                            format!("No restore point from before {} is kept.", first.name),
                        )
                    })?;
                Some(self.point_dir(owner))
            }
            _ => None,
        };
        self.state.switching = Some(Switching {
            to: target.key().to_owned(),
            rollback: true,
        });
        self.save()?;
        let switched = (|| {
            runtime
                .pause()
                .map_err(|e| Refusal::new("SF7009", "The app could not be stopped.").detail(e))?;
            if let Some(point) = &point {
                data::restore(point, &self.db_dir)?;
            }
            runtime
                .resume(&self.release_dir(&target), &target)
                .map_err(|e| {
                    Refusal::new("SF7009", format!("{} could not start.", target.version)).detail(e)
                })
        })();
        self.state.switching = None;
        if let Err(refusal) = switched {
            // The data may already be the older one: serve the version that matches it best.
            let back = if point.is_some() { &target } else { &current };
            let _restarted = runtime.resume(&self.release_dir(back), back);
            self.save()?;
            self.log(
                now,
                "rollback-failed",
                &target.version,
                json!({ "code": refusal.code }),
            );
            return Err(refusal);
        }
        let mut live = target;
        live.live_since = Some(now_text(now));
        if point.is_some() {
            self.state.applied.clone_from(&live.migrations);
        }
        self.state.kept.remove(position);
        self.state.kept.insert(0, current);
        self.state.current = Some(live.clone());
        self.save()?;
        self.log(
            now,
            "rollback",
            &live.version,
            json!({ "digest": live.digest, "restored": point.is_some() }),
        );
        Ok(Outcome::Live {
            release: Box::new(live),
            migrated: Vec::new(),
        })
    }

    /// Switches to `release`: stops the app, takes a restore point if migrations come, opens the
    /// data on the new version. A failure puts the data back and restarts the old version.
    fn activate(
        &mut self,
        mut release: Release,
        runtime: &mut dyn Runtime,
        now: DateTime<Utc>,
        approved_by: Option<&str>,
    ) -> Result<Outcome, Refusal> {
        let base_len = self.state.applied.len();
        let first_new = release.migrations.get(base_len).map(|m| m.name.clone());
        self.state.switching = Some(Switching {
            to: release.key().to_owned(),
            rollback: false,
        });
        self.save()?;
        runtime
            .pause()
            .map_err(|e| Refusal::new("SF7009", "The app could not be stopped.").detail(e))?;
        release.approved_at = match &self.state.current {
            Some(current) if approved_by.is_none() => current.approved_at.clone(),
            _ => Some(now_text(now)),
        };
        let point = self.point_dir(&release);
        if let Some(before) = first_new {
            if let Err(refusal) = data::snapshot(&self.db_dir, &point) {
                self.state.switching = None;
                self.resume_current(runtime);
                self.save()?;
                return Err(refusal);
            }
            release.restore_point = Some(RestorePoint {
                before,
                taken_at: now_text(now),
            });
        }
        match runtime.resume(&self.release_dir(&release), &release) {
            Ok(migrated) => {
                release.live_since = Some(now_text(now));
                if let Some(old) = self.state.current.take() {
                    self.state.kept.insert(0, old);
                }
                self.state.applied.clone_from(&release.migrations);
                self.state.current = Some(release.clone());
                self.state.switching = None;
                if self
                    .state
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.release.digest == release.digest)
                {
                    self.state.pending = None;
                }
                self.prune(&runtime.in_use());
                self.save()?;
                self.log(
                    now,
                    "live",
                    &release.version,
                    json!({ "digest": release.digest, "migrated": migrated, "approvedBy": approved_by }),
                );
                Ok(Outcome::Live {
                    release: Box::new(release),
                    migrated,
                })
            }
            Err(error) => {
                let _paused = runtime.pause();
                if release.restore_point.is_some() {
                    data::restore(&point, &self.db_dir)?;
                }
                self.state.switching = None;
                self.resume_current(runtime);
                self.save()?;
                self.log(
                    now,
                    "failed",
                    &release.version,
                    json!({ "digest": release.digest, "error": error }),
                );
                Err(Refusal::new(
                    "SF7009",
                    format!(
                        "{} failed to install; the previous version still serves.",
                        release.version
                    ),
                )
                .detail(error))
            }
        }
    }

    fn resume_current(&self, runtime: &mut dyn Runtime) {
        if let (Some(dir), Some(current)) = (self.current_dir(), &self.state.current) {
            let _restarted = runtime.resume(&dir, current);
        }
    }

    /// Keeps the live version and the newest kept ones, [`KEPT_RELEASES`] in all, and those of
    /// `in_use`; the others leave with their restore points.
    fn prune(&mut self, in_use: &[String]) {
        let keep = KEPT_RELEASES.saturating_sub(1);
        if self.state.kept.len() <= keep {
            return;
        }
        for release in self.state.kept.split_off(keep) {
            if in_use.contains(&release.digest) {
                self.state.kept.push(release);
                continue;
            }
            let _removed = fs::remove_dir_all(self.release_dir(&release));
            let _removed = fs::remove_dir_all(self.point_dir(&release));
        }
    }

    /// What the new manifest breaks of the live version's (sf-migrate, SF2004 to SF2008), one line
    /// each: `SF2004 deal.create: ...`. Nothing when nothing is live or its manifest is unreadable
    /// (a release unpacked before manifests were kept counts as no promise).
    fn broken_promises(&self, next: &Value) -> Vec<String> {
        let Some(current) = &self.state.current else {
            return Vec::new();
        };
        let Some(previous) = std::fs::read(self.release_dir(current).join("manifest.json"))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            return Vec::new();
        };
        sf_migrate::contracts::compare(&previous, next)
            .into_iter()
            .map(|b| format!("{} {}: {}", b.code, b.subject, b.message))
            .collect()
    }

    /// Unpacks the bundle into `releases/<digest>/`, beside then renamed: a folder there is
    /// always whole.
    fn unpack(&self, release: &Release, files: &sf_bundle::Files) -> Result<(), Refusal> {
        let dir = self.release_dir(release);
        if dir.is_dir() {
            return Ok(());
        }
        let partial = self
            .root
            .join("releases")
            .join(format!("{}.partial", release.key()));
        if partial.exists() {
            fs::remove_dir_all(&partial).map_err(|e| Refusal::io("clear a partial unpack", &e))?;
        }
        for (path, bytes) in files {
            let target = partial.join(path);
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent).map_err(|e| Refusal::io("unpack the bundle", &e))?;
            }
            fs::write(&target, bytes).map_err(|e| Refusal::io("unpack the bundle", &e))?;
        }
        fs::rename(&partial, &dir).map_err(|e| Refusal::io("unpack the bundle", &e))?;
        data::sync_dir(&self.root.join("releases"));
        Ok(())
    }

    /// Writes `state.json` beside, syncs it, then renames it over the old one.
    fn save(&self) -> Result<(), Refusal> {
        let path = self.root.join("state.json");
        let beside = self.root.join("state.json.next");
        let text = serde_json::to_vec_pretty(&self.state).map_err(|e| {
            Refusal::new("SF7009", "The install state cannot be written.").detail(e.to_string())
        })?;
        let mut file =
            fs::File::create(&beside).map_err(|e| Refusal::io("write the install state", &e))?;
        file.write_all(&text)
            .map_err(|e| Refusal::io("write the install state", &e))?;
        file.sync_all()
            .map_err(|e| Refusal::io("write the install state", &e))?;
        fs::rename(&beside, &path).map_err(|e| Refusal::io("write the install state", &e))?;
        data::sync_dir(&self.root);
        Ok(())
    }

    /// Adds a line to `history.ndjson`. Best effort: the state is the truth, the history the
    /// story.
    fn log(&self, now: DateTime<Utc>, action: &str, version: &str, extra: Value) {
        let mut line = json!({ "at": now_text(now), "action": action, "version": version });
        if let (Some(line), Value::Object(extra)) = (line.as_object_mut(), extra) {
            line.extend(extra.into_iter().filter(|(_, v)| !v.is_null()));
        }
        if let Ok(mut file) = fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.root.join("history.ndjson"))
        {
            let _written = writeln!(file, "{line}");
        }
    }

    /// What `next`, a revocation list just taken, takes down of the live version that `held`, the
    /// one before, did not. `stopped`: it brings a stop order against the live version, told even
    /// when that was revoked already. The history says why it was revoked.
    pub fn flag_revoked(
        &self,
        held: &[Revocation],
        next: &[Revocation],
        stopped: bool,
        now: DateTime<Utc>,
    ) -> Option<(String, Revocation)> {
        let live = self.state.current.as_ref()?;
        let entry = revocation_of(live, next)?;
        if !stopped && revocation_of(live, held).is_some() {
            return None;
        }
        self.log(
            now,
            "revoked",
            &live.version,
            json!({
                "digest": live.digest,
                "kind": entry.kind,
                "subject": entry.subject,
                "reason": entry.reason,
            }),
        );
        Some((live.version.clone(), entry.clone()))
    }

    /// Keeps in the history that someone paused the live version, or let it run again.
    pub fn note_pause(&self, action: &str, about: Value, now: DateTime<Utc>) {
        if let Some(live) = &self.state.current {
            self.log(now, action, &live.version, about);
        }
    }

    /// The history, oldest first.
    #[must_use]
    pub fn history(&self) -> Vec<Value> {
        fs::read_to_string(self.root.join("history.ndjson"))
            .map(|text| {
                text.lines()
                    .filter_map(|l| serde_json::from_str(l).ok())
                    .collect()
            })
            .unwrap_or_default()
    }
}

/// The migrations `next` adds to `base`, when `next` keeps every one of `base`, same name and
/// content, in the same order. A migration changed or removed after it ran is refused: the data
/// would no longer match the code.
fn extends<'a>(
    base: &[MigrationRef],
    next: &'a [MigrationRef],
) -> Result<&'a [MigrationRef], Refusal> {
    for (index, old) in base.iter().enumerate() {
        match next.get(index) {
            Some(new) if new == old => {}
            Some(new) if new.name == old.name => {
                return Err(Refusal::new(
                    "SF7009",
                    format!(
                        "The migration {} changed after it ran: write a new migration instead.",
                        old.name
                    ),
                ));
            }
            _ => {
                return Err(Refusal::new(
                    "SF7009",
                    format!(
                        "The migration {} ran on this server but is missing from the new version.",
                        old.name
                    ),
                ));
            }
        }
    }
    Ok(next.get(base.len()..).unwrap_or_default())
}

/// Checks the migrations a version brings against the ones that ran (sf-migrate, the rule of
/// automatic updates): a migration that breaks the rule refuses the version (SF1029 to SF1035);
/// one declared destructive needs its confirmation (SF7006). Returns the confirmed destructive
/// ones.
fn check_migrations(
    applied: &[MigrationRef],
    next: &[MigrationRef],
    files: &sf_bundle::Files,
    confirmed: &[String],
) -> Result<Vec<String>, Refusal> {
    let new = extends(applied, next)?;
    let texts: Vec<(String, String)> = next
        .iter()
        .map(|m| {
            let sql = files
                .get(&format!("migrations/{}", m.name))
                .map(|b| String::from_utf8_lossy(b).into_owned())
                .unwrap_or_default();
            (m.name.clone(), sql)
        })
        .collect();
    let (ran, pending) = texts.split_at(next.len().saturating_sub(new.len()));
    let report =
        sf_migrate::check_update(&as_migrations(ran), &as_migrations(pending)).map_err(|e| {
            Refusal::new("SF7009", "The migrations could not be checked.").detail(e.to_string())
        })?;
    if report.verdict() == sf_migrate::Verdict::Refused {
        let errors: Vec<(&str, &sf_migrate::Finding)> = report
            .files
            .iter()
            .flat_map(|f| f.findings.iter().map(move |x| (f.name.as_str(), x)))
            .filter(|(_, x)| sf_migrate::codes::is_error(x.code))
            .collect();
        let code = errors.first().map_or("SF7009", |(_, x)| x.code);
        let mut refusal = Refusal::new(
            code,
            "A migration of this version would break the data the previous version reads.",
        );
        refusal.details = errors
            .iter()
            .map(|(name, x)| format!("{name}: {}", x.message))
            .collect();
        return Err(refusal);
    }
    let mut destructive = Vec::new();
    let mut unconfirmed = Vec::new();
    for file in report.files.iter().filter(|f| f.needs_confirmation()) {
        if confirmed.contains(&file.name) {
            destructive.push(file.name.clone());
        } else {
            unconfirmed.push(format!("{}: {}", file.name, file.effects.join(", ")));
        }
    }
    if !unconfirmed.is_empty() {
        let mut refusal =
            Refusal::new("SF7006", "A destructive migration needs your confirmation.");
        refusal.details = unconfirmed;
        return Err(refusal);
    }
    Ok(destructive)
}

fn as_migrations(list: &[(String, String)]) -> Vec<sf_migrate::Migration<'_>> {
    list.iter()
        .map(|(name, sql)| sf_migrate::Migration { name, sql })
        .collect()
}
