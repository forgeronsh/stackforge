//! Installs, updates and rolls back an app's sealed bundles on a server: the server side of C7
//! for the Forgeron Runtime (local and self-hosted). Forgeron Cloud does the same in its
//! Organization Host with the same contract.
//!
//! - Every version is kept as received, unpacked under `releases/<digest>/`, never changed.
//! - Switching versions rewrites one small file (`state.json`) at once: written beside, synced,
//!   renamed. A switch cut short is finished backwards when the installer opens again.
//! - Before the first migration of a version, a restore point of the app's databases is taken
//!   (page by page). A failed migration puts it back and the old version keeps serving; a
//!   rollback restores it only when asked (C7, SF7008).
//! - A version that asks for more access waits for an admin; the live one keeps serving.
//! - A version is never older than the live one, except through a declared rollback (the
//!   anti-rollback rule of TUF).
//! - Migrations follow the rule of automatic updates (sf-migrate): they only add, so going back
//!   is a code switch that keeps every row; a migration declared destructive waits for its
//!   confirmation, and going back over it needs the restore point.
//!
//! The installer does not run the app: the server hands it a [`Runtime`] that stops the app
//! and opens its data on a given version (applying that version's migrations).

pub mod certificate;
mod data;
pub mod erased;
mod installer;
pub mod pause;
mod release;
pub mod revocations;
pub mod seal;
pub mod semver;

pub use installer::{
    Installer, KEPT_RELEASES, Outcome, Pending, Release, RestorePoint, Rollback, Runtime, State,
    Update,
};
pub use release::{MigrationRef, migrations_digest};
pub use seal::{Distribution, PartnerGrant, Policy, Publisher, TrustLevel, Verified};

/// Why the installer refused, with the code of C7 or C9 (`SF6003`, `SF7008`…).
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{code}: {message}")]
pub struct Refusal {
    pub code: &'static str,
    pub message: String,
    /// One line each: the problems behind the refusal.
    pub details: Vec<String>,
}

impl Refusal {
    /// A refusal with its code and a sentence for the person.
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            details: Vec::new(),
        }
    }

    /// Adds a line under the sentence.
    #[must_use]
    pub fn detail(mut self, line: impl Into<String>) -> Self {
        self.details.push(line.into());
        self
    }

    /// The server failed to do something on its disk (SF7009).
    #[must_use]
    pub fn io(what: &str, error: &std::io::Error) -> Self {
        Self::new("SF7009", format!("The server could not {what}.")).detail(error.to_string())
    }
}
