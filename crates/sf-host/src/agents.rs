//! What an agent does with a call of an app: an agent is a program an Organization runs inside
//! its own network, which calls the cloud and answers for what it cannot reach. The cloud knows
//! the name of a target; its address and its password are in the agent's own file.

use serde_json::Value;
use sf_core::host::{ErrorKind, HostError, OpResult};
use url::Url;

use crate::connectors::{self, Connection, ConnectionAuth, DatabaseQuery};
use crate::http::{self, Outside};

const NO_LOGIN: &str = "A database takes a username and a password.";

/// A service or a database the file of an agent opens.
#[derive(Clone)]
pub struct AgentTarget {
    pub connection: Connection,
    /// Whether the statements of a database may change something, if the connector asks for it.
    pub write: bool,
}

impl AgentTarget {
    /// The host it is at, or why the address does not read.
    ///
    /// # Errors
    /// In words for who writes the file.
    pub fn host(&self) -> Result<String, String> {
        let Connection { url, auth, .. } = &self.connection;
        let database = connectors::database(url);
        if database.is_some() && !matches!(auth, ConnectionAuth::Basic { .. }) {
            return Err(NO_LOGIN.to_owned());
        }
        database
            .map(|address| address.host)
            .or_else(|| Some(connectors::base(url)?.host_str()?.to_owned()))
            .ok_or_else(|| {
                "Write an address such as `http://erp.lan:8069/api` or `postgres://db.lan:5432/sales`: the name and the password go apart.".to_owned()
            })
    }

    /// Makes the call `op` with `args`, and gives its result.
    ///
    /// # Errors
    /// What the target refuses, or why the call cannot be made.
    pub fn call(&self, op: &str, args: &Value, outside: &dyn Outside) -> OpResult {
        let Connection { url, auth, .. } = &self.connection;
        match (op, connectors::base(url), connectors::database(url)) {
            ("connector.fetch", Some(base), _) => fetch(&base, auth, args, outside),
            ("connector.query", _, Some(address)) => {
                let ConnectionAuth::Basic { username, password } = auth else {
                    return Err(malformed(NO_LOGIN));
                };
                let params = args.get("params").and_then(Value::as_array);
                let writes = args.get("write") == Some(&Value::Bool(true));
                let query = DatabaseQuery {
                    address: &address,
                    user: username,
                    password,
                    write: writes && self.write,
                    sql: args.get("sql").and_then(Value::as_str).unwrap_or_default(),
                    params: params.map(Vec::as_slice).unwrap_or_default(),
                };
                outside.query(&query).map_err(|mut error| {
                    if error.kind == ErrorKind::ForbiddenStatement && writes && !self.write {
                        "The file of the agent only lets this database be read: `write = true` opens it."
                            .clone_into(&mut error.message);
                    }
                    error
                })
            }
            ("connector.fetch", ..) => Err(malformed(
                "This connector leads to a database: call it with query.",
            )),
            ("connector.query", ..) => Err(malformed(
                "This connector leads to an API: call it with fetch.",
            )),
            _ => Err(malformed("This agent does not know this call: update it.")),
        }
    }
}

fn fetch(base: &Url, auth: &ConnectionAuth, args: &Value, outside: &dyn Outside) -> OpResult {
    let path = args.get("path").and_then(Value::as_str).unwrap_or_default();
    let url = connectors::address(base, path, &[]).ok_or_else(|| {
        HostError::new(
            ErrorKind::PermissionDenied,
            "This path leads outside the connector.",
        )
    })?;
    let mut request = http::request(url, args)?;
    auth.prove(&mut request.headers);
    // The app learns that it failed, not where the service is.
    let reply = outside.call(&request).map_err(|error| match error.kind {
        ErrorKind::Unavailable => HostError::new(error.kind, "The service cannot be reached."),
        ErrorKind::Timeout => HostError::new(error.kind, "The service did not answer in time."),
        _ => error,
    })?;
    Ok(http::reply(reply))
}

fn malformed(why: &str) -> HostError {
    HostError::new(ErrorKind::MalformedCall, why)
}
