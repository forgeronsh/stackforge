//! Assembles the host. [`dev`] is the Local Runtime that `stackforge dev` runs: sf-host and
//! sf-jobs behind the HTTP binding of host-api/1, sf-supervisor running the app on the project's
//! JavaScript runtime, sf-front in front. The serve profile (VPS, Forgeron Runtime) comes later.

pub mod dev;
mod host_http;
pub mod manifest;

pub use dev::{DEFAULT_PORT, DevConfig, DevError, DevEvent, DevHandle, LogStream, start};
