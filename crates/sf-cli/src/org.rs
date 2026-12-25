//! `stackforge org`: the developer's Organizations on Forgeron Cloud: created, listed, backed up and
//! restored, the developers they vouch for and their developer mode, each call signed by this
//! computer's key (sf-identity).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_identity::IdentityError;
use sf_term::Term;

use crate::cli::{
    HeldMails, OnOff, OrgAppArgs, OrgCreateArgs, OrgDeveloperModeArgs, OrgDevelopersCommand,
    OrgHandleArgs, OrgHeldMailsArgs, OrgIsolationArgs, OrgPauseArgs, OrgRestoreArgs,
};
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
            let org = cloud.organization(args.developer.org.org.as_deref())?;
            term.header("org developers add", &org, json!({ "organization": org }));
            let step = term.step("Vouch", &format!("for @{}", bare(&args.developer.handle)));
            let made = cloud.post_ok(
                &format!("/v1/orgs/{org}/developers"),
                &json!({ "handle": bare(&args.developer.handle), "publishes": args.publish }),
            );
            let made = match made {
                Ok(value) => value,
                Err(error) => {
                    term.fail(step, "refused");
                    return Err(error);
                }
            };
            term.ok(
                step,
                if args.publish {
                    "what they seal for the Organization installs in it, and they publish in its name"
                } else {
                    "what they seal for the Organization installs in it"
                },
            );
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
    let org =
        crate::instance::target(&cloud, args.org.org.as_deref(), &args.instance, None)?.address;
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

/// `stackforge org isolation [on|off] [--allow <permission>]...`.
pub fn isolation(term: &Term, args: &OrgIsolationArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    let org =
        crate::instance::target(&cloud, args.org.org.as_deref(), &args.instance, None)?.address;
    let path = format!("/v1/orgs/{org}/isolation");
    let mode = match args.set {
        Some(set) => cloud.post_ok(
            &path,
            &json!({ "on": set == OnOff::On, "allow": args.allow }),
        )?,
        None => cloud.get(&path)?,
    };
    term.header("org isolation", &org, json!({ "organization": org }));
    if mode.get("on").and_then(Value::as_bool) == Some(true) {
        term.line("  On: only versions Forgeron built install here.");
        let allow: Vec<&str> = mode
            .get("allow")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        term.line(&if allow.is_empty() {
            "  No exceptional permission is open.".to_owned()
        } else {
            format!("  Exceptional permissions still open: {}", allow.join(", "))
        });
    } else {
        term.line("  Off.");
    }
    Ok(term.end(
        Exit::Done,
        json!({ "organization": org, "isolation": mode }),
    ))
}

/// Where the pause of an app stands, for people: the same answer from Forgeron Cloud and from an
/// Organization's own server.
pub fn pause_lines(term: &Term, app: &str, view: &Value) {
    let text = |pointer: &str| view.pointer(pointer).and_then(Value::as_str);
    let day = |at: &str| at.get(..16).unwrap_or(at).replace('T', " ");
    if view.get("paused").is_some_and(|p| !p.is_null()) {
        let by = if text("/paused/by") == Some("forgeron") {
            format!(
                " by Forgeron ({})",
                text("/paused/reason").unwrap_or_default()
            )
        } else {
            String::new()
        };
        term.line(&format!(
            "  {app} is paused{by} since {} UTC. Nothing of it runs, its data is kept.",
            day(text("/paused/since").unwrap_or_default())
        ));
        if let Some(message) = text("/paused/message") {
            term.line(&format!("  {message}"));
        }
        if let Some(version) = text("/paused/safeVersion") {
            term.line(&format!(
                "  Version {version} is safe: it runs once installed."
            ));
        }
    } else if let Some(until) = text("/resumedUntil") {
        term.line(&format!(
            "  {app} runs until {} UTC in spite of Forgeron's order: move to another version.",
            day(until)
        ));
    } else {
        term.line(&format!("  {app} runs."));
    }
    let held = view.get("heldMails").and_then(Value::as_u64).unwrap_or(0);
    if held > 0 {
        term.line(&format!(
            "  {held} mails it wrote before the pause wait: `held-mails` sends or drops them."
        ));
    }
}

/// The address of an app's pause in the API.
fn pause_path(args: &OrgAppArgs) -> Result<(Cloud, String), Failure> {
    let cloud = Cloud::new()?;
    let org =
        crate::instance::target(&cloud, args.org.org.as_deref(), &args.instance, None)?.address;
    Ok((cloud, format!("/v1/orgs/{org}/apps/{}/pause", args.app)))
}

/// `stackforge org pause <app>` and `stackforge org resume <app>`.
pub fn pause(term: &Term, args: &OrgPauseArgs, paused: bool) -> Result<Exit, Failure> {
    let (cloud, path) = pause_path(&args.app)?;
    let mut body = json!({ "paused": paused });
    if let (Some(message), Some(body)) = (&args.message, body.as_object_mut()) {
        body.insert("message".into(), json!(message));
    }
    let view = cloud.post_ok(&path, &body)?;
    pause_lines(term, &args.app.app, &view);
    Ok(term.end(Exit::Done, json!({ "app": args.app.app, "pause": view })))
}

/// `stackforge org held-mails <app> [send|drop]`.
pub fn held_mails(term: &Term, args: &OrgHeldMailsArgs) -> Result<Exit, Failure> {
    let (cloud, path) = pause_path(&args.app)?;
    let view = match args.then {
        Some(then) => cloud.post_ok(&path, &json!({ "mails": then.word() }))?,
        None => cloud.get(&path)?,
    };
    held_lines(term, args.then, &view);
    Ok(term.end(Exit::Done, json!({ "app": args.app.app, "pause": view })))
}

/// What became of the held mails, for people.
pub fn held_lines(term: &Term, then: Option<HeldMails>, view: &Value) {
    let held = view.get("heldMails").and_then(Value::as_u64).unwrap_or(0);
    term.line(&match then {
        Some(HeldMails::Send) => "  They leave as soon as the app runs.".to_owned(),
        Some(HeldMails::Drop) => "  They are dropped.".to_owned(),
        None => format!("  {held} mails wait."),
    });
}

/// A call about one Organization of the account.
fn call(path: &str, body: &Value) -> Result<Value, Failure> {
    let (settings, client) = settings()?;
    sf_identity::signed_call(&settings, &client, path, body, sf_identity::now()).map_err(refused)
}

pub fn backups(term: &Term, args: &OrgHandleArgs) -> Result<Exit, Failure> {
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

pub fn backup(term: &Term, args: &OrgHandleArgs) -> Result<Exit, Failure> {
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
