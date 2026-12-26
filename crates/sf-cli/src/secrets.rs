//! `stackforge secrets`: the Vault of a server that `stackforge serve` runs on this computer.
//! An admin sets the apps' secrets here or in Administration; each person sets their own in
//! their account. A value is read from stdin, never from the command line (it would stay in the
//! shell's history), and never printed back.

use std::io::{IsTerminal as _, Read as _};
use std::path::{Path, PathBuf};

use serde_json::json;
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_serve::vault::{Vault, VaultError};
use sf_term::Term;

use crate::cli::{SecretsListArgs, SecretsRmArgs, SecretsSetArgs};
use crate::codes;
use crate::failure::Failure;

/// Who the Vault's changes log names for a change made here.
pub(crate) const BY: &str = "cli";

fn state(dir: Option<&Path>) -> PathBuf {
    dir.map_or_else(|| PathBuf::from(".stackforge/serve"), Path::to_path_buf)
}

fn open(dir: Option<&Path>) -> Result<Vault, Failure> {
    let dir = state(dir);
    Vault::open(&dir).map_err(|e| vault_failure(&dir, &e))
}

pub(crate) fn vault_failure(dir: &Path, error: &VaultError) -> Failure {
    Failure::new(
        Finding::error(codes::IO, format!("The Vault of {} failed: {error}", dir.display()))
            .help("the folder `stackforge serve --state` uses; its key is vault.key or STACKFORGE_VAULT_KEY"),
    )
}

fn check_name(name: &str) -> Result<(), Failure> {
    let mut chars = name.chars();
    let ok = chars.next().is_some_and(|c| c.is_ascii_uppercase())
        && chars.all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '_')
        && name.len() <= 64;
    if ok {
        Ok(())
    } else {
        Err(Failure::new(
            Finding::error(codes::BAD_NAME, format!("`{name}` is not a secret name."))
                .help("a secret is named like an environment variable: INSEE_API_KEY"),
        ))
    }
}

/// A secret given on stdin, without the end of its line; `example` shows how to give one.
pub(crate) fn value_on_stdin(example: &str) -> Result<String, Failure> {
    let mut value = String::new();
    // Typed at a terminal it would show, and wait for an end of file nobody thinks of.
    if !std::io::stdin().is_terminal() {
        std::io::stdin().read_to_string(&mut value).map_err(|e| {
            Failure::new(Finding::error(
                codes::IO,
                format!("Cannot read the value on stdin: {e}"),
            ))
        })?;
    }
    let value = value.strip_suffix('\n').unwrap_or(&value);
    let value = value.strip_suffix('\r').unwrap_or(value);
    if value.is_empty() || value.len() > sf_core::host::limits::SECRET_BYTES {
        return Err(Failure::new(
            Finding::error(codes::USAGE, "Give the value on stdin, 16 KB at most.").help(example),
        ));
    }
    Ok(value.to_owned())
}

pub fn set(term: &Term, args: &SecretsSetArgs) -> Result<Exit, Failure> {
    check_name(&args.name)?;
    term.header(
        "secrets set",
        &format!("{} {}", args.app, args.name),
        json!({ "app": args.app, "name": args.name, "person": args.person }),
    );
    let value = value_on_stdin("printf %s \"$KEY\" | stackforge secrets set notes NOTES_KEY")?;
    let vault = open(args.state.as_deref())?;
    let step = term.step("Seal", &format!("{} in the Vault", args.name));
    let at = vault
        .set(&args.app, args.person.as_deref(), &args.name, &value, BY)
        .map_err(|e| vault_failure(&state(args.state.as_deref()), &e))?;
    term.ok(step, "set; the app reads it at its next call");
    Ok(term.end(Exit::Done, json!({ "updated_at": at })))
}
pub fn rm(term: &Term, args: &SecretsRmArgs) -> Result<Exit, Failure> {
    check_name(&args.name)?;
    term.header(
        "secrets rm",
        &format!("{} {}", args.app, args.name),
        json!({ "app": args.app, "name": args.name, "person": args.person }),
    );
    let vault = open(args.state.as_deref())?;
    let deleted = vault
        .delete(&args.app, args.person.as_deref(), &args.name, BY)
        .map_err(|e| vault_failure(&state(args.state.as_deref()), &e))?;
    term.line(if deleted {
        "Removed: the app's next read of it is refused."
    } else {
        "It had no value."
    });
    Ok(term.end(Exit::Done, json!({ "deleted": deleted })))
}

pub fn list(term: &Term, args: &SecretsListArgs) -> Result<Exit, Failure> {
    let vault = open(args.state.as_deref())?;
    let listed = vault
        .list(args.app.as_deref())
        .map_err(|e| vault_failure(&state(args.state.as_deref()), &e))?;
    if listed.is_empty() {
        term.line("No secret set yet: `stackforge secrets set <app> <NAME>` sets one.");
    }
    for s in &listed {
        let whose = s.person.as_deref().unwrap_or("app");
        term.line(&format!(
            "{:<16} {:<32} {:<28} {} by {}",
            s.app, s.name, whose, s.updated_at, s.updated_by
        ));
    }
    let secrets: Vec<_> = listed
        .iter()
        .map(|s| {
            json!({
                "app": s.app,
                "name": s.name,
                "person": s.person,
                "updated_at": s.updated_at,
                "updated_by": s.updated_by,
            })
        })
        .collect();
    Ok(term.end(Exit::Done, json!({ "secrets": secrets })))
}
