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

use crate::cli::{
    ClearancesArgs, JoinArgs, KeyArgs, PartnerArgs, PublishArgs, RevokeArgs, SealArgs, SubmitArgs,
};
use crate::codes;
use crate::deploy::{
    Cloud, LOCKFILES, MAX_BYTES, MAX_FILES, POLL, answer, human_bytes, publisher_seal,
    source_files, strings, uploads,
};
use crate::failure::Failure;
use crate::pipeline;
use crate::project::Project;

/// How long `submit` follows the build before it leaves it to the cloud.
const FOLLOW_FOR: Duration = Duration::from_secs(20 * 60);

/// What a person reads for a submission's state.
fn state_label(state: &str) -> &'static str {
    match state {
        "uploading" => "uploading",
        "building" => "building",
        "waiting-seal" => "waiting for your seal",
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
    let path = publisher_path(args.org.as_deref(), "developer");
    let joined = match cloud.post_ok(&path, &json!({ "name": args.name })) {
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

/// The address of `what` for the account, or for the Organization `org`.
fn publisher_path(org: Option<&str>, what: &str) -> String {
    org.map_or_else(
        || format!("/v1/{what}"),
        |org| format!("/v1/orgs/{org}/{what}"),
    )
}

/// `stackforge developer partner --note <why> [--org <handle>]`.
pub fn partner(term: &Term, args: &PartnerArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    let who = args.org.as_deref().unwrap_or("your account");
    term.header(
        "developer partner",
        who,
        json!({ "organization": args.org }),
    );
    let step = term.step("Ask", "for the Partner badge");
    let path = publisher_path(args.org.as_deref(), "partner");
    let request = match cloud.post_ok(&path, &json!({ "note": args.note })) {
        Ok(request) => request,
        Err(error) => {
            term.fail(step, "refused");
            return Err(error);
        }
    };
    term.ok(step, "Forgeron reads your request");
    Ok(term.end(Exit::Done, json!({ "request": request })))
}

/// `stackforge developer clearances [--save <file>]`.
pub fn clearances(term: &Term, args: &ClearancesArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    let answer = cloud.get("/v1/clearances")?;
    let granted = answer
        .get("clearances")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    term.header("developer clearances", "", json!({}));
    if granted.is_empty() {
        term.line("  Forgeron granted you no exceptional permission.");
    }
    for one in &granted {
        let text = |path: &str| {
            one.pointer(path)
                .and_then(Value::as_str)
                .unwrap_or_default()
        };
        let permissions: Vec<&str> = one
            .pointer("/clearance/permissions")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .collect();
        term.line(&format!(
            "  {}  {}  until {}",
            text("/clearance/id"),
            permissions.join(", "),
            text("/clearance/expiresAt"),
        ));
    }
    if let Some(path) = &args.save {
        let envelopes: Vec<&Value> = granted.iter().filter_map(|c| c.get("envelope")).collect();
        let text = format!("{:#}\n", json!(envelopes));
        std::fs::write(path, text).map_err(|e| Failure::io(path, &e))?;
        term.line(&format!("  Saved to {}", path.display()));
    }
    Ok(term.end(Exit::Done, json!({ "clearances": granted })))
}

/// `stackforge publish`: the app of this folder on your profile, built and sealed by Forgeron.
pub fn publish(term: &Term, args: &PublishArgs) -> Result<Exit, Failure> {
    let dir = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let mut project = Project::find(&dir)?;
    let cloud = Cloud::new()?;
    cloud.own(term, &mut project)?;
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
    // Forgeron built and sealed it: this computer seals the same statement.
    if text(&submission, "state") == "waiting-seal" {
        let statement = submission
            .pointer("/needs/seal/statement")
            .and_then(Value::as_str)
            .unwrap_or_default();
        let sealed = publisher_seal(&cloud, statement)
            .and_then(|seal| cloud.post_ok(&format!("/v1/submissions/{id}/seal"), &seal));
        submission = match sealed {
            Ok(value) => value,
            Err(error) => {
                term.fail(step, "not sealed");
                return Err(error);
            }
        };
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

/// `stackforge seal`: a bundle built here, sealed by you and by Forgeron, which does not build it.
/// The Static Analyser's verdict travels with the bundle's digest; Forgeron Cloud reads the
/// archive, checks the manifest, dates the bundle and seals it for every Organization. What asks
/// for a build made by Forgeron (the Marketplace, `system.*` permissions) still refuses it.
pub fn seal(term: &Term, args: &SealArgs) -> Result<Exit, Failure> {
    let dir = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let project = Project::find(&dir)?;
    let cloud = Cloud::new()?;
    term.header(
        "seal",
        &format!("{} {}", project.id, project.version),
        json!({ "app": project.id, "version": project.version }),
    );
    let path = args.bundle.clone().unwrap_or_else(|| {
        project.state_dir().join("dist").join(format!(
            "{}-{}.sfb",
            project.short_name(),
            project.version
        ))
    });

    let step = term.step("Bundle", "reading");
    let bytes = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) => {
            term.fail(step, "not found");
            return Err(Failure::io(&path, &error));
        }
    };
    let read = sf_bundle::read_sfb(&path).and_then(|files| {
        let index = sf_bundle::index(&files)?;
        Ok((files, index))
    });
    let (files, index) = match read {
        Ok(read) => read,
        Err(e) => {
            term.fail(step, "not a bundle");
            return Err(Failure::new(Finding::error(
                codes::BUNDLE_MISMATCH,
                format!("The bundle cannot be used: {e}"),
            )));
        }
    };
    let digest = match sf_bundle::digest(&index) {
        Ok(digest) => digest,
        Err(e) => {
            term.fail(step, "cannot be hashed");
            return Err(Failure::new(Finding::error(
                codes::BUNDLE_MISMATCH,
                format!("The bundle cannot be hashed: {e}"),
            )));
        }
    };
    term.ok(
        step,
        &format!("{} · {}", human_bytes(bytes.len() as u64), digest),
    );

    let step = term.step("Analyze", "Static Analyser, no execution");
    let analysis = pipeline::analyze(&project.root)?;
    let errors = analysis.findings.iter().filter(|f| f.is_error()).count();
    let warnings = analysis.findings.len() - errors;
    if errors > 0 {
        term.fail(step, &format!("{errors} refused"));
        return Err(Failure::new(Finding::error(
            codes::CLOUD_REFUSED,
            "The Static Analyser refuses the project: Forgeron does not seal it.",
        )));
    }
    term.ok(step, &analysis.summary());

    let step = term.step("Upload", "the bundle, once");
    let blob = {
        use sha2::{Digest as _, Sha256};
        let hex: String = Sha256::digest(&bytes)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        format!("sha256:{hex}")
    };
    let (status, body) = cloud.raw(
        "PUT",
        &format!("/v1/blobs/{blob}"),
        &bytes,
        "application/octet-stream",
    )?;
    if let Err(error) = answer(status, &body) {
        term.fail(step, "refused");
        return Err(error);
    }
    term.ok(step, &human_bytes(bytes.len() as u64));

    let step = term.step("Seal", "you and Forgeron Cloud");
    let sealed = cloud.post_ok(
        "/v1/seal",
        &json!({
            "app": project.id,
            "bundle": blob,
            "analysis": {
                "analyzer": env!("CARGO_PKG_VERSION"),
                "errors": errors,
                "warnings": warnings,
                "bundle": digest,
            },
        }),
    );
    let sealed = match sealed {
        Ok(sealed) => sealed,
        Err(error) => {
            term.fail(step, "refused");
            return Err(error);
        }
    };
    let signature = match with_own_seal(&cloud, &sealed) {
        Ok(value) => value,
        Err(error) => {
            term.fail(step, "not sealed");
            return Err(error);
        }
    };
    term.ok(
        step,
        &format!("{} {}", project.id, text(&sealed, "version")),
    );

    let mut sealed_files = files;
    sealed_files.insert(
        sf_bundle::BUNDLE_SIGNATURE.to_owned(),
        signature.to_string().into_bytes(),
    );
    let out = args.out.clone().unwrap_or_else(|| {
        let name = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("bundle");
        path.with_file_name(format!("{name}-sealed.sfb"))
    });
    sf_bundle::pack(&sealed_files, &out).map_err(|e| {
        Failure::new(Finding::error(
            codes::BUNDLE_MISMATCH,
            format!("The sealed bundle cannot be written: {e}"),
        ))
    })?;
    term.line(&format!(
        "  {}",
        term.paint().dim(&format!(
            "Sealed by you and by Forgeron → {}",
            out.display()
        ))
    ));
    term.next(
        "stackforge deploy",
        "sends the source instead, for Forgeron Cloud to build and install",
    );
    Ok(term.end(
        Exit::Done,
        json!({ "bundle": out.display().to_string(), "digest": digest, "logIndex": sealed.get("logIndex") }),
    ))
}

/// The signature of a bundle Forgeron just sealed, with this computer's own seal beside it, under
/// the Identity certificate Forgeron Cloud gave for it.
fn with_own_seal(cloud: &Cloud, sealed: &Value) -> Result<Value, Failure> {
    let refused = || {
        Failure::new(Finding::error(
            codes::CLOUD_REFUSED,
            "Forgeron Cloud gave no certificate for your own seal.",
        ))
    };
    let certificate = sealed
        .get("certificate")
        .and_then(Value::as_str)
        .ok_or_else(refused)?;
    let statement = sealed
        .pointer("/signature/signatures/0/dsseEnvelope/payload")
        .and_then(Value::as_str)
        .ok_or_else(refused)?;
    let mut own = publisher_seal(cloud, statement)?;
    let mut entry = own
        .pointer_mut("/entry")
        .map(Value::take)
        .ok_or_else(refused)?;
    if let Some(fields) = entry.as_object_mut() {
        fields.insert(
            "verificationMaterial".to_owned(),
            json!({ "certificate": { "rawBytes": certificate }, "tlogEntries": [] }),
        );
    }
    let mut signature = sealed.get("signature").cloned().ok_or_else(refused)?;
    signature
        .get_mut("signatures")
        .and_then(Value::as_array_mut)
        .ok_or_else(refused)?
        .push(entry);
    Ok(signature)
}

/// `stackforge developer key --name <job>`: a service key for a CI job, shown once.
pub fn key(term: &Term, args: &KeyArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    term.header("developer key", &args.name, json!({ "name": args.name }));
    let step = term.step("Create", "a service key, 90 days");
    let made = match cloud.post_ok("/v1/service-keys", &json!({ "name": args.name })) {
        Ok(made) => made,
        Err(error) => {
            term.fail(step, "refused");
            return Err(error);
        }
    };
    term.ok(step, text(made.get("key").unwrap_or(&Value::Null), "id"));
    let p = term.paint();
    term.line("");
    term.line(&format!("  {}", p.bold(text(&made, "secret"))));
    term.line(&format!(
        "  {}",
        p.dim("Shown once. Keep it as the secret STACKFORGE_SERVICE_KEY of your CI job.")
    ));
    term.next(
        "stackforge seal",
        "in the CI job: it uploads the bundle and has Forgeron seal it",
    );
    Ok(term.end(Exit::Done, json!({ "key": made.get("key") })))
}

/// `stackforge developer keys`.
pub fn keys(term: &Term) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    let listed = cloud.get("/v1/service-keys")?;
    term.header("developer keys", "your service keys", json!({}));
    let rows = listed
        .get("keys")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let p = term.paint();
    if rows.is_empty() {
        term.line(&format!("  {}", p.dim("No service key.")));
        term.next("stackforge developer key --name <job>", "makes one");
    }
    for k in &rows {
        let revoked = k.get("revoked").is_some_and(|r| !r.is_null());
        let state = if revoked {
            p.dim("revoked")
        } else {
            p.green(&format!(
                "until {}",
                text(k, "expires").get(..10).unwrap_or("")
            ))
        };
        term.line(&format!(
            "  {}{}{state}",
            sf_term::pad(text(k, "id"), 34),
            sf_term::pad(text(k, "name"), 24),
        ));
    }
    Ok(term.end(Exit::Done, json!({ "keys": rows })))
}

/// `stackforge developer revoke <id>`.
pub fn revoke(term: &Term, args: &RevokeArgs) -> Result<Exit, Failure> {
    let cloud = Cloud::new()?;
    term.header("developer revoke", &args.id, json!({ "id": args.id }));
    let step = term.step("Revoke", "the service key");
    let (status, body) = cloud.raw(
        "DELETE",
        &format!("/v1/service-keys/{}", args.id),
        &[],
        "application/json",
    )?;
    if let Err(error) = answer(status, &body) {
        term.fail(step, "refused");
        return Err(error);
    }
    term.ok(step, "no job can use it any more");
    Ok(term.end(Exit::Done, json!({ "revoked": args.id })))
}
