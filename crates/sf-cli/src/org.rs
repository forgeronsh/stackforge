//! `stackforge org`: the developer's Organizations on Forgeron Cloud, the developers they vouch for
//! and their developer mode, each call signed by this computer's key (sf-identity).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_identity::IdentityError;
use sf_term::Term;

use crate::cli::{OnOff, OrgCreateArgs, OrgDeveloperModeArgs, OrgDevelopersCommand};
use crate::codes;
use crate::deploy::{Cloud, answer};
use crate::failure::Failure;
use crate::identity::{failure, settings};

/// What a person reads for a refusal of the control plane.
fn refused(error: IdentityError) -> Failure {
    let IdentityError::Refused(reason) = &error else {
        return failure(error);
    };
    let (message, help) = match reason.as_str() {
        "invalid_handle" => (
            "This handle is not valid.",
            "use lower-case letters, digits and dashes, starting with a letter",
        ),
        "reserved_handle" => (
            "This handle is kept for Forgeron Cloud itself.",
            "choose another handle",
        ),
        "handle_taken" => (
            "Another Organization has this handle.",
            "choose another handle",
        ),
        "invalid_name" => (
            "The name is empty or too long.",
            "give a name of 1 to 100 characters",
        ),
        "invalid_icon" => (
            "The icon is not a PNG, JPEG, WebP or SVG image, or is over 256 KB.",
            "check --icon",
        ),
        "invalid_email" => (
            "The admin address is not an email address.",
            "check --admin",
        ),
        _ => return failure(error),
    };
    Failure::new(Finding::error(codes::CLOUD_REFUSED, message).help(help))
}

pub fn create(term: &Term, args: &OrgCreateArgs) -> Result<Exit, Failure> {
    let (settings, client) = settings()?;
    let mut body = json!({ "handle": args.handle, "name": args.name, "adminEmail": args.admin });
    if let Some(path) = &args.icon {
        let bytes = std::fs::read(path).map_err(|e| Failure::io(path, &e))?;
        if let Some(fields) = body.as_object_mut() {
            fields.insert("icon".into(), Value::String(STANDARD.encode(bytes)));
        }
    }
    term.header("org create", &args.handle, json!({ "handle": args.handle }));
    let step = term.step("Create", &format!("the Organization {}", args.handle));
    let answer = sf_identity::signed_call(
        &settings,
        &client,
        "/v1/organizations/create",
        &body,
        sf_identity::now(),
    );
    let answer = match answer {
        Ok(answer) => answer,
        Err(error) => {
            term.fail(step, "not created");
            return Err(refused(error));
        }
    };
    term.ok(step, &format!("invitation sent to {}", args.admin));
    if let Some(hub) = answer.get("hub").and_then(Value::as_str) {
        term.link("Hub", hub);
    }
    Ok(term.end(
        Exit::Done,
        json!({
            "organization": answer.get("organization").cloned().unwrap_or(Value::Null),
            "hub": answer.get("hub").cloned().unwrap_or(Value::Null),
        }),
    ))
}

pub fn list(term: &Term) -> Result<Exit, Failure> {
    let (settings, client) = settings()?;
    let answer = sf_identity::signed_call(
        &settings,
        &client,
        "/v1/organizations/list",
        &json!({}),
        sf_identity::now(),
    )
    .map_err(refused)?;
    let organizations = answer
        .get("organizations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if organizations.is_empty() {
        term.line("No Organization yet: `stackforge org create <handle>` makes one.");
    }
    for org in &organizations {
        let field = |k: &str| org.get(k).and_then(Value::as_str).unwrap_or_default();
        term.line(&format!("{:<24} {}", field("handle"), field("name")));
    }
    Ok(term.end(Exit::Done, json!({ "organizations": organizations })))
}

/// `stackforge org developers list | add <handle> | remove <handle>`.
pub fn developers(term: &Term, command: &OrgDevelopersCommand) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    match command {
        OrgDevelopersCommand::List(args) => {
            let org = cloud.organization(args.org.as_deref())?;
            let listed = cloud.get(&format!("/v1/orgs/{org}/developers"))?;
            term.header("org developers", &org, json!({ "organization": org }));
            let rows = listed
                .get("developers")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            for row in &rows {
                let handle = row.get("handle").and_then(Value::as_str);
                term.line(&format!("  @{}", handle.unwrap_or_default()));
            }
            Ok(term.end(
                Exit::Done,
                json!({ "organization": org, "developers": rows }),
            ))
        }
        OrgDevelopersCommand::Add(args) => {
            let org = cloud.organization(args.org.org.as_deref())?;
            term.header("org developers add", &org, json!({ "organization": org }));
            let step = term.step("Vouch", &format!("for @{}", bare(&args.handle)));
            let made = cloud.post_ok(
                &format!("/v1/orgs/{org}/developers"),
                &json!({ "handle": bare(&args.handle) }),
            );
            let made = match made {
                Ok(value) => value,
                Err(error) => {
                    term.fail(step, "refused");
                    return Err(error);
                }
            };
            term.ok(step, "what they seal for the Organization installs in it");
            Ok(term.end(
                Exit::Done,
                json!({ "organization": org, "developer": made }),
            ))
        }
        OrgDevelopersCommand::Remove(args) => {
            let org = cloud.organization(args.org.org.as_deref())?;
            term.header(
                "org developers remove",
                &org,
                json!({ "organization": org }),
            );
            let step = term.step("Remove", &format!("@{}", bare(&args.handle)));
            let path = format!("/v1/orgs/{org}/developers/{}", bare(&args.handle));
            let (status, body) = cloud.raw("DELETE", &path, &[], "application/json")?;
            let gone = match answer(status, &body) {
                Ok(value) => value,
                Err(error) => {
                    term.fail(step, "refused");
                    return Err(error);
                }
            };
            term.ok(step, "no new version of theirs installs");
            Ok(term.end(Exit::Done, json!({ "organization": org, "removed": gone })))
        }
    }
}

/// A handle without its `@`.
fn bare(handle: &str) -> &str {
    handle.strip_prefix('@').unwrap_or(handle)
}

/// `stackforge org developer-mode [on|off]`.
pub fn developer_mode(term: &Term, args: &OrgDeveloperModeArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    let org = cloud.organization(args.org.org.as_deref())?;
    let path = format!("/v1/orgs/{org}/developer-mode");
    let mode = match args.set {
        Some(set) => cloud.post_ok(&path, &json!({ "enabled": set == OnOff::On }))?,
        None => cloud.get(&path)?,
    };
    term.header("org developer-mode", &org, json!({ "organization": org }));
    let on = mode.get("enabled").and_then(Value::as_bool) == Some(true);
    term.line(if on {
        "  On: development and unsealed versions install here."
    } else {
        "  Off: only versions their developer sealed install here."
    });
    Ok(term.end(
        Exit::Done,
        json!({ "organization": org, "developerMode": mode }),
    ))
}
