//! The open connections of an app to the databases of its connectors. A name is resolved here
//! and every address checked before the connection, as for the calls outside.

use std::collections::BTreeMap;
use std::net::ToSocketAddrs;
use std::sync::{Arc, Condvar, Mutex, OnceLock, PoisonError};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::json;
use sf_core::host::{ErrorKind, HostError, OpResult, limits};
use sf_host::DatabaseQuery;
use sf_sql::{Connection, Engine, Login, Net, Trust};

use crate::outside::private;

/// How many statements run at once on a database; the others wait.
const AT_ONCE: usize = 8;
/// How long an unused connection stays open.
const IDLE: Duration = Duration::from_secs(60);

/// A database, and who signs in to it.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Key {
    engine: &'static str,
    host: String,
    port: u16,
    database: String,
    user: String,
    password: String,
    write: bool,
}

#[derive(Default)]
struct Known {
    running: usize,
    idle: Vec<(Connection<Net>, Instant)>,
}

#[derive(Default)]
pub(crate) struct Databases {
    known: Mutex<BTreeMap<Key, Known>>,
    freed: Condvar,
}

/// Gives the place back, and the connection when it still serves.
struct Turn<'a> {
    databases: &'a Databases,
    key: Key,
    connection: Option<Connection<Net>>,
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        let mut known = held(&self.databases.known);
        if let Some(known) = known.get_mut(&self.key) {
            known.running = known.running.saturating_sub(1);
            if let Some(connection) = self.connection.take().filter(Connection::reusable) {
                known.idle.push((connection, Instant::now()));
            }
        }
        drop(known);
        self.databases.freed.notify_all();
    }
}

impl Databases {
    /// Runs a statement. `inside`: the database may be on the network of the server, or on the
    /// developer's machine. When it is, its certificate proves nothing and it may have none.
    pub(crate) fn query(&self, query: &DatabaseQuery<'_>, inside: bool) -> OpResult {
        let address = query.address;
        let engine = Engine::of(address.engine).ok_or_else(unreachable)?;
        sf_sql::check(engine, query.sql, query.write)?;
        let mut turn = self.turn(Key {
            engine: address.engine,
            host: address.host.clone(),
            port: address.port,
            database: address.database.clone(),
            user: query.user.to_owned(),
            password: query.password.to_owned(),
            write: query.write,
        })?;
        let connection = match turn.connection.take() {
            Some(connection) => connection,
            None => open(engine, &turn.key, inside)?,
        };
        let answer = turn
            .connection
            .insert(connection)
            .query(query.sql, query.params)?;
        Ok(json!({
            "columns": answer.columns,
            "rows": answer.rows,
            "affected": answer.affected,
            "inserted": answer.inserted,
        }))
    }

    /// Waits for a place, with a connection left open when there is one.
    fn turn(&self, key: Key) -> Result<Turn<'_>, HostError> {
        let known = held(&self.known);
        let time = Duration::from_millis(limits::CALL_TIMEOUT_MS);
        let (mut known, waited) = self
            .freed
            .wait_timeout_while(known, time, |known| {
                known.get(&key).is_some_and(|k| k.running >= AT_ONCE)
            })
            .unwrap_or_else(PoisonError::into_inner);
        if waited.timed_out() {
            return Err(HostError::new(
                ErrorKind::Timeout,
                "Every connection to the database is busy.",
            ));
        }
        for database in known.values_mut() {
            database.idle.retain(|(_, since)| since.elapsed() < IDLE);
        }
        known.retain(|_, database| database.running > 0 || !database.idle.is_empty());
        let database = known.entry(key.clone()).or_default();
        database.running += 1;
        // A server ends the connections it keeps for too long: one that says something is over.
        let mut connection = database.idle.pop();
        while connection
            .as_ref()
            .is_some_and(|(c, _)| !c.channel().is_quiet())
        {
            connection = database.idle.pop();
        }
        Ok(Turn {
            databases: self,
            key,
            connection: connection.map(|(connection, _)| connection),
        })
    }
}

fn open(engine: Engine, key: &Key, inside: bool) -> Result<Connection<Net>, HostError> {
    let refused = |_| unreachable();
    let addresses: Vec<_> = (key.host.trim_matches(['[', ']']), key.port)
        .to_socket_addrs()
        .map_err(refused)?
        .collect();
    if !inside && addresses.iter().any(|a| private(a.ip())) {
        return Err(unreachable());
    }
    // A name the operator opened may still lead outside: there, the certificate counts.
    let inside = inside && addresses.iter().all(|a| private(a.ip()));
    let trust = if inside {
        Trust::Anyone
    } else {
        Trust::Authorities(authorities())
    };
    let time = Duration::from_millis(limits::CALL_TIMEOUT_MS);
    let host = key.host.trim_matches(['[', ']']);
    let net = Net::connect(host, &addresses, trust, time).map_err(refused)?;
    let mut nonce = [0_u8; 18];
    getrandom::fill(&mut nonce).map_err(|e| HostError::new(ErrorKind::Internal, e.to_string()))?;
    let login = Login {
        user: key.user.clone(),
        password: key.password.clone(),
        database: key.database.clone(),
        write: key.write,
        tls_required: !inside,
        nonce: STANDARD.encode(nonce),
    };
    Connection::open(engine, net, &login)
}

/// The system's authorities, read once.
pub(crate) fn authorities() -> Arc<rustls::RootCertStore> {
    static ROOTS: OnceLock<Arc<rustls::RootCertStore>> = OnceLock::new();
    Arc::clone(ROOTS.get_or_init(|| {
        let mut roots = rustls::RootCertStore::empty();
        roots.add_parsable_certificates(rustls_native_certs::load_native_certs().certs);
        Arc::new(roots)
    }))
}

/// The app learns that it failed, not where the database is.
fn unreachable() -> HostError {
    HostError::new(ErrorKind::Unavailable, "The database cannot be reached.")
}

fn held<T>(lock: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use sf_host::DatabaseAddress;

    use super::*;

    /// A PostgreSQL that lets anyone in, finds nothing, and ends a connection after `most`
    /// statements. It counts the connections.
    fn server(most: usize) -> (u16, Arc<AtomicUsize>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let opened = Arc::new(AtomicUsize::new(0));
        let count = Arc::clone(&opened);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                count.fetch_add(1, Ordering::SeqCst);
                std::thread::spawn(move || {
                    let mut stream = stream.unwrap();
                    let take = |stream: &mut std::net::TcpStream| {
                        let mut size = [0; 4];
                        stream.read_exact(&mut size).ok()?;
                        let mut body = vec![0; u32::from_be_bytes(size) as usize - 4];
                        stream.read_exact(&mut body).ok()
                    };
                    take(&mut stream).unwrap();
                    stream.write_all(b"N").unwrap();
                    take(&mut stream).unwrap();
                    stream
                        .write_all(b"R\0\0\0\x08\0\0\0\0Z\0\0\0\x05I")
                        .unwrap();
                    let mut ran = 0;
                    let mut letter = [0];
                    while stream.read_exact(&mut letter).is_ok() {
                        take(&mut stream).unwrap();
                        match letter[0] {
                            b'E' => stream.write_all(b"C\0\0\0\x0dSELECT 0\0").unwrap(),
                            b'S' => stream.write_all(b"Z\0\0\0\x05T").unwrap(),
                            b'Q' => {
                                stream.write_all(b"Z\0\0\0\x05I").unwrap();
                                ran += 1;
                            }
                            _ => {}
                        }
                        if ran == most * 2 {
                            return;
                        }
                    }
                });
            }
        });
        (port, opened)
    }

    fn ask(databases: &Databases, port: u16, inside: bool) -> OpResult {
        let address = DatabaseAddress {
            engine: "postgres",
            host: "localhost".into(),
            port,
            database: "shop".into(),
        };
        let query = DatabaseQuery {
            address: &address,
            user: "app",
            password: &address.port.to_string(),
            write: false,
            sql: "select 1 where false",
            params: &[],
        };
        databases.query(&query, inside)
    }

    #[test]
    fn a_connection_serves_again_until_the_server_ends_it() {
        let databases = Databases::default();
        let (port, opened) = server(3);
        for _ in 0..3 {
            assert_eq!(ask(&databases, port, true).unwrap()["rows"], json!([]));
        }
        assert_eq!(opened.load(Ordering::SeqCst), 1);
        std::thread::sleep(Duration::from_millis(50));
        ask(&databases, port, true).unwrap();
        assert_eq!(opened.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn statements_wait_for_their_turn() {
        let databases = Databases::default();
        let (port, opened) = server(usize::MAX / 2);
        std::thread::scope(|scope| {
            for _ in 0..40 {
                scope.spawn(|| ask(&databases, port, true).unwrap());
            }
        });
        assert!(opened.load(Ordering::SeqCst) <= AT_ONCE);
    }

    #[test]
    fn a_name_that_leads_inside_is_not_reached() {
        let databases = Databases::default();
        let (port, opened) = server(1);
        let error = ask(&databases, port, false).unwrap_err();
        assert_eq!(error.kind, ErrorKind::Unavailable);
        assert_eq!(opened.load(Ordering::SeqCst), 0);
    }
}
