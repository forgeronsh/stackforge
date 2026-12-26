//! Assembles the host. [`dev`] is the Local Runtime that `stackforge dev` runs: sf-host and
//! sf-jobs behind the HTTP binding of host-api/1, sf-supervisor running the app on the project's
//! JavaScript runtime, sf-front in front. [`serve`] is the same host on a server, with several
//! apps that start on demand.

mod accounts;
pub mod acme;
mod admin;
pub mod agent;
mod agreements;
pub mod ai;
mod app;
mod archive;
mod authority;
pub mod backup;
mod bridges;
pub mod chat;
mod codemode;
pub mod company;
mod compute;
mod databases;
pub mod dev;
pub mod dev_control;
mod dev_mail;
pub mod door;
mod files;
mod floor;
mod guests;
mod holds;
mod hooks;
pub mod host_http;
pub mod hub;
pub mod install;
pub mod machines;
mod mail_auth;
pub mod mail_server;
pub mod manifest;
pub mod mcp;
mod older;
mod outside;
pub mod people;
pub mod private;
mod push;
mod push_page;
pub mod removed;
pub mod revoke;
mod runs;
mod search;
pub mod serve;
pub mod server;
pub mod settings;
pub mod sign_in;
pub mod sms;
pub mod smtp;
mod trust;
pub mod vault;
pub mod webhooks_out;

/// The host id in the tickets of a runtime that has no instance Identity yet (C9 `instance`).
pub const LOCAL_HOST: &str = "local";
/// The person every request of the Local Runtime acts for, until members reach it (C10).
pub const LOCAL_PERSON: &str = "per_0000000000000000000000DEV0";

pub use codemode::McpTools;
pub use dev::{DEFAULT_PORT, DevConfig, DevError, DevEvent, DevHandle, LogStream, start};
