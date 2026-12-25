//! What an installed server trusts, as it changes while it runs: the root and Organization of its
//! configuration, then Forgeron's revocation list, the developer mode and the admins' choices,
//! kept in `trust.json` of the state folder (written beside, then renamed).
//!
//! The list is checked against the root when it arrives (`sf_install::revocations`). On a
//! restart it is read back as it was accepted: a key past its dates does not bring back what was
//! revoked.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sf_contract::revocations::{Revocation, Revocations};
use sf_contract::stop_order::StopOrder;
use sf_core::access::ids::ulid;
use sf_install::pause::{self, AppPause, OwnPause};
use sf_install::{Policy, Refusal, Release, revocations};

/// The state kept on disk.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Kept {
    revocations: Option<Revocations>,
    /// Forgeron's stop orders in force (`sf_install::pause`).
    orders: Vec<StopOrder>,
    /// What the server's operator decided of an app's pause, by label.
    pauses: BTreeMap<String, OwnPause>,
    /// `None`: as the configuration says.
    developer_mode: Option<Changed>,
    only_trusted: Option<Changed>,
    official_builds_only: Option<Changed>,
    isolation: Option<Isolation>,
    /// Which of the organization's instances this server is, made at its first start.
    instance: Option<String>,
}

/// Isolation mode, as someone last set it, and the exceptional permissions it still opens.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Isolation {
    allow: BTreeSet<String>,
    #[serde(flatten)]
    changed: Changed,
}

/// A setting someone changed.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Changed {
    on: bool,
    by: String,
    at: String,
}

impl Changed {
    fn new(on: bool, by: &str, now: DateTime<Utc>) -> Self {
        Self {
            on,
            by: by.to_owned(),
            at: now.to_rfc3339_opts(SecondsFormat::Secs, true),
        }
    }
}

/// `inst_` and a ULID.
fn new_instance_id() -> Result<String, std::io::Error> {
    let mut random = [0; 10];
    getrandom::fill(&mut random).map_err(std::io::Error::other)?;
    let millis =
        u64::try_from(DateTime::<Utc>::from(std::time::SystemTime::now()).timestamp_millis())
            .unwrap_or_default();
    Ok(format!("inst_{}", ulid(millis, random)))
}

/// A setting an admin or the operator changes while the server runs.
#[derive(Debug, Clone, Copy)]
pub(crate) enum Setting {
    DeveloperMode,
    OnlyTrusted,
    OfficialBuildsOnly,
}

pub(crate) struct ServerTrust {
    configured: Policy,
    path: PathBuf,
    kept: RwLock<Kept>,
}

impl ServerTrust {
    /// What the server trusts: `configured`, and what `state_dir` kept since. A server whose
    /// configuration does not say which instance it is makes its own id, once.
    pub(crate) fn open(configured: Policy, state_dir: &Path) -> Result<Self, std::io::Error> {
        let path = state_dir.join("trust.json");
        let kept = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(std::io::Error::other)?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Kept::default(),
            Err(e) => return Err(e),
        };
        let made = configured.instance.is_none() && kept.instance.is_none();
        let trust = Self {
            configured,
            path,
            kept: RwLock::new(kept),
        };
        if made {
            let instance = new_instance_id()?;
            trust
                .change(|kept| {
                    kept.instance = Some(instance);
                    Ok(())
                })
                .map_err(std::io::Error::other)?;
        }
        Ok(trust)
    }

    fn kept(&self) -> Kept {
        match self.kept.read() {
            Ok(kept) => kept.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    /// The policy to check a version against, now.
    pub(crate) fn policy(&self) -> Policy {
        let kept = self.kept();
        let mut policy = self.configured.clone();
        if let Some(list) = &kept.revocations {
            policy.revoked.extend(Policy::revoked_from(list));
            policy.stolen_since = Policy::stolen_from(list);
        }
        let set = |to: &mut bool, change: &Option<Changed>| {
            if let Some(change) = change {
                *to = change.on;
            }
        };
        set(&mut policy.developer_mode, &kept.developer_mode);
        set(&mut policy.only_trusted, &kept.only_trusted);
        set(&mut policy.official_builds_only, &kept.official_builds_only);
        if let Some(isolation) = kept.isolation {
            policy.isolation = isolation.changed.on.then_some(isolation.allow);
        }
        if policy.instance.is_none() {
            policy.instance = kept.instance;
        }
        policy
    }

    /// The revocation list held, `None` before the first one.
    pub(crate) fn list(&self) -> Option<Revocations> {
        self.kept().revocations
    }

    /// Turns isolation mode on or off, for `by`.
    ///
    /// # Errors
    /// SF7009 when it cannot be kept.
    pub(crate) fn isolate(
        &self,
        on: bool,
        allow: BTreeSet<String>,
        by: &str,
        now: DateTime<Utc>,
    ) -> Result<(), Refusal> {
        self.change(|kept| {
            kept.isolation = Some(Isolation {
                allow,
                changed: Changed::new(on, by, now),
            });
            Ok(())
        })
    }

    /// What Forgeron revoked, as the held list says it.
    pub(crate) fn revoked(&self) -> Vec<Revocation> {
        self.kept().revocations.map_or_else(Vec::new, |l| l.entries)
    }

    /// The pause of the app at `label`, whose live version is `live`: now, or later (`false`)
    /// while its owner runs it in spite of an order.
    pub(crate) fn pause(
        &self,
        label: &str,
        live: &Release,
        now: DateTime<Utc>,
    ) -> Option<(bool, AppPause)> {
        let kept = self.kept();
        let own = kept.pauses.get(label).cloned().unwrap_or_default();
        let stops = pause::stops_of(live, &kept.orders, &self.configured.root);
        pause::pause_of(&stops, &own, now)
    }

    /// The stop orders of Forgeron that name `live`.
    pub(crate) fn stops(&self, live: &Release) -> BTreeSet<String> {
        pause::stops_of(live, &self.kept().orders, &self.configured.root)
            .iter()
            .map(|o| o.id.to_string())
            .collect()
    }

    /// Pauses the app at `label` (`paused`), or lets it run again.
    ///
    /// # Errors
    /// SF6005 when it may not, SF7009 when it cannot be kept.
    pub(crate) fn decide_pause(
        &self,
        label: &str,
        live: &Release,
        paused: bool,
        message: Option<String>,
        now: DateTime<Utc>,
    ) -> Result<(), Refusal> {
        self.change(|kept| {
            let stops = pause::stops_of(live, &kept.orders, &self.configured.root);
            let own = kept.pauses.get(label).cloned().unwrap_or_default();
            let next = pause::decide(live, &stops, &own, paused, message, now)
                .map_err(|why| Refusal::new("SF6005", why))?;
            kept.pauses.insert(label.to_owned(), next);
            Ok(())
        })
    }

    /// Forgets what was decided of the app at `label`: it left the server.
    pub(crate) fn forget_pause(&self, label: &str) -> Result<(), Refusal> {
        if !self.kept().pauses.contains_key(label) {
            return Ok(());
        }
        self.change(|kept| {
            kept.pauses.remove(label);
            Ok(())
        })
    }

    /// Takes a newer revocation list. Gives its sequence, and the entries held before it.
    ///
    /// # Errors
    /// The refusal of [`revocations::accept`], or SF7009 when it cannot be kept.
    pub(crate) fn receive(
        &self,
        envelope: &Value,
        now: DateTime<Utc>,
    ) -> Result<(u64, Vec<Revocation>), Refusal> {
        self.change(|kept| {
            let held = kept.revocations.take();
            let sequence = held.as_ref().map_or(0, |l| l.sequence.get());
            let root = &self.configured.root;
            let accepted = revocations::accept(envelope, root, sequence, &kept.orders, now)?;
            let next = accepted.list.sequence.get();
            kept.revocations = Some(accepted.list);
            kept.orders = accepted.orders;
            Ok((next, held.map_or_else(Vec::new, |l| l.entries)))
        })
    }

    /// Turns a setting on or off, for `by`.
    ///
    /// # Errors
    /// SF7009 when it cannot be kept.
    pub(crate) fn set(
        &self,
        setting: Setting,
        on: bool,
        by: &str,
        now: DateTime<Utc>,
    ) -> Result<(), Refusal> {
        self.change(|kept| {
            let slot = match setting {
                Setting::DeveloperMode => &mut kept.developer_mode,
                Setting::OnlyTrusted => &mut kept.only_trusted,
                Setting::OfficialBuildsOnly => &mut kept.official_builds_only,
            };
            *slot = Some(Changed::new(on, by, now));
            Ok(())
        })
    }

    /// Runs `work` on a copy, writes it, then puts it in place: a refusal changes nothing.
    fn change<T>(&self, work: impl FnOnce(&mut Kept) -> Result<T, Refusal>) -> Result<T, Refusal> {
        let mut held = match self.kept.write() {
            Ok(guard) => guard,
            Err(poisoned) => poisoned.into_inner(),
        };
        let mut next = held.clone();
        let done = work(&mut next)?;
        let text = serde_json::to_vec_pretty(&next).map_err(|e| {
            Refusal::new("SF7009", "What the server trusts cannot be written.")
                .detail(e.to_string())
        })?;
        let beside = self.path.with_extension("json.next");
        let write = || {
            let mut file = std::fs::File::create(&beside)?;
            std::io::Write::write_all(&mut file, &text)?;
            file.sync_all()?;
            std::fs::rename(&beside, &self.path)
        };
        write().map_err(|e| Refusal::io("keep what it trusts", &e))?;
        *held = next;
        Ok(done)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn configured() -> Policy {
        let root = json!({
            "format": "stackforge.trust-root/1",
            "version": 1,
            "issuedAt": "2026-01-01T00:00:00Z",
            "expiresAt": "2099-01-01T00:00:00Z",
            "authorities": [{
                "id": "acme-root",
                "role": "organization",
                "owner": "acme",
                "key": {
                    "alg": "ed25519",
                    "spki": sf_install::seal::ed25519_spki(
                        &ed25519_dalek::SigningKey::from_bytes(&[7; 32]).verifying_key(),
                    ),
                },
                "validFrom": "2026-01-01T00:00:00Z"
            }],
            "logs": []
        });
        Policy {
            root: serde_json::from_value(root).unwrap(),
            revoked: BTreeSet::new(),
            stolen_since: std::collections::BTreeMap::new(),
            organization: "acme".into(),
            instance: None,
            developer_mode: false,
            only_trusted: false,
            official_builds_only: false,
            isolation: None,
        }
    }

    fn folder(name: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("sf-serve-trust-{name}-{}", std::process::id()));
        let _fresh = std::fs::remove_dir_all(&dir).is_ok();
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_server_keeps_the_id_it_made() {
        let dir = folder("instance");
        let first = ServerTrust::open(configured(), &dir).unwrap().policy();
        let id = first.instance.unwrap();
        assert!(id.starts_with("inst_") && id.len() == 31, "{id}");
        let again = ServerTrust::open(configured(), &dir).unwrap().policy();
        assert_eq!(again.instance, Some(id));
        // The configuration wins.
        let mut named = configured();
        named.instance = Some("inst_01JFXAAAAAAAAAAAAAAAAAANST".into());
        let named = ServerTrust::open(named, &dir).unwrap().policy();
        assert_eq!(
            named.instance.as_deref(),
            Some("inst_01JFXAAAAAAAAAAAAAAAAAANST")
        );
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn isolation_mode_survives_a_restart_and_goes_off() {
        let dir = folder("isolation");
        let now: DateTime<Utc> = "2026-12-24T09:00:00Z".parse().unwrap();
        let trust = ServerTrust::open(configured(), &dir).unwrap();
        assert_eq!(trust.policy().isolation, None);
        let allow = BTreeSet::from(["feature.ai-gateway".to_owned()]);
        trust.isolate(true, allow.clone(), "usr_1", now).unwrap();
        let again = ServerTrust::open(configured(), &dir).unwrap();
        assert_eq!(again.policy().isolation, Some(allow));
        again.isolate(false, BTreeSet::new(), "usr_1", now).unwrap();
        assert_eq!(again.policy().isolation, None);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
