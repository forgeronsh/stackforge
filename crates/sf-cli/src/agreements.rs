//! The fields that an app keeps closed and may open once it is agreed: `agreements`, `agree` and
//! `end-agreement`, of an Organization on Forgeron Cloud (`stackforge org`) or of a server
//! (`stackforge host`).

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_term::Term;

use crate::cli::{AgreeArgs, AgreementOf, OrgAgreeArgs, OrgEndAgreementArgs, OrgPlaceArgs};
use crate::failure::Failure;
use crate::holds::cloud_path;

/// `stackforge org agreements`.
pub fn org_list(term: &Term, at: &OrgPlaceArgs) -> Result<Exit, Failure> {
    let (cloud, path) = cloud_path(at, "agreements")?;
    Ok(show(term, &cloud.get(&path)?))
}

/// `stackforge org agree`.
pub fn org_agree(term: &Term, args: &OrgAgreeArgs) -> Result<Exit, Failure> {
    let (cloud, path) = cloud_path(&args.at, "agreements")?;
    Ok(show(term, &cloud.post_ok(&path, &args.agree.request())?))
}

/// `stackforge org end-agreement`.
pub fn org_end(term: &Term, args: &OrgEndAgreementArgs) -> Result<Exit, Failure> {
    let (cloud, path) = cloud_path(&args.at, "agreements")?;
    Ok(show(term, &cloud.post_ok(&path, &args.of.end())?))
}

impl AgreeArgs {
    pub fn request(&self) -> Value {
        json!({
            "app": self.of.app, "domain": self.of.domain,
            "days": self.days, "perDay": self.per_day,
        })
    }
}

impl AgreementOf {
    pub fn end(&self) -> Value {
        json!({ "app": self.app, "domain": self.domain, "ended": true })
    }
}

/// Says what each app asks for, and what it may open.
pub fn show(term: &Term, found: &Value) -> Exit {
    let all = found.get("agreements").and_then(Value::as_array);
    if all.is_none_or(Vec::is_empty) {
        term.line("  No app asks for protected fields.");
    }
    for one in all.into_iter().flatten() {
        for line in lines(one) {
            term.line(&format!("  {line}"));
        }
    }
    term.end(Exit::Done, json!({ "agreements": all }))
}

fn lines(one: &Value) -> [String; 3] {
    let text = |of: &Value, key: &str| {
        let found = of.get(key).and_then(Value::as_str);
        found.unwrap_or_default().to_owned()
    };
    let fields = |of: &Value| -> Vec<String> {
        let found = of.get("fields").and_then(Value::as_array);
        let names = found.into_iter().flatten().filter_map(Value::as_str);
        names.map(str::to_owned).collect()
    };
    let verb = match text(one, "mode").as_str() {
        "write" => "open and change",
        _ => "open",
    };
    let state = match one.get("agreement").filter(|a| !a.is_null()) {
        None => "Not agreed: they stay closed.".to_owned(),
        Some(given) => {
            let day = |key: &str| text(given, key).chars().take(10).collect::<String>();
            let mut said = format!("Agreed on {}", day("at"));
            match given.get("until") {
                Some(_) => said.push_str(&format!(", until {}", day("until"))),
                None => said.push_str(", without end"),
            }
            if let Some(most) = given.get("per_day").and_then(Value::as_i64) {
                said.push_str(&format!(", {most} rows a day at most"));
            }
            let agreed = fields(given);
            let mut waiting = fields(one);
            waiting.retain(|field| !agreed.contains(field));
            if waiting.is_empty() && text(one, "mode") == "write" && text(given, "mode") != "write"
            {
                said.push_str(", to open and not to change");
            }
            if !waiting.is_empty() {
                said.push_str(&format!(
                    ". Asked since, and still closed: {}",
                    waiting.join(", ")
                ));
            }
            said.push('.');
            said
        }
    };
    [
        format!(
            "{} asks to {verb} {} ({})",
            text(one, "app"),
            fields(one).join(", "),
            text(one, "domain")
        ),
        format!("  Why: {}", text(one, "why")),
        format!("  {state}"),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_is_asked_what_is_agreed_and_what_waits() {
        let of = |agreement: Value| {
            lines(&json!({
                "app": "acme.hr", "domain": "acme.pay", "mode": "write", "why": "Pays the salaries.",
                "fields": ["people.iban", "people.ssn"], "agreement": agreement,
            }))
        };
        assert_eq!(
            of(Value::Null),
            [
                "acme.hr asks to open and change people.iban, people.ssn (acme.pay)",
                "  Why: Pays the salaries.",
                "  Not agreed: they stay closed.",
            ]
        );
        let given = json!({
            "mode": "write", "fields": ["people.iban"], "per_day": 5, "by": "ada@acme.com",
            "at": "2026-12-25T07:00:00Z", "until": "2027-01-24T07:00:00Z",
        });
        assert_eq!(
            of(given)[2],
            "  Agreed on 2026-12-25, until 2027-01-24, 5 rows a day at most. Asked since, and still closed: people.ssn."
        );
    }
}
