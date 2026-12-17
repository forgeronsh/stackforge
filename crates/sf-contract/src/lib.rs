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
