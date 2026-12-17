//! `stackforge audit export` and `stackforge audit verify`: the audit log of the Local Runtime
//! as a file (one event per line, then the checkpoint the instance key signs), and the offline
//! check of such a file: the chain whole, its end the signed head, the signature good.

use std::path::{Path, PathBuf};

use serde_json::json;
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_host::{Clock, InstanceKey, verify_export};
use sf_term::Term;

use crate::cli::{AuditExportArgs, AuditVerifyArgs};
use crate::codes;
use crate::failure::Failure;
use crate::project::Project;

/// Where the Local Runtime's instance key lives, beside its data.
pub fn key_path(project: &Project) -> PathBuf {
    project.state_dir().join("dev").join("instance.key")
}

pub fn export(term: &Term, args: &AuditExportArgs) -> Result<Exit, Failure> {
    let start = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let project = Project::find(&start)?;
    term.header("audit export", &project.id, json!({ "app": project.id }));
    let data = project.state_dir().join("dev").join("data");
    let step = term.step("Read", "the audit log of the Local Runtime");
    let key = InstanceKey::load_or_create(&key_path(&project)).map_err(|e| {
        Failure::new(Finding::error(
            codes::IO,
            format!("Cannot read the instance key: {e}"),
        ))
    })?;
    let lines = match sf_host::export_audit_folder(
        &data,
        sf_serve::LOCAL_HOST,
        &project.id,
        &Clock::System,
        &key,
    ) {
        Ok(lines) => lines,
        Err(error) => {
            term.fail(step, "no audit log");
            return Err(Failure::new(
                Finding::error(
                    codes::IO,
                    format!("Cannot read the audit log in {}: {error}", data.display()),
                )
                .help("run the app once with `stackforge dev`: the log starts with its first call"),
            ));
        }
    };
    let events = lines.len().saturating_sub(1);
    term.ok(step, &format!("{events} events, head signed"));
    let out = args.out.clone().unwrap_or_else(|| {
        project
            .state_dir()
            .join("audit")
            .join(format!("{}.ndjson", project.short_name()))
    });
    write(&out, &lines)?;
    term.line(&format!("  {}", out.display()));
    term.next(
        &format!("stackforge audit verify {}", out.display()),
        "checks the file offline",
    );
    Ok(term.end(
        Exit::Done,
        json!({ "events": events, "out": out.display().to_string(), "key": key.public() }),
    ))
}

fn write(out: &Path, lines: &[serde_json::Value]) -> Result<(), Failure> {
    if let Some(dir) = out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| Failure::io(dir, &e))?;
    }
    let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
    std::fs::write(out, text).map_err(|e| Failure::io(out, &e))
}

pub fn verify(term: &Term, args: &AuditVerifyArgs) -> Result<Exit, Failure> {
    term.header(
        "audit verify",
        &args.file.display().to_string(),
        json!({ "file": args.file.display().to_string() }),
    );
    let text = std::fs::read_to_string(&args.file).map_err(|e| Failure::io(&args.file, &e))?;
    let step = term.step("Verify", "chain, head and signature, offline");
    match verify_export(&text, args.key.as_deref()) {
        Ok(summary) => {
            term.ok(
                step,
                &format!(
                    "{} events of {} on {}, intact",
                    summary.size, summary.app_id, summary.host
                ),
            );
            if args.key.is_none() {
                term.line(&format!(
                    "  signed by {} (pass --key to check it is the instance's)",
                    summary.key
                ));
            }
            Ok(term.end(
                Exit::Done,
                json!({
                    "events": summary.size,
                    "app": summary.app_id,
                    "host": summary.host,
                    "head": summary.head,
                    "at": summary.at,
                    "key": summary.key,
                }),
            ))
        }
        Err(problem) => {
            term.fail(step, "not intact");
            Err(Failure::new(
                Finding::error(
                    codes::AUDIT_BROKEN,
                    format!("The audit export does not verify: {problem}"),
                )
                .at(args.file.display().to_string(), None, None)
                .note("an event was changed, removed or added after the host signed the head"),
            ))
        }
    }
}
