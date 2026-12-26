//! `PostgreSQL`, protocol 3.0. Each statement goes in a transaction of its own, by the extended
//! protocol: the server refuses a second statement in it. Values travel as text, both ways.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use md5::Digest as _;
use ring::{digest, hmac, pbkdf2};
use serde_json::Value;
use sf_core::host::{ErrorKind, HostError, limits};
use unicode_normalization::UnicodeNormalization as _;

use crate::value::{self, Param};
use crate::wire::{Channel, Fields, Wire, too_large, unavailable, unexpected};
use crate::{Answer, Login};

/// The most rounds a server may ask to prove a password: Workers do no more.
const MAX_ROUNDS: u32 = 100_000;

pub(crate) struct Postgres<C> {
    wire: Wire<C>,
    write: bool,
}

/// A message of the server: its letter and its body.
type Message = (u8, Vec<u8>);

impl<C: Channel> Postgres<C> {
    pub(crate) const fn channel(&self) -> &C {
        &self.wire.channel
    }

    pub(crate) fn open(channel: C, login: &Login) -> Result<Self, HostError> {
        let mut wire = Wire::new(channel);
        // SSLRequest, whose answer is one letter.
        wire.send(&[0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f])?;
        match wire.take(1)?.as_slice() {
            b"S" => wire.start_tls()?,
            b"N" if !login.tls_required => {}
            b"N" => return Err(unavailable("The database does not offer TLS.")),
            _ => return Err(unexpected()),
        }
        let mut postgres = Self {
            wire,
            write: login.write,
        };
        let mut body = vec![0, 3, 0, 0];
        for (name, value) in [
            ("user", login.user.as_str()),
            ("database", &login.database),
            ("application_name", "stackforge"),
            ("client_encoding", "UTF8"),
            ("DateStyle", "ISO"),
            ("TimeZone", "UTC"),
        ] {
            text(&mut body, name)?;
            text(&mut body, value)?;
        }
        body.push(0);
        let mut start = length(body.len() + 4)?.to_vec();
        start.append(&mut body);
        postgres.wire.send(&start)?;
        postgres.sign_in(login)?;
        loop {
            match postgres.read()? {
                (b'Z', _) => return Ok(postgres),
                (b'E', body) => return Err(refused_login(&body)),
                _ => {}
            }
        }
    }

    fn sign_in(&mut self, login: &Login) -> Result<(), HostError> {
        let mut scram = None;
        loop {
            let (letter, body) = self.read()?;
            match letter {
                b'E' => return Err(refused_login(&body)),
                b'R' => {}
                b'N' | b'v' => continue,
                _ => return Err(unexpected()),
            }
            let mut body = Fields(&body);
            let mut answer = Vec::new();
            match u32::from_be_bytes(body.array()?) {
                0 => return Ok(()),
                3 => text(&mut answer, &login.password)?,
                5 => {
                    let inner = hex(&md5::Md5::digest(
                        [login.password.as_bytes(), login.user.as_bytes()].concat(),
                    ));
                    let salted = [inner.as_bytes(), body.take(4)?].concat();
                    let digest = format!("md5{}", hex(&md5::Md5::digest(salted)));
                    text(&mut answer, &digest)?;
                }
                10 => {
                    let known = "SCRAM-SHA-256";
                    if !body.0.split(|b| *b == 0).any(|m| m == known.as_bytes()) {
                        return Err(unknown_sign_in());
                    }
                    let first = format!("n=,r={}", login.nonce);
                    text(&mut answer, known)?;
                    let sent = format!("n,,{first}");
                    answer.extend(length(sent.len())?);
                    answer.extend(sent.as_bytes());
                    scram = Some((first, Vec::new()));
                }
                11 => {
                    let (first, expected) = scram.as_mut().ok_or_else(unexpected)?;
                    let server = std::str::from_utf8(body.0).map_err(|_| unexpected())?;
                    let proof = prove(login, first, server)?;
                    *expected = proof.1;
                    answer.extend(proof.0.as_bytes());
                }
                12 => {
                    // The server knows the password too: nobody answers in its place.
                    let expected = scram.as_ref().map(|(_, expected)| expected);
                    let given = body
                        .0
                        .strip_prefix(b"v=")
                        .and_then(|v| STANDARD.decode(v).ok());
                    if given.is_none() || given.as_ref() != expected {
                        return Err(unavailable("The database did not prove who it is."));
                    }
                    continue;
                }
                _ => return Err(unknown_sign_in()),
            }
            let mut message = Vec::new();
            put(&mut message, b'p', &answer)?;
            self.wire.send(&message)?;
        }
    }

    /// The next message, without what the server says at any moment.
    fn read(&mut self) -> Result<Message, HostError> {
        loop {
            let head = self.wire.take(5)?;
            let mut head = Fields(&head);
            let letter = head.byte()?;
            let size = u32::from_be_bytes(head.array()?);
            let size = usize::try_from(size).map_err(|_| unexpected())?;
            let body = self
                .wire
                .take(size.checked_sub(4).ok_or_else(unexpected)?)?;
            // Notices, settings, notifications.
            if !matches!(letter, b'N' | b'S' | b'A') {
                return Ok((letter, body));
            }
        }
    }

    /// Reads until the server is ready, `each` seeing every message; its first refusal.
    fn until_ready(
        &mut self,
        mut each: impl FnMut(Message) -> Result<(), HostError>,
    ) -> Result<Option<HostError>, HostError> {
        let mut refusal = None;
        loop {
            match self.read()? {
                (b'Z', _) => return Ok(refusal),
                (b'E', body) => {
                    let error = Refusal::read(&body)?;
                    // The server closes the connection after these.
                    if matches!(error.severity.as_str(), "FATAL" | "PANIC") {
                        return Err(error.into());
                    }
                    refusal = refusal.or_else(|| Some(error.into()));
                }
                message => each(message)?,
            }
        }
    }

    /// The outer error loses the connection; the inner one is the server's refusal.
    pub(crate) fn query(
        &mut self,
        sql: &str,
        params: &[Value],
    ) -> Result<Result<Answer, HostError>, HostError> {
        self.wire.received = 0;
        let start = format!(
            "BEGIN{};SET LOCAL statement_timeout={};SET LOCAL bytea_output=hex",
            if self.write { "" } else { " READ ONLY" },
            limits::CONNECTOR_STATEMENT_MS
        );
        let mut out = Vec::new();
        simple(&mut out, &start)?;
        let mut parse = vec![0];
        text(&mut parse, sql)?;
        parse.extend([0, 0]);
        put(&mut out, b'P', &parse)?;
        put(&mut out, b'D', b"S\0")?;
        put(&mut out, b'S', b"")?;
        self.wire.send(&out)?;

        let mut types = Vec::new();
        let mut columns = Vec::new();
        let begun = self.until_ready(|_| Ok(()))?;
        let refused = self.until_ready(|(letter, body)| {
            match letter {
                b't' => types = parameter_types(&body)?,
                b'T' => columns = described(&body)?,
                _ => {}
            }
            Ok(())
        })?;
        let bound = match begun.or(refused) {
            Some(error) => Err(error),
            None => bind(&types, params)?,
        };
        let bound = match bound {
            Ok(bound) => bound,
            Err(error) => {
                self.end("ROLLBACK")?;
                return Ok(Err(error));
            }
        };

        let mut out = Vec::new();
        put(&mut out, b'B', &bound)?;
        put(&mut out, b'E', &[0, 0, 0, 0, 0])?;
        put(&mut out, b'S', b"")?;
        // What only reads has nothing to keep: its end goes along.
        if !self.write {
            simple(&mut out, "ROLLBACK")?;
        }
        self.wire.send(&out)?;
        let mut answer = Answer {
            columns: columns.iter().map(|(name, _)| name.clone()).collect(),
            rows: Vec::new(),
            affected: 0,
            inserted: None,
        };
        let refused = self.until_ready(|(letter, body)| {
            match letter {
                b'D' => {
                    if answer.rows.len() == limits::CONNECTOR_ROWS {
                        return Err(too_large());
                    }
                    answer.rows.push(row(&columns, &body)?);
                }
                // `INSERT 0 2`, `SELECT 5`: the last word counts the rows.
                b'C' => {
                    let tag = Fields(&body).text()?;
                    let count = tag.rsplit(' ').next().and_then(|n| n.parse().ok());
                    answer.affected = count.unwrap_or(0);
                }
                _ => {}
            }
            Ok(())
        })?;
        let ended = match (self.write, &refused) {
            (true, None) => self.end("COMMIT")?,
            (true, Some(_)) => self.end("ROLLBACK")?,
            (false, _) => self.until_ready(|_| Ok(()))?,
        };
        Ok(match refused.or(ended) {
            Some(error) => Err(error),
            None => Ok(answer),
        })
    }

    fn end(&mut self, how: &str) -> Result<Option<HostError>, HostError> {
        let mut out = Vec::new();
        simple(&mut out, how)?;
        self.wire.send(&out)?;
        self.until_ready(|_| Ok(()))
    }
}

fn unknown_sign_in() -> HostError {
    unavailable("The database asks for a way to sign in that Stackforge does not have.")
}

/// The length of something, as the protocol writes it.
fn length(size: usize) -> Result<[u8; 4], HostError> {
    i32::try_from(size)
        .map(i32::to_be_bytes)
        .map_err(|_| too_large())
}

fn short(count: usize) -> Result<[u8; 2], HostError> {
    u16::try_from(count)
        .map(u16::to_be_bytes)
        .map_err(|_| too_large())
}

fn text(out: &mut Vec<u8>, text: &str) -> Result<(), HostError> {
    if text.contains('\0') {
        return Err(no_zero());
    }
    out.extend(text.as_bytes());
    out.push(0);
    Ok(())
}

fn no_zero() -> HostError {
    HostError::new(ErrorKind::SqlError, "A text of PostgreSQL holds no zero.")
}

fn put(out: &mut Vec<u8>, letter: u8, body: &[u8]) -> Result<(), HostError> {
    out.push(letter);
    out.extend(length(body.len() + 4)?);
    out.extend(body);
    Ok(())
}

fn simple(out: &mut Vec<u8>, sql: &str) -> Result<(), HostError> {
    let mut body = Vec::new();
    text(&mut body, sql)?;
    put(out, b'Q', &body)
}

fn hex(bytes: &[u8]) -> String {
    bytes
        .iter()
        .flat_map(|byte| [byte >> 4, byte & 15])
        .filter_map(|digit| char::from_digit(digit.into(), 16))
        .collect()
}

/// SCRAM-SHA-256 (RFC 7677): the last message of the client, and the signature the server owes.
fn prove(login: &Login, first: &str, server: &str) -> Result<(String, Vec<u8>), HostError> {
    let part = |name: &str| {
        server
            .split(',')
            .find_map(|part| part.strip_prefix(name))
            .ok_or_else(unexpected)
    };
    let nonce = part("r=")?;
    let salt = STANDARD.decode(part("s=")?).map_err(|_| unexpected())?;
    let rounds: std::num::NonZeroU32 = part("i=")?.parse().map_err(|_| unexpected())?;
    if !nonce.starts_with(&login.nonce) || nonce.len() == login.nonce.len() {
        return Err(unexpected());
    }
    if rounds.get() > MAX_ROUNDS {
        return Err(unknown_sign_in());
    }
    let password: String = login.password.nfkc().collect();
    let mut salted = [0_u8; digest::SHA256_OUTPUT_LEN];
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        rounds,
        &salt,
        password.as_bytes(),
        &mut salted,
    );
    let sign = |key: &[u8], message: &[u8]| {
        hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, key), message)
            .as_ref()
            .to_vec()
    };
    let client_key = sign(&salted, b"Client Key");
    let stored = digest::digest(&digest::SHA256, &client_key);
    let last = format!("c=biws,r={nonce}");
    let all = format!("{first},{server},{last}");
    let signature = sign(stored.as_ref(), all.as_bytes());
    let proof: Vec<u8> = client_key
        .iter()
        .zip(&signature)
        .map(|(a, b)| a ^ b)
        .collect();
    let owed = sign(&sign(&salted, b"Server Key"), all.as_bytes());
    Ok((format!("{last},p={}", STANDARD.encode(proof)), owed))
}

/// Why the server refused something.
struct Refusal {
    severity: String,
    code: String,
    message: String,
}

impl Refusal {
    fn read(body: &[u8]) -> Result<Self, HostError> {
        let mut refusal = Self {
            severity: String::new(),
            code: String::new(),
            message: String::new(),
        };
        let mut hint = None;
        let mut body = Fields(body);
        loop {
            match body.byte()? {
                0 => break,
                b'V' => refusal.severity = body.text()?,
                b'C' => refusal.code = body.text()?,
                b'M' => refusal.message = body.text()?,
                b'H' => hint = Some(body.text()?),
                _ => {
                    body.until_zero()?;
                }
            }
        }
        if let Some(hint) = hint {
            refusal.message = format!("{} ({hint})", refusal.message);
        }
        Ok(refusal)
    }
}

impl From<Refusal> for HostError {
    fn from(refusal: Refusal) -> Self {
        let kind = match refusal.code.as_str() {
            "57014" => ErrorKind::Timeout,
            "25006" => ErrorKind::ForbiddenStatement,
            "40001" | "40P01" => ErrorKind::Unavailable,
            code if code.starts_with("23") => ErrorKind::ConstraintFailed,
            code if code.starts_with("53") || code.starts_with("57") => ErrorKind::Unavailable,
            _ => ErrorKind::SqlError,
        };
        Self::new(kind, refusal.message)
    }
}

/// A refusal to sign in. The app learns the reason, not the name it signs in with.
fn refused_login(body: &[u8]) -> HostError {
    let code = Refusal::read(body).map(|r| r.code).unwrap_or_default();
    unavailable(match code.as_str() {
        "28P01" | "28000" => "The database refuses this name, this password or this address.",
        "3D000" => "The server has no database of this name.",
        "53300" => "The database has no connection left.",
        _ => "The database refuses the connection.",
    })
}

fn parameter_types(body: &[u8]) -> Result<Vec<u32>, HostError> {
    let mut body = Fields(body);
    let count = u16::from_be_bytes(body.array()?);
    (0..count)
        .map(|_| body.array().map(u32::from_be_bytes))
        .collect()
}

/// The columns: their names and their types.
fn described(body: &[u8]) -> Result<Vec<(String, u32)>, HostError> {
    let mut body = Fields(body);
    let count = u16::from_be_bytes(body.array()?);
    (0..count)
        .map(|_| {
            let name = body.text()?;
            // The table and the column it comes from.
            body.take(6)?;
            let kind = u32::from_be_bytes(body.array()?);
            // Its size, its modifier and its format.
            body.take(8)?;
            Ok((name, kind))
        })
        .collect()
}

/// The values of the statement, as text for the type the server expects of each.
fn bind(types: &[u32], params: &[Value]) -> Result<Result<Vec<u8>, HostError>, HostError> {
    let mut body = vec![0, 0, 0, 0];
    if let Err(error) = value::count(types.len(), params.len()) {
        return Ok(Err(error));
    }
    body.extend(short(params.len())?);
    for (kind, param) in types.iter().zip(params) {
        let written = match value::param(param)? {
            Param::Null => {
                body.extend((-1_i32).to_be_bytes());
                continue;
            }
            Param::Bool(b) => b.to_string(),
            Param::Number(n) => n.to_string(),
            Param::Text(s) | Param::Date(s) => s.to_owned(),
            Param::Bytes(b) => format!("\\x{}", hex(&b)),
            // 114 is json, 3802 jsonb.
            Param::Json(Value::Array(items)) if !matches!(kind, 114 | 3802) => array(items),
            Param::Json(json) => json.to_string(),
        };
        if written.contains('\0') {
            return Ok(Err(no_zero()));
        }
        body.extend(length(written.len())?);
        body.extend(written.as_bytes());
    }
    body.extend([0, 0]);
    Ok(Ok(body))
}

/// An array, as a literal of the server's: `{1,"a b",NULL}`.
fn array(items: &[Value]) -> String {
    let items: Vec<String> = items
        .iter()
        .map(|item| match item {
            Value::Null => "NULL".to_owned(),
            Value::Bool(_) | Value::Number(_) => item.to_string(),
            Value::Array(items) => array(items),
            Value::String(text) => quoted(text),
            Value::Object(_) => quoted(&item.to_string()),
        })
        .collect();
    format!("{{{}}}", items.join(","))
}

fn quoted(text: &str) -> String {
    format!("\"{}\"", text.replace('\\', "\\\\").replace('"', "\\\""))
}

fn row(columns: &[(String, u32)], body: &[u8]) -> Result<Vec<Value>, HostError> {
    let mut body = Fields(body);
    if usize::from(u16::from_be_bytes(body.array()?)) != columns.len() {
        return Err(unexpected());
    }
    columns
        .iter()
        .map(|(_, kind)| {
            // -1: NULL.
            match usize::try_from(i32::from_be_bytes(body.array()?)) {
                Err(_) => Ok(Value::Null),
                Ok(size) => Ok(read_value(
                    *kind,
                    &String::from_utf8_lossy(body.take(size)?),
                )),
            }
        })
        .collect()
}

/// The type of what an array holds, by the type of the array.
const fn item_of(kind: u32) -> Option<u32> {
    Some(match kind {
        1000 => 16,
        1005 => 21,
        1007 => 23,
        1016 => 20,
        1021 => 700,
        1022 => 701,
        199 => 114,
        3807 => 3802,
        1115 => 1114,
        1185 => 1184,
        // char, varchar, text, uuid, date, time, interval, numeric: as text.
        1002 | 1014 | 1015 | 1009 | 2951 | 1182 | 1183 | 1187 | 1231 => 25,
        _ => return None,
    })
}

fn read_value(kind: u32, text: &str) -> Value {
    if let Some(item) = item_of(kind) {
        // `[0:2]={…}`: an array that does not start at 1 says so.
        let start = text.find('{').unwrap_or_default();
        let mut rest = text.get(start..).unwrap_or_default();
        return read_array(item, &mut rest).unwrap_or_else(|| Value::from(text));
    }
    match kind {
        16 => Value::Bool(text == "t"),
        20 | 21 | 23 | 26 => text
            .parse()
            .map_or_else(|_| Value::from(text), value::whole),
        700 | 701 => value::float(text),
        114 | 3802 => value::json(text.as_bytes()),
        17 => unhex(text).map_or_else(|| Value::from(text), |b| value::bytes(&b)),
        // `2026-12-25 02:00:00.5+00`, unless it is `infinity`.
        1114 | 1184 => Value::from(
            text.replacen(' ', "T", 1)
                .strip_suffix("+00")
                .map_or_else(|| text.replacen(' ', "T", 1), |t| format!("{t}Z")),
        ),
        _ => Value::from(text),
    }
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    let digits = text.strip_prefix("\\x")?.as_bytes();
    digits
        .chunks(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok())
        .collect()
}

/// Reads `{…}` and leaves what follows it.
fn read_array(item: u32, rest: &mut &str) -> Option<Value> {
    *rest = rest.strip_prefix('{')?;
    let mut items = Vec::new();
    loop {
        if let Some(after) = rest.strip_prefix('}') {
            *rest = after;
            return Some(Value::Array(items));
        }
        if rest.starts_with('{') {
            items.push(read_array(item, rest)?);
        } else if let Some(mut inside) = rest.strip_prefix('"') {
            let mut text = String::new();
            loop {
                let mut chars = inside.chars();
                let next = match chars.next()? {
                    '"' => None,
                    '\\' => Some(chars.next()?),
                    c => Some(c),
                };
                inside = chars.as_str();
                match next {
                    Some(c) => text.push(c),
                    None => break,
                }
            }
            *rest = inside;
            items.push(read_value(item, &text));
        } else {
            let end = rest.find([',', '}'])?;
            let text = rest.get(..end)?;
            items.push(match text {
                "NULL" => Value::Null,
                _ => read_value(item, text),
            });
            *rest = rest.get(end..)?;
        }
        *rest = rest.strip_prefix(',').unwrap_or(rest);
    }
}
