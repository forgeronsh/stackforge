//! Tickets: the front door issues one for each request, job or delivery, and the host reads the
//! actor from it. The app copies it into its calls but never learns who it names. Their signed,
//! short-lived format is C9; the Local Runtime keeps random tickets in memory.

use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use sf_core::host::{Actor, TicketIssuer, Tickets};

/// Tickets in memory, issued and revoked by the front door.
#[derive(Debug, Default)]
pub struct TicketBook {
    tickets: Mutex<HashMap<String, Actor>>,
}

impl TicketBook {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// A book that knows these tickets only (the recordings).
    #[must_use]
    pub fn with(tickets: impl IntoIterator<Item = (String, Actor)>) -> Self {
        Self {
            tickets: Mutex::new(tickets.into_iter().collect()),
        }
    }

    /// Issues a new ticket for `actor`: 32 random bytes, hex.
    ///
    /// # Errors
    /// When the system has no randomness to give.
    pub fn issue(&self, actor: Actor) -> Result<String, getrandom::Error> {
        let mut bytes = [0_u8; 32];
        getrandom::fill(&mut bytes)?;
        let ticket: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let ticket = format!("tkt_{ticket}");
        self.map().insert(ticket.clone(), actor);
        Ok(ticket)
    }

    /// Forgets a ticket: the calls of a finished request are refused.
    pub fn revoke(&self, ticket: &str) {
        self.map().remove(ticket);
    }

    fn map(&self) -> std::sync::MutexGuard<'_, HashMap<String, Actor>> {
        self.tickets.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Tickets for TicketBook {
    fn resolve(&self, ticket: &str) -> Option<Actor> {
        self.map().get(ticket).cloned()
    }
}

impl TicketIssuer for TicketBook {
    fn issue(&self, actor: Actor) -> Option<String> {
        Self::issue(self, actor).ok()
    }

    fn revoke(&self, ticket: &str) {
        Self::revoke(self, ticket);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn issues_and_revokes() {
        let book = TicketBook::new();
        let ticket = book.issue(Actor::User("usr_dev".into())).unwrap();
        assert_eq!(book.resolve(&ticket), Some(Actor::User("usr_dev".into())));
        book.revoke(&ticket);
        assert_eq!(book.resolve(&ticket), None);
    }
}
