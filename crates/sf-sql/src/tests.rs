use std::collections::VecDeque;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};

use super::*;

/// Plays a server: gives what it said, turn by turn, and keeps what it is told.
#[derive(Default)]
struct Played {
    server: VecDeque<Vec<u8>>,
    client: Vec<u8>,
    encrypted: bool,
}

impl Read for Played {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let Some(mut turn) = self.server.pop_front() else {
            return Ok(0);
        };
        let size = turn.len().min(buffer.len());
        buffer[..size].copy_from_slice(&turn[..size]);
        if size < turn.len() {
            self.server.push_front(turn.split_off(size));
        }
        Ok(size)
    }
}

impl Write for Played {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.client.extend(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Channel for Played {
    fn start_tls(&mut self) -> std::io::Result<()> {
        self.encrypted = true;
        Ok(())
    }

    fn encrypted(&self) -> bool {
        self.encrypted
    }
}

/// Notes a conversation with a real server.
struct Noted<'a> {
    net: Net,
    played: &'a mut Played,
    listening: bool,
}

impl Read for Noted<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        let size = self.net.read(buffer)?;
        if !self.listening {
            self.played.server.push_back(Vec::new());
            self.listening = true;
        }
        if let Some(turn) = self.played.server.back_mut() {
            turn.extend(&buffer[..size]);
        }
        Ok(size)
    }
}

impl Write for Noted<'_> {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.listening = false;
        let size = self.net.write(bytes)?;
        self.played.client.extend(&bytes[..size]);
        Ok(size)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.net.flush()
    }
}

impl Channel for Noted<'_> {
    fn start_tls(&mut self) -> std::io::Result<()> {
        self.net.start_tls()
    }

    fn encrypted(&self) -> bool {
        self.net.encrypted()
    }
}

fn file() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/sql/conversations.json")
}

fn cases() -> Vec<Value> {
    serde_json::from_str(&std::fs::read_to_string(file()).unwrap()).unwrap()
}

fn login(case: &Value) -> (Engine, Login) {
    let text = |key: &str| case["login"][key].as_str().unwrap().to_owned();
    let login = Login {
        user: text("user"),
        password: text("password"),
        database: text("database"),
        nonce: text("nonce"),
        write: case["login"]["write"] == true,
        tls_required: true,
    };
    (Engine::of(case["engine"].as_str().unwrap()).unwrap(), login)
}

fn outcome(result: Result<Answer, HostError>) -> Value {
    match result {
        Ok(a) => {
            json!({"columns": a.columns, "rows": a.rows, "affected": a.affected, "inserted": a.inserted})
        }
        Err(e) => json!({"error": e.kind.as_str(), "message": e.message}),
    }
}

/// Runs a case: what opening gave, then each statement.
fn run<C: Channel>(case: &Value, channel: C) -> Vec<Value> {
    let (engine, login) = login(case);
    let mut connection = match Connection::open(engine, channel, &login) {
        Ok(connection) => connection,
        Err(e) => return vec![outcome(Err(e))],
    };
    let mut results = Vec::new();
    for statement in case["statements"].as_array().unwrap() {
        let params = statement["params"].as_array().unwrap();
        results.push(outcome(
            connection.query(statement["sql"].as_str().unwrap(), params),
        ));
    }
    assert!(connection.reusable(), "{case}");
    results
}

#[test]
fn a_conversation_goes_as_it_was_recorded() {
    for case in cases() {
        let mut played = Played::default();
        for turn in case["server"].as_array().unwrap() {
            played
                .server
                .push_back(STANDARD.decode(turn.as_str().unwrap()).unwrap());
        }
        let results = run(&case, &mut played);
        assert_eq!(json!(results), case["results"], "{}", case["name"]);
        assert_eq!(
            STANDARD.encode(&played.client),
            case["client"].as_str().unwrap(),
            "{}",
            case["name"]
        );
    }
}

impl Channel for &mut Played {
    fn start_tls(&mut self) -> std::io::Result<()> {
        (**self).start_tls()
    }

    fn encrypted(&self) -> bool {
        self.encrypted
    }
}

/// Records the conversations again, with servers whose data `fixtures/sql/README.md` describes.
#[test]
#[ignore = "needs a PostgreSQL and a MySQL server"]
fn record() {
    let mut cases = cases();
    for case in &mut cases {
        let engine = case["engine"].as_str().unwrap().to_uppercase();
        let address = std::env::var(format!("SF_SQL_{engine}")).unwrap();
        let net = Net::connect(
            "localhost",
            &[address.parse().unwrap()],
            Trust::Anyone,
            Duration::from_secs(5),
        )
        .unwrap();
        let mut played = Played::default();
        let results = run(
            case,
            Noted {
                net,
                played: &mut played,
                listening: false,
            },
        );
        let turns: Vec<_> = played.server.iter().map(|t| STANDARD.encode(t)).collect();
        case["results"] = json!(results);
        case["client"] = json!(STANDARD.encode(&played.client));
        case["server"] = json!(turns);
    }
    std::fs::write(file(), serde_json::to_string_pretty(&cases).unwrap() + "\n").unwrap();
}

#[test]
fn a_statement_reads_unless_the_connector_writes() {
    let statements: Vec<Value> = serde_json::from_str(
        &std::fs::read_to_string(file().with_file_name("statements.json")).unwrap(),
    )
    .unwrap();
    for case in statements {
        let engine = Engine::of(case["engine"].as_str().unwrap()).unwrap();
        let sql = case["sql"].as_str().unwrap();
        assert_eq!(check(engine, sql, false).is_ok(), case["reads"], "{case}");
        assert_eq!(check(engine, sql, true).is_ok(), case["writes"], "{case}");
    }
}

#[test]
fn nothing_is_said_in_clear_to_a_server_without_tls() {
    let (_, login) = login(&json!({"engine": "postgres", "login": {
        "user": "u", "password": "p", "database": "d", "nonce": "n"}}));
    let mut played = Played {
        server: [b"N".to_vec()].into(),
        ..Played::default()
    };
    assert!(Connection::open(Engine::Postgres, &mut played, &login).is_err());
    assert_eq!(played.client.len(), 8);
}

#[test]
fn what_comes_with_the_yes_to_tls_is_refused() {
    let (_, login) = login(&json!({"engine": "postgres", "login": {
        "user": "u", "password": "p", "database": "d", "nonce": "n"}}));
    let mut played = Played {
        server: [b"SR\0\0\0\x08\0\0\0\0".to_vec()].into(),
        ..Played::default()
    };
    assert!(Connection::open(Engine::Postgres, &mut played, &login).is_err());
    assert!(!played.encrypted);
}
