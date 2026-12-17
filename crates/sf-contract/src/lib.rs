//! Rust types of the contracts, generated from their JSON Schemas (`schemas/`) by `sf-codegen`.
//! The Zod source in `packages/contracts` is the reference: never edit `src/generated/`.
//!
//! The types read every valid fixture of `fixtures/` and give it back unchanged, unknown keys of
//! open objects included. They check what a Rust type can hold (required keys, enums, patterns,
//! non-zero integers); a rule they cannot hold is listed in `tests/fixtures.rs`, and the JSON
//! Schema checks it. Cross-field rules (`fixtures/*/invalid-rules/`) belong to the TypeScript
//! side.

/// C1, the bundle's `bundle.json` (`stackforge.bundle/1`).
#[path = "generated/bundle.rs"]
pub mod bundle;
/// C6, the diagnostics document (`stackforge.diagnostics/1`).
#[path = "generated/diagnostics.rs"]
pub mod diagnostics;
/// C4, an audit event of the host (hash chained).
#[path = "generated/host_api_audit_event.rs"]
pub mod host_api_audit_event;
/// C4, a call of the host API (`host-api/1`).
#[path = "generated/host_api_call.rs"]
pub mod host_api_call;
/// C4, the app's reply to a queue delivery or a timer.
#[path = "generated/host_api_callback_replies.rs"]
pub mod host_api_callback_replies;
/// C4, a queue delivery or a timer the host sends the app.
#[path = "generated/host_api_callbacks.rs"]
pub mod host_api_callbacks;
/// C4, the arguments and result of every operation.
#[path = "generated/host_api_ops.rs"]
pub mod host_api_ops;
/// C4, a line of a recorded host-api session (`fixtures/host-api/`).
#[path = "generated/host_api_recording.rs"]
pub mod host_api_recording;
/// C4, the host's reply to a call.
#[path = "generated/host_api_reply.rs"]
pub mod host_api_reply;
/// C2, the manifest (`stackforge.manifest/4`).
#[path = "generated/manifest.rs"]
pub mod manifest;
/// The release statement signed for a bundle.
#[path = "generated/release_statement.rs"]
pub mod release_statement;
/// The review statement of Forgeron Cloud.
#[path = "generated/review_statement.rs"]
pub mod review_statement;
/// The signature envelope of a bundle.
#[path = "generated/signature.rs"]
pub mod signature;
/// C5, a message from the build worker (`worker/1`).
#[path = "generated/worker_message.rs"]
pub mod worker_message;
/// C5, a line of a recorded worker session (`fixtures/worker/`).
#[path = "generated/worker_recording.rs"]
pub mod worker_recording;
/// C5, a message from the CLI to the build worker.
#[path = "generated/worker_shell_message.rs"]
pub mod worker_shell_message;
