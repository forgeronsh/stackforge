//! The Developer Program from the terminal: `stackforge developer join`, `publish`, `submit` and
//! `submissions`. Publishing sends the app's source by digest like a deploy, sealed by this
//! computer's key; Forgeron Cloud builds and seals it for every Organization and the release
//! sits on your profile, private until you share it. `submit` then asks for the Marketplace,
//! where a person of Forgeron reads a first version (or one asking for a new permission).

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_term::Term;

use crate::cli::{JoinArgs, PublishArgs, SubmitArgs};
use crate::codes;
use crate::deploy::{
    Cloud, LOCKFILES, MAX_BYTES, MAX_FILES, POLL, answer, human_bytes, source_files, strings,
    uploads,
};
use crate::failure::Failure;
use crate::project::Project;

/// How long `submit` follows the build before it leaves it to the cloud.
const FOLLOW_FOR: Duration = Duration::from_secs(20 * 60);

/// What a person reads for a submission's state.
fn state_label(state: &str) -> &'static str {
    match state {
        "uploading" => "uploading",
        "building" => "building",
        "in-review" => "in review",
        "published" => "published",
        "changes-requested" => "changes requested",
        "rejected" => "refused",
        "withdrawn" => "withdrawn",
        _ => "failed",
    }
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

/// `stackforge developer join --name <publisher>`.
pub fn join(term: &Term, args: &JoinArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    term.header("developer join", &args.name, json!({ "name": args.name }));
    let step = term.step("Join", "the Developer Program");
    let joined = match cloud.post_ok("/v1/developer", &json!({ "name": args.name })) {
        Ok(joined) => joined,
        Err(error) => {
            term.fail(step, "refused");
            return Err(error);
        }
    };
    let handle = joined
        .pointer("/developer/handle")
        .and_then(Value::as_str)
        .unwrap_or_default();
    term.ok(step, &format!("publishing as @{handle}"));
    term.next(
        "stackforge publish",
        "puts an app of yours on your profile, private until you share it",
    );
    Ok(term.end(Exit::Done, json!({ "developer": joined.get("developer") })))
}

/// `stackforge publish`: the app of this folder on your profile, built and sealed by Forgeron.
pub fn publish(term: &Term, args: &PublishArgs) -> Result<Exit, Failure> {
    let dir = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let project = Project::find(&dir)?;
    let cloud = Cloud::new()?;
    term.header(
        "publish",
        &format!("{} → your profile", project.id),
        json!({ "app": project.id }),
    );

    let step = term.step("Upload", "the files Forgeron Cloud does not have");
    let (files, _skipped) = source_files(&project.root)?;
    if !LOCKFILES.iter().any(|l| files.iter().any(|f| f.path == *l)) {
        term.fail(step, "no lockfile");
        return Err(Failure::new(
            Finding::error(
                codes::NO_LOCKFILE,
                "The project has no lockfile: a publication installs exactly it.",
            )
            .help("run `bun install` and keep bun.lock"),
        ));
    }
    let total: u64 = files.iter().map(|f| f.size).sum();
    if files.len() > MAX_FILES || total > MAX_BYTES {
        term.fail(step, "too large");
        return Err(Failure::new(Finding::error(
            codes::SOURCE_TOO_LARGE,
            format!(
                "The source is {} in {} files: a publication takes 200 MB and 20,000 files at most.",
                human_bytes(total),
                files.len()
            ),
        )));
    }
    let listed: Vec<Value> = files
        .iter()
        .map(|f| json!({ "path": f.path, "size": f.size, "digest": f.digest }))
        .collect();
    let opened = cloud
        .post(
            "/v1/submissions",
            &json!({
                "app": project.id,
                "files": listed,
                "note": args.note.clone().unwrap_or_default(),
            }),
        )
        .and_then(|(status, value)| answer(status, value.to_string().as_bytes()));
    let opened = match opened {
        Ok(opened) => opened,
        Err(error) => {
            term.fail(step, "refused");
            return Err(error);
        }
    };
    let id = text(&opened, "id").to_owned();
    let mut sent = uploads(&cloud, &files, &strings(opened.get("missing")))?;
    let mut started = cloud.post(&format!("/v1/submissions/{id}/start"), &json!({}))?;
    if started.0 == 409
        && started.1.pointer("/error/code").and_then(Value::as_str) == Some(codes::NOT_UPLOADED)
    {
        sent = sent.saturating_add(uploads(&cloud, &files, &strings(started.1.get("missing")))?);
        started = cloud.post(&format!("/v1/submissions/{id}/start"), &json!({}))?;
    }
    let mut submission = match answer(started.0, started.1.to_string().as_bytes()) {
        Ok(value) => value,
        Err(error) => {
            term.fail(step, "not started");
            return Err(error);
        }
    };
    term.ok(
        step,
        &format!(
            "{} files, {} ({} sent)",
            files.len(),
            human_bytes(total),
            human_bytes(sent)
        ),
    );

    let step = term.step("Build and seal", "for every Organization");
    let since = Instant::now();
    while text(&submission, "state") == "building" && since.elapsed() < FOLLOW_FOR {
        std::thread::sleep(POLL);
        submission = cloud.get(&format!("/v1/submissions/{id}"))?;
    }
    match text(&submission, "state") {
        "published" => term.ok(
            step,
            &format!("{} {}", project.id, text(&submission, "version")),
        ),
        "building" => {
            term.warn(step, "still building in Forgeron Cloud");
            term.next("stackforge submissions", "says where it is");
            return Ok(term.end(Exit::Done, json!({ "submission": submission })));
        }
        _ => {
            term.fail(step, "failed");
            return Err(Failure::new(Finding::error(
                codes::CLOUD_REFUSED,
                text(&submission, "error").to_owned(),
            )));
        }
    }
    term.line(&format!(
        "  {}",
        term.paint()
            .dim("It is on your profile, private: only your Organizations install it.")
    ));
    term.next(
        "stackforge submit",
        "asks for a place in the Marketplace (the app must be public first)",
    );
    Ok(term.end(Exit::Done, json!({ "submission": submission })))
}

/// `stackforge submit`: the latest release of an app of your profile to the Marketplace.
pub fn submit(term: &Term, args: &SubmitArgs) -> Result<Exit, Failure> {
    let app = match &args.app {
        Some(app) => app.clone(),
        None => {
            let dir = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
            Project::find(&dir)?.id
        }
    };
    let cloud = Cloud::new()?;
    term.header(
        "submit",
        &format!("{app} → Marketplace"),
        json!({ "app": app }),
    );
    let step = term.step("Ask", "for a place in the Marketplace");
    let asked = cloud.post_ok(
        "/v1/marketplace",
        &json!({ "app": app, "note": args.note.clone().unwrap_or_default() }),
    );
    let asked = match asked {
        Ok(asked) => asked,
        Err(error) => {
            term.fail(step, "refused");
            return Err(error);
        }
    };
    if asked.get("listed").and_then(Value::as_bool) == Some(true) {
        term.ok(
            step,
            &format!("{app} {} is listed", text(&asked, "version")),
        );
        term.line(&format!(
            "  {}",
            term.paint().dim(
                "It asks for no permission the listed version did not: no one needs to read it."
            )
        ));
    } else {
        term.ok(step, &format!("{app} {}", text(&asked, "version")));
        term.line(&format!(
            "  {}",
            term.paint().dim(
                "A person of Forgeron reads it: the listing, the permissions, the app itself."
            )
        ));
        term.next(
            "stackforge submissions",
            "says when it is published, or what to change",
        );
    }
    Ok(term.end(Exit::Done, json!({ "submission": asked })))
}

/// `stackforge submissions`: what the account submitted, newest first.
pub fn list(term: &Term) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    let listed = cloud.get("/v1/submissions")?;
    term.header("submissions", "your Marketplace submissions", json!({}));
    let rows = listed
        .get("submissions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let p = term.paint();
    if rows.is_empty() {
        term.line(&format!("  {}", p.dim("No submission yet.")));
        term.next("stackforge submit", "from an app's folder");
    }
    for s in &rows {
        let state = text(s, "state");
        let label = state_label(state);
        let painted = match state {
            "published" => p.green(label),
            "in-review" | "changes-requested" | "building" | "uploading" => p.yellow(label),
            "withdrawn" => p.dim(label),
            _ => p.red(label),
        };
        let version = s.get("version").and_then(Value::as_str).unwrap_or("…");
        term.line(&format!(
            "  {}{}{painted}",
            sf_term::pad(text(s, "app"), 24),
            sf_term::pad(version, 10),
        ));
        if let Some(decision) = s.get("decision").filter(|d| !d.is_null()) {
            let reason = text(decision, "reason");
            term.line(&format!(
                "    {}",
                p.dim(&format!(
                    "{} {}{}",
                    text(decision, "code"),
                    text(decision, "label"),
                    if reason.is_empty() {
                        String::new()
                    } else {
                        format!(": {reason}")
                    }
                ))
            ));
        } else if state == "failed" {
            term.line(&format!("    {}", p.dim(text(s, "error"))));
        }
    }
    Ok(term.end(Exit::Done, json!({ "submissions": rows })))
}
