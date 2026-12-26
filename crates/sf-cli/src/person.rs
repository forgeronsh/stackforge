//! What is held of a person, and their erasure: `export-person` and `erase-person`, of an
//! Organization on Forgeron Cloud (`stackforge org`) or of a server (`stackforge host`). The apps answer by the marks of their tables.

use std::path::PathBuf;

use serde_json::{Map, Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_term::Term;

use crate::cli::{
    ErasePerson, ExportPerson, OrgErasePersonArgs, OrgExportPersonArgs, OrgPlaceArgs,
};
use crate::codes;
use crate::deploy::Cloud;
use crate::failure::Failure;
use crate::observe::encoded;

fn cloud_path(at: &OrgPlaceArgs, person: &str) -> Result<(Cloud, String), Failure> {
    let cloud = Cloud::new()?;
    let org = crate::instance::target(&cloud, at.org.org.as_deref(), &at.instance, None)?.address;
    let path = format!("/v1/orgs/{org}/people/{}", encoded(person));
    Ok((cloud, path))
}

/// `stackforge org export-person <person>`.
pub fn org_export(term: &Term, args: &OrgExportPersonArgs) -> Result<Exit, Failure> {
    let (cloud, path) = cloud_path(&args.at, &args.of.person)?;
    let copy = cloud.get(&format!("{path}?copy=1"))?;
    save(term, &args.of, &copy)
}

/// `stackforge org erase-person <person>`: what goes, then, once confirmed, their erasure.
pub fn org_erase(term: &Term, args: &OrgErasePersonArgs) -> Result<Exit, Failure> {
    let (cloud, path) = cloud_path(&args.at, &args.of.person)?;
    if args.of.confirmed() {
        let done = cloud.post_ok(&path, &json!({ "force": args.of.force }))?;
        return erased(term, &args.of, &done);
    }
    Err(plan(&args.of, &cloud.get(&path)?))
}

impl ErasePerson {
    pub fn confirmed(&self) -> bool {
        self.confirm.as_deref() == Some(self.person.as_str())
    }
}

pub fn save(term: &Term, of: &ExportPerson, copy: &Value) -> Result<Exit, Failure> {
    let out = of
        .out
        .clone()
        .unwrap_or_else(|| PathBuf::from("person.json"));
    let io = |e: std::io::Error| {
        Failure::new(Finding::error(
            codes::IO,
            format!("Cannot write {}: {e}", out.display()),
        ))
    };
    let text = serde_json::to_string_pretty(copy).map_err(|e| io(e.into()))?;
    // Never over a file that is there.
    let mut file = std::fs::File::create_new(&out).map_err(io)?;
    std::io::Write::write_all(&mut file, format!("{text}\n").as_bytes()).map_err(io)?;
    term.line(&format!(
        "  What is held of {} is in {}: keep it safe.",
        of.person,
        out.display()
    ));
    for line in unable_lines(copy) {
        term.line(&format!("  Not in it: {line}"));
    }
    Ok(term.end(
        Exit::Done,
        json!({ "file": out, "unable": copy.get("unable") }),
    ))
}

/// What erasing them does, before it is done.
pub fn plan(of: &ErasePerson, plan: &Value) -> Failure {
    let mut text = format!(
        "Erasing {} is for good, and no backup brings them back.",
        of.person
    );
    for line in app_lines(plan) {
        text.push_str(&format!("\n{line}"));
    }
    for line in unable_lines(plan) {
        text.push_str(&format!("\nNot asked: {line}"));
    }
    Failure::new(
        Finding::error(codes::NEEDS_ANSWER, text)
            .help(format!("add --confirm {} to go on", of.person)),
    )
}

pub fn erased(term: &Term, of: &ErasePerson, done: &Value) -> Result<Exit, Failure> {
    for line in app_lines(done) {
        term.line(&format!("  {line}"));
    }
    let unable = unable_lines(done);
    if done.get("erased").and_then(Value::as_bool) != Some(true) {
        let text = format!(
            "{} is shut out, but not erased yet, for these apps still hold them:\n{}",
            of.person,
            unable.join("\n")
        );
        return Err(Failure::new(
            Finding::error(codes::NEEDS_ANSWER, text)
                .help("settle these and run it again, or add --force to go on without them"),
        ));
    }
    term.line(&format!(
        "  {} is erased. No backup brings them back.",
        of.person
    ));
    for line in unable {
        term.line(&format!("  Still held by {line}"));
    }
    Ok(term.end(Exit::Done, json!({ "erasure": done })))
}

/// `acme.crm: 2 favorites erased, 3 issues without their name`
fn app_lines(report: &Value) -> Vec<String> {
    let apps = report.get("apps").and_then(Value::as_object);
    let of = |app: &Value, what: &str| -> Map<String, Value> {
        let tables = app.get(what).and_then(Value::as_object);
        tables.cloned().unwrap_or_default()
    };
    apps.into_iter()
        .flatten()
        .map(|(app, tables)| {
            let mut parts = Vec::new();
            for (table, rows) in of(tables, "deleted") {
                parts.push(format!("{rows} {table} erased"));
            }
            for (table, rows) in of(tables, "replaced") {
                parts.push(format!("{rows} {table} without their name"));
            }
            for (table, ids) in of(tables, "kept") {
                let ids = ids.as_array().map_or(0, Vec::len);
                parts.push(format!("{ids} {table} kept, others point at them"));
            }
            if parts.is_empty() {
                parts.push("nothing".to_owned());
            }
            format!("{app}: {}", parts.join(", "))
        })
        .collect()
}

fn unable_lines(report: &Value) -> Vec<String> {
    let unable = report.get("unable").and_then(Value::as_array);
    let text = |of: &Value, key: &str| {
        of.get(key)
            .and_then(Value::as_str)
            .unwrap_or("?")
            .to_owned()
    };
    unable
        .into_iter()
        .flatten()
        .map(|one| format!("{}: {}", text(one, "app"), text(one, "why")))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn says_what_each_app_does_and_which_could_not() {
        let report = json!({
            "apps": {
                "acme.crm": { "deleted": { "favorites": 2 }, "replaced": { "deals": 3 }, "kept": {} },
                "acme.pay": { "deleted": {}, "replaced": {}, "kept": { "files": ["f1", "f2"] } },
                "acme.wiki": { "deleted": {}, "replaced": {}, "kept": {} },
            },
            "unable": [{ "app": "acme.old", "why": "it is paused" }],
        });
        assert_eq!(
            app_lines(&report),
            [
                "acme.crm: 2 favorites erased, 3 deals without their name",
                "acme.pay: 2 files kept, others point at them",
                "acme.wiki: nothing",
            ]
        );
        assert_eq!(unable_lines(&report), ["acme.old: it is paused"]);
    }
}
