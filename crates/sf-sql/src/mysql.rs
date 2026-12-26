//! `MySQL` and `MariaDB`, protocol 4.1. The session reads only unless the connector declares
//! `write`; each statement is prepared, so the server refuses a second one in it, and its values
//! come back in their binary form.

use ring::digest::{self, SHA1_FOR_LEGACY_USE_ONLY as SHA1, SHA256};
use serde_json::Value;
use sf_core::host::{ErrorKind, HostError, limits};

use crate::value::{self, Param};
use crate::wire::{Channel, Fields, Wire, too_large, unavailable, unexpected};
use crate::{Answer, Login};

/// `LONG_PASSWORD`, `FOUND_ROWS` (an update counts the rows it found, as `PostgreSQL` does),
/// `LONG_FLAG`, `CONNECT_WITH_DB`, `PROTOCOL_41`, `TRANSACTIONS`, `SECURE_CONNECTION`,
/// `MULTI_RESULTS`, `PS_MULTI_RESULTS`, `PLUGIN_AUTH`. Neither local files nor several
/// statements in one.
const CAPABILITIES: u32 = 0x000e_a20f;
const TLS: u32 = 0x800;
/// `utf8mb4_general_ci`, which every version knows.
const CHARSET: u8 = 45;
/// The charset of a column that holds bytes.
const BINARY: u16 = 63;
const PACKET: usize = 0xff_ffff;
const MORE_RESULTS: u16 = 8;

pub(crate) struct MySql<C> {
    wire: Wire<C>,
    sequence: u8,
}

struct Column {
    name: String,
    charset: u16,
    kind: u8,
    unsigned: bool,
}

/// How a command ended.
enum Reply {
    Done {
        affected: u64,
        inserted: u64,
        status: u16,
    },
    Rows(u64),
}

impl<C: Channel> MySql<C> {
    pub(crate) const fn channel(&self) -> &C {
        &self.wire.channel
    }

    pub(crate) fn open(channel: C, login: &Login) -> Result<Self, HostError> {
        let mut mysql = Self {
            wire: Wire::new(channel),
            sequence: 0,
        };
        let greeting = mysql.read()?;
        let mut greeting = Fields(&greeting);
        if greeting.byte()? != 10 {
            // Too many connections, or this address is not welcome.
            return Err(unavailable("The database refuses the connection."));
        }
        let version = greeting.text()?;
        greeting.take(4)?;
        let mut challenge = greeting.take(8)?.to_vec();
        greeting.byte()?;
        let low = u16::from_le_bytes(greeting.array()?);
        greeting.take(3)?;
        let high = u16::from_le_bytes(greeting.array()?);
        let size = usize::from(greeting.byte()?);
        greeting.take(10)?;
        challenge.extend(greeting.take(size.saturating_sub(8).max(13))?);
        challenge.truncate(20);
        let mut method = greeting
            .text()
            .unwrap_or_else(|_| "mysql_native_password".to_owned());

        let offered = u32::from(low) | (u32::from(high) << 16);
        let mut capabilities = CAPABILITIES;
        if offered & TLS != 0 {
            capabilities |= TLS;
        } else if login.tls_required {
            return Err(unavailable("The database does not offer TLS."));
        }
        let mut hello = capabilities.to_le_bytes().to_vec();
        hello.extend(0x0100_0000_u32.to_le_bytes());
        hello.push(CHARSET);
        hello.extend([0; 23]);
        if capabilities & TLS != 0 {
            mysql.write(&hello)?;
            mysql.wire.start_tls()?;
        }
        let proof = prove(&method, &login.password, &challenge).unwrap_or_default();
        text(&mut hello, &login.user);
        hello.push(u8::try_from(proof.len()).unwrap_or_default());
        hello.extend(proof);
        text(&mut hello, &login.database);
        text(&mut hello, &method);
        mysql.write(&hello)?;

        loop {
            let packet = mysql.read()?;
            let mut body = Fields(&packet);
            match body.byte()? {
                0 => break,
                0xff => return Err(refused_login(&packet)),
                // Another way to sign in, with a challenge of its own.
                0xfe => {
                    method = body.text()?;
                    body.0.clone_into(&mut challenge);
                    challenge.truncate(20);
                    let proof = prove(&method, &login.password, &challenge).ok_or_else(|| {
                        unavailable(
                            "The database asks for a way to sign in that Stackforge does not have.",
                        )
                    })?;
                    mysql.write(&proof)?;
                }
                // The server knows this password already (3), or asks for it whole (4).
                1 => match body.byte()? {
                    3 => {}
                    4 if mysql.wire.channel.encrypted() => {
                        let mut password = Vec::new();
                        text(&mut password, &login.password);
                        mysql.write(&password)?;
                    }
                    4 => {
                        return Err(unavailable(
                            "The database asks for the password, and does not offer TLS.",
                        ));
                    }
                    _ => return Err(unexpected()),
                },
                _ => return Err(unexpected()),
            }
        }

        let milliseconds = limits::CONNECTOR_STATEMENT_MS;
        mysql.set("SET NAMES utf8mb4")??;
        mysql.set("SET SESSION time_zone='+00:00',autocommit=1")??;
        mysql.set(if login.write {
            "SET SESSION TRANSACTION READ WRITE"
        } else {
            "SET SESSION TRANSACTION READ ONLY"
        })??;
        // Each has its own name for it, and an old one has none.
        let _known = mysql.set(&if version.contains("MariaDB") {
            format!("SET SESSION max_statement_time={}", milliseconds / 1000)
        } else {
            format!("SET SESSION max_execution_time={milliseconds}")
        })?;
        Ok(mysql)
    }

    fn set(&mut self, sql: &str) -> Result<Result<(), HostError>, HostError> {
        self.command(3, sql.as_bytes())?;
        Ok(self.reply()?.map(|_| ()))
    }

    fn command(&mut self, command: u8, body: &[u8]) -> Result<(), HostError> {
        self.sequence = 0;
        let mut packet = vec![command];
        packet.extend(body);
        self.write(&packet)
    }

    fn write(&mut self, body: &[u8]) -> Result<(), HostError> {
        let mut out = Vec::new();
        let mut rest = body;
        loop {
            let (part, after) = rest.split_at(rest.len().min(PACKET));
            let size = u32::try_from(part.len()).map_err(|_| too_large())?;
            out.extend(size.to_le_bytes().iter().take(3));
            out.push(self.sequence);
            out.extend(part);
            self.sequence = self.sequence.wrapping_add(1);
            rest = after;
            // A full packet has a next one, even empty.
            if part.len() < PACKET {
                return self.wire.send(&out);
            }
        }
    }

    fn read(&mut self) -> Result<Vec<u8>, HostError> {
        let mut body = Vec::new();
        loop {
            let head = self.wire.take(4)?;
            let mut head = Fields(&head);
            let [a, b, c] = head.array()?;
            let size = usize::from(a) | (usize::from(b) << 8) | (usize::from(c) << 16);
            self.sequence = head.byte()?.wrapping_add(1);
            body.append(&mut self.wire.take(size)?);
            if size < PACKET {
                return Ok(body);
            }
        }
    }

    /// The start of the answer to a command.
    fn reply(&mut self) -> Result<Result<Reply, HostError>, HostError> {
        let packet = self.read()?;
        let mut body = Fields(&packet);
        Ok(match body.0.first() {
            Some(0xff) => Err(refusal(&packet)?),
            Some(0) => {
                body.byte()?;
                let affected = number(&mut body)?;
                let inserted = number(&mut body)?;
                let status = u16::from_le_bytes(body.array()?);
                Ok(Reply::Done {
                    affected,
                    inserted,
                    status,
                })
            }
            _ => Ok(Reply::Rows(number(&mut body)?)),
        })
    }

    fn columns(&mut self, count: u64) -> Result<Vec<Column>, HostError> {
        let columns = (0..count)
            .map(|_| column(&self.read()?))
            .collect::<Result<Vec<_>, _>>()?;
        if count > 0 {
            ended(&self.read()?).ok_or_else(unexpected)?;
        }
        Ok(columns)
    }

    /// The outer error loses the connection; the inner one is the server's refusal.
    pub(crate) fn query(
        &mut self,
        sql: &str,
        params: &[Value],
    ) -> Result<Result<Answer, HostError>, HostError> {
        self.wire.received = 0;
        self.command(0x16, sql.as_bytes())?;
        let prepared = self.read()?;
        if prepared.first() == Some(&0xff) {
            return Ok(Err(refusal(&prepared)?));
        }
        let mut prepared = Fields(&prepared);
        prepared.byte()?;
        let id: [u8; 4] = prepared.array()?;
        let columns = u16::from_le_bytes(prepared.array()?);
        let takes = u16::from_le_bytes(prepared.array()?);
        self.columns(takes.into())?;
        self.columns(columns.into())?;
        let answer =
            match value::count(takes.into(), params.len()).and_then(|()| execution(id, params)) {
                Ok(execution) => {
                    self.command(0x17, &execution)?;
                    self.answer()?
                }
                Err(error) => Err(error),
            };
        // Forgets the statement: the server answers nothing.
        self.command(0x19, &id)?;
        Ok(answer)
    }

    /// The first rows of the answer; a procedure may give more results, which are passed.
    fn answer(&mut self) -> Result<Result<Answer, HostError>, HostError> {
        let mut answer: Option<Answer> = None;
        loop {
            let (next, status) = match self.reply()? {
                Err(refusal) => return Ok(Err(refusal)),
                Ok(Reply::Done {
                    affected,
                    inserted,
                    status,
                }) => {
                    let done = Answer {
                        columns: Vec::new(),
                        rows: Vec::new(),
                        affected,
                        inserted: (inserted > 0).then(|| value::whole(inserted.into())),
                    };
                    (done, status)
                }
                Ok(Reply::Rows(count)) => match self.rows(count)? {
                    Ok(rows) => rows,
                    Err(refusal) => return Ok(Err(refusal)),
                },
            };
            if answer.as_ref().is_none_or(|a| a.columns.is_empty()) {
                answer = Some(next);
            }
            if status & MORE_RESULTS == 0 {
                return answer.map(Ok).ok_or_else(unexpected);
            }
        }
    }

    fn rows(&mut self, count: u64) -> Result<Result<(Answer, u16), HostError>, HostError> {
        let columns = self.columns(count)?;
        let mut rows = Vec::new();
        loop {
            let packet = self.read()?;
            if packet.first() == Some(&0xff) {
                return Ok(Err(refusal(&packet)?));
            }
            if let Some(status) = ended(&packet) {
                let affected = u64::try_from(rows.len()).map_err(|_| too_large())?;
                let columns = columns.into_iter().map(|c| c.name).collect();
                let answer = Answer {
                    columns,
                    rows,
                    affected,
                    inserted: None,
                };
                return Ok(Ok((answer, status)));
            }
            if rows.len() == limits::CONNECTOR_ROWS {
                return Err(too_large());
            }
            rows.push(row(&columns, &packet)?);
        }
    }
}

fn text(out: &mut Vec<u8>, text: &str) {
    out.extend(text.as_bytes());
    out.push(0);
}

/// The status in an end of rows (EOF), if the packet is one.
fn ended(packet: &[u8]) -> Option<u16> {
    match packet {
        [0xfe, _, _, a, b] => Some(u16::from_le_bytes([*a, *b])),
        _ => None,
    }
}

/// A number whose size is in its first byte.
fn number(body: &mut Fields<'_>) -> Result<u64, HostError> {
    let size = match body.byte()? {
        0xfc => 2,
        0xfd => 3,
        0xfe => 8,
        n => return Ok(n.into()),
    };
    let bytes = body.take(size)?;
    Ok(bytes
        .iter()
        .rev()
        .fold(0, |n, byte| (n << 8) | u64::from(*byte)))
}

fn sized<'a>(body: &mut Fields<'a>) -> Result<&'a [u8], HostError> {
    let size = number(body)?;
    body.take(usize::try_from(size).map_err(|_| unexpected())?)
}

/// What proves the password for the server's challenge, by the way to sign in it names.
fn prove(method: &str, password: &str, challenge: &[u8]) -> Option<Vec<u8>> {
    let known = matches!(method, "caching_sha2_password" | "mysql_native_password");
    if !known {
        return None;
    }
    if password.is_empty() {
        return Some(Vec::new());
    }
    let caching = method == "caching_sha2_password";
    let hash = |parts: &[&[u8]]| {
        digest::digest(if caching { &SHA256 } else { &SHA1 }, &parts.concat())
            .as_ref()
            .to_vec()
    };
    let once = hash(&[password.as_bytes()]);
    let twice = hash(&[&once]);
    let mask = if caching {
        hash(&[&twice, challenge])
    } else {
        hash(&[challenge, &twice])
    };
    Some(once.iter().zip(&mask).map(|(a, b)| a ^ b).collect())
}

/// Why the server refused something: its number, its state and its words.
fn refusal(packet: &[u8]) -> Result<HostError, HostError> {
    let mut body = Fields(packet);
    body.byte()?;
    let code = u16::from_le_bytes(body.array()?);
    let state = body.0.strip_prefix(b"#").and_then(|b| b.get(..5));
    let message = String::from_utf8_lossy(if state.is_some() {
        body.0.get(6..).unwrap_or_default()
    } else {
        body.0
    });
    let kind = match code {
        // The time given to a statement, and to wait for a lock.
        1205 | 1969 | 3024 => ErrorKind::Timeout,
        1792 => ErrorKind::ForbiddenStatement,
        1213 => ErrorKind::Unavailable,
        // Its CHECK constraints have no state of their own.
        3819 | 4025 => ErrorKind::ConstraintFailed,
        _ if state == Some(b"23000") => ErrorKind::ConstraintFailed,
        _ => ErrorKind::SqlError,
    };
    Ok(HostError::new(kind, message))
}

/// A refusal to sign in. The app learns the reason, not the name it signs in with.
fn refused_login(packet: &[u8]) -> HostError {
    let code = packet.get(1..3).and_then(|c| <[u8; 2]>::try_from(c).ok());
    unavailable(match code.map(u16::from_le_bytes) {
        Some(1045 | 1044 | 1698) => {
            "The database refuses this name, this password or this address."
        }
        Some(1049) => "The server has no database of this name.",
        Some(1040 | 1203) => "The database has no connection left.",
        _ => "The database refuses the connection.",
    })
}

fn column(packet: &[u8]) -> Result<Column, HostError> {
    let mut body = Fields(packet);
    // The catalog, the schema, the table and its first name.
    for _ in 0..4 {
        sized(&mut body)?;
    }
    let name = String::from_utf8_lossy(sized(&mut body)?).into_owned();
    sized(&mut body)?;
    body.byte()?;
    let charset = u16::from_le_bytes(body.array()?);
    body.take(4)?;
    let kind = body.byte()?;
    let flags = u16::from_le_bytes(body.array()?);
    Ok(Column {
        name,
        charset,
        kind,
        unsigned: flags & 0x20 != 0,
    })
}

/// The body of an execution: the statement, and its values with their types.
fn execution(id: [u8; 4], params: &[Value]) -> Result<Vec<u8>, HostError> {
    let mut body = id.to_vec();
    body.extend([0, 1, 0, 0, 0]);
    if params.is_empty() {
        return Ok(body);
    }
    let mut nulls = vec![0_u8; params.len().div_ceil(8)];
    let mut types = Vec::new();
    let mut values = Vec::new();
    for (index, param) in params.iter().enumerate() {
        let written = match value::param(param)? {
            Param::Null => {
                if let Some(byte) = nulls.get_mut(index / 8) {
                    *byte |= 1 << (index % 8);
                }
                types.extend([6, 0]);
                continue;
            }
            Param::Bool(b) => {
                types.extend([1, 0]);
                values.push(u8::from(b));
                continue;
            }
            Param::Number(n) => {
                if let Some(n) = n.as_i64() {
                    types.extend([8, 0]);
                    values.extend(n.to_le_bytes());
                } else {
                    types.extend([5, 0]);
                    values.extend(n.as_f64().unwrap_or_default().to_le_bytes());
                }
                continue;
            }
            Param::Text(s) => s.as_bytes().to_vec(),
            // `2026-12-25 02:00:00.000`, in the session's UTC.
            Param::Date(s) => s.trim_end_matches('Z').replacen('T', " ", 1).into_bytes(),
            Param::Json(Value::Array(_)) => {
                return Err(HostError::new(
                    ErrorKind::SqlError,
                    "MySQL has no arrays: write one `?` for each value, or pass \
                     `JSON.stringify(list)` for a JSON column.",
                ));
            }
            Param::Json(json) => json.to_string().into_bytes(),
            Param::Bytes(b) => {
                types.extend([0xfc, 0]);
                write_sized(&mut values, &b);
                continue;
            }
        };
        types.extend([0xfd, 0]);
        write_sized(&mut values, &written);
    }
    body.append(&mut nulls);
    body.push(1);
    body.append(&mut types);
    body.append(&mut values);
    Ok(body)
}

fn write_sized(out: &mut Vec<u8>, bytes: &[u8]) {
    let size = bytes.len();
    if size < 0xfb {
        out.push(u8::try_from(size).unwrap_or_default());
    } else {
        out.push(0xfe);
        out.extend(u64::try_from(size).unwrap_or_default().to_le_bytes());
    }
    out.extend(bytes);
}

fn row(columns: &[Column], packet: &[u8]) -> Result<Vec<Value>, HostError> {
    let mut body = Fields(packet);
    body.byte()?;
    let nulls = body.take((columns.len() + 9) / 8)?;
    columns
        .iter()
        .enumerate()
        .map(|(index, column)| {
            let bit = index + 2;
            let byte = nulls.get(bit / 8).ok_or_else(unexpected)?;
            if byte & (1 << (bit % 8)) == 0 {
                read_value(column, &mut body)
            } else {
                Ok(Value::Null)
            }
        })
        .collect()
}

fn read_value(column: &Column, body: &mut Fields<'_>) -> Result<Value, HostError> {
    let whole = |signed: i64, unsigned: u64| {
        value::whole(if column.unsigned {
            unsigned.into()
        } else {
            signed.into()
        })
    };
    Ok(match column.kind {
        1 => {
            let [n] = body.array()?;
            whole(i8::from_le_bytes([n]).into(), n.into())
        }
        2 | 13 => {
            let n = body.array()?;
            whole(i16::from_le_bytes(n).into(), u16::from_le_bytes(n).into())
        }
        3 | 9 => {
            let n = body.array()?;
            whole(i32::from_le_bytes(n).into(), u32::from_le_bytes(n).into())
        }
        8 => {
            let n = body.array()?;
            whole(i64::from_le_bytes(n), u64::from_le_bytes(n))
        }
        4 => value::float(&f32::from_le_bytes(body.array()?).to_string()),
        5 => value::float(&f64::from_le_bytes(body.array()?).to_string()),
        7 | 10 | 12 => Value::from(date(column.kind, body)?),
        11 => Value::from(time(body)?),
        // A few bits, as the number they write.
        16 => value::whole(
            sized(body)?
                .iter()
                .take(8)
                .fold(0, |n, byte| (n << 8) | i128::from(*byte)),
        ),
        0 | 0xf6 => value::text(sized(body)?),
        0xf5 => value::json(sized(body)?),
        _ if column.charset == BINARY => value::bytes(sized(body)?),
        _ => value::text(sized(body)?),
    })
}

/// `.5` for 500 000 microseconds, nothing for none.
fn fraction(micro: u32) -> String {
    if micro == 0 {
        return String::new();
    }
    format!(".{micro:06}").trim_end_matches('0').to_owned()
}

/// `2026-12-25`, `2026-12-25T02:00:00.5`, and with a `Z` for a TIMESTAMP, which is an instant.
fn date(kind: u8, body: &mut Fields<'_>) -> Result<String, HostError> {
    let size = body.byte()?;
    let (mut day, mut hour, mut micro) = ((0, 0, 0), (0, 0, 0), 0);
    if size >= 4 {
        day = (
            u16::from_le_bytes(body.array()?),
            body.byte()?,
            body.byte()?,
        );
    }
    if size >= 7 {
        hour = (body.byte()?, body.byte()?, body.byte()?);
    }
    if size >= 11 {
        micro = u32::from_le_bytes(body.array()?);
    }
    let day = format!("{:04}-{:02}-{:02}", day.0, day.1, day.2);
    if kind == 10 {
        return Ok(day);
    }
    let (h, m, s) = hour;
    let zone = if kind == 7 { "Z" } else { "" };
    Ok(format!(
        "{day}T{h:02}:{m:02}:{s:02}{}{zone}",
        fraction(micro)
    ))
}

/// `-12:30:00`: a TIME goes past a day, either way.
fn time(body: &mut Fields<'_>) -> Result<String, HostError> {
    let size = body.byte()?;
    let (mut sign, mut clock, mut micro) = ("", (0, 0, 0), 0);
    if size >= 8 {
        if body.byte()? == 1 {
            sign = "-";
        }
        let days = u32::from_le_bytes(body.array()?);
        let hours = u32::from(body.byte()?);
        clock = (
            days.saturating_mul(24).saturating_add(hours),
            body.byte()?,
            body.byte()?,
        );
    }
    if size >= 12 {
        micro = u32::from_le_bytes(body.array()?);
    }
    let (h, m, s) = clock;
    Ok(format!("{sign}{h:02}:{m:02}:{s:02}{}", fraction(micro)))
}
