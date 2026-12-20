//! `stackforge org create` and `org list`: the developer's Organizations on Forgeron Cloud,
//! through the account service, each call signed by this computer's key (sf-identity).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_identity::IdentityError;
use sf_term::Term;

use crate::cli::OrgCreateArgs;
use crate::codes;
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
