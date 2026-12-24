//! `stackforge org`: the developer's Organizations on Forgeron Cloud, created, listed, backed up
//! and restored through the account service, each call signed by this computer's key (sf-identity).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_identity::IdentityError;
use sf_term::Term;

use crate::cli::{OrgArgs, OrgCreateArgs, OrgRestoreArgs};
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
        "unknown_organization" => (
            "Your account owns no Organization with this handle.",
            "`stackforge org list` lists yours",
        ),
        "unknown_backup" => (
            "There is no such backup of this Organization, or it no longer opens.",
            "`stackforge org backups <handle>` lists them",
        ),
        "damaged_backup" => (
            "A piece of this backup is missing or damaged, so nothing was restored.",
            "`stackforge org backups <handle>` lists the others",
        ),
        "backup_failed" => (
            "The Organization could not be backed up as it is now, so nothing was restored.",
            "try again, or add --without-backup to restore without a way back",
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

/// A call about one Organization of the account.
fn call(path: &str, body: &Value) -> Result<Value, Failure> {
    let (settings, client) = settings()?;
    sf_identity::signed_call(&settings, &client, path, body, sf_identity::now()).map_err(refused)
}

pub fn backups(term: &Term, args: &OrgArgs) -> Result<Exit, Failure> {
    let answer = call(
        "/v1/organizations/backups",
        &json!({ "handle": args.handle }),
    )?;
    let backups = answer
        .get("backups")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if backups.is_empty() {
        term.line("No backup yet: one is taken each night, `stackforge org backup` takes one now.");
    }
    for backup in &backups {
        let key = backup.get("key").and_then(Value::as_str).unwrap_or("?");
        let apps = backup.get("apps").and_then(Value::as_array).map(Vec::len);
        let files = backup.get("files").and_then(Value::as_u64);
        let holds = match (apps, files) {
            (Some(apps), Some(files)) => format!("{apps} apps, {files} files"),
            _ => String::new(),
        };
        term.line(&format!("{key}  {holds}"));
    }
    Ok(term.end(Exit::Done, json!({ "backups": backups })))
}

pub fn backup(term: &Term, args: &OrgArgs) -> Result<Exit, Failure> {
    term.header("org backup", &args.handle, json!({ "handle": args.handle }));
    let step = term.step("Back up", &args.handle);
    match call(
        "/v1/organizations/backup",
        &json!({ "handle": args.handle }),
    ) {
        Ok(answer) => {
            let key = answer.get("key").and_then(Value::as_str).unwrap_or("?");
            term.ok(step, key);
            Ok(term.end(Exit::Done, json!({ "backup": key })))
        }
        Err(error) => {
            term.fail(step, "no backup taken");
            Err(error)
        }
    }
}

pub fn restore(term: &Term, args: &OrgRestoreArgs) -> Result<Exit, Failure> {
    // Said before anything leaves this computer: what it undoes, and the command that does it.
    if args.confirm.as_deref() != Some(args.handle.as_str()) {
        return Err(Failure::new(
            Finding::error(
                codes::NEEDS_ANSWER,
                format!(
                    "Restoring {} undoes everything written since this backup, erases the apps installed since, and signs everyone out.",
                    args.handle
                ),
            )
            .help(format!("add --confirm {} to go on", args.handle)),
        ));
    }
    term.header(
        "org restore",
        &args.handle,
        json!({ "handle": args.handle, "backup": args.backup }),
    );
    let step = term.step("Restore", &args.backup);
    let body = json!({
        "handle": args.handle,
        "backup": args.backup,
        "confirm": args.confirm,
        "withoutBackup": args.without_backup,
    });
    let answer = match call("/v1/organizations/restore", &body) {
        Ok(answer) => answer,
        Err(error) => {
            term.fail(step, "not restored");
            return Err(error);
        }
    };
    let apps = answer
        .get("apps")
        .and_then(Value::as_u64)
        .unwrap_or_default();
    term.ok(step, &format!("{apps} apps back, everyone signs in again"));
    let before = answer.get("before").and_then(Value::as_str);
    if let Some(before) = before {
        term.next(
            &format!(
                "stackforge org restore {0} {before} --confirm {0}",
                args.handle
            ),
            "comes back to how it was just before",
        );
    }
    Ok(term.end(Exit::Done, json!({ "apps": apps, "before": before })))
}
