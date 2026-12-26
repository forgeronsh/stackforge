//! What nothing erases for now, for a dispute say: `holds`, `hold` and `end-hold`, of an
//! Organization on Forgeron Cloud (`stackforge org`) or of a server (`stackforge host`).

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_term::Term;

use crate::cli::{HoldArgs, HoldTarget, OrgEndHoldArgs, OrgHoldArgs, OrgPlaceArgs};
use crate::deploy::Cloud;
use crate::failure::Failure;

/// Where a setting of an Organization is: `what` of `/v1/orgs/{org}`.
pub fn cloud_path(at: &OrgPlaceArgs, what: &str) -> Result<(Cloud, String), Failure> {
    let cloud = Cloud::new()?;
    let org = crate::instance::target(&cloud, at.org.org.as_deref(), &at.instance, None)?.address;
    Ok((cloud, format!("/v1/orgs/{org}/{what}")))
}

/// `stackforge org holds`.
pub fn org_list(term: &Term, at: &OrgPlaceArgs) -> Result<Exit, Failure> {
    let (cloud, path) = cloud_path(at, "holds")?;
    Ok(show(term, &cloud.get(&path)?))
}

/// `stackforge org hold`.
pub fn org_hold(term: &Term, args: &OrgHoldArgs) -> Result<Exit, Failure> {
    let (cloud, path) = cloud_path(&args.at, "holds")?;
    Ok(show(term, &cloud.post_ok(&path, &args.hold.request())?))
}

/// `stackforge org end-hold`.
pub fn org_end(term: &Term, args: &OrgEndHoldArgs) -> Result<Exit, Failure> {
    let (cloud, path) = cloud_path(&args.at, "holds")?;
    Ok(show(term, &cloud.post_ok(&path, &args.of.request(None))?))
}

impl HoldArgs {
    pub fn request(&self) -> Value {
        self.of.request(Some(&self.why))
    }
}

impl HoldTarget {
    /// What to ask the host; no `why` ends the hold.
    pub fn request(&self, why: Option<&str>) -> Value {
        match (&self.person, &self.row) {
            (_, Some((table, row))) => {
                json!({ "app": self.app, "table": table, "row": row, "why": why })
            }
            (person, None) => json!({ "person": person, "why": why }),
        }
    }
}

/// `employees/emp_1`
pub fn row(text: &str) -> Result<(String, String), String> {
    match text.split_once('/') {
        Some((table, row)) if !table.is_empty() && !row.is_empty() => {
            Ok((table.to_owned(), row.to_owned()))
        }
        _ => Err("a row is its table and its id: employees/emp_1".to_owned()),
    }
}

/// Says what is held.
pub fn show(term: &Term, holds: &Value) -> Exit {
    let lines = lines(holds);
    if lines.is_empty() {
        term.line("  Nothing is held.");
    }
    for line in lines {
        term.line(&format!("  {line}"));
    }
    term.end(
        Exit::Done,
        json!({ "people": holds.get("people"), "rows": holds.get("rows") }),
    )
}

fn lines(holds: &Value) -> Vec<String> {
    let list = |key: &str| {
        let found = holds.get(key).and_then(Value::as_array);
        found.cloned().unwrap_or_default()
    };
    let text = |of: &Value, key: &str| of.get(key).and_then(Value::as_str).map(str::to_owned);
    let since = |one: &Value| {
        let at = text(one, "at").unwrap_or_default();
        let day = at.split('T').next().unwrap_or_default().to_owned();
        format!("since {day}: {}", text(one, "why").unwrap_or_default())
    };
    let people = list("people").into_iter().map(|one| {
        let who = text(&one, "email").or_else(|| text(&one, "person"));
        format!("{}, {}", who.unwrap_or_default(), since(&one))
    });
    let rows = list("rows").into_iter().map(|one| {
        let part = |key: &str| text(&one, key).unwrap_or_default();
        format!(
            "{}/{} of {}, {}",
            part("table"),
            part("row"),
            part("app"),
            since(&one)
        )
    });
    people.chain(rows).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_is_held_and_why() {
        let holds = json!({
            "people": [{ "person": "per_1", "email": "ada@acme.com", "why": "a dispute", "at": "2026-12-25T06:00:00Z" }],
            "rows": [{ "app": "acme.hr", "table": "files", "row": "f1", "why": "an audit", "at": "2026-12-26T06:00:00Z" }],
        });
        assert_eq!(
            lines(&holds),
            [
                "ada@acme.com, since 2026-12-25: a dispute",
                "files/f1 of acme.hr, since 2026-12-26: an audit",
            ]
        );
        assert!(row("files").is_err());
        assert_eq!(row("files/a/b").unwrap(), ("files".into(), "a/b".into()));
    }
}
