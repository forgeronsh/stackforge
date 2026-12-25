//! Which statements an app may send: one that reads, or also one that changes rows when the
//! connector declares `write`. What starts or ends a transaction, or changes the session, is
//! never among them: the read-only transaction could be left with it.

use sf_core::host::{ErrorKind, HostError};

use crate::Engine;

const READS: &[&str] = &["select", "with", "table", "values", "show", "explain"];
const WRITES: &[&str] = &["insert", "update", "delete", "merge", "replace", "call"];

pub(crate) fn check(engine: Engine, sql: &str, write: bool) -> Result<(), HostError> {
    let word = first_word(engine, sql).unwrap_or_default().to_lowercase();
    if READS.contains(&word.as_str()) || (write && WRITES.contains(&word.as_str())) {
        return Ok(());
    }
    let why = if WRITES.contains(&word.as_str()) {
        format!("This connector only reads, and `{word}` writes: declare `write: true` in app.ts.")
    } else {
        format!(
            "A statement starts with one of: {}.",
            READS
                .iter()
                .chain(if write { WRITES } else { &[] })
                .copied()
                .collect::<Vec<_>>()
                .join(", ")
        )
    };
    Err(HostError::new(ErrorKind::ForbiddenStatement, why))
}

/// The first word after the comments and the parentheses. `None` in front of a comment that
/// `MySQL` runs (`/*! … */`).
fn first_word(engine: Engine, sql: &str) -> Option<&str> {
    let mut rest = sql;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '(');
        if rest.starts_with("--") || (engine == Engine::MySql && rest.starts_with('#')) {
            rest = rest.split_once('\n')?.1;
        } else if let Some(comment) = rest.strip_prefix("/*") {
            if comment.starts_with('!') || comment.starts_with("M!") {
                return None;
            }
            rest = after_comment(engine, comment)?;
        } else {
            let end = rest
                .find(|c: char| !c.is_ascii_alphabetic())
                .unwrap_or(rest.len());
            return rest.get(..end);
        }
    }
}

/// What follows a comment already opened. They nest in `PostgreSQL`, not in `MySQL`.
fn after_comment(engine: Engine, mut rest: &str) -> Option<&str> {
    let mut depth = 1_u32;
    while depth > 0 {
        let end = rest.find("*/")?;
        match rest.find("/*").filter(|open| *open < end) {
            Some(open) if engine == Engine::Postgres => {
                depth += 1;
                rest = rest.get(open + 2..)?;
            }
            _ => {
                depth -= 1;
                rest = rest.get(end + 2..)?;
            }
        }
    }
    Some(rest)
}
