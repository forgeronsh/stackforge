//! What an Organization gave to the settings and flags of an app (`settings.read`). The host
//! gives what concerns whoever the ticket stands for; which value counts, and whether the app's
//! schema takes it, is the SDK's to say. `givenTo` of `@stackforge/host-core` does the same.

use serde_json::{Value, json};
use sf_core::host::{Actor, HostError, OpResult};

use crate::people::People;

/// Where the values of an app are kept.
pub trait SettingSource: Send + Sync {
    /// Everything given to the settings and flags of `app`, the teams of each in the order an
    /// admin chose: `{ name, to, value, percent?, locked? }`.
    ///
    /// # Errors
    /// When they cannot be read.
    fn given(&self, app: &str) -> Result<Vec<Value>, HostError>;
}

/// The values for `actor`: their own, those of their teams and those of everyone.
pub(crate) fn read(all: Vec<Value>, actor: &Actor, people: &People) -> OpResult {
    let person = match actor {
        Actor::User(id) => Some(id.as_str()),
        _ => None,
    };
    let teams = person
        .and_then(|id| people.person(id))
        .map(|p| p.teams)
        .unwrap_or_default();
    let theirs = |to: &str| match to.split_once(':') {
        Some(("team", team)) => teams.iter().any(|t| t == team),
        Some(("person", id)) => person == Some(id),
        _ => to == "everyone",
    };
    let values: Vec<Value> = all
        .into_iter()
        .filter(|given| given.get("to").and_then(Value::as_str).is_some_and(theirs))
        .collect();
    Ok(json!({ "values": values }))
}
