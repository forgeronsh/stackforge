//! `stackforge sign-in`: how the members of an Organization sign in with their company's own
//! accounts. The same commands change a server on this computer (`--state`), while it runs too,
//! and an Organization on Forgeron Cloud (`--cloud`, `--org`). The client secret is read on
//! stdin, never on the command line, and never shown again.

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_members::CompanyChange;
use sf_serve::company::{CompanyError, change_company};
use sf_serve::vault::Vault;
use sf_term::Term;

use crate::cli::{OnOff, SignInArgs, SignInCommand};
use crate::codes;
use crate::failure::Failure;
use crate::org_place::{Place, failed};
use crate::secrets::value_on_stdin;

/// Who a change made here is said to come from.
const BY: &str = "cli";

/// `{ company, redirect? }`: a server's own address is not known here.
fn read(place: &Place) -> Result<Value, Failure> {
    let members = match place {
        Place::Cloud { cloud, path } => return cloud.get(path),
        Place::Here { members, .. } => members,
    };
    let directory = members.directory().map_err(|e| failed(&e))?;
    let company = members.company().map_err(|e| failed(&e))?;
    let Some(company) = company else {
        return Ok(json!({ "company": null, "directory": directory }));
    };
    let people = members
        .company_people(&company.issuer)
        .map_err(|e| failed(&e))?;
    Ok(json!({ "company": {
        "issuer": company.issuer,
        "client_id": company.client_id,
        "name": company.name,
        "domain": company.domain,
        "by_address": company.by_address,
        "required": company.required,
        "assistants": company.assistants,
        "people": people,
        "refusal": company.refusal,
    }, "directory": directory }))
}

fn change(place: &Place, change: &CompanyChange) -> Result<Value, Failure> {
    let (members, state) = match place {
        Place::Cloud { cloud, path } => return cloud.post_ok(path, &json!(change)),
        Place::Here { members, state } => (members, state),
    };
    let io = |e: String| Failure::new(Finding::error(codes::IO, e));
    let vault = Vault::shared(state).map_err(|e| io(e.to_string()))?;
    let token = change_company(members, &vault, change, BY).map_err(|e| match &e {
        CompanyError::Members(e) => failed(e),
        CompanyError::Vault(e) => io(e.to_string()),
    })?;
    let mut found = read(place)?;
    if let (Some(token), Some(fields)) = (token, found.as_object_mut()) {
        fields.insert("directory_token".into(), json!(token));
    }
    Ok(found)
}

pub fn run(term: &Term, args: &SignInArgs) -> Result<Exit, Failure> {
    let at = match &args.change {
        None => &args.at,
        Some(SignInCommand::Company(args)) => &args.at,
        Some(SignInCommand::Require(args)) => &args.at,
        Some(SignInCommand::Remove(args)) => &args.at,
        Some(SignInCommand::Assistants(args)) => &args.at,
        Some(SignInCommand::Directory(args)) => &args.at,
    };
    let asked = match &args.change {
        None => None,
        Some(SignInCommand::Company(args)) => Some(CompanyChange::Set {
            issuer: args.issuer.clone(),
            client_id: args.client_id.clone(),
            client_secret: value_on_stdin(
                "printf %s \"$SECRET\" | stackforge sign-in company https://example.okta.com --client-id 0oa1",
            )?,
            name: args.name.clone(),
            domain: args.domain.clone(),
            by_address: !args.not_by_address,
        }),
        Some(SignInCommand::Require(args)) => Some(CompanyChange::Require {
            on: matches!(args.set, OnOff::On),
        }),
        Some(SignInCommand::Assistants(args)) => Some(CompanyChange::Assistants {
            on: matches!(args.set, OnOff::On),
        }),
        Some(SignInCommand::Remove(_)) => Some(CompanyChange::Remove {}),
        Some(SignInCommand::Directory(args)) => Some(CompanyChange::Directory {
            on: matches!(args.set, OnOff::On),
        }),
    };
    let dev = "`stackforge dev` signs nobody in";
    let place = Place::find(term, at, "sign-in", dev)?;
    let found = match &asked {
        None => read(&place)?,
        Some(asked) => change(&place, asked)?,
    };
    if !matches!(asked, Some(CompanyChange::Directory { .. })) {
        show_company(term, &found);
    }
    show_directory(term, &found);
    Ok(term.end(Exit::Done, found))
}

fn show_directory(term: &Term, found: &Value) {
    let address = found.get("directory_address").and_then(Value::as_str);
    let address = address.unwrap_or("https://sign-in.<your domain>/scim/v2");
    let directory = found
        .get("directory")
        .filter(|directory| !directory.is_null());
    let Some(directory) = directory else {
        term.line("  No directory adds or removes members: stackforge sign-in directory");
        return;
    };
    let count = |key: &str| directory.get(key).and_then(Value::as_i64);
    let state = match count("used") {
        None => "it has not called yet".to_owned(),
        Some(_) => format!(
            "it keeps {} members and {} teams",
            count("people").unwrap_or(0),
            count("teams").unwrap_or(0)
        ),
    };
    term.line(&format!("  directory  {address}, {state}"));
    if let Some(token) = found.get("directory_token").and_then(Value::as_str) {
        term.line("  Its token, shown once. The one before works until this one is used:");
        term.line(&format!("  {token}"));
    }
}

fn show_company(term: &Term, found: &Value) {
    let redirect = found.get("redirect").and_then(Value::as_str);
    let redirect = redirect.unwrap_or("https://sign-in.<your domain>/company/callback");
    let company = found.get("company").filter(|company| !company.is_null());
    let Some(company) = company else {
        term.line("  Members do not sign in with their company's accounts.");
        term.line(&format!(
            "  Declare an application at Microsoft, Google, Okta or your own service, with the redirect address {redirect}"
        ));
        term.line(
            "  then: printf %s \"$SECRET\" | stackforge sign-in company <issuer> --client-id <id>",
        );
        return;
    };
    let text = |key: &str| company.get(key).and_then(Value::as_str).unwrap_or("");
    let is = |key: &str| company.get(key) == Some(&Value::Bool(true));
    let domain = match text("domain") {
        "" => String::new(),
        domain => format!(", accounts of {domain}"),
    };
    term.line(&format!("  {}  {}{domain}", text("name"), text("issuer")));
    term.line(&format!("    client id  {}", text("client_id")));
    term.line(&format!("    redirect   {redirect}"));
    term.line(if is("required") {
        "    the only way in, but for admins"
    } else {
        "    beside the other ways in"
    });
    term.line(if is("by_address") {
        "    a member is recognized by their address the first time, then by their account"
    } else {
        "    only an invitation brings an account in"
    });
    if is("assistants") {
        let origin = found.get("assistant_address").and_then(Value::as_str);
        let origin = origin.unwrap_or("https://mcp.<your domain>");
        term.line("    the assistants it approves connect without asking each member:");
        term.line(&format!("      issuer {origin}, resource {origin}/mcp"));
    } else {
        term.line("    each member agrees for their own assistant");
    }
    let people = company.get("people").and_then(Value::as_i64).unwrap_or(0);
    term.line(&format!("    {people} of the members signed in with it"));
    let refusal = company
        .get("refusal")
        .and_then(|refusal| refusal.get("why"));
    if let Some(why) = refusal.and_then(Value::as_str) {
        term.line(&format!("    the last sign-in failed: {why}"));
    }
}
