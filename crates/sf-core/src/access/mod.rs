//! Who may do what in an Organization (P2-13, D-049): members are in teams, an app gives each
//! team (or everyone) a profile of its access levels, and the platform gives teams permissions
//! to administer it. Every decision is made here, without I/O, so that the Local Runtime, a
//! self-hosted server and the cloud's Org Host (sf-core in WASM) decide the same.
//!
//! The engine is the port of `@forgeron/permissions` (stackforge-legacy, commit 0614c040), with
//! the three changes of D-049: every decision says why (default deny, Cedar's "determining
//! policies"), the per-team deny of the old access matrix is gone (a custom grant replaces it),
//! and the names are Stackforge's (`apps.read`, not `tools:read`). `fixtures/access/parity.json`
//! holds answers of the old engine that this one must give.
//!
//! Sessions and invitations are here too, as rules on times the caller reads: the store that
//! keeps them is the host's.

pub mod app;
pub mod catalog;
pub mod ids;
pub mod invitation;
pub mod machine;
pub mod platform;
pub mod session;
pub mod subject;

pub use app::{AppAccess, Decision, Grant, Grants, Profile, Via};
pub use catalog::{ALL, Catalog, CatalogError, Permission};
pub use invitation::{Invitation, InvitationRefusal, InvitationStatus};
pub use session::{
    Assurance, Method, OrgSession, SessionPolicy, SessionRefusal, app_session_expiry,
};
pub use subject::{ADMIN_TEAM, DEVELOPER_TEAM, Subject, subjects_of, subjects_of_person};

#[cfg(test)]
mod parity;
