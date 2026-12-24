//! `stackforge deploy`, `rollback` and `status`: an app to its Organization on Forgeron Cloud
//! (C7). The source goes up by digest, and only the files Forgeron Cloud lacks; Forgeron Cloud
//! builds it and seals it, this computer seals it in turn with its key, and the Organization
//! checks it, migrates and switches. The steps are drawn as the deploy's events come.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_identity::{Client, RawCall, Settings};
use sf_term::{Step, Term};
use sha2::{Digest as _, Sha256};

use crate::build::{self, Made};
use crate::cli::{DeployArgs, PromoteArgs, RollbackArgs, StatusArgs};
use crate::codes;
use crate::failure::Failure;
use crate::identity::{failure, settings};
use crate::instance::{self, Target};
use crate::project::Project;

/// Folders never sent, whatever is in them: dependencies are installed from the lockfile.
const SKIPPED_DIRS: &[&str] = &["node_modules"];
/// The lockfiles a deploy installs from, the first found.
pub(crate) const LOCKFILES: &[&str] = &["bun.lock", "bun.lockb"];
/// At most this many files, and this many bytes in all (C7, SF7011).
pub(crate) const MAX_FILES: usize = 20_000;
pub(crate) const MAX_BYTES: u64 = 200 * 1024 * 1024;
/// How long a deploy may take before the CLI stops following it (it goes on in the cloud).
const FOLLOW_FOR: Duration = Duration::from_secs(30 * 60);
pub(crate) const POLL: Duration = Duration::from_millis(400);
/// The DSSE payload type of a release statement (C1).
const IN_TOTO: &str = "application/vnd.in-toto+json";
const SIGSTORE_BUNDLE: &str = "application/vnd.dev.sigstore.bundle.v0.3+json";

/// One file of the project, as the deploy request lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceFile {
    pub path: String,
    pub size: u64,
    pub digest: String,
    pub absolute: PathBuf,
}

/// Whether a path segment may be sent: no dot first (C7: `.env`, `.git` never leave), and only
/// the characters a deploy request takes.
fn sendable(segment: &str) -> bool {
    let mut chars = segment.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    let ok = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '@' | '+' | '-');
    ok(first) && chars.all(|c| ok(c) || c == '.')
}

/// The files of the project, sorted by path: every file but hidden ones, those whose name a
/// deploy cannot carry, and `node_modules`. What was left out because of its name, apart.
pub fn source_files(root: &Path) -> Result<(Vec<SourceFile>, Vec<String>), Failure> {
    let mut files = Vec::new();
    let mut skipped = Vec::new();
    let mut stack = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, prefix)) = stack.pop() {
        let entries = std::fs::read_dir(&dir).map_err(|e| Failure::io(&dir, &e))?;
        for entry in entries {
            let entry = entry.map_err(|e| Failure::io(&dir, &e))?;
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let path = format!("{prefix}{name}");
            let kind = entry
                .file_type()
                .map_err(|e| Failure::io(&entry.path(), &e))?;
            if kind.is_dir() {
                if SKIPPED_DIRS.contains(&name.as_str()) {
                    continue;
                }
                if !sendable(&name) {
                    skipped.push(format!("{path}/"));
                    continue;
                }
                stack.push((entry.path(), format!("{path}/")));
            } else if kind.is_file() {
                if !sendable(&name) {
                    skipped.push(path);
                    continue;
                }
                let bytes =
                    std::fs::read(entry.path()).map_err(|e| Failure::io(&entry.path(), &e))?;
                let digest: String = Sha256::digest(&bytes)
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect();
                files.push(SourceFile {
                    path,
                    size: u64::try_from(bytes.len()).unwrap_or(u64::MAX),
                    digest: format!("sha256:{digest}"),
                    absolute: entry.path(),
                });
            }
            // Links are not followed: a deploy sends what is in the project.
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    skipped.sort();
    Ok((files, skipped))
}

/// What Forgeron Cloud answered: the JSON, or an `ApiError` turned into a finding.
pub(crate) fn answer(status: u16, body: &[u8]) -> Result<Value, Failure> {
    let value: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    if (200..300).contains(&status) {
        return Ok(value);
    }
    let error = value.get("error");
    let code = error
        .and_then(|e| e.get("code"))
        .and_then(Value::as_str)
        .unwrap_or(codes::CLOUD_REFUSED);
    let message = error
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .map_or_else(
            || format!("Forgeron Cloud answered {status}."),
            str::to_owned,
        );
    Err(Failure::new(Finding::error(code, message)))
}

/// The deploy API, in the name of this computer.
pub(crate) struct Cloud {
    settings: Settings,
    client: Client,
    /// `STACKFORGE_SERVICE_KEY`: a CI job's key, which only uploads and counter-signs.
    service_key: Option<String>,
}

impl Cloud {
    pub(crate) fn new() -> Result<Self, Failure> {
        let (settings, client) = settings()?;
        let service_key = std::env::var("STACKFORGE_SERVICE_KEY")
            .ok()
            .filter(|k| !k.is_empty());
        Ok(Self {
            settings,
            client,
            service_key,
        })
    }

    pub(crate) fn raw(
        &self,
        method: &str,
        path: &str,
        body: &[u8],
        content_type: &str,
    ) -> Result<(u16, Vec<u8>), Failure> {
        self.call(&RawCall {
            method,
            path,
            body,
            content_type,
            limit: 32 * 1024 * 1024,
        })
    }

    pub(crate) fn call(&self, call: &RawCall<'_>) -> Result<(u16, Vec<u8>), Failure> {
        match &self.service_key {
            Some(key) => sf_identity::bearer_request(&self.client, call, key),
            None => {
                sf_identity::signed_request(&self.settings, &self.client, call, sf_identity::now())
            }
        }
        .map_err(failure)
    }

    pub(crate) fn get(&self, path: &str) -> Result<Value, Failure> {
        let (status, body) = self.raw("GET", path, &[], "application/json")?;
        answer(status, &body)
    }

    pub(crate) fn post(&self, path: &str, body: &Value) -> Result<(u16, Value), Failure> {
        let raw = body.to_string();
        let (status, bytes) = self.raw("POST", path, raw.as_bytes(), "application/json")?;
        let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        Ok((status, value))
    }

    pub(crate) fn post_ok(&self, path: &str, body: &Value) -> Result<Value, Failure> {
        let (status, value) = self.post(path, body)?;
        answer(status, value.to_string().as_bytes())
    }

    /// Gives a `local.*` app its owner before it leaves this computer, in app.ts too: the person
    /// signed in, whom `create --owner me` stood for. Any other app is left as it is.
    pub(crate) fn own(&self, term: &Term, project: &mut Project) -> Result<(), Failure> {
        if !project.is_local() {
            return Ok(());
        }
        let saved = sf_identity::current(&self.settings, &self.client, sf_identity::now())
            .map_err(failure)?;
        let Some(handle) = sf_identity::handle_of(&saved) else {
            return Ok(());
        };
        let before = project.id.clone();
        project.set_owner(&handle)?;
        term.event(&json!({ "event": "owner", "from": before, "app": project.id }));
        term.line(&format!(
            "  {} is now {} in app.ts: the app is yours.",
            before, project.id
        ));
        Ok(())
    }

    /// The Organization to deploy to: the one asked for, or the account's only one.
    pub(crate) fn organization(&self, asked: Option<&str>) -> Result<String, Failure> {
        if let Some(org) = asked {
            return Ok(org.to_owned());
        }
        let listed = sf_identity::signed_call(
            &self.settings,
            &self.client,
            "/v1/organizations/list",
            &json!({}),
            sf_identity::now(),
        )
        .map_err(failure)?;
        let handles: Vec<String> = listed
            .get("organizations")
            .and_then(Value::as_array)
            .map(|orgs| {
                orgs.iter()
                    .filter_map(|o| o.get("handle").and_then(Value::as_str).map(str::to_owned))
                    .collect()
            })
            .unwrap_or_default();
        match handles.as_slice() {
            [one] => Ok(one.clone()),
            [] => Err(Failure::new(
                Finding::error(codes::NO_ORGANIZATION, "Your account has no Organization to deploy to.")
                    .help("create one with `stackforge org create <handle> --name <name> --admin <email>`"),
            )),
            many => Err(Failure::new(
                Finding::error(codes::NO_ORGANIZATION, "Your account has several Organizations: say which one.")
                    .note(format!("yours: {}", many.join(", ")))
                    .help("pass --org <handle>, or set STACKFORGE_ORG"),
            )),
        }
    }
}

pub(crate) fn human_bytes(bytes: u64) -> String {
    #[expect(clippy::cast_precision_loss, reason = "a size for a person to read")]
    let b = bytes as f64;
    if b >= 1024.0 * 1024.0 {
        format!("{:.1} MB", b / 1024.0 / 1024.0)
    } else if b >= 1024.0 {
        format!("{:.0} kB", b / 1024.0)
    } else {
        format!("{bytes} B")
    }
}

/// The name a person reads for a step of the deploy.
fn step_label(name: &str) -> &'static str {
    match name {
        "install-deps" => "Dependencies",
        "analyze" => "Analyze",
        "build" => "Build",
        "seal" => "Seal",
        "check" => "Check",
        "migrate" => "Migrate",
        "install" => "Install",
        _ => "Upload",
    }
}

fn step_running(name: &str, own: bool) -> &'static str {
    match name {
        "seal" if own => "yours alone",
        "install-deps" => "installing from the lockfile, no scripts",
        "analyze" => "Static Analyser",
        "build" => "building in a sealed container",
        "seal" => "Forgeron Cloud's seal, then yours",
        "check" => "permissions, migrations, what changes",
        "migrate" => "restore point, then migrations",
        "install" => "switching to the new version",
        _ => "",
    }
}

/// Draws the deploy's steps as its events come: a line per step, the log of a failed build.
struct Drawing<'a> {
    term: &'a Term,
    running: Option<(String, Step)>,
    drawn: Vec<String>,
    logs: Vec<String>,
    verbose: bool,
    /// A bundle built here: Forgeron does not seal it.
    own: Option<&'a OwnBuild<'a>>,
}

impl<'a> Drawing<'a> {
    fn new(term: &'a Term, verbose: bool) -> Self {
        Self {
            term,
            running: None,
            drawn: vec!["upload".to_owned()],
            logs: Vec::new(),
            verbose,
            own: None,
        }
    }

    fn close(&mut self, name: &str, state: &str) {
        if self.drawn.iter().any(|d| d == name) {
            return;
        }
        let step = match self.running.take() {
            Some((running, step)) if running == name => step,
            other => {
                self.running = other;
                self.term.step(step_label(name), "")
            }
        };
        match state {
            "done" => self.term.ok(step, step_running(name, self.own.is_some())),
            "skipped" => self.term.ok(step, "nothing to do"),
            _ => self.term.fail(step, "failed"),
        }
        self.drawn.push(name.to_owned());
    }

    fn event(&mut self, event: &Value) {
        let field = |k: &str| event.get(k).and_then(Value::as_str).unwrap_or_default();
        match field("type") {
            "step" => {
                let step = event.get("step").cloned().unwrap_or(Value::Null);
                let name = step
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                let state = step
                    .get("state")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                match state {
                    "running" if !self.drawn.contains(&name) => {
                        if let Some((previous, step)) = self.running.take() {
                            // A step that never said it ended: it ended when the next began.
                            self.term
                                .ok(step, step_running(&previous, self.own.is_some()));
                            self.drawn.push(previous);
                        }
                        let step = self
                            .term
                            .step(step_label(&name), step_running(&name, self.own.is_some()));
                        self.running = Some((name, step));
                    }
                    "done" | "skipped" | "failed" => self.close(&name, state),
                    _ => {}
                }
            }
            "log" => {
                let line = field("line").to_owned();
                self.term
                    .event(&json!({ "event": "log", "step": field("step"), "line": line }));
                if self.verbose {
                    self.term
                        .line(&format!("    {}", self.term.paint().dim(&line)));
                }
                self.logs.push(line);
            }
            "state" => {
                self.term
                    .event(&json!({ "event": "state", "state": field("state") }));
            }
            _ => {}
        }
    }

    /// Ends a step left running (the deploy stopped on it).
    fn stop(&mut self, ok: bool) {
        if let Some((name, step)) = self.running.take() {
            if ok {
                self.term.ok(step, step_running(&name, self.own.is_some()));
            } else {
                self.term.fail(step, "stopped");
            }
        }
    }
}

/// The seal of this computer on the statement Forgeron Cloud built (role publisher).
pub(crate) fn publisher_seal(cloud: &Cloud, statement: &str) -> Result<Value, Failure> {
    let payload = STANDARD.decode(statement).map_err(|e| {
        Failure::new(Finding::error(
            codes::CLOUD_REFUSED,
            format!("The statement to seal is not base64: {e}"),
        ))
    })?;
    let mut message = format!("DSSEv1 {} {IN_TOTO} {} ", IN_TOTO.len(), payload.len()).into_bytes();
    message.extend_from_slice(&payload);
    let (device, sig) =
        sf_identity::sign_with_device(&cloud.settings, &cloud.client, &message, sf_identity::now())
            .map_err(failure)?;
    Ok(json!({
        "entry": {
            "role": "publisher",
            "mediaType": SIGSTORE_BUNDLE,
            "verificationMaterial": { "publicKey": { "hint": device }, "tlogEntries": [] },
            "dsseEnvelope": {
                "payload": statement,
                "payloadType": IN_TOTO,
                "signatures": [{ "sig": sig, "keyid": device }],
            },
        }
    }))
}

/// The finding of a deploy that ended without going live.
fn deploy_failure(deploy: &Value, logs: &[String]) -> Failure {
    let error = deploy.get("error");
    let code = error
        .and_then(|e| e.get("code"))
        .and_then(Value::as_str)
        .unwrap_or(codes::CLOUD_REFUSED);
    let message = error
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .unwrap_or("The deploy stopped.");
    let mut finding = Finding::error(code, message);
    for line in logs.iter().rev().take(10).rev() {
        finding = finding.note(line.clone());
    }
    Failure::new(finding)
}

pub(crate) fn uploads(
    cloud: &Cloud,
    files: &[SourceFile],
    missing: &[String],
) -> Result<u64, Failure> {
    let mut sent = 0_u64;
    let mut done: Vec<&str> = Vec::new();
    for file in files {
        if !missing.contains(&file.digest) || done.contains(&file.digest.as_str()) {
            continue;
        }
        let bytes = std::fs::read(&file.absolute).map_err(|e| Failure::io(&file.absolute, &e))?;
        let (status, body) = cloud.raw(
            "PUT",
            &format!("/v1/blobs/{}", file.digest),
            &bytes,
            "application/octet-stream",
        )?;
        answer(status, &body)?;
        sent = sent.saturating_add(file.size);
        done.push(&file.digest);
    }
    Ok(sent)
}

pub(crate) fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

pub fn run(term: &Term, args: &DeployArgs, verbose: bool) -> Result<Exit, Failure> {
    let dir = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let mut project = Project::find(&dir)?;
    let cloud = Cloud::new()?;
    let to = instance::target(
        &cloud,
        args.org.as_deref(),
        &args.instance,
        Some(&project.root),
    )?;
    let org = &to.address;
    cloud.own(term, &mut project)?;
    term.header(
        "deploy",
        &format!("{} → {org}", project.id),
        json!({ "app": project.id, "organization": to.organization, "instance": org, "dev": args.dev }),
    );
    if args.dev {
        return dev(term, &cloud, &to, project, args, verbose);
    }

    let step = term.step("Upload", "the files Forgeron Cloud does not have");
    let (files, skipped) = source_files(&project.root)?;
    let Some(lockfile) = LOCKFILES
        .iter()
        .find(|l| files.iter().any(|f| f.path == **l))
        .map(|l| (*l).to_owned())
    else {
        term.fail(step, "no lockfile");
        return Err(Failure::new(
            Finding::error(
                codes::NO_LOCKFILE,
                "The project has no lockfile: a deploy installs exactly it.",
            )
            .help("run `bun install` and keep bun.lock"),
        ));
    };
    let total: u64 = files.iter().map(|f| f.size).sum();
    if files.len() > MAX_FILES || total > MAX_BYTES {
        term.fail(step, "too large");
        return Err(Failure::new(Finding::error(
            codes::SOURCE_TOO_LARGE,
            format!(
                "The source is {} in {} files: a deploy takes 200 MB and 20,000 files at most.",
                human_bytes(total),
                files.len()
            ),
        )));
    }
    let listed: Vec<Value> = files
        .iter()
        .map(|f| json!({ "path": f.path, "size": f.size, "digest": f.digest }))
        .collect();
    let mut request = json!({
        "format": "stackforge.deploy-request/1",
        "organization": to.organization,
        "app": project.id,
        "from": { "kind": "source", "files": listed, "lockfile": lockfile, "distribution": "internal" },
        "cli": { "version": crate::cli::VERSION },
    });
    if let Some(digest) = &args.built
        && let Some(from) = request.get_mut("from").and_then(Value::as_object_mut)
    {
        from.insert("built".to_owned(), json!({ "digest": digest }));
    }
    if let (Some(message), Some(map)) = (&args.message, request.as_object_mut()) {
        map.insert("message".to_owned(), json!(message));
    }
    let created = cloud.post(
        &format!("/v1/orgs/{org}/apps/{}/deploys", project.id),
        &request,
    );
    let created =
        match created.and_then(|(status, value)| answer(status, value.to_string().as_bytes())) {
            Ok(created) => created,
            Err(error) => {
                term.fail(step, "refused");
                return Err(error);
            }
        };
    let id = created
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let mut sent = uploads(&cloud, &files, &strings(created.get("missing")))?;
    let mut started = cloud.post(&format!("/v1/deploys/{id}/start"), &json!({}))?;
    if started.0 == 409
        && started.1.pointer("/error/code").and_then(Value::as_str) == Some(codes::NOT_UPLOADED)
    {
        // A file went missing between the two calls: once more.
        sent = sent.saturating_add(uploads(&cloud, &files, &strings(started.1.get("missing")))?);
        started = cloud.post(&format!("/v1/deploys/{id}/start"), &json!({}))?;
    }
    if let Err(error) = answer(started.0, started.1.to_string().as_bytes()) {
        term.fail(step, "not started");
        return Err(error);
    }
    term.ok(
        step,
        &format!(
            "{} files, {} ({} sent)",
            files.len(),
            human_bytes(total),
            human_bytes(sent)
        ),
    );
    if !skipped.is_empty() {
        term.line(&format!(
            "    {}",
            term.paint().dim(&format!(
                "left out (names a deploy cannot carry): {}",
                skipped.join(", ")
            ))
        ));
    }

    follow(
        term,
        &cloud,
        &id,
        org,
        &project.id,
        &args.confirm_migrations,
        Drawing::new(term, verbose),
    )
}

/// `stackforge deploy --dev`: the bundle is built here and goes up whole. Forgeron Cloud reads
/// it and writes its statement; this computer's seal is the only one.
fn dev(
    term: &Term,
    cloud: &Cloud,
    to: &Target,
    mut project: Project,
    args: &DeployArgs,
    verbose: bool,
) -> Result<Exit, Failure> {
    let org = &to.address;
    project.version = dev_version(&project.version, sf_identity::now().timestamp());
    let out = build::default_out(&project).with_file_name("dev.sfb");
    let packed = match build::make(term, &project, &out, true)? {
        Made::Bundle(packed) => packed,
        Made::Refused(exit) => return Ok(exit),
    };

    let step = term.step("Upload", "the bundle");
    let archive = std::fs::read(&out).map_err(|e| Failure::io(&out, &e))?;
    let hex: String = Sha256::digest(&archive)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let file = SourceFile {
        path: "dev.sfb".to_owned(),
        size: packed.bytes,
        digest: format!("sha256:{hex}"),
        absolute: out,
    };
    let mut request = json!({
        "format": "stackforge.deploy-request/1",
        "organization": to.organization,
        "app": project.id,
        "from": {
            "kind": "bundle",
            "bundle": { "digest": file.digest, "size": file.size },
            "distribution": "development",
        },
        "cli": { "version": crate::cli::VERSION },
    });
    if let (Some(message), Some(map)) = (&args.message, request.as_object_mut()) {
        map.insert("message".to_owned(), json!(message));
    }
    let started = cloud
        .post_ok(
            &format!("/v1/orgs/{org}/apps/{}/deploys", project.id),
            &request,
        )
        .and_then(|created| {
            let id = created
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            uploads(
                cloud,
                std::slice::from_ref(&file),
                &strings(created.get("missing")),
            )?;
            cloud.post_ok(&format!("/v1/deploys/{id}/start"), &json!({}))?;
            Ok(id)
        });
    let id = match started {
        Ok(id) => id,
        Err(error) => {
            term.fail(step, "refused");
            return Err(error);
        }
    };
    term.ok(step, &human_bytes(file.size));
    let own = OwnBuild {
        digest: &packed.digest,
        organization: &to.organization,
        app: &project.id,
        version: &project.version,
    };
    let mut drawing = Drawing::new(term, verbose);
    drawing.own = Some(&own);
    // Done here already: nothing of them happens in the cloud.
    for step in ["install-deps", "analyze", "build"] {
        drawing.drawn.push(step.to_owned());
    }
    follow(
        term,
        cloud,
        &id,
        org,
        &project.id,
        &args.confirm_migrations,
        drawing,
    )
}

/// The number of a development version: before the version it prepares, after the ones already
/// tried. `at` is in seconds.
fn dev_version(version: &str, at: i64) -> String {
    let core = version.split('+').next().unwrap_or(version);
    let separator = if core.contains('-') { '.' } else { '-' };
    format!("{core}{separator}dev.{at}")
}

/// The bundle this computer built, which nothing else checked.
struct OwnBuild<'a> {
    digest: &'a str,
    organization: &'a str,
    app: &'a str,
    version: &'a str,
}

impl OwnBuild<'_> {
    /// Whether `statement` (base64) speaks of this bundle and of nothing more than a trial:
    /// this computer's seal is the only one on it, so it reads what it signs.
    fn says(&self, statement: &str) -> bool {
        let Some(said) = STANDARD
            .decode(statement)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        else {
            return false;
        };
        let field = |path: &str| said.pointer(path).and_then(Value::as_str);
        let one = said
            .get("subject")
            .and_then(Value::as_array)
            .is_some_and(|s| s.len() == 1);
        one && field("/subject/0/digest/sha256") == self.digest.strip_prefix("sha256:")
            && field("/predicate/distribution") == Some("development")
            && field("/predicate/signedFor") == Some(self.organization)
            && field("/predicate/app/id") == Some(self.app)
            && field("/predicate/app/version") == Some(self.version)
    }
}

/// Follows a deploy to its end, sealing and confirming on the way.
fn follow(
    term: &Term,
    cloud: &Cloud,
    id: &str,
    org: &str,
    app: &str,
    accepted: &[String],
    mut drawing: Drawing<'_>,
) -> Result<Exit, Failure> {
    let own = drawing.own;
    let mut after = 0_u64;
    let mut sealed = false;
    let mut confirmed = false;
    let since = Instant::now();
    loop {
        let (status, body) = cloud.raw(
            "GET",
            &format!("/v1/deploys/{id}/events?after={after}"),
            &[],
            "application/json",
        )?;
        if !(200..300).contains(&status) {
            drawing.stop(false);
            return Err(answer(status, &body)
                .err()
                .unwrap_or_else(|| Failure::bug("no error")));
        }
        for line in String::from_utf8_lossy(&body).lines() {
            let Ok(event) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            after = event.get("seq").and_then(Value::as_u64).unwrap_or(after);
            drawing.event(&event);
        }
        let deploy = cloud.get(&format!("/v1/deploys/{id}"))?;
        let state = deploy
            .get("state")
            .and_then(Value::as_str)
            .unwrap_or_default();
        match state {
            "waiting-seal" if !sealed => {
                let statement = deploy
                    .pointer("/needs/seal/statement")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                if own.is_some_and(|own| !own.says(statement)) {
                    drawing.stop(false);
                    let _cancelled = cloud.post(&format!("/v1/deploys/{id}/cancel"), &json!({}));
                    return Err(Failure::new(Finding::error(
                        codes::OTHER_STATEMENT,
                        "Forgeron Cloud asked to seal something else than the bundle built here.",
                    )));
                }
                let seal = publisher_seal(cloud, statement)?;
                cloud.post_ok(&format!("/v1/deploys/{id}/seal"), &seal)?;
                sealed = true;
                continue;
            }
            "waiting-confirmation" if !confirmed => {
                let wanted: Vec<String> = deploy
                    .pointer("/needs/confirm/migrations")
                    .and_then(Value::as_array)
                    .map(|m| {
                        m.iter()
                            .filter_map(|m| m.get("name").and_then(Value::as_str))
                            .map(str::to_owned)
                            .collect()
                    })
                    .unwrap_or_default();
                let missing: Vec<&String> =
                    wanted.iter().filter(|w| !accepted.contains(w)).collect();
                if missing.is_empty() {
                    cloud.post_ok(
                        &format!("/v1/deploys/{id}/confirm"),
                        &json!({ "migrations": wanted }),
                    )?;
                    confirmed = true;
                    continue;
                }
                drawing.stop(true);
                let mut finding = Finding::error(
                    codes::CONFIRM_MIGRATIONS,
                    if own.is_some() {
                        "A new migration of a development version needs your confirmation."
                    } else {
                        "A destructive migration needs your confirmation."
                    },
                );
                for name in &missing {
                    finding = finding.note(if own.is_some() {
                        format!("{name} runs on the live data, and Forgeron did not check it")
                    } else {
                        format!("{name} removes data that cannot come back")
                    });
                }
                let flags: Vec<String> = missing
                    .iter()
                    .map(|m| format!("--confirm-migrations {m}"))
                    .collect();
                finding = finding.help(format!("run it again with {}", flags.join(" ")));
                let _cancelled = cloud.post(&format!("/v1/deploys/{id}/cancel"), &json!({}));
                return Err(Failure::new(finding));
            }
            "waiting-approval" => {
                drawing.stop(true);
                let url = deploy
                    .pointer("/needs/approval/url")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let added = strings(deploy.pointer("/needs/approval/added"));
                term.line("");
                term.diagnostic(
                    &Finding::new(codes::NEEDS_APPROVAL, sf_diagnostics::Severity::Info, "This version asks for more access: an admin of the Organization must approve it.")
                        .note(format!("it adds: {}", added.join(", "))),
                    None,
                );
                term.link("Approve", url);
                return Ok(term.end(Exit::Waiting, json!({ "deploy": deploy })));
            }
            "live" => {
                drawing.stop(true);
                let status = cloud.get(&format!("/v1/orgs/{org}/apps/{}", app))?;
                let address = status
                    .get("address")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                let version = deploy
                    .get("version")
                    .and_then(Value::as_str)
                    .unwrap_or_default();
                term.line("");
                term.line(&format!(
                    "  {} {} is live in {org}",
                    term.paint().green("●"),
                    term.paint().bold(&format!("{} {version}", app))
                ));
                if own.is_some() {
                    term.line(&format!(
                        "  {}",
                        term.paint()
                            .dim("A development version: it runs for 7 days at most.")
                    ));
                }
                term.link("App", address);
                return Ok(term.end(Exit::Done, json!({ "deploy": deploy, "address": address })));
            }
            "failed" | "cancelled" | "superseded" => {
                drawing.stop(false);
                return Err(deploy_failure(&deploy, &drawing.logs));
            }
            _ => {}
        }
        if since.elapsed() > FOLLOW_FOR {
            drawing.stop(false);
            return Err(Failure::new(
                Finding::error(
                    codes::CLOUD_UNREACHABLE,
                    "The deploy takes longer than 30 minutes: it goes on in Forgeron Cloud.",
                )
                .help(format!(
                    "see where it is with `stackforge status --org {org}`"
                )),
            ));
        }
        std::thread::sleep(POLL);
    }
}

/// `stackforge promote`: the version live in one instance, as it is sealed, in another.
pub fn promote(term: &Term, args: &PromoteArgs) -> Result<Exit, Failure> {
    let dir = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let app = match &args.app {
        Some(app) => app.clone(),
        None => Project::find(&dir)?.id,
    };
    let cloud = Cloud::new()?;
    let org = cloud.organization(args.org.org.as_deref())?;
    let at = |instance: &str| Target::new(&org, instance).address;
    let (from, to) = (at(&args.from), at(&args.to));
    term.header(
        "promote",
        &format!("{app}: {from} → {to}"),
        json!({ "app": app, "organization": org, "from": from, "to": to }),
    );
    let deploy = cloud.post_ok(
        &format!("/v1/orgs/{to}/apps/{app}/promotions"),
        &json!({ "from": from }),
    )?;
    let id = deploy.get("id").and_then(Value::as_str).unwrap_or_default();
    let mut drawing = Drawing::new(term, false);
    // Done where it was first deployed.
    for step in ["install-deps", "analyze", "build", "seal"] {
        drawing.drawn.push(step.to_owned());
    }
    follow(
        term,
        &cloud,
        id,
        &to,
        &app,
        &args.confirm_migrations,
        drawing,
    )
}

pub fn rollback(term: &Term, args: &RollbackArgs) -> Result<Exit, Failure> {
    let dir = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let project = Project::find(&dir)?;
    let cloud = Cloud::new()?;
    let to = instance::target(
        &cloud,
        args.org.as_deref(),
        &args.instance,
        Some(&project.root),
    )?;
    let org = &to.address;
    term.header(
        "rollback",
        &format!("{} → {}", project.id, args.version),
        json!({ "app": project.id, "organization": to.organization, "instance": org, "to": args.version }),
    );
    let step = term.step("Rollback", &format!("to {}, no rebuild", args.version));
    let restore = if args.restore_data {
        "before-migration"
    } else {
        "none"
    };
    let (status, deploy) = cloud.post(
        &format!("/v1/orgs/{org}/apps/{}/rollbacks", project.id),
        &json!({ "to": args.version, "restore": restore }),
    )?;
    if deploy.get("state").and_then(Value::as_str) != Some("live") {
        term.fail(step, "refused");
        if deploy.get("error").is_none() {
            return Err(answer(status, deploy.to_string().as_bytes())
                .err()
                .unwrap_or_else(|| Failure::bug("no error")));
        }
        let mut failure = deploy_failure(&deploy, &[]);
        if failure.finding.code.as_deref() == Some(codes::ROLLBACK_RESTORE) {
            failure.finding = Box::new(
                (*failure.finding)
                    .clone()
                    .help("pass --restore-data to accept losing what was written since"),
            );
        }
        return Err(failure);
    }
    term.ok(step, &format!("{} is live again", args.version));
    let app = cloud.get(&format!("/v1/orgs/{org}/apps/{}", project.id))?;
    if let Some(address) = app.get("address").and_then(Value::as_str) {
        term.link("App", address);
    }
    Ok(term.end(Exit::Done, json!({ "deploy": deploy })))
}

pub fn status(term: &Term, args: &StatusArgs) -> Result<Exit, Failure> {
    let dir = args.dir.clone().unwrap_or_else(|| PathBuf::from("."));
    let project = Project::find(&dir)?;
    let cloud = Cloud::new()?;
    let to = instance::target(
        &cloud,
        args.org.as_deref(),
        &args.instance,
        Some(&project.root),
    )?;
    let org = &to.address;
    let app = cloud.get(&format!("/v1/orgs/{org}/apps/{}", project.id))?;
    term.header(
        "status",
        &format!("{} in {org}", project.id),
        json!({ "app": project.id, "organization": to.organization, "instance": org }),
    );
    let version = |v: Option<&Value>| {
        v.and_then(|v| v.get("version"))
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    let p = term.paint();
    let mut rows: BTreeMap<u8, (String, String)> = BTreeMap::new();
    rows.insert(
        0,
        (
            "Live".to_owned(),
            version(app.get("live")).map_or_else(|| p.dim("nothing deployed yet"), |v| p.green(&v)),
        ),
    );
    if let Some(waiting) = version(app.get("waiting")) {
        rows.insert(
            1,
            (
                "Waiting".to_owned(),
                p.yellow(&format!("{waiting}, for an admin's approval")),
            ),
        );
    }
    let kept: Vec<String> = app
        .get("kept")
        .and_then(Value::as_array)
        .map(|k| k.iter().filter_map(|r| version(Some(r))).collect())
        .unwrap_or_default();
    if !kept.is_empty() {
        rows.insert(2, ("Kept".to_owned(), kept.join(", ")));
    }
    for (label, value) in rows.values() {
        term.line(&format!("  {}{value}", sf_term::pad(label, 12)));
    }
    if let Some(address) = app.get("address").and_then(Value::as_str) {
        term.link("App", address);
    }
    if let Some(back) = kept.first() {
        term.next(
            &format!("stackforge rollback {back}"),
            "goes back without a rebuild",
        );
    }
    Ok(term.end(Exit::Done, json!({ "status": app })))
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;
    use serde_json::json;

    use super::{OwnBuild, dev_version, sendable, source_files};

    #[test]
    fn a_development_version_comes_before_the_one_it_prepares() {
        assert_eq!(dev_version("0.2.0", 1_798_126_286), "0.2.0-dev.1798126286");
        assert_eq!(dev_version("1.0.0-rc.1+ci.7", 5), "1.0.0-rc.1.dev.5");
    }

    #[test]
    fn seals_only_the_statement_of_the_bundle_built_here() {
        let digest = format!("sha256:{}", "a".repeat(64));
        let own = OwnBuild {
            digest: &digest,
            organization: "moreau",
            app: "lea.notes",
            version: "0.2.0-dev.5",
        };
        let said = json!({
            "subject": [{ "name": "bundle.json", "digest": { "sha256": "a".repeat(64) } }],
            "predicate": {
                "app": { "id": "lea.notes", "version": "0.2.0-dev.5" },
                "distribution": "development",
                "signedFor": "moreau",
            },
        });
        let says =
            |statement: &serde_json::Value| own.says(&STANDARD.encode(statement.to_string()));
        assert!(says(&said));
        for (path, other) in [
            ("/subject/0/digest/sha256", "b".repeat(64)),
            ("/predicate/distribution", "internal".to_owned()),
            ("/predicate/signedFor", "eve".to_owned()),
            ("/predicate/app/id", "lea.crm".to_owned()),
        ] {
            let mut changed = said.clone();
            *changed.pointer_mut(path).unwrap() = json!(other);
            assert!(!says(&changed), "{path}");
        }
        assert!(!own.says("not base64"));
    }

    #[test]
    fn lists_the_project_but_hidden_files_and_dependencies() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (path, text) in [
            ("app.ts", "app({ id: \"lea.notes\" })"),
            ("package.json", "{}"),
            ("bun.lock", "{}"),
            ("modules/notes/notes.ts", "export {}"),
            (".env", "SECRET=1"),
            (".git/config", "[core]"),
            ("modules/.cache/x", "x"),
            ("node_modules/zod/index.js", "x"),
            ("my notes.txt", "a space"),
        ] {
            let file = root.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        }
        let (files, skipped) = source_files(root).unwrap();
        let paths: Vec<&str> = files.iter().map(|f| f.path.as_str()).collect();
        assert_eq!(
            paths,
            [
                "app.ts",
                "bun.lock",
                "modules/notes/notes.ts",
                "package.json"
            ]
        );
        assert_eq!(skipped, ["my notes.txt"]);
        let app = files.first().unwrap();
        assert_eq!(app.size, 24);
        assert_eq!(app.digest.len(), "sha256:".len() + 64);
    }

    #[test]
    fn only_names_a_deploy_can_carry() {
        assert!(sendable("app.ts"));
        assert!(sendable("@scope"));
        assert!(!sendable(".env"));
        assert!(!sendable("a b"));
        assert!(!sendable(""));
    }
}
