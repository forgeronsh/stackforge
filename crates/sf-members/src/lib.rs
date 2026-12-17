//! The members of an Organization, kept by its server (P2-13, C10): people, teams, what each
//! team is given in each app, invitations and sessions, in one SQLite file outside every app's
//! database. The rules (levels, durations, refusals) are `sf-core::access`; this crate keeps
//! the rows and the secrets' fingerprints. A token or a code is shown once, to whoever gets it;
//! the store keeps its sha256 only.
//!
//! Times are seconds since the epoch, given by the caller, so that tests fix the clock.

mod store;
mod token;

pub use store::{
    AppSession, CODE_WINDOW, CODES_PER_WINDOW, CodeRefusal, MemberError, Members,
    PendingInvitation, PersonRow, SIGN_IN_CODE_TTL, SessionInfo,
};
pub use token::{fingerprint, new_token};
