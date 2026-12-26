//! People in the Local Runtime (P2-13, C10): there is no sign-in on a developer's machine. The
//! project may list people, teams and what the Organization gives the app in
//! `.stackforge/people.json`; `stackforge dev --as <person>` (an id, an address or a name) then runs every request as that
//! person, with the levels their teams give (`sf-core::access`, as a server computes them).
//! `--as machine:read,write` runs them as a machine with these levels.
//! Without `--as`, requests run as the local developer, an admin with every level.
//!
//! ```json
//! {
//!   "people": { "per_01JFXCAM000000000000000000": { "email": "camille@moreau.fr", "name": "Camille Moreau",
//!               "teams": ["sales"], "locale": "fr-FR", "time_zone": "Europe/Paris" } },
//!   "teams": { "sales": { "name": "Sales" } },
//!   "access": { "everyone": { "kind": "profile", "profile": "viewer" },
//!               "team:sales": { "kind": "profile", "profile": "sales" } }
//! }
//! ```

use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sf_core::access::{AppAccess, Grant, Grants, Subject, ids, subjects_of_person};
use sf_core::host::Actor;
use sf_host::{Directory, Mailbox, People, Person, PersonKind};

/// The id requests act for without `--as`.
pub const LOCAL_DEVELOPER: &str = crate::LOCAL_PERSON;

/// Why the people of a project cannot be read.
#[derive(Debug, thiserror::Error)]
pub enum PeopleError {
    #[error("cannot read {path}: {source}")]
    Read {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("{path} is not valid: {reason}")]
    Invalid { path: PathBuf, reason: String },
    #[error("no person `{0}` in .stackforge/people.json")]
    UnknownPerson(String),
    #[error("the app has no access level `{level}`: it has {known}")]
    UnknownLevel { level: String, known: String },
}

/// The people of a project, as `.stackforge/people.json` lists them.
#[derive(Debug, Clone, Default)]
pub struct DevPeople {
    /// `None` when the project lists no one: any id is then a member of that name.
    pub directory: Option<Directory>,
    /// What the Organization gives each subject; `None`: the grants of an install.
    pub access: Option<Grants>,
}

impl DevPeople {
    /// Reads `<root>/.stackforge/people.json`; nothing when the file is absent.
    ///
    /// # Errors
    /// When the file cannot be read or is not the format above.
    pub fn read(project_root: &Path) -> Result<Self, PeopleError> {
        let path = project_root.join(".stackforge").join("people.json");
        let text = match std::fs::read_to_string(&path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Self::default());
            }
            Err(source) => return Err(PeopleError::Read { path, source }),
        };
        let invalid = |reason: String| PeopleError::Invalid {
            path: path.clone(),
            reason,
        };
        let value: Value = serde_json::from_str(&text).map_err(|e| invalid(e.to_string()))?;
        Self::from_json(&value).map_err(invalid)
    }

    /// # Errors
    /// The first field that does not fit, in words.
    pub fn from_json(value: &Value) -> Result<Self, String> {
        let text = |v: &Value| v.as_str().map(str::to_owned);
        let mut directory = Directory::default();
        for (id, p) in value
            .get("people")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            if !sf_core::access::ids::is_id(sf_core::access::ids::PERSON, id) {
                return Err(format!(
                    "people.{id}: an id is per_ and a ULID (26 characters), as tickets carry it"
                ));
            }
            let email = p
                .get("email")
                .and_then(Value::as_str)
                .ok_or_else(|| format!("people.{id}.email is missing"))?;
            let kind = match p.get("kind").and_then(Value::as_str) {
                None => PersonKind::Member,
                Some(k) => PersonKind::parse(k)
                    .ok_or_else(|| format!("people.{id}.kind is member or guest"))?,
            };
            let teams = p
                .get("teams")
                .and_then(Value::as_array)
                .map(|t| {
                    t.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            directory.people.insert(
                id.clone(),
                Person {
                    mailbox: Mailbox {
                        email: email.to_owned(),
                        name: p.get("name").and_then(text),
                    },
                    kind,
                    teams,
                    locale: p.get("locale").and_then(text),
                    time_zone: p.get("time_zone").and_then(text),
                    disabled: p.get("disabled").and_then(Value::as_bool) == Some(true),
                },
            );
        }
        for (id, team) in value
            .get("teams")
            .and_then(Value::as_object)
            .into_iter()
            .flatten()
        {
            let name = team.get("name").and_then(Value::as_str).unwrap_or(id);
            directory.teams.insert(id.clone(), name.to_owned());
        }
        let access = match value.get("access").and_then(Value::as_object) {
            None => None,
            Some(entries) => Some(
                entries
                    .iter()
                    .map(|(subject, grant)| {
                        let s = Subject::parse(subject).ok_or_else(|| {
                            format!("access.{subject} is not everyone, team:<id> or person:<id>")
                        })?;
                        let g = Grant::from_json(grant)
                            .ok_or_else(|| format!("access.{subject} is not a grant"))?;
                        Ok((s, g))
                    })
                    .collect::<Result<Grants, String>>()?,
            ),
        };
        let listed = value.get("people").is_some() || value.get("teams").is_some();
        Ok(Self {
            directory: listed.then_some(directory),
            access,
        })
    }

    /// Who the host knows: the listed people, or anyone.
    #[must_use]
    pub fn people(&self) -> People {
        self.directory.clone().map_or(People::Local, People::Listed)
    }

    /// The ticket's actor and the `x-stackforge-actor` header for `--as <person>`,
    /// `--as machine:<levels>`, or for the local developer.
    ///
    /// # Errors
    /// When `--as` names no active person of the file, or a level the app does not have.
    pub fn actor(
        &self,
        as_person: Option<&str>,
        app: &AppAccess,
    ) -> Result<(Actor, String), PeopleError> {
        let Some(wanted) = as_person else {
            let header = json!({
                "kind": "user",
                "id": LOCAL_DEVELOPER,
                "name": "Local developer",
                "teams": ["admin"],
                "levels": app.all_levels(),
            });
            return Ok((Actor::User(LOCAL_DEVELOPER.to_owned()), ascii_json(&header)));
        };
        if let Some(levels) = wanted.strip_prefix("machine:") {
            return local_machine(levels, app);
        }
        let id = self
            .find(wanted)
            .ok_or_else(|| PeopleError::UnknownPerson(wanted.to_owned()))?;
        let id = id.as_str();
        let person = self
            .people()
            .person(id)
            .ok_or_else(|| PeopleError::UnknownPerson(wanted.to_owned()))?;
        let grants = self.access.clone().unwrap_or_else(|| app.default_grants());
        let subjects = subjects_of_person(id, person.teams.iter().map(String::as_str));
        let header = json!({
            "kind": "user",
            "id": id,
            "name": person.mailbox.name.as_deref().unwrap_or(id),
            "teams": person.teams,
            "locale": person.locale,
            "time_zone": person.time_zone,
            "levels": app.levels(&subjects, &grants),
        });
        Ok((Actor::User(id.to_owned()), ascii_json(&header)))
    }
}

/// The `x-stackforge-actor` of a machine. It has no `id`, on purpose: an app built before machines
/// reads any actor with an `id` as a person, and refuses one without.
pub(crate) fn machine_header(id: &str, name: &str, levels: &[String]) -> String {
    ascii_json(&json!({ "kind": "machine", "machine": id, "name": name, "levels": levels }))
}

/// The machine of `--as machine:read,write`, which has no account on a developer's computer.
fn local_machine(levels: &str, app: &AppAccess) -> Result<(Actor, String), PeopleError> {
    let known = app.all_levels();
    let levels: Vec<String> = levels.split(',').map(|l| l.trim().to_owned()).collect();
    if let Some(level) = levels.iter().find(|level| !known.contains(level)) {
        return Err(PeopleError::UnknownLevel {
            level: level.clone(),
            known: known.join(", "),
        });
    }
    let ulid = ids::ulid(0, [0; 10]);
    let id = format!("{}{ulid}", ids::MACHINE);
    let header = machine_header(&id, "local-machine", &levels);
    let key = format!("{}{ulid}", ids::MACHINE_KEY);
    Ok((Actor::Machine { id, key }, header))
}

impl DevPeople {
    /// The id of an active person by id, address or name (any case); a name two people share
    /// names no one.
    fn find(&self, wanted: &str) -> Option<String> {
        let directory = self.directory.as_ref()?;
        let active = || directory.people.iter().filter(|(_, p)| !p.disabled);
        if directory.people.get(wanted).is_some_and(|p| !p.disabled) {
            return Some(wanted.to_owned());
        }
        let lower = wanted.to_lowercase();
        if let Some((id, _)) = active().find(|(_, p)| p.mailbox.email.to_lowercase() == lower) {
            return Some(id.clone());
        }
        let mut named = active().filter(|(_, p)| {
            p.mailbox
                .name
                .as_deref()
                .is_some_and(|n| n.to_lowercase() == lower)
        });
        match (named.next(), named.next()) {
            (Some((id, _)), None) => Some(id.clone()),
            _ => None,
        }
    }
}

/// JSON with every character past ASCII escaped (`\u00e9`): what an HTTP header can carry.
#[must_use]
pub fn ascii_json(value: &Value) -> String {
    let mut out = String::new();
    for c in value.to_string().chars() {
        if c.is_ascii() {
            out.push(c);
        } else {
            let mut units = [0_u16; 2];
            for unit in c.encode_utf16(&mut units) {
                let _written = write!(out, "\\u{unit:04x}");
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn crm() -> AppAccess {
        AppAccess::from_manifest(&json!({
            "levels": { "approve": { "label": "Approve" } },
            "profiles": {
                "viewer": { "label": "Viewer", "grants": ["read"], "default": true },
                "sales": { "label": "Sales", "grants": ["read", "write"], "default": false }
            }
        }))
    }

    fn people() -> DevPeople {
        DevPeople::from_json(&json!({
            "people": {
                "per_01JFXCAM000000000000000000": { "email": "camille@moreau.fr", "name": "Camille Moreau", "teams": ["sales"] },
                "per_01JFXAEA000000000000000000": { "email": "lea@moreau.fr", "name": "Léa Martin" }
            },
            "teams": { "sales": { "name": "Sales" } },
            "access": { "everyone": { "kind": "profile", "profile": "viewer" },
                        "team:sales": { "kind": "profile", "profile": "sales" } }
        }))
        .unwrap()
    }

    #[test]
    fn runs_as_a_person_with_the_levels_of_their_teams() {
        let (actor, header) = people()
            .actor(Some("per_01JFXCAM000000000000000000"), &crm())
            .unwrap();
        assert_eq!(actor, Actor::User("per_01JFXCAM000000000000000000".into()));
        let header: Value = serde_json::from_str(&header).unwrap();
        assert_eq!(header["levels"], json!(["read", "write"]));
        assert_eq!(header["teams"], json!(["sales"]));
        let (_, lea) = people()
            .actor(Some("per_01JFXAEA000000000000000000"), &crm())
            .unwrap();
        assert_eq!(
            people().actor(Some("CAMILLE@moreau.fr"), &crm()).unwrap().0,
            actor
        );
        assert_eq!(
            people().actor(Some("camille moreau"), &crm()).unwrap().0,
            actor
        );
        assert!(
            DevPeople::from_json(&json!({ "people": { "per_camille": { "email": "c@m.fr" } } }))
                .is_err()
        );
        assert!(lea.is_ascii() && lea.contains("L\\u00e9a"), "{lea}");
        assert_eq!(
            serde_json::from_str::<Value>(&lea).unwrap()["levels"],
            json!(["read"])
        );
        assert!(matches!(
            people().actor(Some("per_01JFXZZZ000000000000000000"), &crm()),
            Err(PeopleError::UnknownPerson(_))
        ));
    }

    #[test]
    fn runs_as_a_machine_with_the_levels_it_is_told() {
        let dev = DevPeople::default();
        let (actor, header) = dev.actor(Some("machine:read, write"), &crm()).unwrap();
        assert!(matches!(actor, Actor::Machine { .. }));
        let header: Value = serde_json::from_str(&header).unwrap();
        assert_eq!(header["kind"], "machine");
        assert_eq!(header["levels"], json!(["read", "write"]));
        assert!(header.get("id").is_none());
        let error = dev.actor(Some("machine:fly"), &crm()).unwrap_err();
        assert!(error.to_string().contains("no access level `fly`"));
    }

    #[test]
    fn the_local_developer_holds_every_level() {
        let (actor, header) = DevPeople::default().actor(None, &crm()).unwrap();
        assert_eq!(actor, Actor::User(LOCAL_DEVELOPER.into()));
        let header: Value = serde_json::from_str(&header).unwrap();
        assert_eq!(
            header["levels"],
            json!(["read", "write", "delete", "admin", "approve"])
        );
        assert!(matches!(DevPeople::default().people(), People::Local));
    }

    #[test]
    fn without_access_a_person_gets_the_grants_of_an_install() {
        let mut dev = people();
        dev.access = None;
        let (_, header) = dev
            .actor(Some("per_01JFXCAM000000000000000000"), &crm())
            .unwrap();
        // Everyone gets the default profile: viewer.
        assert_eq!(
            serde_json::from_str::<Value>(&header).unwrap()["levels"],
            json!(["read"])
        );
        assert!(
            DevPeople::from_json(&json!({ "access": { "nobody": { "kind": "all" } } })).is_err()
        );
        assert!(DevPeople::from_json(&json!({ "people": { "x": {} } })).is_err());
    }
}
