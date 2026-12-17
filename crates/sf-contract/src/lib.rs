//! Rust types of the contracts, generated from their JSON Schemas (`schemas/`) by `sf-codegen`.
//! The Zod source in `packages/contracts` is the reference: never edit `src/generated/`.
//!
//! The types read every valid fixture of `fixtures/` and give it back unchanged, unknown keys
//! included (`extra`). They check what a Rust type can hold (required keys, enums, patterns,
//! non-zero lines); a rule they cannot hold (a list that must not be empty) is listed in
//! `tests/fixtures.rs`, and the JSON Schema checks it.

#[path = "generated/diagnostics.rs"]
pub mod diagnostics;
