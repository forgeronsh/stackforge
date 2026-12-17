//! Who is given something. There are no roles: a person is in teams, and every person of the
//! Organization is part of `everyone`. A grant names a subject; a person holds what any of their
//! subjects holds.

use std::fmt;

/// The team every Organization has, that administers it: it holds every platform permission.
pub const ADMIN_TEAM: &str = "admin";
/// The team every Organization has for the people who build apps.
pub const DEVELOPER_TEAM: &str = "developer";

const EVERYONE: &str = "everyone";
const TEAM_PREFIX: &str = "team:";

/// Everyone of the Organization, or one team.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Subject {
    Everyone,
    Team(String),
}

impl Subject {
    /// Reads `everyone` or `team:<id>`; anything else is not a subject.
    #[must_use]
    pub fn parse(text: &str) -> Option<Self> {
        if text == EVERYONE {
            return Some(Self::Everyone);
        }
        let id = text.strip_prefix(TEAM_PREFIX)?;
        is_team_id(id).then(|| Self::Team(id.to_owned()))
    }

    /// The subject of a team, when the id is one.
    #[must_use]
    pub fn team(id: &str) -> Option<Self> {
        is_team_id(id).then(|| Self::Team(id.to_owned()))
    }
}

impl fmt::Display for Subject {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Everyone => f.write_str(EVERYONE),
            Self::Team(id) => write!(f, "{TEAM_PREFIX}{id}"),
        }
    }
}

/// The id of a team: 2 to 34 lowercase letters, digits and `-`, starting with a letter, and not
/// `everyone`, which would read as a subject that is not a team.
#[must_use]
pub fn is_team_id(id: &str) -> bool {
    let mut chars = id.chars();
    matches!(chars.next(), Some('a'..='z'))
        && (2..=34).contains(&id.len())
        && chars.all(|c| matches!(c, 'a'..='z' | '0'..='9' | '-'))
        && id != EVERYONE
}

/// The subjects of a person in these teams: `everyone` first, then one per team, sorted, each
/// once; what is not a team id is left out.
#[must_use]
pub fn subjects_of<'a>(teams: impl IntoIterator<Item = &'a str>) -> Vec<Subject> {
    let mut ids: Vec<&str> = teams.into_iter().filter(|t| is_team_id(t)).collect();
    ids.sort_unstable();
    ids.dedup();
    std::iter::once(Subject::Everyone)
        .chain(ids.into_iter().map(|id| Subject::Team(id.to_owned())))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_and_writes_subjects() {
        assert_eq!(Subject::parse("everyone"), Some(Subject::Everyone));
        assert_eq!(
            Subject::parse("team:sales"),
            Some(Subject::Team("sales".into()))
        );
        for bad in ["team:everyone", "team:S", "team:a", "sales", "team:-x", ""] {
            assert_eq!(Subject::parse(bad), None, "{bad}");
        }
        assert_eq!(Subject::Team("ops".into()).to_string(), "team:ops");
    }

    #[test]
    fn lists_everyone_first_then_each_team_once() {
        assert_eq!(
            subjects_of(["sales", "admin", "sales", "Bad"]),
            [
                Subject::Everyone,
                Subject::Team("admin".into()),
                Subject::Team("sales".into())
            ]
        );
    }
}
