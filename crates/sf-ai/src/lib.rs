//! The host's AI (`ai.*` of host-api/1): a call to a model as each provider wants it, its answer
//! read as it comes, and the Organization's settings and budgets. No network here: sf-serve gives
//! the way to the providers ([`Provider`]) and where the keys are ([`Keys`]).
//!
//! `packages/host-core/src/ai` does the same for the hosts in TypeScript: `fixtures/ai` and the
//! conformance group `ai` keep both in step.

mod book;
mod gateway;
mod json;
mod reader;
mod simulated;
mod wire;

pub use book::{AiBook, Clock, Keys, NoKeys, Reservation, Spent, cost_of, estimate_input};
pub use gateway::{Gateway, NotReached, Provider, ProviderReply};
pub use reader::{Answer, AnswerReader, Tokens};
pub use simulated::simulated;
pub use wire::{Target, WireRequest, normalized, wire_request};
