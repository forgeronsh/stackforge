//! The machines of an Organization (`machines.ts` of provider-cloudflare in Rust): programs with
//! an account of their own, what each may do app by app, and their keys. They point at nobody of
//! the directory: a machine stays when the person who made it leaves.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sf_core::access::ids::{MACHINE, MACHINE_KEY, MACHINE_TRUST};
use sf_core::access::machine::{
    KEY_DAYS, KEY_DAYS_MAX, KEYS_PER_MACHINE, MACHINES_MAX, PASS_SECONDS, TRUSTS_PER_MACHINE,
    is_machine_name, key_hint, machine_key,
};

use crate::store::{MemberError, Members, json_list, strings};
use crate::token::{fingerprint, new_id};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS app_level (app TEXT PRIMARY KEY, levels TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS machine (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, disabled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, created_by TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS machine_access (machine TEXT NOT NULL REFERENCES machine(id) ON DELETE CASCADE, app TEXT NOT NULL, levels TEXT NOT NULL, PRIMARY KEY (machine, app));
CREATE TABLE IF NOT EXISTS machine_key (id TEXT PRIMARY KEY, machine TEXT NOT NULL REFERENCES machine(id) ON DELETE CASCADE, key_sha256 TEXT NOT NULL UNIQUE, hint TEXT NOT NULL, created INTEGER NOT NULL, created_by TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER);
CREATE TABLE IF NOT EXISTS machine_trust (id TEXT PRIMARY KEY, machine TEXT NOT NULL REFERENCES machine(id) ON DELETE CASCADE, issuer TEXT NOT NULL, audience TEXT, claims TEXT NOT NULL, pinned TEXT, keys TEXT NOT NULL, created INTEGER NOT NULL, used INTEGER);
CREATE TABLE IF NOT EXISTS machine_pass (id TEXT PRIMARY KEY, trust TEXT NOT NULL REFERENCES machine_trust(id) ON DELETE CASCADE, key_sha256 TEXT NOT NULL UNIQUE, expires INTEGER NOT NULL);
";

/// The last use of a key is written once an hour at most: a busy one would write on each call.
const USED_EVERY_SECONDS: i64 = 60 * 60;
const DAY: i64 = 24 * 60 * 60;

/// Levels by app, named by the first label of its address.
pub type MachineAccess = BTreeMap<String, Vec<String>>;

/// A service whose signed tokens stand for a key. A token is taken when it says every one of
/// `claims`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Trust {
    pub issuer: String,
    /// Whom the tokens are made for, unless it is the address of the Organization.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub audience: Option<String>,
    pub claims: BTreeMap<String, String>,
}

const fn days() -> u32 {
    KEY_DAYS
}

/// One change, as the control plane of Forgeron Cloud takes it too (`MachineChange`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "kebab-case", deny_unknown_fields)]
pub enum MachineChange {
    Create {
        name: String,
        access: MachineAccess,
        #[serde(default = "days")]
        days: u32,
        /// With it, the machine is made without a key.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        trust: Option<Trust>,
    },
    /// The levels in each app named; none takes the app back.
    Access {
        name: String,
        access: MachineAccess,
    },
    Stop {
        name: String,
    },
    Start {
        name: String,
    },
    Remove {
        name: String,
    },
    AddKey {
        name: String,
        #[serde(default = "days")]
        days: u32,
    },
    EndKey {
        name: String,
        key: String,
    },
    Trust {
        name: String,
        trust: Trust,
    },
    EndTrust {
        name: String,
        id: String,
    },
}

impl MachineChange {
    /// The service this change makes a machine trust.
    #[must_use]
    pub const fn trust(&self) -> Option<&Trust> {
        match self {
            Self::Create { trust, .. } => trust.as_ref(),
            Self::Trust { trust, .. } => Some(trust),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MachineView {
    pub id: String,
    pub name: String,
    pub disabled: bool,
    pub created: i64,
    pub access: MachineAccess,
    pub keys: Vec<KeyView>,
    pub trusts: Vec<TrustView>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TrustView {
    pub id: String,
    pub issuer: String,
    pub audience: Option<String>,
    pub claims: BTreeMap<String, String>,
    pub created: i64,
    pub used: Option<i64>,
}

/// What a machine trusts, for the check of a token.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HeldTrust {
    pub id: String,
    pub audience: Option<String>,
    pub claims: BTreeMap<String, String>,
    /// The id of the repository `claims` names, once a token told it.
    pub pinned: Option<String>,
    /// Where the service keeps its keys.
    pub keys: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct KeyView {
    pub id: String,
    pub hint: String,
    pub created: i64,
    pub expires: i64,
    pub used: Option<i64>,
}

/// A key just made: `key` is shown once and kept nowhere.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct NewKey {
    pub id: String,
    pub key: String,
    pub expires: i64,
}

/// The machine a good key names, with its levels in the app asked for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Holder {
    pub id: String,
    pub name: String,
    pub key: String,
    pub levels: Vec<String>,
}

fn claims(json: &str) -> BTreeMap<String, String> {
    serde_json::from_str(json).unwrap_or_default()
}

fn refused<T>(message: String) -> Result<T, MemberError> {
    Err(MemberError::Refused(message))
}

impl Members {
    /// The levels an app's running version has, kept so that a machine is given no other.
    pub(crate) fn keep_levels(&self, app: &str, levels: &[String]) -> Result<(), MemberError> {
        self.conn.execute(
            "INSERT INTO app_level (app, levels) VALUES (?1, ?2) ON CONFLICT (app) DO UPDATE SET levels = excluded.levels",
            params![app, json_list(levels)],
        )?;
        Ok(())
    }

    /// The app left the server: another one at the same address is not given to its machines.
    ///
    /// # Errors
    /// When the store fails.
    pub fn forget_app_of_machines(&self, app: &str) -> Result<(), MemberError> {
        for table in ["machine_access", "app_level"] {
            self.conn
                .execute(&format!("DELETE FROM {table} WHERE app = ?1"), params![app])?;
        }
        Ok(())
    }

    fn levels_known(&self, app: &str) -> Result<Option<Vec<String>>, MemberError> {
        let levels: Option<String> = self
            .conn
            .query_row(
                "SELECT levels FROM app_level WHERE app = ?1",
                params![app],
                |row| row.get(0),
            )
            .optional()?;
        Ok(levels.map(|l| strings(&l)))
    }

    fn machine_id(&self, name: &str) -> Result<String, MemberError> {
        self.conn
            .query_row(
                "SELECT id FROM machine WHERE name = ?1",
                params![name],
                |row| row.get(0),
            )
            .optional()?
            .map_or_else(|| refused(format!("There is no machine {name}.")), Ok)
    }

    /// Every machine, by name.
    ///
    /// # Errors
    /// When the store fails.
    pub fn machines(&self) -> Result<Vec<MachineView>, MemberError> {
        let mut machines = self
            .conn
            .prepare("SELECT id, name, disabled, created FROM machine ORDER BY name")?;
        let mut access = self
            .conn
            .prepare("SELECT app, levels FROM machine_access WHERE machine = ?1 ORDER BY app")?;
        let mut keys = self.conn.prepare(
            "SELECT id, hint, created, expires, used FROM machine_key WHERE machine = ?1 ORDER BY created, id",
        )?;
        let mut trusts = self.conn.prepare(
            "SELECT id, issuer, audience, claims, created, used FROM machine_trust WHERE machine = ?1 ORDER BY created, id",
        )?;
        let mut views: Vec<MachineView> = machines
            .query_map([], |row| {
                Ok(MachineView {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    disabled: row.get(2)?,
                    created: row.get(3)?,
                    access: MachineAccess::new(),
                    keys: Vec::new(),
                    trusts: Vec::new(),
                })
            })?
            .collect::<Result<_, _>>()?;
        for view in &mut views {
            view.access = access
                .query_map(params![view.id], |row| {
                    Ok((row.get(0)?, strings(&row.get::<_, String>(1)?)))
                })?
                .collect::<Result<_, _>>()?;
            view.keys = keys
                .query_map(params![view.id], |row| {
                    Ok(KeyView {
                        id: row.get(0)?,
                        hint: row.get(1)?,
                        created: row.get(2)?,
                        expires: row.get(3)?,
                        used: row.get(4)?,
                    })
                })?
                .collect::<Result<_, _>>()?;
            view.trusts = trusts
                .query_map(params![view.id], |row| {
                    Ok(TrustView {
                        id: row.get(0)?,
                        issuer: row.get(1)?,
                        audience: row.get(2)?,
                        claims: claims(&row.get::<_, String>(3)?),
                        created: row.get(4)?,
                        used: row.get(5)?,
                    })
                })?
                .collect::<Result<_, _>>()?;
        }
        Ok(views)
    }

    /// Makes one change, all of it or nothing; the key it makes is told here and never again.
    /// `keys`: where the service of a trust keeps its keys, asked by the caller.
    ///
    /// # Errors
    /// `Machine`, in a sentence for whoever asked; or when the store fails.
    pub fn change_machine(
        &self,
        change: &MachineChange,
        keys: &str,
        by: &str,
        now: i64,
    ) -> Result<Option<NewKey>, MemberError> {
        // Dropped before its commit, it takes everything back.
        let whole = self.conn.unchecked_transaction()?;
        let made = self.apply(change, keys, by, now)?;
        whole.commit()?;
        Ok(made)
    }

    fn apply(
        &self,
        change: &MachineChange,
        keys: &str,
        by: &str,
        now: i64,
    ) -> Result<Option<NewKey>, MemberError> {
        match change {
            MachineChange::Create {
                name,
                access,
                days,
                trust,
            } => {
                self.create_machine(name, by, now)?;
                self.give(name, access)?;
                if let Some(trust) = trust {
                    self.add_trust(name, trust, keys, now)?;
                    return Ok(None);
                }
                return self.add_key(name, *days, by, now).map(Some);
            }
            MachineChange::Access { name, access } => self.give(name, access)?,
            MachineChange::Stop { name } => self.stop_machine(name, true)?,
            MachineChange::Start { name } => self.stop_machine(name, false)?,
            MachineChange::Remove { name } => {
                let id = self.machine_id(name)?;
                self.conn
                    .execute("DELETE FROM machine WHERE id = ?1", params![id])?;
            }
            MachineChange::AddKey { name, days } => {
                return self.add_key(name, *days, by, now).map(Some);
            }
            MachineChange::EndKey { name, key } => {
                let ended = self.conn.execute(
                    "DELETE FROM machine_key WHERE id = ?1 AND machine = ?2",
                    params![key, self.machine_id(name)?],
                )?;
                if ended == 0 {
                    return refused(format!("{name} has no key {key}."));
                }
            }
            MachineChange::Trust { name, trust } => self.add_trust(name, trust, keys, now)?,
            // The keys given for it end with it.
            MachineChange::EndTrust { name, id } => {
                let ended = self.conn.execute(
                    "DELETE FROM machine_trust WHERE id = ?1 AND machine = ?2",
                    params![id, self.machine_id(name)?],
                )?;
                if ended == 0 {
                    return refused(format!("{name} does not trust {id}."));
                }
            }
        }
        Ok(None)
    }

    fn create_machine(&self, name: &str, by: &str, now: i64) -> Result<(), MemberError> {
        if !is_machine_name(name) {
            return refused(
                "A machine is named with lower case letters, digits and dashes, 2 to 40 of them."
                    .to_owned(),
            );
        }
        let (all, same): (usize, bool) = self.conn.query_row(
            "SELECT count(*), coalesce(max(name = ?1), 0) FROM machine",
            params![name],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        if same {
            return refused(format!("There is already a machine {name}."));
        }
        if all >= MACHINES_MAX {
            return refused(format!(
                "An Organization has {MACHINES_MAX} machines at most."
            ));
        }
        self.conn.execute(
            "INSERT INTO machine (id, name, created, created_by) VALUES (?1, ?2, ?3, ?4)",
            params![new_id(MACHINE, now)?, name, now, by],
        )?;
        Ok(())
    }

    fn stop_machine(&self, name: &str, stopped: bool) -> Result<(), MemberError> {
        self.conn.execute(
            "UPDATE machine SET disabled = ?2 WHERE id = ?1",
            params![self.machine_id(name)?, stopped],
        )?;
        Ok(())
    }

    fn give(&self, name: &str, access: &MachineAccess) -> Result<(), MemberError> {
        let machine = self.machine_id(name)?;
        for (app, levels) in access {
            let Some(known) = self.levels_known(app)? else {
                return refused(format!("There is no app {app}."));
            };
            if let Some(level) = levels.iter().find(|level| !known.contains(level)) {
                return refused(format!(
                    "{app} has no access level {level}: it has {}.",
                    known.join(", ")
                ));
            }
            self.conn.execute(
                "DELETE FROM machine_access WHERE machine = ?1 AND app = ?2",
                params![machine, app],
            )?;
            if !levels.is_empty() {
                let levels: Vec<&String> =
                    levels.iter().collect::<BTreeSet<_>>().into_iter().collect();
                self.conn.execute(
                    "INSERT INTO machine_access (machine, app, levels) VALUES (?1, ?2, ?3)",
                    params![machine, app, json_list(&levels)],
                )?;
            }
        }
        Ok(())
    }

    /// A new key beside the others, so that one replaces another without a cut.
    fn add_key(&self, name: &str, days: u32, by: &str, now: i64) -> Result<NewKey, MemberError> {
        let machine = self.machine_id(name)?;
        if !(1..=KEY_DAYS_MAX).contains(&days) {
            return refused(format!("A key lives 1 to {KEY_DAYS_MAX} days."));
        }
        self.conn.execute(
            "DELETE FROM machine_key WHERE machine = ?1 AND expires <= ?2",
            params![machine, now],
        )?;
        let held: usize = self.conn.query_row(
            "SELECT count(*) FROM machine_key WHERE machine = ?1",
            params![machine],
            |row| row.get(0),
        )?;
        if held >= KEYS_PER_MACHINE {
            return refused(format!(
                "A machine has {KEYS_PER_MACHINE} keys at most: end one first."
            ));
        }
        let mut random = [0_u8; 32];
        getrandom::fill(&mut random)?;
        let made = NewKey {
            id: new_id(MACHINE_KEY, now)?,
            key: machine_key(random),
            expires: now + i64::from(days) * DAY,
        };
        self.conn.execute(
            "INSERT INTO machine_key (id, machine, key_sha256, hint, created, created_by, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![made.id, machine, fingerprint(&made.key), key_hint(&made.key), now, by, made.expires],
        )?;
        Ok(made)
    }

    fn add_trust(
        &self,
        name: &str,
        trust: &Trust,
        keys: &str,
        now: i64,
    ) -> Result<(), MemberError> {
        let machine = self.machine_id(name)?;
        let said = |name: &String| !["iss", "aud"].contains(&name.as_str());
        if !(1..=10).contains(&trust.claims.len()) || !trust.claims.keys().all(said) {
            return refused("Say 1 to 10 claims of the token, other than iss and aud.".to_owned());
        }
        let held: usize = self.conn.query_row(
            "SELECT count(*) FROM machine_trust WHERE machine = ?1",
            params![machine],
            |row| row.get(0),
        )?;
        if held >= TRUSTS_PER_MACHINE {
            return refused(format!(
                "A machine trusts {TRUSTS_PER_MACHINE} services at most."
            ));
        }
        self.conn.execute(
            "INSERT INTO machine_trust (id, machine, issuer, audience, claims, keys, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![new_id(MACHINE_TRUST, now)?, machine, trust.issuer, trust.audience, json!(trust.claims).to_string(), keys, now],
        )?;
        Ok(())
    }

    /// What a machine, by its name or its id, trusts of an issuer; nothing while it is stopped.
    ///
    /// # Errors
    /// When the store fails.
    pub fn trusts(&self, machine: &str, issuer: &str) -> Result<Vec<HeldTrust>, MemberError> {
        let mut found = self.conn.prepare(
            "SELECT t.id, t.audience, t.claims, t.pinned, t.keys FROM machine_trust t
             JOIN machine m ON m.id = t.machine
             WHERE (m.name = ?1 OR m.id = ?1) AND m.disabled = 0 AND t.issuer = ?2 ORDER BY t.id",
        )?;
        let trusts = found.query_map(params![machine, issuer], |row| {
            Ok(HeldTrust {
                id: row.get(0)?,
                audience: row.get(1)?,
                claims: claims(&row.get::<_, String>(2)?),
                pinned: row.get(3)?,
                keys: row.get(4)?,
            })
        })?;
        Ok(trusts.collect::<Result<_, _>>()?)
    }

    /// A key of one hour for a token taken; `None` when the trust ended meanwhile.
    ///
    /// # Errors
    /// When the store fails.
    pub fn machine_pass(
        &self,
        trust: &str,
        pinned: Option<&str>,
        now: i64,
    ) -> Result<Option<String>, MemberError> {
        let whole = self.conn.unchecked_transaction()?;
        let kept = whole.execute(
            "UPDATE machine_trust SET used = ?2, pinned = coalesce(pinned, ?3) WHERE id = ?1",
            params![trust, now, pinned],
        )?;
        if kept == 0 {
            return Ok(None);
        }
        whole.execute("DELETE FROM machine_pass WHERE expires <= ?1", params![now])?;
        let mut random = [0_u8; 32];
        getrandom::fill(&mut random)?;
        let key = machine_key(random);
        whole.execute(
            "INSERT INTO machine_pass (id, trust, key_sha256, expires) VALUES (?1, ?2, ?3, ?4)",
            params![
                new_id(MACHINE_KEY, now)?,
                trust,
                fingerprint(&key),
                now + PASS_SECONDS
            ],
        )?;
        whole.commit()?;
        Ok(Some(key))
    }

    /// Whose key this is, with the levels it was given in `app` that its version still has;
    /// `None` when it opens nothing.
    ///
    /// # Errors
    /// When the store fails.
    pub fn holder(&self, key: &str, app: &str, now: i64) -> Result<Option<Holder>, MemberError> {
        let found = self
            .conn
            .query_row(
                "SELECT m.id, m.name, k.id, a.levels, k.used FROM (
                   SELECT id, machine, key_sha256, expires, used FROM machine_key
                   UNION ALL
                   SELECT p.id, t.machine, p.key_sha256, p.expires, p.expires FROM machine_pass p
                   JOIN machine_trust t ON t.id = p.trust) k
                 JOIN machine m ON m.id = k.machine
                 LEFT JOIN machine_access a ON a.machine = m.id AND a.app = ?2
                 WHERE k.key_sha256 = ?1 AND k.expires > ?3 AND m.disabled = 0",
                params![fingerprint(key), app, now],
                |row| {
                    let holder = Holder {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        key: row.get(2)?,
                        levels: strings(&row.get::<_, Option<String>>(3)?.unwrap_or_default()),
                    };
                    Ok((holder, row.get::<_, Option<i64>>(4)?))
                },
            )
            .optional()?;
        let Some((mut holder, used)) = found else {
            return Ok(None);
        };
        if used.unwrap_or(0) + USED_EVERY_SECONDS <= now {
            self.conn.execute(
                "UPDATE machine_key SET used = ?2 WHERE id = ?1",
                params![holder.key, now],
            )?;
        }
        let known = self.levels_known(app)?.unwrap_or_default();
        holder.levels.retain(|level| known.contains(level));
        Ok(Some(holder))
    }
}

#[cfg(test)]
mod tests {
    use sf_core::access::{AppAccess, SessionPolicy};

    use super::*;

    const T0: i64 = 1_797_500_000;

    fn notes(levels: &[&str]) -> AppAccess {
        AppAccess {
            levels: levels.iter().map(|l| (*l).to_owned()).collect(),
            profiles: Vec::new(),
        }
    }

    fn members() -> Members {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        members.install_app("notes", &notes(&["export"])).unwrap();
        members
    }

    fn change(members: &Members, value: serde_json::Value) -> Result<Option<NewKey>, String> {
        let change: MachineChange = serde_json::from_value(value).unwrap();
        members
            .change_machine(&change, "https://id.example/keys", "cli", T0)
            .map_err(|e| e.to_string())
    }

    fn levels(members: &Members, key: &str, now: i64) -> Option<Vec<String>> {
        members.holder(key, "notes", now).unwrap().map(|h| h.levels)
    }

    #[test]
    fn a_key_opens_what_its_machine_was_given_until_it_ends() {
        let m = members();
        let create = json!({ "do": "create", "name": "nightly", "access": { "notes": ["read", "export"] }, "days": 30 });
        let first = change(&m, create.clone()).unwrap().unwrap();
        assert!(sf_core::access::machine::is_machine_key(&first.key));
        assert_eq!(first.expires, T0 + 30 * DAY);
        let view = m.machines().unwrap().remove(0);
        assert_eq!(view.access["notes"], ["export", "read"]);
        assert!(!format!("{view:?}").contains(&first.key));
        assert_eq!(levels(&m, &first.key, T0).unwrap(), ["export", "read"]);
        assert_eq!(m.machines().unwrap()[0].keys[0].used, Some(T0));
        assert!(
            m.holder(&first.key, "tasks", T0)
                .unwrap()
                .unwrap()
                .levels
                .is_empty()
        );
        assert_eq!(levels(&m, &first.key, first.expires), None);
        assert!(
            change(&m, create)
                .unwrap_err()
                .contains("already a machine")
        );

        // A second key, then the first one ends: no cut between them.
        let second = change(&m, json!({ "do": "add-key", "name": "nightly" }))
            .unwrap()
            .unwrap();
        change(
            &m,
            json!({ "do": "end-key", "name": "nightly", "key": first.id }),
        )
        .unwrap();
        assert_eq!(levels(&m, &first.key, T0), None);
        assert!(levels(&m, &second.key, T0).is_some());

        change(&m, json!({ "do": "stop", "name": "nightly" })).unwrap();
        assert_eq!(levels(&m, &second.key, T0), None);
        change(&m, json!({ "do": "start", "name": "nightly" })).unwrap();
        // A level the live version no longer has gives nothing.
        m.install_app("notes", &notes(&[])).unwrap();
        assert_eq!(levels(&m, &second.key, T0).unwrap(), ["read"]);
        m.forget_app_of_machines("notes").unwrap();
        m.install_app("notes", &notes(&[])).unwrap();
        assert!(levels(&m, &second.key, T0).unwrap().is_empty());

        // A restore brings back a machine, never a key nor what stands for one.
        change(&m, json!({ "do": "trust", "name": "nightly", "trust": { "issuer": "https://id.example", "claims": { "sub": "x" } } })).unwrap();
        m.end_every_session().unwrap();
        assert_eq!(levels(&m, &second.key, T0), None);
        assert!(m.machines().unwrap()[0].trusts.is_empty());
        assert_eq!(m.machines().unwrap().len(), 1);
        change(&m, json!({ "do": "remove", "name": "nightly" })).unwrap();
        assert!(m.machines().unwrap().is_empty());
    }

    #[test]
    fn a_refused_change_leaves_nothing_behind() {
        let m = members();
        for (access, why) in [
            (json!({ "notes": ["publish"] }), "no access level publish"),
            (json!({ "gone": ["read"] }), "no app gone"),
        ] {
            let error = change(
                &m,
                json!({ "do": "create", "name": "ci", "access": access }),
            );
            assert!(error.unwrap_err().contains(why));
            assert!(m.machines().unwrap().is_empty());
        }
        let long = json!({ "do": "create", "name": "ci", "access": {}, "days": 1096 });
        assert!(change(&m, long).unwrap_err().contains("1095"));
        change(&m, json!({ "do": "create", "name": "ci", "access": {} })).unwrap();
        for _ in 1..KEYS_PER_MACHINE {
            change(&m, json!({ "do": "add-key", "name": "ci" })).unwrap();
        }
        let more = change(&m, json!({ "do": "add-key", "name": "ci" }));
        assert!(more.unwrap_err().contains("10 keys at most"));
    }
}
