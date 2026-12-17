//! Assembles the host. [`dev`] is the Local Runtime that `stackforge dev` runs: sf-host and
//! sf-jobs behind the HTTP binding of host-api/1, sf-supervisor running the app on the project's
//! JavaScript runtime, sf-front in front. [`serve`] is the same host on a server, with several
//! apps that start on demand.

mod app;
pub mod dev;
pub mod host_http;
pub mod install;
pub mod manifest;
pub mod serve;

pub use dev::{DEFAULT_PORT, DevConfig, DevError, DevEvent, DevHandle, LogStream, start};
