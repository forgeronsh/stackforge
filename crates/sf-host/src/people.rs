//! The directory of the Organization as an app reads it (P2-13, C10): `people.get`,
//! `people.search`, `teams.list` under the Trust permissions `directory.members.read` and
//! `directory.teams.read`, and the person of the ticket's preferences for this app. The
//! directory itself is kept by the server (members, teams, sessions); a host of this crate gets a
//! copy in its setup. The in-memory host of `@stackforge/testing` answers the same, line for line.

use std::borrow::Cow;
use std::collections::BTreeMap;
use std::sync::Arc;

use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, HostError, OpResult, canonical_json, limits};

use crate::mail::Mailbox;

/// A member, or a guest invited to some apps only.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PersonKind {
    Member,
    Guest,
}

impl PersonKind {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Member => "member",
            Self::Guest => "guest",
        }
    }

    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        match text {
            "member" => Some(Self::Member),
            "guest" => Some(Self::Guest),
            _ => None,
        }
    }
}

/// A person of the directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Person {
    /// The address a mail naming `{ person }` goes to, and the name shown.
    pub mailbox: Mailbox,
    pub kind: PersonKind,
    pub teams: Vec<String>,
    pub locale: Option<String>,
    pub time_zone: Option<String>,
    /// Not shown, mailed nor let in.
    pub disabled: bool,
}

impl Person {
    /// A member with an address and a name, in no team.
    #[must_use]
    pub fn member(email: impl Into<String>, name: Option<String>) -> Self {
        Self {
            mailbox: Mailbox {
                email: email.into(),
                name,
            },
            kind: PersonKind::Member,
            teams: Vec::new(),
            locale: None,
            time_zone: None,
            disabled: false,
        }
    }

    fn name<'a>(&'a self, id: &'a str) -> &'a str {
        self.mailbox.name.as_deref().unwrap_or(id)
    }
}

/// People and teams, by id.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Directory {
    pub people: BTreeMap<String, Person>,
    /// Team id to its name.
    pub teams: BTreeMap<String, String>,
}

/// Reads the directory as it is now: a server's members change while its apps run.
pub type DirectoryReader = Arc<dyn Fn() -> Directory + Send + Sync>;

/// Who the host knows.
#[derive(Clone)]
pub enum People {
    /// The people the host knows (recordings).
    Listed(Directory),
    /// A server's directory, read at each call.
    Live(DirectoryReader),
    /// The Local Runtime without a directory: every id is a member of that name, with an address
    /// under `people.localhost`, and the mail stays on the machine anyway.
    Local,
}

impl std::fmt::Debug for People {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Listed(directory) => f.debug_tuple("Listed").field(directory).finish(),
            Self::Live(_) => f.write_str("Live"),
            Self::Local => f.write_str("Local"),
        }
    }
}

impl People {
    /// The directory now; `None` in the Local Runtime without one.
    fn directory(&self) -> Option<Cow<'_, Directory>> {
        match self {
            Self::Listed(directory) => Some(Cow::Borrowed(directory)),
            Self::Live(read) => Some(Cow::Owned(read())),
            Self::Local => None,
        }
    }

    /// The active people of a team, by id; none in the Local Runtime.
    #[must_use]
    pub fn in_team(&self, team: &str) -> Vec<String> {
        let directory = self.directory();
        let people = directory.iter().flat_map(|d| &d.people);
        people
            .filter(|(_, p)| !p.disabled && p.teams.iter().any(|t| t == team))
            .map(|(id, _)| id.clone())
            .collect()
    }

    /// An active person, by id.
    #[must_use]
    pub fn person(&self, id: &str) -> Option<Person> {
        match self {
            Self::Listed(_) | Self::Live(_) => self
                .directory()?
                .people
                .get(id)
                .filter(|p| !p.disabled)
                .cloned(),
            Self::Local => {
                let local: String = id
                    .chars()
                    .map(|c| {
                        if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                            c.to_ascii_lowercase()
                        } else {
                            '-'
                        }
                    })
                    .collect();
                Some(Person::member(
                    format!("{local}@people.localhost"),
                    Some(id.to_owned()),
                ))
            }
        }
    }

    /// The active person with this address.
    #[must_use]
    pub fn at(&self, email: &str) -> Option<String> {
        let email = email.to_lowercase();
        let Some(directory) = self.directory() else {
            return email.strip_suffix("@people.localhost").map(str::to_owned);
        };
        let mut people = directory.people.iter();
        people
            .find(|(_, p)| !p.disabled && p.mailbox.email.to_lowercase() == email)
            .map(|(id, _)| id.clone())
    }

    pub(crate) fn mailbox(&self, id: &str) -> Option<Mailbox> {
        self.person(id).map(|p| p.mailbox)
    }

    /// The person a ticket acts for, when it names an active person.
    pub(crate) fn person_of(&self, actor: &Actor) -> Result<String, HostError> {
        match actor {
            Actor::User(id) if self.person(id).is_some() => Ok(id.clone()),
            _ => Err(HostError::new(
                ErrorKind::PersonUnknown,
                "This call needs the ticket of a person of the organization.",
            )),
        }
    }
}

fn view(id: &str, person: &Person, with_teams: bool) -> Value {
    let mut view = json!({
        "id": id,
        "kind": person.kind.as_str(),
        "name": person.name(id),
        "avatar": null,
        "locale": person.locale,
        "time_zone": person.time_zone,
    });
    if with_teams && let Some(object) = view.as_object_mut() {
        let mut teams = person.teams.clone();
        teams.sort();
        teams.dedup();
        object.insert("teams".into(), json!(teams));
    }
    view
}

/// `people.get`: each id in order, once; the unknown and disabled in `missing`.
pub(crate) fn get(people: &People, args: &Value, with_teams: bool) -> Value {
    // One reading of a live directory for the whole call.
    let snapshot;
    let people = match people {
        People::Live(read) => {
            snapshot = People::Listed(read());
            &snapshot
        }
        other => other,
    };
    let mut found = Vec::new();
    let mut missing = Vec::new();
    let mut seen = Vec::new();
    for id in args
        .get("ids")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
        .iter()
        .filter_map(Value::as_str)
    {
        if seen.contains(&id) {
            continue;
        }
        seen.push(id);
        match people.person(id) {
            Some(person) => found.push(view(id, &person, with_teams)),
            None => missing.push(id),
        }
    }
    json!({ "people": found, "missing": missing })
}

/// Whether every word of the query begins a word of the name, any case.
fn matches(name: &str, query: &str) -> bool {
    let words: Vec<String> = name.split_whitespace().map(str::to_lowercase).collect();
    query
        .split_whitespace()
        .map(str::to_lowercase)
        .all(|q| words.iter().any(|w| w.starts_with(&q)))
}

/// `people.search`: active people by name then id, at most `limit`.
pub(crate) fn search(people: &People, args: &Value, with_teams: bool) -> Value {
    let Some(directory) = people.directory() else {
        return json!({ "people": [] });
    };
    let query = args.get("query").and_then(Value::as_str).unwrap_or("");
    let team = args.get("team").and_then(Value::as_str);
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(20)
        .min(limits::PEOPLE_SEARCH_LIMIT);
    let mut hits: Vec<(&str, &Person)> = directory
        .people
        .iter()
        .filter(|(id, p)| {
            !p.disabled
                && matches(p.name(id), query)
                && team.is_none_or(|t| p.teams.iter().any(|pt| pt == t))
        })
        .map(|(id, p)| (id.as_str(), p))
        .collect();
    hits.sort_by(|a, b| {
        a.1.name(a.0)
            .to_lowercase()
            .cmp(&b.1.name(b.0).to_lowercase())
            .then(a.0.cmp(b.0))
    });
    let found: Vec<Value> = hits
        .into_iter()
        .take(usize::try_from(limit).unwrap_or(usize::MAX))
        .map(|(id, p)| view(id, p, with_teams))
        .collect();
    json!({ "people": found })
}

/// `teams.list`: every team by id, with its number of active people.
pub(crate) fn teams(people: &People) -> Value {
    let Some(directory) = people.directory() else {
        return json!({ "teams": [] });
    };
    let teams: Vec<Value> = directory
        .teams
        .iter()
        .map(|(id, name)| {
            let members = directory
                .people
                .values()
                .filter(|p| !p.disabled && p.teams.iter().any(|t| t == id))
                .count();
            json!({ "id": id, "name": name, "members": members })
        })
        .collect();
    json!({ "teams": teams })
}

/// The value of `person.preferences.put`, checked against the limit; `None` forgets it.
pub(crate) fn preferences_value(args: &Value) -> Result<Option<String>, HostError> {
    let value = args.get("value").unwrap_or(&Value::Null);
    if value.is_null() {
        return Ok(None);
    }
    let text = canonical_json(value);
    if text.len() > limits::PREFERENCES_BYTES {
        return Err(HostError::new(
            ErrorKind::TooLarge,
            format!(
                "Preferences hold at most {} bytes of JSON.",
                limits::PREFERENCES_BYTES
            ),
        ));
    }
    Ok(Some(text))
}

/// The reply of `person.preferences.get` for what the store holds.
pub(crate) fn preferences_reply(stored: Option<&str>) -> OpResult {
    let value = stored
        .map(serde_json::from_str::<Value>)
        .transpose()
        .map_err(|_| HostError::new(ErrorKind::Internal, "stored preferences are not JSON"))?
        .unwrap_or(Value::Null);
    Ok(json!({ "value": value }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn directory() -> People {
        let mut camille = Person::member("camille@moreau.fr", Some("Camille Moreau".into()));
        camille.teams = vec!["sales".into(), "admin".into()];
        let mut lea = Person::member("lea@moreau.fr", Some("Léa Martin".into()));
        lea.teams = vec!["sales".into()];
        let mut gone = Person::member("gone@moreau.fr", Some("Camille Gone".into()));
        gone.disabled = true;
        People::Listed(Directory {
            people: [("per_1", camille), ("per_2", lea), ("per_3", gone)]
                .into_iter()
                .map(|(id, p)| (id.to_owned(), p))
                .collect(),
            teams: [("sales", "Sales"), ("admin", "Admins")]
                .into_iter()
                .map(|(a, b)| (a.to_owned(), b.to_owned()))
                .collect(),
        })
    }

    #[test]
    fn gets_in_order_once_and_names_the_missing() {
        let reply = get(
            &directory(),
            &json!({ "ids": ["per_2", "per_9", "per_2", "per_3"] }),
            false,
        );
        assert_eq!(reply["people"][0]["name"], "Léa Martin");
        assert_eq!(reply["people"].as_array().unwrap().len(), 1);
        assert!(reply["people"][0].get("teams").is_none());
        assert_eq!(reply["missing"], json!(["per_9", "per_3"]));
        let with_teams = get(&directory(), &json!({ "ids": ["per_1"] }), true);
        assert_eq!(with_teams["people"][0]["teams"], json!(["admin", "sales"]));
    }

    #[test]
    fn searches_by_word_prefixes_and_team() {
        let names = |args: Value| -> Vec<String> {
            search(&directory(), &args, false)["people"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| p["name"].as_str().unwrap().to_owned())
                .collect()
        };
        assert_eq!(names(json!({ "query": "mar" })), ["Léa Martin"]);
        assert_eq!(names(json!({ "query": "CAM more" })), ["Camille Moreau"]);
        assert_eq!(
            names(json!({ "query": "", "team": "sales" })),
            ["Camille Moreau", "Léa Martin"]
        );
        assert_eq!(
            names(json!({ "query": "", "limit": 1 })),
            ["Camille Moreau"]
        );
    }

    #[test]
    fn counts_active_members_of_each_team() {
        assert_eq!(
            teams(&directory()),
            json!({ "teams": [
                { "id": "admin", "name": "Admins", "members": 1 },
                { "id": "sales", "name": "Sales", "members": 2 }
            ] })
        );
    }

    #[test]
    fn a_job_or_a_disabled_person_has_no_preferences() {
        let people = directory();
        assert_eq!(
            people.person_of(&Actor::User("per_1".into())).unwrap(),
            "per_1"
        );
        for actor in [
            Actor::User("per_3".into()),
            Actor::Job("nightly".into()),
            Actor::None,
        ] {
            assert_eq!(
                people.person_of(&actor).unwrap_err().kind,
                ErrorKind::PersonUnknown
            );
        }
        let big = json!({ "value": "x".repeat(limits::PREFERENCES_BYTES) });
        assert_eq!(
            preferences_value(&big).unwrap_err().kind,
            ErrorKind::TooLarge
        );
        assert_eq!(preferences_value(&json!({ "value": null })).unwrap(), None);
    }
}
