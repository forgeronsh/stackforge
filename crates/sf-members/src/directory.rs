//! The company's directory (`directory.ts` of provider-cloudflare in Rust): its token, what it
//! said of the members and the teams, and the rows that the rules of [`crate::scim`] read and
//! write.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sf_core::access::ADMIN_TEAM;

use crate::store::{MemberError, Members};
use crate::token::{fingerprint, new_token};

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS directory_person (person TEXT PRIMARY KEY REFERENCES person(id) ON DELETE CASCADE, external TEXT, kept TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS directory_team (team TEXT PRIMARY KEY REFERENCES team(id) ON DELETE CASCADE, external TEXT);
CREATE TABLE IF NOT EXISTS directory_token (id INTEGER PRIMARY KEY AUTOINCREMENT, token_sha256 TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, created_by TEXT NOT NULL, used INTEGER);
";

/// The last use of a token is written once an hour at most: a directory calls all day.
const USED_EVERY: i64 = 60 * 60;

/// The directory, for the admin of the server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DirectoryView {
    /// When its token was made, in seconds.
    pub created: i64,
    /// Its last call, to the hour.
    pub used: Option<i64>,
    pub people: i64,
    pub teams: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Name {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) formatted: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) given_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) family_name: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Email {
    pub(crate) value: String,
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    pub(crate) kind: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) primary: bool,
}

/// What the directory says of a person, as we keep it: what we do not use is not kept.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Kept {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) user_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) external_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) display_name: Option<String>,
    #[serde(default)]
    pub(crate) name: Name,
    #[serde(default)]
    pub(crate) emails: Vec<Email>,
}

/// A member, for the directory.
#[derive(Debug, Clone)]
pub(crate) struct Listed {
    pub(crate) id: String,
    pub(crate) email: String,
    pub(crate) name: Option<String>,
    pub(crate) active: bool,
    pub(crate) admin: bool,
    /// `None` while the directory never wrote about them.
    pub(crate) kept: Option<Kept>,
}

/// What is written of a person: the directory's words, and what we make of them.
pub(crate) struct Written {
    pub(crate) email: String,
    pub(crate) name: Option<String>,
    pub(crate) active: bool,
    pub(crate) kept: Kept,
}

/// A team, for the directory: never one of ours.
#[derive(Debug, Clone)]
pub(crate) struct ListedTeam {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) external: Option<String>,
    pub(crate) members: Vec<String>,
}

impl Members {
    /// The company's directory, when it has a token.
    ///
    /// # Errors
    /// When the store fails.
    pub fn directory(&self) -> Result<Option<DirectoryView>, MemberError> {
        let (created, used): (Option<i64>, Option<i64>) = self.conn.query_row(
            "SELECT max(created), max(used) FROM directory_token",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let count = |sql: &str| self.conn.query_row(sql, [], |row| row.get(0));
        let Some(created) = created else {
            return Ok(None);
        };
        Ok(Some(DirectoryView {
            created,
            used,
            people: count("SELECT count(*) FROM directory_person")?,
            teams: count("SELECT count(*) FROM directory_team")?,
        }))
    }

    /// A new token for the directory, shown once. The one before works until this one is used,
    /// so nothing is cut.
    ///
    /// # Errors
    /// When the store fails.
    pub fn new_directory_token(&self, by: &str, now: i64) -> Result<String, MemberError> {
        let token = format!("sfd_{}", new_token()?);
        // One that was replaced before it was ever used is of no use to anyone.
        self.conn
            .execute("DELETE FROM directory_token WHERE used IS NULL", [])?;
        self.conn.execute(
            "INSERT INTO directory_token (token_sha256, created, created_by) VALUES (?1, ?2, ?3)",
            params![fingerprint(&token), now, by],
        )?;
        Ok(token)
    }

    /// The directory is let go: the members and the teams stay as they are.
    ///
    /// # Errors
    /// When the store fails.
    pub fn end_directory(&self) -> Result<(), MemberError> {
        self.conn.execute("DELETE FROM directory_token", [])?;
        Ok(())
    }

    /// Whether this is the directory's token.
    ///
    /// # Errors
    /// When the store fails.
    pub fn directory_opens(&self, token: &str, now: i64) -> Result<bool, MemberError> {
        let found: Option<(i64, Option<i64>)> = self
            .conn
            .query_row(
                "SELECT id, used FROM directory_token WHERE token_sha256 = ?1",
                params![fingerprint(token)],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let Some((id, used)) = found else {
            return Ok(false);
        };
        if used.is_none() {
            self.conn
                .execute("DELETE FROM directory_token WHERE id < ?1", params![id])?;
        }
        if used.is_none_or(|used| used.saturating_add(USED_EVERY) <= now) {
            self.conn.execute(
                "UPDATE directory_token SET used = ?1 WHERE id = ?2",
                params![now, id],
            )?;
        }
        Ok(true)
    }

    /// The member the directory gave this id to, when it gave it to one alone.
    pub(crate) fn listed_as(&self, external: &str) -> Result<Option<String>, MemberError> {
        let mut statement = self
            .conn
            .prepare("SELECT person FROM directory_person WHERE external = ?1 LIMIT 2")?;
        let found: Vec<String> = statement
            .query_map(params![external], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(<[String; 1]>::try_from(found).ok().map(|[person]| person))
    }

    pub(crate) fn listed(&self) -> Result<Vec<Listed>, MemberError> {
        let mut statement = self.conn.prepare(
            "SELECT p.id, p.email, p.name, p.disabled, d.kept, m.team IS NOT NULL FROM person p LEFT JOIN directory_person d ON d.person = p.id LEFT JOIN team_member m ON m.person = p.id AND m.team = ?1 ORDER BY p.id",
        )?;
        let rows = statement.query_map(params![ADMIN_TEAM], |row| {
            Ok(Listed {
                id: row.get(0)?,
                email: row.get(1)?,
                name: row.get(2)?,
                active: row.get::<_, i64>(3)? == 0,
                admin: row.get(5)?,
                kept: row
                    .get::<_, Option<String>>(4)?
                    .and_then(|text| serde_json::from_str(&text).ok()),
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Writes a person, who joins with the invitation that waits for them when they are new.
    pub(crate) fn save_listed(
        &self,
        id: Option<&str>,
        written: &Written,
        now: i64,
    ) -> Result<String, MemberError> {
        let name = written.name.as_deref();
        let person = match id {
            Some(id) => id.to_owned(),
            None => match self.invited_at(&written.email, now)? {
                Some(invited) => self.accept(&invited, name, now)?,
                None => self.add_person(&written.email, name, false, now)?,
            },
        };
        self.conn.execute(
            "UPDATE person SET email = ?2, name = ?3 WHERE id = ?1",
            params![person, written.email, name],
        )?;
        self.set_disabled(&person, !written.active)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO directory_person (person, external, kept) VALUES (?1, ?2, ?3)",
            params![
                person,
                written.kept.external_id,
                serde_json::json!(written.kept).to_string()
            ],
        )?;
        Ok(person)
    }

    /// The directory lets go of a person: they are turned off, and what they did stays.
    pub(crate) fn release_listed(&self, id: &str) -> Result<(), MemberError> {
        self.set_disabled(id, true)?;
        self.conn.execute(
            "DELETE FROM directory_person WHERE person = ?1",
            params![id],
        )?;
        Ok(())
    }

    pub(crate) fn listed_teams(&self) -> Result<Vec<ListedTeam>, MemberError> {
        let mut statement = self.conn.prepare(
            "SELECT t.id, t.name, d.external FROM team t LEFT JOIN directory_team d ON d.team = t.id WHERE t.built_in = 0 ORDER BY t.id",
        )?;
        let mut teams: Vec<ListedTeam> = statement
            .query_map([], |row| {
                Ok(ListedTeam {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    external: row.get(2)?,
                    members: Vec::new(),
                })
            })?
            .collect::<Result<_, _>>()?;
        let mut statement = self
            .conn
            .prepare("SELECT person FROM team_member WHERE team = ?1 ORDER BY person")?;
        for team in &mut teams {
            team.members = statement
                .query_map(params![team.id], |row| row.get(0))?
                .collect::<Result<_, _>>()?;
        }
        Ok(teams)
    }

    /// The teams of ours, which no directory touches: `(id, name)`.
    pub(crate) fn built_in_teams(&self) -> Result<Vec<(String, String)>, MemberError> {
        let mut statement = self
            .conn
            .prepare("SELECT id, name FROM team WHERE built_in = 1")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    pub(crate) fn save_listed_team(&self, team: &ListedTeam) -> Result<(), MemberError> {
        self.put_team(&team.id, &team.name)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO directory_team (team, external) VALUES (?1, ?2)",
            params![team.id, team.external],
        )?;
        self.conn
            .execute("DELETE FROM team_member WHERE team = ?1", params![team.id])?;
        let mut statement = self
            .conn
            .prepare("INSERT OR IGNORE INTO team_member (team, person) VALUES (?1, ?2)")?;
        for person in &team.members {
            statement.execute(params![team.id, person])?;
        }
        Ok(())
    }

    /// The team goes, with what it was given in the apps: a team of the same id, later, is not
    /// given what this one was.
    pub(crate) fn remove_listed_team(&self, id: &str) -> Result<(), MemberError> {
        for table in ["app_access", "app_setting"] {
            self.conn.execute(
                &format!("DELETE FROM {table} WHERE subject = ?1"),
                params![format!("team:{id}")],
            )?;
        }
        self.conn
            .execute("DELETE FROM team WHERE id = ?1", params![id])?;
        Ok(())
    }
}
