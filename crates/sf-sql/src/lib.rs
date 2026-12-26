//! A client for the databases an Organization already has: the wire protocols of `PostgreSQL`
//! and `MySQL` (and `MariaDB`), as far as one statement at a time needs them. The same clients
//! as `packages/host-core/src/sql/`; the conversations recorded in `fixtures/sql/` hold both to
//! the same bytes and the same answers.
//!
//! A statement reads only, unless the connector declares `write`: one statement, whose first
//! word is known, in a transaction the server keeps from writing. What the account may do in the
//! database stays the real barrier.

mod mysql;
mod net;
mod postgres;
mod statement;
mod value;
mod wire;

use serde_json::Value;
use sf_core::host::HostError;

pub use net::{Net, Trust};
pub use wire::Channel;

/// Which database answers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Engine {
    Postgres,
    MySql,
}

impl Engine {
    /// The engine of a connector's type.
    #[must_use]
    pub fn of(kind: &str) -> Option<Self> {
        match kind {
            "postgres" => Some(Self::Postgres),
            "mysql" => Some(Self::MySql),
            _ => None,
        }
    }

    #[must_use]
    pub const fn port(self) -> u16 {
        match self {
            Self::Postgres => 5432,
            Self::MySql => 3306,
        }
    }
}

/// Who connects, to what.
#[derive(Clone, PartialEq, Eq)]
pub struct Login {
    pub user: String,
    pub password: String,
    pub database: String,
    /// Whether statements may change something.
    pub write: bool,
    /// Whether a server without TLS is refused.
    pub tls_required: bool,
    /// Drawn for each connection: SCRAM proves the password with it.
    pub nonce: String,
}

/// What a statement gave: `affected` counts the rows it read or changed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub columns: Vec<String>,
    pub rows: Vec<Vec<Value>>,
    pub affected: u64,
    /// The number `MySQL` gave the first row inserted.
    pub inserted: Option<Value>,
}

enum Client<C> {
    Postgres(postgres::Postgres<C>),
    MySql(mysql::MySql<C>),
}

/// An open connection. It runs one statement at a time.
pub struct Connection<C> {
    client: Client<C>,
    engine: Engine,
    write: bool,
    broken: bool,
}

impl<C: Channel> Connection<C> {
    /// Signs in.
    ///
    /// # Errors
    /// When the server refuses, or cannot be spoken to.
    pub fn open(engine: Engine, channel: C, login: &Login) -> Result<Self, HostError> {
        let client = match engine {
            Engine::Postgres => Client::Postgres(postgres::Postgres::open(channel, login)?),
            Engine::MySql => Client::MySql(mysql::MySql::open(channel, login)?),
        };
        Ok(Self {
            client,
            engine,
            write: login.write,
            broken: false,
        })
    }

    /// Runs one statement. `params` as `connector.query` takes them.
    ///
    /// # Errors
    /// When the statement is refused, here or there, and when its answer is too large.
    pub fn query(&mut self, sql: &str, params: &[Value]) -> Result<Answer, HostError> {
        check(self.engine, sql, self.write)?;
        // Until the statement ends well, nobody knows what the server says next.
        self.broken = true;
        let ran = match &mut self.client {
            Client::Postgres(client) => client.query(sql, params),
            Client::MySql(client) => client.query(sql, params),
        }?;
        self.broken = false;
        ran
    }

    /// The way to the server.
    #[must_use]
    pub const fn channel(&self) -> &C {
        match &self.client {
            Client::Postgres(client) => client.channel(),
            Client::MySql(client) => client.channel(),
        }
    }

    /// Whether it can run another statement.
    #[must_use]
    pub const fn reusable(&self) -> bool {
        !self.broken
    }
}

/// Refuses what a statement of an app may not be, before any connection.
///
/// # Errors
/// `forbidden_statement`, saying why.
pub fn check(engine: Engine, sql: &str, write: bool) -> Result<(), HostError> {
    statement::check(engine, sql, write)
}

#[cfg(test)]
mod tests;
