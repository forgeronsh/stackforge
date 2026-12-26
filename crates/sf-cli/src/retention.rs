//! How long the tables of an app keep their rows: `stackforge org retention` on Forgeron Cloud,
//! `stackforge host retention` on a server.

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_term::Term;

use crate::cli::{KeepArgs, KeepAudit, OrgAuditRetentionArgs, OrgRetentionArgs};
use crate::codes;
use crate::failure::Failure;

/// `stackforge org retention <app>`.
pub fn org(term: &Term, args: &OrgRetentionArgs) -> Result<Exit, Failure> {
    let (cloud, path) = crate::org::app_path(&args.app, "retention")?;
    run(term, &args.app.app, &args.keep, |set| match set {
        Some(set) => cloud.post_ok(&path, set),
        None => cloud.get(&path),
    })
}

/// `stackforge org audit-retention`.
pub fn org_audit(term: &Term, args: &OrgAuditRetentionArgs) -> Result<Exit, Failure> {
    let (cloud, path) = crate::holds::cloud_path(&args.at, "audit")?;
    audit(term, &args.keep, |set| match set {
        Some(set) => cloud.post_ok(&path, set),
        None => cloud.get(&path),
    })
}

/// Sets how long the audit log is kept, if asked, and says it.
pub fn audit(
    term: &Term,
    keep: &KeepAudit,
    call: impl Fn(Option<&Value>) -> Result<Value, Failure>,
) -> Result<Exit, Failure> {
    let found = if keep.days.is_none() && !keep.forever {
        call(None)?
    } else {
        let done = call(Some(&json!({ "days": keep.days, "sure": keep.confirm })))?;
        let gone = done.get("gone").and_then(Value::as_i64).unwrap_or(0);
        if gone > 0 && !keep.confirm {
            return Err(Failure::new(
                Finding::error(
                    codes::NEEDS_ANSWER,
                    format!(
                        "{gone} events of the audit log are older than that: they would be erased for good the next night."
                    ),
                )
                .help("add --confirm to go on"),
            ));
        }
        done
    };
    let days = found.get("days").and_then(Value::as_i64);
    term.line(&match days {
        Some(days) => format!("  The audit log keeps an event {days} days."),
        None => "  The audit log is kept without end.".to_owned(),
    });
    Ok(term.end(Exit::Done, json!({ "days": days })))
}

/// Sets what `keep` asks, if anything, and says how long each table keeps its rows. `call` asks the
/// host, with what to set.
pub fn run(
    term: &Term,
    app: &str,
    keep: &KeepArgs,
    call: impl Fn(Option<&Value>) -> Result<Value, Failure>,
) -> Result<Exit, Failure> {
    let found = match &keep.table {
        None => call(None)?,
        Some(table) => {
            let days = match (keep.time.days, keep.time.forever) {
                (Some(days), _) => json!(days),
                (None, true) => Value::Null,
                (None, false) => json!("declared"),
            };
            let sure = keep.confirm.as_ref() == Some(table);
            let done = call(Some(&json!({ "table": table, "days": days, "sure": sure })))?;
            let gone = done.get("gone").and_then(Value::as_i64).unwrap_or(0);
            if gone > 0 && !sure {
                return Err(Failure::new(
                    Finding::error(
                        codes::NEEDS_ANSWER,
                        format!(
                            "{gone} rows of {table} are older than that: they would be erased for good the next night."
                        ),
                    )
                    .help(format!("add --confirm {table} to go on")),
                ));
            }
            done
        }
    };
    let tables = found.get("tables").and_then(Value::as_array);
    if tables.is_none_or(Vec::is_empty) {
        term.line(&format!("  {app} erases no row for its age."));
    }
    for one in tables.into_iter().flatten() {
        term.line(&format!("  {}", line(one)));
    }
    Ok(term.end(
        Exit::Done,
        json!({ "app": app, "tables": found.get("tables") }),
    ))
}

/// `visits: 90 days after createdAt, set by an admin (the app asks for 30)`
fn line(one: &Value) -> String {
    let text = |key: &str| one.get(key).and_then(Value::as_str).unwrap_or("?");
    let number = |key: &str| one.get(key).and_then(Value::as_i64);
    let declared = number("declared").unwrap_or(0);
    let mut said = match number("days") {
        Some(days) => format!("{}: {days} days after {}", text("table"), text("after")),
        None => format!("{}: no end", text("table")),
    };
    if one.get("chosen").and_then(Value::as_bool) == Some(true) {
        said.push_str(&format!(", set by an admin (the app asks for {declared})"));
    }
    if let Some(waiting) = number("waiting").filter(|rows| *rows > 0) {
        said.push_str(&format!(
            ". The app asks for {declared}, which erases {waiting} rows: agree with --table {} --declared",
            text("table")
        ));
    }
    said
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_applies_and_what_waits() {
        let of = |days: Value, chosen: bool, waiting: i64| {
            line(&json!({
                "table": "visits", "after": "createdAt", "declared": 30,
                "days": days, "chosen": chosen, "waiting": waiting,
            }))
        };
        assert_eq!(of(json!(30), false, 0), "visits: 30 days after createdAt");
        assert_eq!(
            of(Value::Null, true, 0),
            "visits: no end, set by an admin (the app asks for 30)"
        );
        assert_eq!(
            of(json!(90), false, 4),
            "visits: 90 days after createdAt. The app asks for 30, which erases 4 rows: agree with --table visits --declared"
        );
    }
}
