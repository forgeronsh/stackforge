//! Access to one app: the app declares access levels (`read`, `write`, `delete`, `admin` and its
//! own) and profiles (named sets of them); the Organization gives each subject a profile, a
//! custom set of levels, all of them, or nothing. A person may use an action, query or page if
//! the level it requires is given to one of their subjects. Nothing else allows, and every
//! decision says why.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::{Value, json};

use super::subject::{ADMIN_TEAM, Subject};

/// The levels every app has.
pub const BUILT_IN_LEVELS: [&str; 4] = ["read", "write", "delete", "admin"];

/// A profile an app suggests: a named set of levels.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Profile {
    pub grants: Vec<String>,
    /// The profile everyone gets when the app is installed.
    pub default: bool,
}

/// What an app declares about access, as its manifest (`access`) holds it.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct AppAccess {
    /// The app's own levels, besides the built-in ones.
    pub levels: Vec<String>,
    /// Its profiles, in the manifest's order: by name, since the manifest is canonical JSON.
    pub profiles: Vec<(String, Profile)>,
}

impl AppAccess {
    /// Reads the `access` object of a manifest (`stackforge.manifest/4`).
    #[must_use]
    pub fn from_manifest(access: &Value) -> Self {
        let levels = access
            .get("levels")
            .and_then(Value::as_object)
            .map(|levels| levels.keys().cloned().collect())
            .unwrap_or_default();
        let profiles = access
            .get("profiles")
            .and_then(Value::as_object)
            .map(|profiles| {
                profiles
                    .iter()
                    .map(|(name, p)| {
                        let grants = strings(p.get("grants"));
                        let default = p.get("default").and_then(Value::as_bool) == Some(true);
                        (name.clone(), Profile { grants, default })
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self { levels, profiles }
    }

    /// Every level of the app: the built-in ones, then its own.
    #[must_use]
    pub fn all_levels(&self) -> Vec<String> {
        BUILT_IN_LEVELS
            .iter()
            .map(|l| (*l).to_owned())
            .chain(self.levels.iter().cloned())
            .collect()
    }

    fn profile(&self, name: &str) -> Option<&Profile> {
        self.profiles
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, p)| p)
    }

    /// The default profile: the one marked `default`, else the one with the fewest levels (the
    /// first in order on a tie). `None` when the app declares no profile.
    #[must_use]
    pub fn default_profile(&self) -> Option<&str> {
        if let Some((name, _)) = self.profiles.iter().find(|(_, p)| p.default) {
            return Some(name);
        }
        let mut best: Option<&(String, Profile)> = None;
        for entry in &self.profiles {
            if best.is_none_or(|b| entry.1.grants.len() < b.1.grants.len()) {
                best = Some(entry);
            }
        }
        best.map(|(name, _)| name.as_str())
    }

    /// The grants an app gets when it is installed: the admin team is given every level and
    /// everyone the default profile. They are written down; whoever gives access edits them.
    /// Without a server (`stackforge dev`, tests) they are what a person is read with.
    #[must_use]
    pub fn default_grants(&self) -> Grants {
        let mut grants = Grants::new();
        grants.insert(Subject::Team(ADMIN_TEAM.to_owned()), Grant::All);
        if let Some(profile) = self.default_profile() {
            grants.insert(Subject::Everyone, Grant::Profile(profile.to_owned()));
        }
        grants
    }

    /// The levels a grant gives. A profile the app no longer declares gives nothing.
    #[must_use]
    pub fn levels_of_grant(&self, grant: &Grant) -> Vec<String> {
        match grant {
            Grant::All => self.all_levels(),
            Grant::Profile(name) => self
                .profile(name)
                .map(|p| p.grants.clone())
                .unwrap_or_default(),
            Grant::Custom(levels) => levels.clone(),
            Grant::None => Vec::new(),
        }
    }

    /// The levels a person holds, all their subjects together, sorted: what the front door
    /// passes to the app (`ctx.person.levels`). It never decides a call: [`Self::decide`] does.
    #[must_use]
    pub fn levels(&self, subjects: &[Subject], grants: &Grants) -> Vec<String> {
        let held: BTreeSet<String> = subjects
            .iter()
            .filter_map(|s| grants.get(s))
            .flat_map(|g| self.levels_of_grant(g))
            .collect();
        held.into_iter().collect()
    }

    /// Whether a person with these subjects may use what requires `level`, and why. Default
    /// deny: only a grant that gives the level allows. Every subject that gives it is named.
    #[must_use]
    pub fn decide(&self, subjects: &[Subject], grants: &Grants, level: &str) -> Decision {
        let by: Vec<(Subject, Via)> = subjects
            .iter()
            .filter_map(|subject| {
                let grant = grants.get(subject)?;
                self.levels_of_grant(grant)
                    .iter()
                    .any(|l| l == level)
                    .then(|| (subject.clone(), Via::of(grant)))
            })
            .collect();
        if by.is_empty() {
            Decision::Deny {
                missing: level.to_owned(),
            }
        } else {
            Decision::Allow { by }
        }
    }
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// What a subject is given in an app.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Grant {
    /// Every level, now and to come.
    All,
    /// One of the app's profiles.
    Profile(String),
    /// A set of levels chosen by hand: what replaces the old per-team deny (D-049).
    Custom(Vec<String>),
    None,
}

impl Grant {
    /// Reads `{ "kind": "all" | "profile" | "custom" | "none", "profile"?, "levels"? }`.
    #[must_use]
    pub fn from_json(value: &Value) -> Option<Self> {
        Some(match value.get("kind")?.as_str()? {
            "all" => Self::All,
            "profile" => Self::Profile(value.get("profile")?.as_str()?.to_owned()),
            "custom" => {
                let levels = value.get("levels")?.as_array()?;
                Self::Custom(
                    levels
                        .iter()
                        .map(|l| l.as_str().map(str::to_owned))
                        .collect::<Option<_>>()?,
                )
            }
            "none" => Self::None,
            _ => return None,
        })
    }

    #[must_use]
    pub fn to_json(&self) -> Value {
        match self {
            Self::All => json!({ "kind": "all" }),
            Self::Profile(profile) => json!({ "kind": "profile", "profile": profile }),
            Self::Custom(levels) => json!({ "kind": "custom", "levels": levels }),
            Self::None => json!({ "kind": "none" }),
        }
    }
}

/// The grants of an app: subject to what it is given. A subject not in it is given nothing.
pub type Grants = BTreeMap<Subject, Grant>;

/// The kind of grant that gave a level.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Via {
    All,
    Profile(String),
    Custom,
}

impl Via {
    fn of(grant: &Grant) -> Self {
        match grant {
            Grant::All => Self::All,
            Grant::Profile(name) => Self::Profile(name.clone()),
            Grant::Custom(_) | Grant::None => Self::Custom,
        }
    }
}

/// A decision and its reason: what the audit and "Who has access" show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// Allowed by each of these subjects, through this kind of grant.
    Allow { by: Vec<(Subject, Via)> },
    /// No subject of the person is given the level.
    Deny { missing: String },
}

impl Decision {
    #[must_use]
    pub const fn allowed(&self) -> bool {
        matches!(self, Self::Allow { .. })
    }

    /// The reason, for the audit: `{ "decision": "allow", "by": [{ "subject", "via" }] }` or
    /// `{ "decision": "deny", "missing": "<level>" }`.
    #[must_use]
    pub fn to_json(&self) -> Value {
        match self {
            Self::Allow { by } => json!({
                "decision": "allow",
                "by": by.iter().map(|(subject, via)| {
                    let via = match via {
                        Via::All => json!({ "kind": "all" }),
                        Via::Profile(p) => json!({ "kind": "profile", "profile": p }),
                        Via::Custom => json!({ "kind": "custom" }),
                    };
                    json!({ "subject": subject.to_string(), "via": via })
                }).collect::<Vec<_>>(),
            }),
            Self::Deny { missing } => json!({ "decision": "deny", "missing": missing }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::subject::subjects_of;
    use super::*;

    fn crm() -> AppAccess {
        AppAccess::from_manifest(&json!({
            "levels": { "approve": { "label": "Approve" } },
            "profiles": {
                "sales": { "label": "Sales", "grants": ["read", "write"], "default": false },
                "viewer": { "label": "Viewer", "grants": ["read"], "default": false },
                "manager": { "label": "Manager", "grants": ["read", "write", "approve"], "default": false }
            }
        }))
    }

    fn grants(entries: &[(&str, Grant)]) -> Grants {
        entries
            .iter()
            .map(|(s, g)| (Subject::parse(s).unwrap(), g.clone()))
            .collect()
    }

    #[test]
    fn picks_the_marked_default_else_the_smallest_profile() {
        assert_eq!(crm().default_profile(), Some("viewer"));
        let mut app = crm();
        for (name, profile) in &mut app.profiles {
            profile.default = name == "sales";
        }
        assert_eq!(app.default_profile(), Some("sales"));
        assert_eq!(AppAccess::default().default_profile(), None);
    }

    #[test]
    fn installs_with_admin_all_and_everyone_default() {
        assert_eq!(
            crm().default_grants(),
            grants(&[
                ("team:admin", Grant::All),
                ("everyone", Grant::Profile("viewer".into()))
            ])
        );
    }

    #[test]
    fn allows_through_a_profile_and_names_it() {
        let g = grants(&[("team:sales", Grant::Profile("sales".into()))]);
        let decision = crm().decide(&subjects_of(["sales"]), &g, "write");
        assert_eq!(
            decision,
            Decision::Allow {
                by: vec![(Subject::Team("sales".into()), Via::Profile("sales".into()))]
            }
        );
        assert_eq!(
            decision.to_json(),
            json!({ "decision": "allow", "by": [{ "subject": "team:sales", "via": { "kind": "profile", "profile": "sales" } }] })
        );
    }

    #[test]
    fn denies_by_default_with_the_missing_level() {
        let g = grants(&[("team:sales", Grant::Profile("sales".into()))]);
        assert_eq!(
            crm().decide(&subjects_of(["support"]), &g, "write"),
            Decision::Deny {
                missing: "write".into()
            }
        );
        let removed = grants(&[("everyone", Grant::Profile("gone".into()))]);
        assert!(!crm().decide(&subjects_of([]), &removed, "read").allowed());
    }

    #[test]
    fn unions_subjects_and_a_custom_grant_narrows_a_team() {
        // Everyone reads; the interns team gets a custom grant without write: still reads,
        // never writes, which is what the old per-team deny was used for.
        let g = grants(&[
            ("everyone", Grant::Profile("viewer".into())),
            ("team:interns", Grant::Custom(vec!["read".into()])),
            ("team:admin", Grant::All),
        ]);
        let interns = subjects_of(["interns"]);
        assert!(crm().decide(&interns, &g, "read").allowed());
        assert!(!crm().decide(&interns, &g, "write").allowed());
        assert_eq!(crm().levels(&interns, &g), ["read"]);
        assert_eq!(
            crm().levels(&subjects_of(["admin"]), &g),
            ["admin", "approve", "delete", "read", "write"]
        );
    }

    #[test]
    fn reads_and_writes_grants() {
        for grant in [
            Grant::All,
            Grant::Profile("sales".into()),
            Grant::Custom(vec!["read".into()]),
            Grant::None,
        ] {
            assert_eq!(Grant::from_json(&grant.to_json()), Some(grant));
        }
        assert_eq!(Grant::from_json(&json!({ "kind": "every" })), None);
        assert_eq!(
            Grant::from_json(&json!({ "kind": "custom", "levels": [1] })),
            None
        );
    }
}
