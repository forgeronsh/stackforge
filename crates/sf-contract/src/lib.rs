//! Rust types of the contracts, generated from their JSON Schemas (`schemas/`) by `sf-codegen`.
//! The Zod source in `packages/contracts` is the reference: never edit `src/generated/`.
//!
//! The types read every valid fixture of `fixtures/` and give it back unchanged, unknown keys of
//! open objects included. They check what a Rust type can hold (required keys, enums, patterns,
//! non-zero integers); a rule they cannot hold is listed in `tests/fixtures.rs`, and the JSON
//! Schema checks it. Cross-field rules (`fixtures/*/invalid-rules/`) belong to the TypeScript
//! side.

/// C7, the error body of the deploy and install APIs.
#[path = "generated/api_error.rs"]
pub mod api_error;
/// C1, the bundle's `bundle.json` (`stackforge.bundle/1`).
#[path = "generated/bundle.rs"]
pub mod bundle;
/// C9, exceptional access granted by Forgeron (`stackforge.clearance/1`).
#[path = "generated/clearance.rs"]
pub mod clearance;
/// C9, an organization vouches for a developer (`stackforge.countersign/1`).
#[path = "generated/countersign.rs"]
pub mod countersign;
/// C7, a deploy in Forgeron Cloud.
#[path = "generated/deploy.rs"]
pub mod deploy;
/// C7, the destructive migrations a developer accepts.
#[path = "generated/deploy_confirm.rs"]
pub mod deploy_confirm;
/// C7, a line of a deploy's event stream.
#[path = "generated/deploy_event.rs"]
pub mod deploy_event;
/// C7, what `stackforge deploy` asks (`stackforge.deploy-request/1`).
#[path = "generated/deploy_request.rs"]
pub mod deploy_request;
/// C7, the developer's seal on a built bundle.
#[path = "generated/deploy_seal.rs"]
pub mod deploy_seal;
/// C6, the diagnostics document (`stackforge.diagnostics/1`).
#[path = "generated/diagnostics.rs"]
pub mod diagnostics;
/// C4, the signed head of an audit log, closing an export.
#[path = "generated/host_api_audit_checkpoint.rs"]
pub mod host_api_audit_checkpoint;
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
#[expect(
    clippy::large_enum_variant,
    reason = "a recording has one header line and many calls; the generated enum stays as typify writes it"
)]
pub mod host_api_recording;
/// C4, the host's reply to a call.
#[path = "generated/host_api_reply.rs"]
pub mod host_api_reply;
/// C9, who holds a key (`stackforge.identity/1`).
#[path = "generated/identity.rs"]
pub mod identity;
/// C7, a sealed version for an organization's server (`stackforge.install/1`).
#[path = "generated/install_package.rs"]
pub mod install_package;
/// C9, a server's signed report on its integrity.
#[path = "generated/integrity_report.rs"]
pub mod integrity_report;
/// C9, Forgeron Cloud's signed verdict on a server.
#[path = "generated/integrity_verdict.rs"]
pub mod integrity_verdict;
/// C2, the manifest (`stackforge.manifest/4`).
#[path = "generated/manifest.rs"]
pub mod manifest;
/// C9, Forgeron pauses dangerous versions of one app (`stackforge.stop-order/1`).
#[path = "generated/stop_order.rs"]
pub mod stop_order;

/// C9, Forgeron ends a stop order (`stackforge.stop-lift/1`).
#[path = "generated/stop_lift.rs"]
pub mod stop_lift;

/// C9, Forgeron approves an app of a verified partner (`stackforge.partner-approval/1`).
#[path = "generated/partner_approval.rs"]
pub mod partner_approval;
/// C2, the permission catalog: levels, targets, and which ones need a build made by Forgeron.
pub mod permissions;
/// The release statement signed for a bundle.
#[path = "generated/release_statement.rs"]
pub mod release_statement;
/// The review statement of Forgeron Cloud.
#[path = "generated/review_statement.rs"]
pub mod review_statement;
/// C9, the revocation list (`stackforge.revocations/1`).
#[path = "generated/revocations.rs"]
pub mod revocations;
/// C7, going back to an earlier sealed version.
#[path = "generated/rollback_request.rs"]
pub mod rollback_request;
/// C9, an official runtime release (`stackforge.runtime-release/2`).
#[path = "generated/runtime_release.rs"]
pub mod runtime_release;
/// The signature envelope of a bundle.
#[path = "generated/signature.rs"]
pub mod signature;
/// C9, the claims of a host ticket (`sft1`).
#[path = "generated/ticket_claims.rs"]
pub mod ticket_claims;
/// C9, a signed Trust document (DSSE).
#[path = "generated/trust_envelope.rs"]
pub mod trust_envelope;
/// C9, the authorities and logs a runtime trusts (`stackforge.trust-root/1`).
#[path = "generated/trust_root.rs"]
pub mod trust_root;
/// C5, a message from the build worker (`worker/1`).
#[path = "generated/worker_message.rs"]
pub mod worker_message;
/// C5, a line of a recorded worker session (`fixtures/worker/`).
#[path = "generated/worker_recording.rs"]
pub mod worker_recording;
/// C5, a message from the CLI to the build worker.
#[path = "generated/worker_shell_message.rs"]
pub mod worker_shell_message;
