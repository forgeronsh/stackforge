//! Sign-in with the company's own accounts (`company.ts` of provider-cloudflare in Rust): the
//! service the server's admin declared, and which member each of its accounts is. The secret is
//! in the server's Vault, not here.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sf_core::access::ADMIN_TEAM;

use crate::store::{MemberError, Members};

/// An account is its issuer and its subject there, never its address.
pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS company_sign_in (id INTEGER PRIMARY KEY CHECK (id = 1), declared TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS company_link (issuer TEXT NOT NULL, subject TEXT NOT NULL, person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, created INTEGER NOT NULL, PRIMARY KEY (issuer, subject), UNIQUE (issuer, person));
CREATE TABLE IF NOT EXISTS oauth_company_grant (grant_id TEXT PRIMARY KEY REFERENCES oauth_grant(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS oauth_approval (id_sha256 TEXT PRIMARY KEY, expires INTEGER NOT NULL);
";

/// One change, as the control plane of Forgeron Cloud takes it too (`CompanyChange`).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "kebab-case", deny_unknown_fields)]
pub enum CompanyChange {
    Set {
        issuer: String,
        client_id: String,
        client_secret: String,
        /// What the button of the sign-in page says.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
        /// Google: the Workspace whose accounts sign in, by its main domain.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        domain: Option<String>,
        /// Whether a member is recognized by their address, the first time only.
        by_address: bool,
    },
    Require {
        on: bool,
    },
    Remove {},
    /// Whether an assistant that the company approves connects without asking each member.
    Assistants {
        on: bool,
    },
    /// The company's directory (SCIM): on makes a new token, off ends it.
    Directory {
        on: bool,
    },
}

/// What the admin declared.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Company {
    pub issuer: String,
    pub client_id: String,
    /// What the button of the sign-in page says.
    pub name: String,
    pub domain: Option<String>,
    pub by_address: bool,
    /// Only admins keep another way in.
    pub required: bool,
    /// Whether an assistant the company approves connects without a consent screen.
    #[serde(default)]
    pub assistants: bool,
    /// Where the service is, for who calls it.
    pub service: Value,
    /// Why the service last signed nobody in, until it does again.
    #[serde(default)]
    pub refusal: Option<CompanyTrouble>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CompanyTrouble {
    pub at: i64,
    pub why: String,
}

/// An account the company vouches for.
#[derive(Debug, Clone, Copy)]
pub struct CompanyAccount<'a> {
    pub issuer: &'a str,
    pub subject: &'a str,
    /// The address the company proved, where the admin lets it name a member.
    pub email: Option<&'a str>,
    pub name: Option<&'a str>,
}

impl Members {
    /// The company's sign-in, when there is one.
    ///
    /// # Errors
    /// When the store fails.
    pub fn company(&self) -> Result<Option<Company>, MemberError> {
        let declared: Option<String> = self
            .conn
            .query_row("SELECT declared FROM company_sign_in", [], |row| row.get(0))
            .optional()?;
        Ok(declared.and_then(|text| serde_json::from_str(&text).ok()))
    }

    /// Keeps what the admin declared; `None` forgets it. The links stay: the same service,
    /// declared again, knows its people. What it approved ends with its approval.
    ///
    /// # Errors
    /// When the store fails.
    pub fn declare_company(&self, company: Option<&Company>) -> Result<(), MemberError> {
        match company {
            None => self.conn.execute("DELETE FROM company_sign_in", [])?,
            Some(company) => self.conn.execute(
                "INSERT OR REPLACE INTO company_sign_in (id, declared) VALUES (1, ?1)",
                params![serde_json::json!(company).to_string()],
            )?,
        };
        if !company.is_some_and(|company| company.assistants) {
            self.end_approved()?;
        }
        Ok(())
    }

    /// How many members signed in with this service.
    ///
    /// # Errors
    /// When the store fails.
    pub fn company_people(&self, issuer: &str) -> Result<i64, MemberError> {
        Ok(self.conn.query_row(
            "SELECT count(*) FROM company_link WHERE issuer = ?1",
            params![issuer],
            |row| row.get(0),
        )?)
    }

    /// The member an account of the company is. It is linked to one the first time, for good: to
    /// the person whose invitation it came with, or to the member, or the person invited, who has
    /// the address the company proved.
    ///
    /// # Errors
    /// `CompanyUnknown` for nobody's account, `CompanyTaken` when that member signs in with
    /// another one.
    pub fn company_person(
        &self,
        account: CompanyAccount<'_>,
        invitation: Option<&str>,
        now: i64,
    ) -> Result<String, MemberError> {
        let linked: Option<String> = self
            .conn
            .query_row(
                "SELECT person FROM company_link WHERE issuer = ?1 AND subject = ?2",
                params![account.issuer, account.subject],
                |row| row.get(0),
            )
            .optional()?;
        if let Some(person) = linked {
            return Ok(person);
        }
        // The company's directory may have said who this account is, whatever its address.
        if let Some(person) = self.listed_as(account.subject)? {
            self.link_company(account, &person, now)?;
            return Ok(person);
        }
        // The link of an invitation was only ever sent to the address it is for.
        let held = invitation.map_or(Ok(None), |token| self.invited_with(token))?;
        let asked = held.filter(|held| {
            held.invitation
                .check_accept(&held.invitation.email, now)
                .is_ok()
        });
        let address = asked
            .as_ref()
            .map(|held| held.invitation.email.as_str())
            .or(account.email)
            .ok_or(MemberError::CompanyUnknown)?;
        let person = if let Some(member) = self.person_by_email(address)? {
            let taken = self
                .conn
                .query_row(
                    "SELECT 1 FROM company_link WHERE issuer = ?1 AND person = ?2",
                    params![account.issuer, member.id],
                    |_| Ok(()),
                )
                .optional()?;
            if taken.is_some() {
                return Err(MemberError::CompanyTaken);
            }
            member.id
        } else {
            let invited = match asked {
                Some(held) => held,
                None => self
                    .invited_at(address, now)?
                    .ok_or(MemberError::CompanyUnknown)?,
            };
            self.accept(&invited, account.name, now)?
        };
        self.link_company(account, &person, now)?;
        Ok(person)
    }

    /// From now on this account is this member, and no other of the service is.
    fn link_company(
        &self,
        account: CompanyAccount<'_>,
        person: &str,
        now: i64,
    ) -> Result<(), MemberError> {
        self.conn.execute(
            "DELETE FROM company_link WHERE issuer = ?1 AND person = ?2",
            params![account.issuer, person],
        )?;
        self.conn.execute(
            "INSERT INTO company_link (issuer, subject, person, created) VALUES (?1, ?2, ?3, ?4)",
            params![account.issuer, account.subject, person, now],
        )?;
        Ok(())
    }

    /// Whether the company's account is the only way in, but for admins.
    pub(crate) fn company_required(&self) -> Result<bool, MemberError> {
        Ok(self.company()?.is_some_and(|company| company.required))
    }

    /// Whether this person signs in with the company's account and no other way.
    pub(crate) fn company_only(&self, teams: &[String]) -> Result<bool, MemberError> {
        Ok(self.company_required()? && !teams.iter().any(|team| team == ADMIN_TEAM))
    }
}
