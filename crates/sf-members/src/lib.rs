//! The members of an Organization, kept by its server (P2-13, C10): people, teams, what each
//! team is given in each app, invitations and sessions, in one SQLite file outside every app's
//! database. The rules (levels, durations, refusals) are `sf-core::access`; this crate keeps
//! the rows and the secrets' fingerprints. A token or a code is shown once, to whoever gets it;
//! the store keeps its sha256 only.
//!
//! Times are seconds since the epoch, given by the caller, so that tests fix the clock.

mod company;
mod devices;
mod directory;
mod gone;
mod inbox;
mod machines;
mod oauth;
mod phone;
mod scim;
mod settings;
mod store;
mod token;
mod webhooks;

pub use company::{Company, CompanyAccount, CompanyChange, CompanyTrouble};
pub use devices::{DEVICE_PREFIX, DeviceRow, NewDevice, WaitingPush};
pub use directory::DirectoryView;
pub use gone::FORMER_MEMBER;
pub use inbox::{INBOX_KEPT, INBOX_PAGE, InboxPage, MessageRule, Notice, NoticeRow, Told};
pub use machines::{
    HeldTrust, Holder, KeyView, MachineAccess, MachineChange, MachineView, NewKey, Trust, TrustView,
};
pub use oauth::{
    ACCESS_TOKEN_TTL, Address, Bearer, ClientKind, Consent, McpConnection, OAUTH_CODE_TTL,
    OAuthClient, OAuthRefusal, REFRESH_TOKEN_TTL, Tokens, address, client_from_document,
    pkce_matches, redirect_matches, redirect_uri_allowed,
};

pub use scim::{SCIM_BODY_MAX, SCIM_PATH, ScimReply, ScimRequest, scim_error};
pub use settings::{SettingChange, declared_settings};
pub use store::{
    AppSession, CODE_WINDOW, CODES_PER_WINDOW, CodeRefusal, MemberError, Members,
    PendingInvitation, PersonRow, SIGN_IN_CODE_TTL, SessionInfo, SessionRow,
};
pub use token::{fingerprint, new_token};
pub use webhooks::{LastTry, WebhookChange, WebhookView};
