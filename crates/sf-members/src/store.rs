//! The store of the members: one SQLite file, the rules of `sf-core::access` applied on read.

use std::collections::BTreeMap;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde_json::Value;
use sf_core::access::invitation::normalize_email;
use sf_core::access::platform::{self, BUILT_IN_TEAMS};
use sf_core::access::subject::is_team_id;
use sf_core::access::{
    AppAccess, Assurance, Decision, Grant, Grants, Invitation, InvitationRefusal, Method,
    OrgSession, SessionPolicy, SessionRefusal, Subject, app_session_expiry, subjects_of_person,
};

use crate::token::{fingerprint, new_code, new_id, new_token};

/// How long a mailed sign-in code is valid: ten minutes.
pub const SIGN_IN_CODE_TTL: i64 = 10 * 60;
/// Wrong codes before a code is burnt.
pub(crate) const CODE_ATTEMPTS: i64 = 5;
/// At most this many codes are mailed to one address in [`CODE_WINDOW`] seconds.
pub const CODES_PER_WINDOW: i64 = 5;
pub const CODE_WINDOW: i64 = 60 * 60;
/// How long a handshake code lives between `sign-in` and the app (C10): 30 seconds.
const HANDSHAKE_TTL: i64 = 30;

const SCHEMA: &str = "
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS person (id TEXT PRIMARY KEY, kind TEXT NOT NULL, email TEXT NOT NULL UNIQUE, name TEXT, locale TEXT, time_zone TEXT, disabled INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS team (id TEXT PRIMARY KEY, name TEXT NOT NULL, built_in INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS team_member (team TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE, person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, PRIMARY KEY (team, person));
CREATE TABLE IF NOT EXISTS team_grant (team TEXT PRIMARY KEY REFERENCES team(id) ON DELETE CASCADE, permissions TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS app_access (app TEXT NOT NULL, subject TEXT NOT NULL, grant_json TEXT NOT NULL, PRIMARY KEY (app, subject));
CREATE TABLE IF NOT EXISTS invitation (id TEXT PRIMARY KEY, email TEXT NOT NULL, teams TEXT NOT NULL, invited_by TEXT, token_sha256 TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, expires INTEGER NOT NULL, accepted INTEGER, accepted_by TEXT, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS org_session (id TEXT PRIMARY KEY, token_sha256 TEXT NOT NULL UNIQUE, person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, method TEXT NOT NULL, authenticated_at INTEGER NOT NULL, created INTEGER NOT NULL, touched INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS app_session (token_sha256 TEXT PRIMARY KEY, org_session TEXT NOT NULL REFERENCES org_session(id) ON DELETE CASCADE, app TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS handshake_code (code_sha256 TEXT PRIMARY KEY, org_session TEXT NOT NULL REFERENCES org_session(id) ON DELETE CASCADE, app TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sign_in_code (email TEXT PRIMARY KEY, code_sha256 TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS sign_in_rate (email TEXT PRIMARY KEY, window_start INTEGER NOT NULL, sent INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS phone_code (person TEXT PRIMARY KEY REFERENCES person(id) ON DELETE CASCADE, phone TEXT NOT NULL, code_sha256 TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS notification (id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, app TEXT NOT NULL, tag TEXT, title TEXT NOT NULL, body TEXT, link TEXT, created INTEGER NOT NULL, read INTEGER);
CREATE INDEX IF NOT EXISTS notification_person ON notification (person, id);
CREATE TABLE IF NOT EXISTS message_mail (person TEXT NOT NULL, app TEXT NOT NULL, message TEXT NOT NULL, mail TEXT NOT NULL, PRIMARY KEY (person, app, message));
CREATE TABLE IF NOT EXISTS oauth_client (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL, fetched INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS oauth_grant (id TEXT PRIMARY KEY, client TEXT NOT NULL, person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, resource TEXT NOT NULL, scope TEXT NOT NULL, method TEXT NOT NULL, authenticated_at INTEGER NOT NULL, created INTEGER NOT NULL, used INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS oauth_code (code_sha256 TEXT PRIMARY KEY, client TEXT NOT NULL, person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, redirect_uri TEXT NOT NULL, challenge TEXT NOT NULL, resource TEXT NOT NULL, scope TEXT NOT NULL, method TEXT NOT NULL, authenticated_at INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, grant_id TEXT);
CREATE TABLE IF NOT EXISTS oauth_token (token_sha256 TEXT PRIMARY KEY, grant_id TEXT NOT NULL REFERENCES oauth_grant(id) ON DELETE CASCADE, kind TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
";

/// Why a code was not accepted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CodeRefusal {
    /// No code was sent to this address, or it was used.
    Unknown,
    Expired,
    Wrong,
    /// Too many wrong codes: ask for a new one.
    Burnt,
}

/// Why an operation on the members failed.
#[derive(Debug, thiserror::Error)]
pub enum MemberError {
    #[error("the members store failed: {0}")]
    Store(#[from] rusqlite::Error),
    #[error("no randomness to make a secret: {0}")]
    Random(#[from] getrandom::Error),
    #[error("no team `{0}`")]
    UnknownTeam(String),
    #[error("`{0}` is not a valid team id")]
    BadTeamId(String),
    #[error("the team `{0}` is built in: it stays")]
    BuiltInTeam(String),
    #[error("no person `{0}`")]
    UnknownPerson(String),
    #[error("a person already has the address {0}")]
    EmailTaken(String),
    #[error("the invitation is unknown")]
    InvitationUnknown,
    #[error("the invitation cannot be accepted: {}", .0.as_str())]
    Invitation(InvitationRefusal),
    #[error("the session is unknown")]
    SessionUnknown,
    #[error("the session no longer lets its person in: {}", .0.as_str())]
    Session(SessionRefusal),
    #[error("the code is not accepted: {0:?}")]
    Code(CodeRefusal),
    #[error("you cannot give what you do not hold: {}", .0.join(", "))]
    Escalation(Vec<&'static str>),
    #[error("the admin team always holds every permission")]
    LockedTeam,
    #[error("this company account is not a member")]
    CompanyUnknown,
    #[error("this member signs in with another account of the company")]
    CompanyTaken,
    #[error("OAuth: {}", .0.as_str())]
    OAuth(crate::oauth::OAuthRefusal),
    /// What a change to the machines, the webhooks or the company's sign-in did wrong, in a sentence.
    #[error("{0}")]
    Refused(String),
}

/// A person, as the store keeps them, with their teams.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PersonRow {
    pub id: String,
    pub kind: String,
    pub email: String,
    pub name: Option<String>,
    pub locale: Option<String>,
    pub time_zone: Option<String>,
    pub disabled: bool,
    pub teams: Vec<String>,
}

/// An invitation still waiting for its person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingInvitation {
    pub id: String,
    pub email: String,
    pub teams: Vec<String>,
    pub invited_by: Option<String>,
    /// Seconds since the epoch.
    pub expires: i64,
}

/// An invitation as its acceptance needs it.
pub(crate) struct Invited {
    id: String,
    pub(crate) invitation: Invitation,
    teams: Vec<String>,
}

/// Who a valid session lets in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionInfo {
    pub session: String,
    pub person: String,
    pub assurance: Assurance,
}

/// A session as its person sees it on their account page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRow {
    pub id: String,
    /// How the person last proved who they are (`email_code`, `invitation`).
    pub method: String,
    pub created: i64,
    /// When it was last used, to the hour.
    pub touched: i64,
    pub expires: i64,
    /// The apps it has opened and that are still open, by name.
    pub apps: Vec<String>,
}

/// An app session made by the handshake: its cookie value, shown once, and its end.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppSession {
    pub token: String,
    pub expires: i64,
}

/// The members of one Organization.
pub struct Members {
    pub(crate) conn: Connection,
    policy: SessionPolicy,
}

pub(crate) fn strings(text: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(text).unwrap_or_default()
}

pub(crate) fn json_list(items: &[impl AsRef<str>]) -> String {
    Value::from(
        items
            .iter()
            .map(|i| i.as_ref().to_owned())
            .collect::<Vec<_>>(),
    )
    .to_string()
}

impl Members {
    /// A store in memory (tests).
    ///
    /// # Errors
    /// When SQLite cannot open.
    pub fn memory(policy: SessionPolicy) -> Result<Self, MemberError> {
        Self::init(Connection::open_in_memory()?, policy)
    }

    /// The store of a server: one file.
    ///
    /// # Errors
    /// When the file cannot be opened.
    pub fn file(path: &Path, policy: SessionPolicy) -> Result<Self, MemberError> {
        Self::init(Connection::open(path)?, policy)
    }

    fn init(conn: Connection, policy: SessionPolicy) -> Result<Self, MemberError> {
        conn.execute_batch(SCHEMA)?;
        conn.execute_batch(crate::machines::SCHEMA)?;
        conn.execute_batch(crate::webhooks::SCHEMA)?;
        conn.execute_batch(crate::company::SCHEMA)?;
        conn.execute_batch(crate::devices::SCHEMA)?;
        conn.execute_batch(crate::directory::SCHEMA)?;
        conn.execute_batch(crate::settings::SCHEMA)?;
        // A store of before the mails waited for the notifications has no such column.
        if !conn.column_exists(None, "notification", "message")? {
            conn.execute_batch("ALTER TABLE notification ADD COLUMN message TEXT")?;
        }
        if !conn.column_exists(None, "notification", "pushed")? {
            conn.execute_batch("ALTER TABLE notification ADD COLUMN pushed INTEGER")?;
        }
        if !conn.column_exists(None, "person", "phone")? {
            conn.execute_batch("ALTER TABLE person ADD COLUMN phone TEXT")?;
        }
        if !conn.column_exists(None, "notification", "actor")? {
            conn.execute_batch("ALTER TABLE notification ADD COLUMN actor TEXT")?;
        }
        for team in BUILT_IN_TEAMS {
            conn.execute(
                "INSERT OR IGNORE INTO team (id, name, built_in) VALUES (?1, ?2, 1)",
                params![team.id, team.name],
            )?;
            conn.execute(
                "INSERT OR IGNORE INTO team_grant (team, permissions) VALUES (?1, ?2)",
                params![team.id, json_list(team.permissions)],
            )?;
        }
        Ok(Self { conn, policy })
    }

    /// Several writes that count together. It takes its turn to write from the start: what begins
    /// by reading is refused at once when the server, or a command beside it, writes meanwhile.
    pub(crate) fn writing(&self) -> rusqlite::Result<Transaction<'_>> {
        Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)
    }

    #[must_use]
    pub const fn policy(&self) -> &SessionPolicy {
        &self.policy
    }

    // People and teams.

    /// Adds a member (or a guest) and returns their `per_` id.
    ///
    /// # Errors
    /// `EmailTaken` when the address already has a person.
    pub fn add_person(
        &self,
        email: &str,
        name: Option<&str>,
        guest: bool,
        now: i64,
    ) -> Result<String, MemberError> {
        let email = normalize_email(email);
        if self.person_by_email(&email)?.is_some() {
            return Err(MemberError::EmailTaken(email));
        }
        let id = new_id(sf_core::access::ids::PERSON, now)?;
        self.conn.execute(
            "INSERT INTO person (id, kind, email, name, created) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, if guest { "guest" } else { "member" }, email, name, now],
        )?;
        Ok(id)
    }

    fn teams_of(&self, person: &str) -> Result<Vec<String>, MemberError> {
        let mut statement = self
            .conn
            .prepare("SELECT team FROM team_member WHERE person = ?1 ORDER BY team")?;
        let rows = statement.query_map(params![person], |row| row.get(0))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    fn row(&self, row: &rusqlite::Row<'_>) -> rusqlite::Result<PersonRow> {
        Ok(PersonRow {
            id: row.get(0)?,
            kind: row.get(1)?,
            email: row.get(2)?,
            name: row.get(3)?,
            locale: row.get(4)?,
            time_zone: row.get(5)?,
            disabled: row.get::<_, i64>(6)? != 0,
            teams: Vec::new(),
        })
    }

    const PERSON_COLUMNS: &'static str = "id, kind, email, name, locale, time_zone, disabled";

    /// A person and their teams.
    ///
    /// # Errors
    /// When the store fails.
    pub fn person(&self, id: &str) -> Result<Option<PersonRow>, MemberError> {
        let sql = format!("SELECT {} FROM person WHERE id = ?1", Self::PERSON_COLUMNS);
        let found = self
            .conn
            .query_row(&sql, params![id], |row| self.row(row))
            .optional()?;
        found
            .map(|mut p| {
                p.teams = self.teams_of(&p.id)?;
                Ok(p)
            })
            .transpose()
    }

    pub(crate) fn person_by_email(&self, email: &str) -> Result<Option<PersonRow>, MemberError> {
        let id: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM person WHERE email = ?1",
                params![normalize_email(email)],
                |row| row.get(0),
            )
            .optional()?;
        id.map_or(Ok(None), |id| self.person(&id))
    }

    /// A person by their id or their address.
    ///
    /// # Errors
    /// When the store fails.
    pub fn find_person(&self, who: &str) -> Result<Option<PersonRow>, MemberError> {
        self.person(who)?
            .map_or_else(|| self.person_by_email(who), |found| Ok(Some(found)))
    }

    /// Everyone, by name then id.
    ///
    /// # Errors
    /// When the store fails.
    pub fn people(&self) -> Result<Vec<PersonRow>, MemberError> {
        let sql = format!(
            "SELECT {} FROM person ORDER BY lower(coalesce(name, id)), id",
            Self::PERSON_COLUMNS
        );
        let mut statement = self.conn.prepare(&sql)?;
        let rows: Vec<PersonRow> = statement
            .query_map([], |row| self.row(row))?
            .collect::<Result<_, _>>()?;
        rows.into_iter()
            .map(|mut p| {
                p.teams = self.teams_of(&p.id)?;
                Ok(p)
            })
            .collect()
    }

    /// Disables or enables a person; disabling ends every session at once.
    ///
    /// # Errors
    /// `UnknownPerson`.
    pub fn set_disabled(&self, person: &str, disabled: bool) -> Result<(), MemberError> {
        let changed = self.conn.execute(
            "UPDATE person SET disabled = ?2 WHERE id = ?1",
            params![person, i64::from(disabled)],
        )?;
        if changed == 0 {
            return Err(MemberError::UnknownPerson(person.to_owned()));
        }
        if disabled {
            self.revoke_sessions_of(person)?;
        }
        Ok(())
    }

    /// Creates a team, or renames it.
    ///
    /// # Errors
    /// `BadTeamId`.
    pub fn put_team(&self, id: &str, name: &str) -> Result<(), MemberError> {
        if !is_team_id(id) {
            return Err(MemberError::BadTeamId(id.to_owned()));
        }
        self.conn.execute(
            "INSERT INTO team (id, name) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET name = excluded.name",
            params![id, name],
        )?;
        Ok(())
    }

    /// Deletes a team: its people stay in the Organization, and what it opened closes.
    ///
    /// # Errors
    /// `UnknownTeam`, `BuiltInTeam`.
    pub fn delete_team(&self, id: &str) -> Result<(), MemberError> {
        self.require_team(id)?;
        if BUILT_IN_TEAMS.iter().any(|t| t.id == id) {
            return Err(MemberError::BuiltInTeam(id.to_owned()));
        }
        let change = self.conn.unchecked_transaction()?;
        change.execute(
            "DELETE FROM app_access WHERE subject = ?1",
            params![format!("team:{id}")],
        )?;
        // Its people and its permissions go with it (ON DELETE CASCADE).
        change.execute("DELETE FROM team WHERE id = ?1", params![id])?;
        change.commit()?;
        Ok(())
    }

    /// Every team by id, with its name.
    ///
    /// # Errors
    /// When the store fails.
    pub fn teams(&self) -> Result<Vec<(String, String)>, MemberError> {
        let mut statement = self.conn.prepare("SELECT id, name FROM team ORDER BY id")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Puts a person in a team.
    ///
    /// # Errors
    /// `UnknownTeam`, `UnknownPerson`.
    pub fn add_to_team(&self, team: &str, person: &str) -> Result<(), MemberError> {
        self.require_team(team)?;
        if self.person(person)?.is_none() {
            return Err(MemberError::UnknownPerson(person.to_owned()));
        }
        self.conn.execute(
            "INSERT OR IGNORE INTO team_member (team, person) VALUES (?1, ?2)",
            params![team, person],
        )?;
        Ok(())
    }

    /// Takes a person out of a team.
    ///
    /// # Errors
    /// When the store fails.
    pub fn remove_from_team(&self, team: &str, person: &str) -> Result<(), MemberError> {
        self.conn.execute(
            "DELETE FROM team_member WHERE team = ?1 AND person = ?2",
            params![team, person],
        )?;
        Ok(())
    }

    fn require_team(&self, team: &str) -> Result<(), MemberError> {
        let found: Option<String> = self
            .conn
            .query_row("SELECT id FROM team WHERE id = ?1", params![team], |row| {
                row.get(0)
            })
            .optional()?;
        found
            .map(drop)
            .ok_or_else(|| MemberError::UnknownTeam(team.to_owned()))
    }

    // The platform: who administers the Organization.

    fn team_permissions(&self, team: &str) -> Result<Vec<String>, MemberError> {
        let text: Option<String> = self
            .conn
            .query_row(
                "SELECT permissions FROM team_grant WHERE team = ?1",
                params![team],
                |row| row.get(0),
            )
            .optional()?;
        Ok(text.map(|t| strings(&t)).unwrap_or_default())
    }

    /// A person's platform permissions, in catalog order; none when disabled.
    ///
    /// # Errors
    /// When the store fails.
    pub fn platform_permissions(&self, person: &str) -> Result<Vec<&'static str>, MemberError> {
        let Some(row) = self.person(person)?.filter(|p| !p.disabled) else {
            return Ok(Vec::new());
        };
        let mut granted = Vec::new();
        for team in &row.teams {
            granted.extend(self.team_permissions(team)?);
        }
        let held = platform::catalog().expand(granted.iter().map(String::as_str));
        Ok(platform::catalog()
            .permissions()
            .iter()
            .map(|p| p.name)
            .filter(|n| held.contains(n))
            .collect())
    }

    /// Whether `by` may put someone in `teams`: they must hold every platform permission those
    /// give (no escalation).
    ///
    /// # Errors
    /// `Escalation` with what `by` lacks.
    pub fn may_give_teams(&self, by: &str, teams: &[&str]) -> Result<(), MemberError> {
        let mut given = Vec::new();
        for team in teams {
            given.extend(self.team_permissions(team)?);
        }
        let held = self.platform_permissions(by)?;
        let missing = platform::catalog()
            .missing_to_grant(held.iter().copied(), given.iter().map(String::as_str));
        if missing.is_empty() {
            Ok(())
        } else {
            Err(MemberError::Escalation(missing))
        }
    }

    /// Gives a team platform permissions, as `by` (who must hold them all: no escalation).
    /// What is stored is the fewest grants that give the same.
    ///
    /// # Errors
    /// `LockedTeam` for the admin team, `Escalation` with what `by` lacks.
    pub fn set_team_permissions(
        &self,
        by: &str,
        team: &str,
        permissions: &[&str],
    ) -> Result<(), MemberError> {
        if team == sf_core::access::ADMIN_TEAM {
            return Err(MemberError::LockedTeam);
        }
        self.require_team(team)?;
        let held = self.platform_permissions(by)?;
        let catalog = platform::catalog();
        // Taking away is giving too: what the team had and loses must be held as well.
        let before = self.team_permissions(team)?;
        let touched: Vec<&str> = permissions
            .iter()
            .copied()
            .chain(before.iter().map(String::as_str))
            .collect();
        let missing = catalog.missing_to_grant(held.iter().copied(), touched);
        if !missing.is_empty() {
            return Err(MemberError::Escalation(missing));
        }
        let stored = catalog.minimal(permissions.iter().copied());
        self.conn.execute(
            "INSERT INTO team_grant (team, permissions) VALUES (?1, ?2) ON CONFLICT (team) DO UPDATE SET permissions = excluded.permissions",
            params![team, json_list(&stored)],
        )?;
        Ok(())
    }

    // Access to apps.

    /// Writes the grants an app gets when installed (admins all, everyone the default
    /// profile), unless the app already has grants.
    ///
    /// # Errors
    /// When the store fails.
    pub fn install_app(&self, app: &str, access: &AppAccess) -> Result<(), MemberError> {
        self.keep_levels(app, &access.all_levels())?;
        if self.app_grants(app)?.is_some() {
            return Ok(());
        }
        for (subject, grant) in access.default_grants() {
            self.set_app_grant(app, &subject, &grant)?;
        }
        Ok(())
    }

    /// Gives a subject a grant in an app; `Grant::None` removes the subject's line.
    ///
    /// # Errors
    /// When the store fails.
    pub fn set_app_grant(
        &self,
        app: &str,
        subject: &Subject,
        grant: &Grant,
    ) -> Result<(), MemberError> {
        self.set_app_grant_until(app, subject, grant, None)
    }

    /// The same, for good (`None`) or until a time (seconds): it is kept beside the grant, and
    /// past it the grant gives nothing.
    ///
    /// # Errors
    /// When the store fails.
    pub fn set_app_grant_until(
        &self,
        app: &str,
        subject: &Subject,
        grant: &Grant,
        until: Option<i64>,
    ) -> Result<(), MemberError> {
        if *grant == Grant::None {
            self.conn.execute(
                "DELETE FROM app_access WHERE app = ?1 AND subject = ?2",
                params![app, subject.to_string()],
            )?;
            return Ok(());
        }
        let mut kept = grant.to_json();
        if let (Some(end), Some(fields)) = (until, kept.as_object_mut()) {
            fields.insert("until".to_owned(), Value::from(end));
        }
        self.conn.execute(
            "INSERT INTO app_access (app, subject, grant_json) VALUES (?1, ?2, ?3) ON CONFLICT (app, subject) DO UPDATE SET grant_json = excluded.grant_json",
            params![app, subject.to_string(), kept.to_string()],
        )?;
        Ok(())
    }

    /// When the grants of an app that end by themselves do (seconds), by subject.
    ///
    /// # Errors
    /// When the store fails.
    pub fn app_grant_ends(&self, app: &str) -> Result<BTreeMap<String, i64>, MemberError> {
        let mut statement = self.conn.prepare(
            "SELECT subject, json_extract(grant_json, '$.until') FROM app_access WHERE app = ?1 AND json_extract(grant_json, '$.until') IS NOT NULL",
        )?;
        let rows = statement.query_map(params![app], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Forgets who had access to an app that is erased, its settings, what it told them, and its
    /// machines.
    ///
    /// # Errors
    /// When the store fails.
    pub fn forget_app(&self, app: &str) -> Result<(), MemberError> {
        for table in [
            "app_access",
            "app_setting",
            "app_session",
            "handshake_code",
            "notification",
        ] {
            self.conn
                .execute(&format!("DELETE FROM {table} WHERE app = ?1"), params![app])?;
        }
        self.forget_app_of_machines(app)
    }

    /// The grants of an app that hold now; `None` before it is installed.
    ///
    /// # Errors
    /// When the store fails.
    pub fn app_grants(&self, app: &str) -> Result<Option<Grants>, MemberError> {
        // An ended grant is still a line: without it, an app whose grants all ended would read as
        // one not installed yet, and open to everyone.
        let mut statement = self.conn.prepare(
            "SELECT subject, grant_json, COALESCE(json_extract(grant_json, '$.until') <= CAST(strftime('%s', 'now') AS INTEGER), 0) FROM app_access WHERE app = ?1",
        )?;
        let rows: Vec<(String, String, bool)> = statement
            .query_map(params![app], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })?
            .collect::<Result<_, _>>()?;
        if rows.is_empty() {
            return Ok(None);
        }
        Ok(Some(
            rows.into_iter()
                .filter(|(_, _, ended)| !ended)
                .filter_map(|(subject, grant, _)| {
                    let grant = serde_json::from_str::<Value>(&grant).ok()?;
                    Some((Subject::parse(&subject)?, Grant::from_json(&grant)?))
                })
                .collect(),
        ))
    }

    fn subjects(&self, person: &str) -> Result<Option<Vec<Subject>>, MemberError> {
        Ok(self
            .person(person)?
            .filter(|p| !p.disabled)
            .map(|p| subjects_of_person(person, p.teams.iter().map(String::as_str))))
    }

    /// The levels a person holds in an app; none when disabled or unknown.
    ///
    /// # Errors
    /// When the store fails.
    pub fn levels(
        &self,
        person: &str,
        app: &str,
        access: &AppAccess,
    ) -> Result<Vec<String>, MemberError> {
        let Some(subjects) = self.subjects(person)? else {
            return Ok(Vec::new());
        };
        let grants = self
            .app_grants(app)?
            .unwrap_or_else(|| access.default_grants());
        Ok(access.levels(&subjects, &grants))
    }

    /// Whether a person may use what requires `level` in an app, and why.
    ///
    /// # Errors
    /// When the store fails.
    pub fn decide(
        &self,
        person: &str,
        app: &str,
        access: &AppAccess,
        level: &str,
    ) -> Result<Decision, MemberError> {
        let subjects = self.subjects(person)?.unwrap_or_default();
        let grants = self
            .app_grants(app)?
            .unwrap_or_else(|| access.default_grants());
        Ok(access.decide(&subjects, &grants, level))
    }

    // Invitations.

    /// Invites an address into teams: the token goes in the mail's link, shown once. A pending
    /// invitation of the same address is revoked.
    ///
    /// # Errors
    /// `EmailTaken` when the address is already a person, `UnknownTeam`.
    pub fn invite(
        &self,
        email: &str,
        teams: &[&str],
        invited_by: Option<&str>,
        now: i64,
    ) -> Result<(String, String), MemberError> {
        let invitation = Invitation::new(email, now);
        if self.person_by_email(&invitation.email)?.is_some() {
            return Err(MemberError::EmailTaken(invitation.email));
        }
        for team in teams {
            self.require_team(team)?;
        }
        self.conn.execute(
            "UPDATE invitation SET revoked = 1 WHERE email = ?1 AND accepted IS NULL",
            params![invitation.email],
        )?;
        let id = new_id(sf_core::access::ids::INVITATION, now)?;
        let token = new_token()?;
        self.conn.execute(
            "INSERT INTO invitation (id, email, teams, invited_by, token_sha256, created, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                invitation.email,
                json_list(teams),
                invited_by,
                fingerprint(&token),
                invitation.created,
                invitation.expires
            ],
        )?;
        Ok((id, token))
    }

    /// Withdraws a waiting invitation: its link stops working.
    ///
    /// # Errors
    /// When the store fails.
    pub fn revoke_invitation(&self, id: &str) -> Result<(), MemberError> {
        self.conn.execute(
            "UPDATE invitation SET revoked = 1 WHERE id = ?1 AND accepted IS NULL",
            params![id],
        )?;
        Ok(())
    }

    /// When each person last used a session (seconds), those who ever signed in.
    ///
    /// # Errors
    /// When the store fails.
    pub fn last_seen(&self) -> Result<BTreeMap<String, i64>, MemberError> {
        let mut statement = self
            .conn
            .prepare("SELECT person, MAX(touched) FROM org_session GROUP BY person")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The invitations not accepted, revoked nor expired at `now`, oldest first.
    ///
    /// # Errors
    /// When the store fails.
    pub fn invitations(&self, now: i64) -> Result<Vec<PendingInvitation>, MemberError> {
        let mut statement = self.conn.prepare(
            "SELECT id, email, teams, invited_by, expires FROM invitation WHERE accepted IS NULL AND revoked = 0 AND expires > ?1 ORDER BY created, id",
        )?;
        let rows = statement.query_map(params![now], |row| {
            Ok(PendingInvitation {
                id: row.get(0)?,
                email: row.get(1)?,
                teams: strings(&row.get::<_, String>(2)?),
                invited_by: row.get(3)?,
                expires: row.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Accepts an invitation by its token, for whoever proved `email`: creates the person in
    /// the invited teams.
    ///
    /// # Errors
    /// `InvitationUnknown`, `Invitation` with the refusal.
    pub fn accept_invitation(
        &self,
        token: &str,
        email: &str,
        name: Option<&str>,
        now: i64,
    ) -> Result<String, MemberError> {
        // Where the company's account is required, an invitation is accepted with it.
        if self.company_required()? {
            return Err(MemberError::InvitationUnknown);
        }
        let found = self
            .invited_with(token)?
            .ok_or(MemberError::InvitationUnknown)?;
        found
            .invitation
            .check_accept(email, now)
            .map_err(MemberError::Invitation)?;
        self.accept(&found, name, now)
    }

    const INVITED_COLUMNS: &'static str =
        "SELECT id, email, teams, created, expires, accepted, revoked FROM invitation";

    fn invited(row: &rusqlite::Row<'_>) -> rusqlite::Result<Invited> {
        Ok(Invited {
            id: row.get(0)?,
            invitation: Invitation {
                email: row.get(1)?,
                created: row.get(3)?,
                expires: row.get(4)?,
                accepted: row.get(5)?,
                revoked: row.get::<_, i64>(6)? != 0,
            },
            teams: strings(&row.get::<_, String>(2)?),
        })
    }

    /// The invitation whose link holds `token`.
    pub(crate) fn invited_with(&self, token: &str) -> Result<Option<Invited>, MemberError> {
        let sql = format!("{} WHERE token_sha256 = ?1", Self::INVITED_COLUMNS);
        let found = self
            .conn
            .query_row(&sql, params![fingerprint(token)], Self::invited);
        Ok(found.optional()?)
    }

    /// The invitation that waits for an address.
    pub(crate) fn invited_at(&self, email: &str, now: i64) -> Result<Option<Invited>, MemberError> {
        let sql = format!(
            "{} WHERE email = ?1 AND accepted IS NULL AND revoked = 0 AND expires > ?2 ORDER BY created DESC LIMIT 1",
            Self::INVITED_COLUMNS
        );
        let address = normalize_email(email);
        let found = self
            .conn
            .query_row(&sql, params![address, now], Self::invited);
        Ok(found.optional()?)
    }

    /// The invited person joins the invited teams that still exist.
    pub(crate) fn accept(
        &self,
        invited: &Invited,
        name: Option<&str>,
        now: i64,
    ) -> Result<String, MemberError> {
        let person = self.add_person(&invited.invitation.email, name, false, now)?;
        for team in &invited.teams {
            // A team deleted since the invitation is skipped.
            if self.require_team(team).is_ok() {
                self.add_to_team(team, &person)?;
            }
        }
        self.conn.execute(
            "UPDATE invitation SET accepted = ?2, accepted_by = ?3 WHERE id = ?1",
            params![invited.id, now, person],
        )?;
        Ok(person)
    }

    // Sign-in codes by mail.

    /// Counts one more code to an address or a phone; false past those of an hour.
    pub(crate) fn may_send_code(&self, address: &str, now: i64) -> Result<bool, MemberError> {
        let window: Option<(i64, i64)> = self
            .conn
            .query_row(
                "SELECT window_start, sent FROM sign_in_rate WHERE email = ?1",
                params![address],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let (start, sent) = match window {
            Some((start, sent)) if now < start.saturating_add(CODE_WINDOW) => (start, sent),
            _ => (now, 0),
        };
        if sent >= CODES_PER_WINDOW {
            return Ok(false);
        }
        self.conn.execute(
            "INSERT INTO sign_in_rate (email, window_start, sent) VALUES (?1, ?2, ?3) ON CONFLICT (email) DO UPDATE SET window_start = excluded.window_start, sent = excluded.sent",
            params![address, start, sent.saturating_add(1)],
        )?;
        Ok(true)
    }

    /// A six-digit code for an active person's address, to mail; `None` for an address that is
    /// no one's, or that got [`CODES_PER_WINDOW`] codes in the last hour (the screen says the
    /// same either way). A new code replaces the last one.
    ///
    /// # Errors
    /// When the store fails.
    pub fn sign_in_code(&self, email: &str, now: i64) -> Result<Option<String>, MemberError> {
        let Some(person) = self.person_by_email(email)?.filter(|p| !p.disabled) else {
            return Ok(None);
        };
        if self.company_only(&person.teams)? {
            return Ok(None);
        }
        if !self.may_send_code(&person.email, now)? {
            return Ok(None);
        }
        let code = new_code()?;
        self.conn.execute(
            "INSERT INTO sign_in_code (email, code_sha256, expires, attempts) VALUES (?1, ?2, ?3, 0) ON CONFLICT (email) DO UPDATE SET code_sha256 = excluded.code_sha256, expires = excluded.expires, attempts = 0",
            params![person.email, fingerprint(&code), now.saturating_add(SIGN_IN_CODE_TTL)],
        )?;
        Ok(Some(code))
    }

    /// Checks a mailed code; once right, it is used up and the person's id is returned.
    ///
    /// # Errors
    /// `Code` with the refusal.
    pub fn check_sign_in_code(
        &self,
        email: &str,
        code: &str,
        now: i64,
    ) -> Result<String, MemberError> {
        let email = normalize_email(email);
        let found: Option<(String, i64, i64)> = self
            .conn
            .query_row(
                "SELECT code_sha256, expires, attempts FROM sign_in_code WHERE email = ?1",
                params![email],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let (stored, expires, attempts) = found.ok_or(MemberError::Code(CodeRefusal::Unknown))?;
        if attempts >= CODE_ATTEMPTS {
            return Err(MemberError::Code(CodeRefusal::Burnt));
        }
        if now >= expires {
            return Err(MemberError::Code(CodeRefusal::Expired));
        }
        if fingerprint(code.trim()) != stored {
            self.conn.execute(
                "UPDATE sign_in_code SET attempts = attempts + 1 WHERE email = ?1",
                params![email],
            )?;
            return Err(MemberError::Code(CodeRefusal::Wrong));
        }
        self.conn
            .execute("DELETE FROM sign_in_code WHERE email = ?1", params![email])?;
        let person = self
            .person_by_email(&email)?
            .filter(|p| !p.disabled)
            .ok_or(MemberError::Code(CodeRefusal::Unknown))?;
        if self.company_only(&person.teams)? {
            return Err(MemberError::Code(CodeRefusal::Unknown));
        }
        Ok(person.id)
    }

    // Sessions.

    /// Starts an Organization session after a sign-in: its token goes in the `sign-in` cookie.
    ///
    /// # Errors
    /// `UnknownPerson` for an unknown or disabled person.
    pub fn start_session(
        &self,
        person: &str,
        method: Method,
        now: i64,
    ) -> Result<(String, String), MemberError> {
        self.start_session_proven(person, method, now, now)
    }

    /// The same, for a proof made elsewhere: it keeps its own time (`proven`), never a later one.
    ///
    /// # Errors
    /// `UnknownPerson` for an unknown or disabled person.
    pub fn start_session_proven(
        &self,
        person: &str,
        method: Method,
        proven: i64,
        now: i64,
    ) -> Result<(String, String), MemberError> {
        if self.person(person)?.is_none_or(|p| p.disabled) {
            return Err(MemberError::UnknownPerson(person.to_owned()));
        }
        let session = OrgSession::start(&self.policy, method, now);
        let id = new_id(sf_core::access::ids::SESSION, now)?;
        let token = new_token()?;
        self.conn.execute(
            "INSERT INTO org_session (id, token_sha256, person, method, authenticated_at, created, touched, expires) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![id, fingerprint(&token), person, method.as_str(), proven.min(now), session.created, session.touched, session.expires],
        )?;
        Ok((id, token))
    }

    fn org_session(
        &self,
        column: &str,
        key: &str,
    ) -> Result<Option<(String, String, OrgSession)>, MemberError> {
        let sql = format!(
            "SELECT id, person, method, authenticated_at, created, touched, expires, revoked FROM org_session WHERE {column} = ?1"
        );
        Ok(self
            .conn
            .query_row(&sql, params![key], |row| {
                let method: String = row.get(2)?;
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    OrgSession {
                        assurance: Assurance {
                            method: Method::parse(&method).unwrap_or(Method::EmailCode),
                            at: row.get(3)?,
                        },
                        created: row.get(4)?,
                        touched: row.get(5)?,
                        expires: row.get(6)?,
                        revoked: row.get::<_, i64>(7)? != 0,
                    },
                ))
            })
            .optional()?)
    }

    fn check(
        &self,
        id: &str,
        person: &str,
        session: &OrgSession,
        now: i64,
    ) -> Result<SessionInfo, MemberError> {
        let active = self.person(person)?.is_some_and(|p| !p.disabled);
        session
            .check(&self.policy, active, now)
            .map_err(MemberError::Session)?;
        if let Some(expires) = session.touch(&self.policy, now) {
            self.conn.execute(
                "UPDATE org_session SET touched = ?2, expires = ?3 WHERE id = ?1",
                params![id, now, expires],
            )?;
        }
        Ok(SessionInfo {
            session: id.to_owned(),
            person: person.to_owned(),
            assurance: session.assurance,
        })
    }

    /// Who an Organization session's token lets in, moving its end forward when due.
    ///
    /// # Errors
    /// `SessionUnknown`, `Session` with the refusal.
    pub fn session(&self, token: &str, now: i64) -> Result<SessionInfo, MemberError> {
        let (id, person, session) = self
            .org_session("token_sha256", &fingerprint(token))?
            .ok_or(MemberError::SessionUnknown)?;
        self.check(&id, &person, &session, now)
    }

    /// A new proof in a session (a passkey for an action that asks for one).
    ///
    /// # Errors
    /// When the store fails.
    pub fn prove(&self, session: &str, method: Method, now: i64) -> Result<(), MemberError> {
        self.conn.execute(
            "UPDATE org_session SET method = ?2, authenticated_at = ?3 WHERE id = ?1",
            params![session, method.as_str(), now],
        )?;
        Ok(())
    }

    /// The sessions of a person still open at `now`, the newest first.
    ///
    /// # Errors
    /// When the store fails.
    pub fn sessions_of(&self, person: &str, now: i64) -> Result<Vec<SessionRow>, MemberError> {
        let mut statement = self.conn.prepare(
            "SELECT id, method, created, touched, expires FROM org_session WHERE person = ?1 AND revoked = 0 AND expires > ?2 ORDER BY created DESC, id DESC",
        )?;
        let rows: Vec<SessionRow> = statement
            .query_map(params![person, now], |row| {
                Ok(SessionRow {
                    id: row.get(0)?,
                    method: row.get(1)?,
                    created: row.get(2)?,
                    touched: row.get(3)?,
                    expires: row.get(4)?,
                    apps: Vec::new(),
                })
            })?
            .collect::<Result<_, _>>()?;
        let mut apps = self.conn.prepare(
            "SELECT DISTINCT app FROM app_session WHERE org_session = ?1 AND expires > ?2 ORDER BY app",
        )?;
        rows.into_iter()
            .map(|mut row| {
                row.apps = apps
                    .query_map(params![row.id, now], |r| r.get(0))?
                    .collect::<Result<_, _>>()?;
                Ok(row)
            })
            .collect()
    }

    /// Ends a session and every app session made from it.
    ///
    /// # Errors
    /// When the store fails.
    pub fn revoke_session(&self, session: &str) -> Result<(), MemberError> {
        self.conn.execute(
            "UPDATE org_session SET revoked = 1 WHERE id = ?1",
            params![session],
        )?;
        self.conn.execute(
            "DELETE FROM app_session WHERE org_session = ?1",
            params![session],
        )?;
        // Signed out: nothing shows any more on the browsers of this session.
        self.conn
            .execute("DELETE FROM device WHERE session = ?1", params![session])?;
        Ok(())
    }

    /// Ends every session of a person (removed, disabled, or "sign out everywhere").
    ///
    /// # Errors
    /// When the store fails.
    pub fn revoke_sessions_of(&self, person: &str) -> Result<(), MemberError> {
        self.conn.execute(
            "DELETE FROM app_session WHERE org_session IN (SELECT id FROM org_session WHERE person = ?1)",
            params![person],
        )?;
        self.conn.execute(
            "UPDATE org_session SET revoked = 1 WHERE person = ?1",
            params![person],
        )?;
        self.conn
            .execute("DELETE FROM device WHERE person = ?1", params![person])?;
        Ok(())
    }

    /// Ends every session, every code, every connection of an MCP client, every key of a
    /// machine and what stands for one, the token of the directory, every webhook and every device
    /// that shows pushes: after a restore, those ended since the backup would live again, and a copy
    /// would write to the services of the first.
    ///
    /// # Errors
    /// When the store fails.
    pub fn end_every_session(&self) -> Result<(), MemberError> {
        self.conn.execute_batch(
            "BEGIN;
             DELETE FROM app_session;
             DELETE FROM handshake_code;
             DELETE FROM sign_in_code;
             DELETE FROM oauth_token;
             DELETE FROM oauth_code;
             DELETE FROM machine_key;
             DELETE FROM machine_trust;
             DELETE FROM directory_token;
             DELETE FROM webhook_out;
             DELETE FROM device;
             UPDATE org_session SET revoked = 1;
             COMMIT;",
        )?;
        Ok(())
    }

    /// The handshake, on `sign-in`: a one-time code for `app`, valid 30 seconds, tied to the
    /// Organization session of `org_token`.
    ///
    /// # Errors
    /// The session's refusal.
    pub fn handshake_code(
        &self,
        org_token: &str,
        app: &str,
        now: i64,
    ) -> Result<String, MemberError> {
        let info = self.session(org_token, now)?;
        let code = new_token()?;
        self.conn.execute(
            "INSERT INTO handshake_code (code_sha256, org_session, app, expires) VALUES (?1, ?2, ?3, ?4)",
            params![fingerprint(&code), info.session, app, now.saturating_add(HANDSHAKE_TTL)],
        )?;
        Ok(code)
    }

    /// The handshake, on the app's address: the code becomes an app session, once.
    ///
    /// # Errors
    /// `Code` when the code is unknown, used, expired or for another app; the session's
    /// refusal.
    pub fn exchange_code(
        &self,
        code: &str,
        app: &str,
        now: i64,
    ) -> Result<AppSession, MemberError> {
        let key = fingerprint(code);
        let found: Option<(String, String, i64, i64)> = self
            .conn
            .query_row(
                "SELECT org_session, app, expires, used FROM handshake_code WHERE code_sha256 = ?1",
                params![key],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        let (session, for_app, expires, used) =
            found.ok_or(MemberError::Code(CodeRefusal::Unknown))?;
        if used != 0 || for_app != app {
            return Err(MemberError::Code(CodeRefusal::Unknown));
        }
        if now >= expires {
            return Err(MemberError::Code(CodeRefusal::Expired));
        }
        self.conn.execute(
            "UPDATE handshake_code SET used = 1 WHERE code_sha256 = ?1",
            params![key],
        )?;
        let (id, person, parent) = self
            .org_session("id", &session)?
            .ok_or(MemberError::SessionUnknown)?;
        self.check(&id, &person, &parent, now)?;
        let token = new_token()?;
        let expires = app_session_expiry(&parent, &self.policy);
        self.conn.execute(
            "INSERT INTO app_session (token_sha256, org_session, app, expires) VALUES (?1, ?2, ?3, ?4)",
            params![fingerprint(&token), id, app, expires],
        )?;
        Ok(AppSession { token, expires })
    }

    /// Who an app session's cookie lets into `app`: its parent must still let them in.
    ///
    /// # Errors
    /// `SessionUnknown` (unknown, other app, expired), or the parent's refusal.
    pub fn app_session(
        &self,
        token: &str,
        app: &str,
        now: i64,
    ) -> Result<SessionInfo, MemberError> {
        let found: Option<(String, String, i64)> = self
            .conn
            .query_row(
                "SELECT org_session, app, expires FROM app_session WHERE token_sha256 = ?1",
                params![fingerprint(token)],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        let (session, for_app, expires) = found.ok_or(MemberError::SessionUnknown)?;
        if for_app != app || now >= expires {
            return Err(MemberError::SessionUnknown);
        }
        let (id, person, parent) = self
            .org_session("id", &session)?
            .ok_or(MemberError::SessionUnknown)?;
        self.check(&id, &person, &parent, now)
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const T0: i64 = 1_797_500_000;
    const DAY: i64 = 86_400;

    fn members() -> Members {
        Members::memory(SessionPolicy::default()).unwrap()
    }

    fn notes() -> AppAccess {
        AppAccess::from_manifest(&json!({
            "levels": {},
            "profiles": {
                "reader": { "label": "Reader", "grants": ["read"], "default": true },
                "editor": { "label": "Editor", "grants": ["read", "write"], "default": false }
            }
        }))
    }

    #[test]
    fn an_invited_member_joins_the_invited_teams_once() {
        let m = members();
        m.put_team("sales", "Sales").unwrap();
        let (_, token) = m.invite("Camille@Moreau.fr", &["sales"], None, T0).unwrap();
        assert!(matches!(
            m.accept_invitation(&token, "other@moreau.fr", None, T0),
            Err(MemberError::Invitation(InvitationRefusal::OtherAddress))
        ));
        let person = m
            .accept_invitation(&token, "camille@moreau.fr", Some("Camille Moreau"), T0 + 60)
            .unwrap();
        let row = m.person(&person).unwrap().unwrap();
        assert_eq!(row.teams, ["sales"]);
        assert_eq!(row.email, "camille@moreau.fr");
        assert!(matches!(
            m.accept_invitation(&token, "camille@moreau.fr", None, T0 + 120),
            Err(MemberError::Invitation(InvitationRefusal::AlreadyAccepted))
        ));
        assert!(matches!(
            m.invite("camille@moreau.fr", &[], None, T0),
            Err(MemberError::EmailTaken(_))
        ));
        assert!(matches!(
            m.accept_invitation("forged", "a@b.c", None, T0),
            Err(MemberError::InvitationUnknown)
        ));
    }

    #[test]
    fn pending_invitations_leave_out_the_accepted_the_revoked_and_the_expired() {
        let m = members();
        m.put_team("sales", "Sales").unwrap();
        let (accepted, token) = m.invite("a@b.c", &[], None, T0).unwrap();
        m.accept_invitation(&token, "a@b.c", None, T0).unwrap();
        let _revoked = m.invite("b@b.c", &[], None, T0).unwrap();
        let (kept, _) = m.invite("b@b.c", &["sales"], Some("per_x"), T0).unwrap();
        let pending = m.invitations(T0 + 60).unwrap();
        assert_eq!(pending.len(), 1, "{pending:?}");
        assert_eq!(pending[0].id, kept);
        assert_ne!(pending[0].id, accepted);
        assert_eq!(pending[0].teams, ["sales"]);
        assert_eq!(pending[0].invited_by.as_deref(), Some("per_x"));
        assert!(m.invitations(pending[0].expires).unwrap().is_empty());
    }

    #[test]
    fn a_new_invitation_revokes_the_last_and_an_old_one_expires() {
        let m = members();
        let (_, first) = m.invite("a@b.c", &[], None, T0).unwrap();
        let (_, second) = m.invite("a@b.c", &[], None, T0 + 1).unwrap();
        assert!(matches!(
            m.accept_invitation(&first, "a@b.c", None, T0 + 2),
            Err(MemberError::Invitation(InvitationRefusal::Revoked))
        ));
        assert!(matches!(
            m.accept_invitation(&second, "a@b.c", None, T0 + 8 * DAY),
            Err(MemberError::Invitation(InvitationRefusal::Expired))
        ));
    }

    #[test]
    fn an_address_gets_five_codes_an_hour() {
        let m = members();
        m.add_person("lea@moreau.fr", None, false, T0).unwrap();
        for i in 0..CODES_PER_WINDOW {
            assert!(m.sign_in_code("lea@moreau.fr", T0 + i).unwrap().is_some());
        }
        assert_eq!(m.sign_in_code("lea@moreau.fr", T0 + 60).unwrap(), None);
        assert!(
            m.sign_in_code("lea@moreau.fr", T0 + CODE_WINDOW)
                .unwrap()
                .is_some()
        );
    }

    #[test]
    fn a_mailed_code_signs_in_once_and_burns_after_five_mistakes() {
        let m = members();
        let person = m
            .add_person("lea@moreau.fr", Some("Léa"), false, T0)
            .unwrap();
        assert_eq!(m.sign_in_code("nobody@moreau.fr", T0).unwrap(), None);
        let code = m.sign_in_code("LEA@moreau.fr", T0).unwrap().unwrap();
        assert_eq!(
            m.check_sign_in_code("lea@moreau.fr", &code, T0 + 5)
                .unwrap(),
            person
        );
        assert!(matches!(
            m.check_sign_in_code("lea@moreau.fr", &code, T0 + 6),
            Err(MemberError::Code(CodeRefusal::Unknown))
        ));
        let code = m.sign_in_code("lea@moreau.fr", T0).unwrap().unwrap();
        let wrong = if code == "000000" { "000001" } else { "000000" };
        for _ in 0..5 {
            assert!(matches!(
                m.check_sign_in_code("lea@moreau.fr", wrong, T0),
                Err(MemberError::Code(CodeRefusal::Wrong))
            ));
        }
        assert!(matches!(
            m.check_sign_in_code("lea@moreau.fr", &code, T0),
            Err(MemberError::Code(CodeRefusal::Burnt))
        ));
        let code = m.sign_in_code("lea@moreau.fr", T0).unwrap().unwrap();
        assert!(matches!(
            m.check_sign_in_code("lea@moreau.fr", &code, T0 + SIGN_IN_CODE_TTL),
            Err(MemberError::Code(CodeRefusal::Expired))
        ));
    }

    #[test]
    fn one_sign_in_opens_two_apps_and_signing_out_closes_both() {
        let m = members();
        let person = m.add_person("lea@moreau.fr", None, false, T0).unwrap();
        let (session, org_token) = m.start_session(&person, Method::EmailCode, T0).unwrap();
        let mut cookies = Vec::new();
        for app in ["notes", "tasks"] {
            let code = m.handshake_code(&org_token, app, T0 + 1).unwrap();
            assert!(matches!(
                m.exchange_code(&code, "other", T0 + 2),
                Err(MemberError::Code(CodeRefusal::Unknown))
            ));
            let app_session = m.exchange_code(&code, app, T0 + 2).unwrap();
            assert!(matches!(
                m.exchange_code(&code, app, T0 + 3),
                Err(MemberError::Code(CodeRefusal::Unknown))
            ));
            assert_eq!(app_session.expires, T0 + 14 * DAY);
            assert_eq!(
                m.app_session(&app_session.token, app, T0 + 4)
                    .unwrap()
                    .person,
                person
            );
            cookies.push((app, app_session.token));
        }
        // A cookie of one app does not open the other.
        assert!(m.app_session(&cookies[0].1, "tasks", T0 + 5).is_err());
        m.revoke_session(&session).unwrap();
        for (app, cookie) in &cookies {
            assert!(m.app_session(cookie, app, T0 + 6).is_err());
        }
        assert!(matches!(
            m.session(&org_token, T0 + 6),
            Err(MemberError::Session(SessionRefusal::Revoked))
        ));
    }

    #[test]
    fn a_handshake_code_lives_thirty_seconds() {
        let m = members();
        let person = m.add_person("a@b.c", None, false, T0).unwrap();
        let (_, org_token) = m.start_session(&person, Method::Passkey, T0).unwrap();
        let code = m.handshake_code(&org_token, "notes", T0).unwrap();
        assert!(matches!(
            m.exchange_code(&code, "notes", T0 + 30),
            Err(MemberError::Code(CodeRefusal::Expired))
        ));
    }

    #[test]
    fn disabling_a_person_ends_their_sessions_and_their_access() {
        let m = members();
        let person = m.add_person("a@b.c", None, false, T0).unwrap();
        m.add_to_team("admin", &person).unwrap();
        let (_, token) = m.start_session(&person, Method::Passkey, T0).unwrap();
        assert!(m.session(&token, T0 + 1).is_ok());
        assert!(!m.platform_permissions(&person).unwrap().is_empty());
        m.set_disabled(&person, true).unwrap();
        assert!(m.session(&token, T0 + 2).is_err());
        assert!(m.platform_permissions(&person).unwrap().is_empty());
        assert!(m.levels(&person, "notes", &notes()).unwrap().is_empty());
        assert!(matches!(
            m.start_session(&person, Method::Passkey, T0 + 3),
            Err(MemberError::UnknownPerson(_))
        ));
    }

    #[test]
    fn a_grant_to_one_person_ends_by_itself() {
        let m = members();
        let ada = m.add_person("ada@b.c", None, false, T0).unwrap();
        let bob = m.add_person("bob@b.c", None, false, T0).unwrap();
        let editor = Grant::Profile("editor".into());
        let give = |until| {
            m.set_app_grant_until("notes", &Subject::Person(ada.clone()), &editor, until)
                .unwrap();
        };
        give(Some(i64::from(u32::MAX)));
        assert_eq!(
            m.levels(&ada, "notes", &notes()).unwrap(),
            ["read", "write"]
        );
        assert!(m.levels(&bob, "notes", &notes()).unwrap().is_empty());
        // Ended, it gives nothing, and does not bring back the grants of a new app.
        give(Some(1));
        assert!(m.levels(&ada, "notes", &notes()).unwrap().is_empty());
        assert_eq!(m.app_grants("notes").unwrap(), Some(Grants::new()));
    }

    #[test]
    fn levels_come_from_teams_and_the_app_grants() {
        let m = members();
        m.put_team("editors", "Editors").unwrap();
        let ada = m.add_person("ada@b.c", None, false, T0).unwrap();
        let bob = m.add_person("bob@b.c", None, false, T0).unwrap();
        m.add_to_team("editors", &ada).unwrap();
        m.install_app("notes", &notes()).unwrap();
        assert_eq!(m.levels(&bob, "notes", &notes()).unwrap(), ["read"]);
        m.set_app_grant(
            "notes",
            &Subject::Team("editors".into()),
            &Grant::Profile("editor".into()),
        )
        .unwrap();
        assert_eq!(
            m.levels(&ada, "notes", &notes()).unwrap(),
            ["read", "write"]
        );
        assert!(
            !m.decide(&bob, "notes", &notes(), "write")
                .unwrap()
                .allowed()
        );
        // A second install keeps what the Organization chose.
        m.install_app("notes", &notes()).unwrap();
        assert_eq!(
            m.levels(&ada, "notes", &notes()).unwrap(),
            ["read", "write"]
        );
        m.set_app_grant("notes", &Subject::Everyone, &Grant::None)
            .unwrap();
        assert!(m.levels(&bob, "notes", &notes()).unwrap().is_empty());
    }

    #[test]
    fn no_one_gives_a_team_more_than_they_hold() {
        let m = members();
        m.put_team("ops", "Ops").unwrap();
        let admin = m.add_person("admin@b.c", None, false, T0).unwrap();
        m.add_to_team("admin", &admin).unwrap();
        let dev = m.add_person("dev@b.c", None, false, T0).unwrap();
        m.add_to_team("developer", &dev).unwrap();
        m.set_team_permissions(&admin, "ops", &["members.write", "members.read"])
            .unwrap();
        assert!(matches!(
            m.set_team_permissions(&dev, "ops", &["apps.read"]),
            Err(MemberError::Escalation(missing)) if missing == ["members.read", "members.write"]
        ));
        assert!(matches!(
            m.set_team_permissions(&admin, "admin", &[]),
            Err(MemberError::LockedTeam)
        ));
        let ops = m.add_person("ops@b.c", None, false, T0).unwrap();
        m.add_to_team("ops", &ops).unwrap();
        assert_eq!(
            m.platform_permissions(&ops).unwrap(),
            ["members.read", "members.write"]
        );
        assert!(matches!(
            m.put_team("Bad Id", "x"),
            Err(MemberError::BadTeamId(_))
        ));
    }

    #[test]
    fn a_person_sees_their_open_sessions_and_the_apps_each_opened() {
        let m = members();
        let lea = m.add_person("lea@moreau.fr", None, false, T0).unwrap();
        let other = m.add_person("tom@moreau.fr", None, false, T0).unwrap();
        let (laptop, token) = m.start_session(&lea, Method::EmailCode, T0).unwrap();
        let (phone, _) = m.start_session(&lea, Method::Passkey, T0 + 10).unwrap();
        let _tom = m.start_session(&other, Method::EmailCode, T0).unwrap();
        for app in ["tasks", "notes", "notes"] {
            let code = m.handshake_code(&token, app, T0 + 20).unwrap();
            m.exchange_code(&code, app, T0 + 21).unwrap();
        }
        let sessions = m.sessions_of(&lea, T0 + 30).unwrap();
        let ids: Vec<&str> = sessions.iter().map(|s| s.id.as_str()).collect();
        assert_eq!(ids, [phone.as_str(), laptop.as_str()]);
        assert_eq!(sessions[1].apps, ["notes", "tasks"]);
        assert_eq!(sessions[0].method, "passkey");
        m.revoke_session(&phone).unwrap();
        assert_eq!(m.sessions_of(&lea, T0 + 31).unwrap().len(), 1);
        assert!(m.sessions_of(&lea, T0 + 31 * DAY).unwrap().is_empty());
    }
}
