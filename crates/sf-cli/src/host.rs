//! `stackforge host`: an Organization's own server. `init` prepares it, `start` runs it, and the
//! other commands talk to the running server through its admin socket, with the token only its
//! account can read.

use std::io::{Read as _, Write as _};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Value, json};
use sf_core::exit::Exit;
use sf_diagnostics::Finding;
use sf_serve::acme::CertEvent;
use sf_serve::backup::{self, BackupError, BackupEvent};
use sf_serve::dev::DevEvent;
use sf_serve::revoke::{Flagged, RevocationEvent};
use sf_serve::serve::{ServeEvent, serve};
use sf_serve::server::ServerEvent;
use sf_serve::smtp::MailEvent;
use sf_term::Term;

use crate::cli::{
    HostAppArgs, HostArgs, HostCommand, HostHeldMailsArgs, HostInitArgs, HostInstallArgs,
    HostInviteArgs, HostPauseArgs, HostRemoveArgs, HostRestoreArgs, HostRevocationsArgs,
    HostRollbackArgs,
};
use crate::codes;
use crate::failure::Failure;
use crate::hostfile::{self, Fresh, FreshMail, HostFile, HttpsMode};
use crate::seal;

pub fn run(term: &Term, args: &HostArgs) -> Result<Exit, Failure> {
    let path = &args.config;
    match &args.command {
        HostCommand::Init(init) => self::init(term, path, init),
        HostCommand::Start => start(term, path),
        HostCommand::Status => status(term, &Socket::of(path)?),
        HostCommand::Install(install) => self::install(term, path, install),
        HostCommand::Approve(app) => {
            let socket = Socket::of(path)?;
            decide(term, &socket, app, "approve")
        }
        HostCommand::Decline(app) => {
            let socket = Socket::of(path)?;
            decide(term, &socket, app, "decline")
        }
        HostCommand::Rollback(back) => rollback(term, &Socket::of(path)?, back),
        HostCommand::Pause(app) => pause(term, &Socket::of(path)?, app, true),
        HostCommand::Resume(app) => pause(term, &Socket::of(path)?, app, false),
        HostCommand::HeldMails(args) => held_mails(term, &Socket::of(path)?, args),
        HostCommand::Remove(args) => remove(term, &Socket::of(path)?, args),
        HostCommand::Removed => removed(term, &Socket::of(path)?),
        HostCommand::AuditRetention(keep) => {
            let socket = Socket::of(path)?;
            crate::retention::audit(term, keep, |set| match set {
                Some(set) => socket.json("POST", "/v1/audit", set),
                None => socket.json("GET", "/v1/audit", &Value::Null),
            })
        }
        HostCommand::Agreements => {
            let all = Socket::of(path)?.json("GET", "/v1/agreements", &Value::Null)?;
            Ok(crate::agreements::show(term, &all))
        }
        HostCommand::Agree(agree) => {
            let all = Socket::of(path)?.json("POST", "/v1/agreements", &agree.request())?;
            Ok(crate::agreements::show(term, &all))
        }
        HostCommand::EndAgreement(of) => {
            let all = Socket::of(path)?.json("POST", "/v1/agreements", &of.end())?;
            Ok(crate::agreements::show(term, &all))
        }
        HostCommand::Holds => {
            let held = Socket::of(path)?.json("GET", "/v1/holds", &Value::Null)?;
            Ok(crate::holds::show(term, &held))
        }
        HostCommand::Hold(hold) => {
            let held = Socket::of(path)?.json("POST", "/v1/holds", &hold.request())?;
            Ok(crate::holds::show(term, &held))
        }
        HostCommand::EndHold(of) => {
            let held = Socket::of(path)?.json("POST", "/v1/holds", &of.request(None))?;
            Ok(crate::holds::show(term, &held))
        }
        HostCommand::ExportPerson(of) => {
            let copy = format!("{}?copy=1", person_path(&of.person));
            let found = Socket::of(path)?.json("GET", &copy, &Value::Null)?;
            crate::person::save(term, of, &found)
        }
        HostCommand::ErasePerson(of) => {
            let (socket, path) = (Socket::of(path)?, person_path(&of.person));
            if !of.confirmed() {
                let plan = socket.json("GET", &path, &Value::Null)?;
                return Err(crate::person::plan(of, &plan));
            }
            let done = socket.json("POST", &path, &json!({ "force": of.force }))?;
            crate::person::erased(term, of, &done)
        }
        HostCommand::Retention(args) => {
            let (socket, path) = (
                Socket::of(path)?,
                format!("/v1/apps/{}/retention", args.app.app),
            );
            crate::retention::run(term, &args.app.app, &args.keep, |set| match set {
                Some(set) => socket.json("POST", &path, set),
                None => socket.json("GET", &path, &Value::Null),
            })
        }
        HostCommand::PutBack(app) => put_back(term, &Socket::of(path)?, app),
        HostCommand::Invite(invite) => self::invite(term, &Socket::of(path)?, invite),
        HostCommand::Backup => back_up(term, path),
        HostCommand::Restore(args) => restore(term, path, args),
        HostCommand::Revocations(args) => revocations(term, &Socket::of(path)?, args),
    }
}

/// Makes the server's folders, identity, trust root and file.
fn init(term: &Term, path: &Path, args: &HostInitArgs) -> Result<Exit, Failure> {
    if path.exists() {
        return Err(Failure::new(
            Finding::error(
                codes::FOLDER_NOT_EMPTY,
                format!("{} exists: this server is already made.", path.display()),
            )
            .help("change the file, then restart the server"),
        ));
    }
    let given = (args.cert.is_some(), args.key.is_some());
    if args.https == HttpsMode::Files && given != (true, true) {
        return Err(Failure::new(Finding::error(
            codes::USAGE,
            "--https files needs --cert and --key.",
        )));
    }
    let slug = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    if !slug(&args.org) {
        return Err(Failure::new(
            Finding::error(
                codes::BAD_NAME,
                format!("`{}` cannot be an Organization's handle.", args.org),
            )
            .help("lowercase letters, digits and `-`: acme"),
        ));
    }
    let absolute = |p: &Path| std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let path = absolute(path);
    let folder = path.parent().unwrap_or(Path::new("/")).to_path_buf();
    let state = absolute(&args.state);
    term.header(
        "host init",
        &format!("{} · {}", args.name, args.domain),
        json!({ "organization": args.org, "domain": args.domain }),
    );
    let io = |p: &Path, e: std::io::Error| Failure::io(p, &e);
    std::fs::create_dir_all(&folder).map_err(|e| io(&folder, e))?;
    // Tried before any key is drawn: a server made by half could not be made again.
    let trial = folder.join(".stackforge-init");
    sf_serve::private::write(&trial, b"").map_err(|e| io(&folder, e))?;
    std::fs::remove_file(&trial).map_err(|e| io(&trial, e))?;
    sf_serve::private::folder(&state).map_err(|e| io(&state, e))?;

    let instance = seal::new_id("inst")?;
    // The instance's own key (C9): bound to its id, never to its place.
    let key = state.join("keys/instance.key");
    sf_host::InstanceKey::load_or_create(&key)
        .map_err(|e| Failure::new(Finding::error(codes::IO, e.to_string())))?;
    let token: String = seal::random::<32>()?
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let token_file = state.join("admin.token");
    sf_serve::private::write(&token_file, token.as_bytes()).map_err(|e| io(&token_file, e))?;

    let (root, keys) = match &args.root {
        Some(root) => (absolute(root), None),
        None => {
            let dir = state.join("trust");
            let keys = seal::init_root(&args.org, &dir, args.with.as_deref())?;
            (keys.root(), Some(dir))
        }
    };
    // Beside the file, not in the state folder: a backup never holds the key that opens it.
    let recovery = folder.join("recovery.key");
    let recovery_key = if recovery.exists() {
        hostfile::recovery_key(&recovery)?
    } else {
        let key = backup::RecoveryKey::draw()
            .map_err(|e| Failure::bug(format!("no random bytes: {e}")))?;
        sf_serve::private::write(&recovery, format!("{}\n", key.text()).as_bytes())
            .map_err(|e| io(&recovery, e))?;
        key
    };
    let password = folder.join("smtp.password");
    if args.smtp.is_some() && !password.exists() {
        sf_serve::private::write(&password, b"").map_err(|e| io(&password, e))?;
    }
    let default_from = format!("apps@{}", args.domain);
    let (cert, private) = (
        args.cert.as_deref().map(absolute),
        args.key.as_deref().map(absolute),
    );
    let text = hostfile::write(&Fresh {
        instance: &instance,
        instance_name: args.instance_name.as_deref().unwrap_or(&args.name),
        handle: &args.org,
        name: &args.name,
        admin: &args.admin,
        domain: &args.domain,
        state: &state,
        https: args.https,
        cert: cert.as_deref(),
        key: private.as_deref(),
        mail: args.smtp.as_deref().map(|host| FreshMail {
            host,
            user: args.smtp_user.as_deref(),
            from: args.smtp_from.as_deref().unwrap_or(&default_from),
            password_file: &password,
        }),
        root: &root,
        keys: keys.as_deref(),
        recovery: &recovery,
        backups: &state.join("backups"),
    });
    std::fs::write(&path, text).map_err(|e| io(&path, e))?;

    term.line(&format!("  Server  {}", path.display()));
    term.line(&format!("  Data    {}", state.display()));
    term.line("");
    if args.https != HttpsMode::Proxy {
        term.line(&format!(
            "  Point *.{} to this machine, and open ports 80 and 443.",
            args.domain
        ));
    }
    if args.smtp.is_some() {
        term.line(&format!(
            "  Write your mail provider's password in {}.",
            password.display()
        ));
    } else {
        term.line("  Give it a mail provider ([mail]): sign-in codes leave by mail.");
    }
    if keys.is_some() {
        term.line(&format!(
            "  Keep a copy of {}: its keys seal your apps.",
            state.join("trust").display()
        ));
    }
    term.line("");
    term.line("  Recovery key, which opens the backups. Keep it away from this machine:");
    term.line(&format!("  {}", recovery_key.text()));
    term.line("");
    term.next("stackforge host start", "runs the server");
    Ok(term.end(
        Exit::Done,
        json!({
            "config": path.display().to_string(),
            "state": state.display().to_string(),
            "instance": instance,
            "root": root.display().to_string(),
            "recovery_key_file": recovery.display().to_string(),
        }),
    ))
}

/// Runs the server until it is told to stop (Ctrl+C, SIGTERM).
fn start(term: &Term, path: &Path) -> Result<Exit, Failure> {
    let file = HostFile::read(path)?;
    let js = match &file.server.js_runtime {
        Some(path) => path.clone(),
        None => crate::runtime::bun()?,
    };
    let config = file.serve(path, js)?;
    let without_backup = file.backup.is_none();
    let without_mail = config.server.as_ref().is_none_or(|s| s.mail.is_none());
    // Asked to stop while it starts, it stops once started.
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    ctrlc::set_handler(move || flag.store(true, Ordering::Relaxed))
        .map_err(|e| Failure::bug(format!("cannot catch signals: {e}")))?;

    term.header(
        "host",
        &format!(
            "{} · {} · {}",
            file.organization.name, file.instance.name, file.server.domain
        ),
        json!({ "organization": file.organization.handle, "instance": file.instance.id }),
    );
    let printer = Printer(Term::new(term.mode()));
    let server = serve(config, move |event| printer.event(event)).map_err(|error| {
        Failure::new(Finding::error(
            codes::RUNTIME_FAILED,
            format!("The server could not start: {error}"),
        ))
    })?;
    if without_mail {
        term.log(
            "No mail provider ([mail]): sign-in codes and invitations stay in outbox/.",
            json!({ "kind": "warning", "message": "no mail provider" }),
        );
    }
    if without_backup {
        term.log(
            "No [backup] in the server's file: nothing is backed up.",
            json!({ "kind": "warning", "message": "no backup" }),
        );
    }
    let org = server
        .org()
        .ok_or_else(|| Failure::bug("the server has no Organization"))?;
    crate::serve::first_admin(org, &file.organization.admin)?;
    term.log(
        &format!("ready on {}", server.url()),
        json!({ "kind": "ready", "url": server.url() }),
    );
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(200));
    }
    term.log("stopping", json!({ "kind": "stopping" }));
    server.shutdown();
    Ok(term.end(Exit::Done, json!({})))
}

/// The server's log: what an operator acts on. Never a mail's text, a code or an address.
struct Printer(Term);

impl Printer {
    fn event(&self, event: ServeEvent) {
        let say = |text: &str, fields: Value| self.0.log(text, fields);
        let p = self.0.paint();
        match event {
            ServeEvent::App { app, event } => match event {
                DevEvent::AppLog { line, .. } => say(
                    &format!("{} {}", p.cyan(&app), p.dim(&line)),
                    json!({ "kind": "app", "app": app, "line": line }),
                ),
                DevEvent::Warning { message } => say(
                    &format!("{} {} {message}", p.yellow("▲"), p.cyan(&app)),
                    json!({ "kind": "warning", "app": app, "message": message }),
                ),
                DevEvent::Served {
                    method,
                    path,
                    status,
                    ms,
                } if status >= 500 => say(
                    &format!(
                        "{} {} {method} {path}",
                        p.red(&status.to_string()),
                        p.cyan(&app)
                    ),
                    json!({ "kind": "request", "app": app, "method": method, "path": path, "status": status, "ms": ms.round() }),
                ),
                DevEvent::Migrated { database, name } => say(
                    &format!("{} migrated {database}: {name}", p.cyan(&app)),
                    json!({ "kind": "migrated", "app": app, "database": database, "migration": name }),
                ),
                _ => {}
            },
            ServeEvent::AppStopped { app, reason } => {
                let reason = format!("{reason:?}");
                say(
                    &format!("{} stopped ({reason})", p.cyan(&app)),
                    json!({ "kind": "app_stopped", "app": app, "reason": reason }),
                );
            }
            ServeEvent::Integrity {
                status, reasons, ..
            } => say(
                &format!("runtime: {status}"),
                json!({ "kind": "integrity", "status": status, "reasons": reasons }),
            ),
            ServeEvent::Server(ServerEvent::Certificate(CertEvent::Issued { name, .. })) => say(
                &format!("certificate for {name}"),
                json!({ "kind": "certificate", "name": name }),
            ),
            ServeEvent::Server(ServerEvent::Certificate(CertEvent::Failed {
                name,
                error,
                retry_in,
            })) => say(
                &format!("{} no certificate for {name}: {error}", p.yellow("▲")),
                json!({ "kind": "certificate_failed", "name": name, "error": error, "retry_in": retry_in }),
            ),
            ServeEvent::Server(ServerEvent::Mail(mail)) => match mail {
                MailEvent::Sent { id, app, .. } => {
                    say(
                        "mail sent",
                        json!({ "kind": "mail_sent", "id": id, "app": app }),
                    );
                }
                MailEvent::Delayed {
                    id,
                    app,
                    error,
                    attempts,
                    ..
                } => say(
                    &format!("{} mail delayed: {error}", p.yellow("▲")),
                    json!({ "kind": "mail_delayed", "id": id, "app": app, "error": error, "attempts": attempts }),
                ),
                MailEvent::Failed { id, app, error, .. } => say(
                    &format!("{} mail not sent: {error}", p.red("✗")),
                    json!({ "kind": "mail_failed", "id": id, "app": app, "error": error }),
                ),
                MailEvent::Received { app } => say(
                    &format!("mail received for {}", p.cyan(&app)),
                    json!({ "kind": "mail_received", "app": app }),
                ),
                MailEvent::Refused { app, reason } => say(
                    &format!("{} mail refused for {app}: {reason}", p.yellow("▲")),
                    json!({ "kind": "mail_refused", "app": app, "reason": reason }),
                ),
            },
            ServeEvent::Server(ServerEvent::Backup(BackupEvent::Written { backup, ms })) => {
                say(
                    &format!("backup {} ({})", backup.path.display(), size(backup.bytes)),
                    json!({ "kind": "backup", "backup": backup.json(), "ms": ms }),
                );
                for name in &backup.damaged {
                    say(
                        &format!("{} SQLite finds {name} damaged", p.red("✗")),
                        json!({ "kind": "damaged", "database": name }),
                    );
                }
            }
            ServeEvent::Server(ServerEvent::Backup(BackupEvent::Failed { error })) => say(
                &format!("{} backup failed: {error}", p.red("✗")),
                json!({ "kind": "backup_failed", "error": error }),
            ),
            ServeEvent::Server(ServerEvent::Revocations(RevocationEvent::Received {
                sequence,
                flagged,
            })) => {
                say(
                    &format!("revocation list {sequence}"),
                    json!({ "kind": "revocations", "sequence": sequence }),
                );
                for Flagged {
                    app,
                    version,
                    reason,
                    paused,
                } in &flagged
                {
                    let what = if *paused {
                        "paused by Forgeron"
                    } else {
                        "revoked"
                    };
                    say(
                        &format!("{} {app} {version} is {what}: {reason}", p.red("✗")),
                        json!({ "kind": "revoked", "app": app, "version": version, "reason": reason, "paused": paused }),
                    );
                }
            }
            ServeEvent::Server(ServerEvent::Revocations(RevocationEvent::Silent {
                hours,
                error,
            })) => say(
                &format!(
                    "{} revocation list not read for {hours} hours: {error}",
                    p.yellow("▲")
                ),
                json!({ "kind": "revocations_silent", "hours": hours, "error": error }),
            ),
            ServeEvent::Server(ServerEvent::Warning(message)) => say(
                &format!("{} {message}", p.yellow("▲")),
                json!({ "kind": "warning", "message": message }),
            ),
            ServeEvent::Mail(_) | ServeEvent::Listening { .. } => {}
        }
    }
}

/// The running server's admin socket.
struct Socket {
    path: PathBuf,
    token: String,
}

impl Socket {
    fn of(config: &Path) -> Result<Self, Failure> {
        Self::at(&HostFile::read(config)?)
    }

    fn at(file: &HostFile) -> Result<Self, Failure> {
        let token_file = file.admin_token();
        let token = std::fs::read_to_string(&token_file).map_err(|e| {
            let mut failure = Failure::io(&token_file, &e);
            *failure.finding = failure
                .finding
                .help("run it as the server's own account (sudo -u stackforge …)");
            failure
        })?;
        Ok(Self {
            path: file.admin_socket(),
            token: token.trim().to_owned(),
        })
    }

    fn json(&self, method: &str, path: &str, body: &Value) -> Result<Value, Failure> {
        let body = if body.is_null() {
            String::new()
        } else {
            body.to_string()
        };
        self.call(method, path, "application/json", body.as_bytes())
    }

    /// One exchange; a refusal becomes a failure with the server's code and words.
    fn call(
        &self,
        method: &str,
        path: &str,
        content_type: &str,
        body: &[u8],
    ) -> Result<Value, Failure> {
        let answer = self
            .exchange(method, path, content_type, body)
            .map_err(|e| {
                Failure::new(
                    Finding::error(
                        codes::RUNTIME_FAILED,
                        format!("The server does not answer at {}: {e}", self.path.display()),
                    )
                    .help("is it running? `stackforge host start`"),
                )
            })?;
        let (status, value) =
            read_answer(&answer).ok_or_else(|| Failure::bug("the server's answer is cut"))?;
        if status < 300 {
            return Ok(value);
        }
        let text = |pointer: &str| value.pointer(pointer).and_then(Value::as_str);
        Err(Failure::new(Finding::error(
            text("/error/code").unwrap_or(codes::BUG),
            text("/error/message").unwrap_or("The server refused."),
        )))
    }

    #[cfg(unix)]
    fn exchange(
        &self,
        method: &str,
        path: &str,
        content_type: &str,
        body: &[u8],
    ) -> std::io::Result<Vec<u8>> {
        let mut stream = std::os::unix::net::UnixStream::connect(&self.path)?;
        // An install waits for data to migrate, a backup for its copy to elsewhere.
        stream.set_read_timeout(Some(Duration::from_secs(2 * 3600)))?;
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\nHost: admin\r\nAuthorization: Bearer {}\r\nConnection: close\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\n\r\n",
            self.token,
            body.len()
        )?;
        // A server that refuses answers and closes without reading the rest: writing, then
        // reading past the answer, fail. What it said counts when it is whole.
        let sent = stream.write_all(body);
        let mut answer = Vec::new();
        let read = stream.read_to_end(&mut answer);
        if read_answer(&answer).is_none() {
            sent?;
            read?;
        }
        Ok(answer)
    }

    #[cfg(not(unix))]
    fn exchange(&self, _: &str, _: &str, _: &str, _: &[u8]) -> std::io::Result<Vec<u8>> {
        Err(std::io::Error::other("a server runs on Linux or macOS"))
    }
}

/// The status and the JSON body of an HTTP/1.1 answer, `None` when it is cut. The server's
/// answers are built in memory, so they carry their length and no chunks.
fn read_answer(answer: &[u8]) -> Option<(u16, Value)> {
    let end = answer.windows(4).position(|w| w == b"\r\n\r\n")?;
    let head = std::str::from_utf8(answer.get(..end)?).ok()?;
    let status = head.get(9..12)?.parse().ok()?;
    let body = answer.get(end.checked_add(4)?..)?;
    let length = head.lines().find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("content-length")
            .then(|| value.trim().parse::<usize>().ok())?
    });
    if length.is_some_and(|length| body.len() < length) {
        return None;
    }
    Some((status, serde_json::from_slice(body).unwrap_or(Value::Null)))
}

fn status(term: &Term, socket: &Socket) -> Result<Exit, Failure> {
    let server = socket.json("GET", "/v1/server", &Value::Null)?;
    let apps = socket.json("GET", "/v1/apps", &Value::Null)?;
    let text = |v: &Value, pointer: &str| {
        v.pointer(pointer)
            .and_then(Value::as_str)
            .unwrap_or("-")
            .to_owned()
    };
    term.line(&format!(
        "  Server   {} · runtime {}",
        text(&server, "/instance"),
        text(&server, "/integrity")
    ));
    if let Some(mail) = server.get("mail").filter(|m| !m.is_null()) {
        term.line(&format!(
            "  Mail     {} waiting, {} sent, {} failed",
            mail["waiting"], mail["sent"], mail["failed"]
        ));
    } else {
        term.line("  Mail     no provider: nobody receives a sign-in code");
    }
    if let Some(certificates) = server.get("certificates").and_then(Value::as_array) {
        term.line(&format!("  HTTPS    {} certificates", certificates.len()));
    }
    match server.get("backup").filter(|b| !b.is_null()) {
        Some(backup) => {
            let last = backup.get("last").and_then(Value::as_i64).map_or_else(
                || "none yet".to_owned(),
                |at| {
                    let bytes = backup.get("bytes").and_then(Value::as_u64).unwrap_or(0);
                    format!("{} ({})", backup::when(at), size(bytes))
                },
            );
            term.line(&format!("  Backup   {last}"));
            if let Some(error) = word(backup, "error") {
                term.line(&format!("           the last one failed: {error}"));
            }
        }
        None => term.line("  Backup   none: no [backup] in the server's file"),
    }
    if let Some(list) = server.get("revocations").filter(|r| !r.is_null()) {
        term.line(&match list.get("issued").and_then(Value::as_i64) {
            Some(at) => format!(
                "  Revoked  list {} of {}{}",
                list["sequence"],
                backup::when(at),
                if list["stale"] == true {
                    ", too old to say what is revoked today"
                } else {
                    ""
                }
            ),
            None => "  Revoked  no list yet".to_owned(),
        });
        if let Some(error) = word(list, "error") {
            term.line(&format!("           the last reading failed: {error}"));
        }
        for app in list["live"].as_array().into_iter().flatten() {
            term.line(&revoked_line(app));
        }
    }
    term.line("");
    let list = apps
        .get("apps")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if list.is_empty() {
        term.line("  No app yet: `stackforge host install <app.sfb>`.");
    }
    for app in &list {
        let running = server
            .get("apps")
            .and_then(Value::as_array)
            .is_some_and(|a| {
                a.iter()
                    .any(|a| a["app"] == app["app"] && a["running"] == true)
            });
        let paused = app.pointer("/pause/paused").is_some_and(|p| !p.is_null());
        let waiting = app
            .pointer("/state/pending/release/version")
            .and_then(Value::as_str)
            .map(|v| format!(" · {v} waits for `stackforge host approve`"))
            .unwrap_or_default();
        term.line(&format!(
            "  {:<16} {:<12} {}{waiting}",
            text(app, "/app"),
            text(app, "/state/current/version"),
            match (running, paused) {
                (_, true) => "paused",
                (true, false) => "running",
                (false, false) => "asleep",
            },
        ));
    }
    Ok(term.end(Exit::Done, json!({ "server": server, "apps": list })))
}

/// A text of the server's answer.
fn word<'a>(answer: &'a Value, key: &str) -> Option<&'a str> {
    answer.get(key).and_then(Value::as_str)
}

/// Seals the bundle when this machine holds the Organization's keys and nobody sealed it, then
/// hands it to the server.
fn install(term: &Term, path: &Path, args: &HostInstallArgs) -> Result<Exit, Failure> {
    let file = HostFile::read(path)?;
    let socket = Socket::at(&file)?;
    let mut files = seal::read_bundle(&args.bundle)?;
    let release = seal::Release::of(&files)?;
    let organization = &file.organization.handle;
    let label = args.at.as_deref().unwrap_or(release.label()).to_owned();
    term.header(
        "host install",
        &format!("{} {} at {label}", release.app_id, release.version),
        json!({ "app": label, "id": release.app_id, "version": release.version }),
    );
    let mut clearances = Vec::new();
    let bundle = match file.keys() {
        Some(keys) if !release.sealed => {
            let step = term.step("Seal", &format!("for {organization}"));
            seal::seal(&mut files, &keys, organization)?;
            clearances = seal::clearances(&release, &keys, organization)?;
            let sealed = file
                .server
                .state
                .join(format!("sealing-{}.sfb", std::process::id()));
            let packed = sf_bundle::pack(&files, &sealed)
                .map_err(|e| Failure::new(Finding::error(codes::IO, e.to_string())))
                .and_then(|_| std::fs::read(&sealed).map_err(|e| Failure::io(&sealed, &e)));
            let _removed = std::fs::remove_file(&sealed);
            let bytes = packed?;
            term.ok(step, &format!("with {organization}'s key"));
            bytes
        }
        _ => {
            let beside = seal::clearances_beside(&args.bundle);
            if let Ok(text) = std::fs::read_to_string(&beside) {
                clearances = serde_json::from_str(&text)
                    .map_err(|e| Failure::new(Finding::error(codes::IO, format!("{e}"))))?;
            }
            std::fs::read(&args.bundle).map_err(|e| Failure::io(&args.bundle, &e))?
        }
    };
    let options = json!({ "confirmed": args.confirm_migrations, "clearances": clearances });
    let boundary = format!("stackforge-{}", seal::new_id("part")?);
    let mut body = Vec::with_capacity(bundle.len().saturating_add(1024));
    for (name, kind, bytes) in [
        (
            "options",
            "application/json",
            options.to_string().into_bytes(),
        ),
        ("bundle", "application/octet-stream", bundle),
    ] {
        body.extend_from_slice(
            format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\nContent-Type: {kind}\r\n\r\n").as_bytes(),
        );
        body.extend_from_slice(&bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    let step = term.step("Install", "checked, then switched");
    let answer = match socket.call(
        "POST",
        &format!("/v1/apps/{label}/installs"),
        &format!("multipart/form-data; boundary={boundary}"),
        &body,
    ) {
        Ok(answer) => answer,
        Err(failure) => {
            term.fail(step, "refused; what ran before still runs");
            return Err(failure);
        }
    };
    if word(&answer, "outcome") == Some("waiting-approval") {
        let added: Vec<&str> = answer
            .get("added")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).collect())
            .unwrap_or_default();
        term.warn(step, &format!("asks for more: {}", added.join(", ")));
        term.next(
            &format!("stackforge host approve {label}"),
            "lets it in; the version that runs keeps serving until then",
        );
        return Ok(term.end(Exit::Waiting, answer));
    }
    term.ok(
        step,
        if word(&answer, "outcome") == Some("already-live") {
            "already live"
        } else {
            "live"
        },
    );
    term.link(&label, &origin(&file, &label));
    Ok(term.end(Exit::Done, answer))
}

fn origin(file: &HostFile, label: &str) -> String {
    let port = match (file.server.public_port, file.https.mode) {
        (Some(port), _) => port,
        (None, HttpsMode::Proxy) => 443,
        (None, _) => file.server.listen.port(),
    };
    let port = if port == 443 {
        String::new()
    } else {
        format!(":{port}")
    };
    format!("https://{label}.{}{port}/", file.server.domain)
}

/// Who the history names for a change made on the server itself.
const BY: &str = "operator";

fn decide(term: &Term, socket: &Socket, args: &HostAppArgs, what: &str) -> Result<Exit, Failure> {
    let path = format!("/v1/apps/{}/{what}", args.app);
    let answer = socket.json("POST", &path, &json!({ "by": BY }))?;
    term.line(&match word(&answer, "version") {
        Some(version) => format!("  {} {version} is live.", args.app),
        None => format!("  The version of {} that waited is declined.", args.app),
    });
    Ok(term.end(Exit::Done, answer))
}

fn rollback(term: &Term, socket: &Socket, args: &HostRollbackArgs) -> Result<Exit, Failure> {
    let restore = if args.restore_data {
        "before-migration"
    } else {
        "none"
    };
    let answer = socket.json(
        "POST",
        &format!("/v1/apps/{}/rollbacks", args.app),
        &json!({ "to": args.version, "restore": restore }),
    )?;
    term.line(&format!("  {} is back to {}.", args.app, args.version));
    Ok(term.end(Exit::Done, answer))
}

/// `stackforge host pause <app>` and `stackforge host resume <app>`.
fn pause(
    term: &Term,
    socket: &Socket,
    args: &HostPauseArgs,
    paused: bool,
) -> Result<Exit, Failure> {
    let app = &args.app.app;
    let view = socket.json(
        "POST",
        &format!("/v1/apps/{app}/pause"),
        &json!({ "paused": paused, "message": args.message }),
    )?;
    crate::org::pause_lines(term, app, &view);
    Ok(term.end(Exit::Done, json!({ "app": app, "pause": view })))
}

/// `stackforge host held-mails <app> [send|drop]`.
fn held_mails(term: &Term, socket: &Socket, args: &HostHeldMailsArgs) -> Result<Exit, Failure> {
    let app = &args.app.app;
    let path = format!("/v1/apps/{app}/pause");
    let view = match args.then {
        Some(then) => socket.json("POST", &path, &json!({ "mails": then.word() }))?,
        None => socket.json("GET", &path, &Value::Null)?,
    };
    crate::org::held_lines(term, args.then, &view);
    Ok(term.end(Exit::Done, json!({ "app": app, "pause": view })))
}

fn remove(term: &Term, socket: &Socket, args: &HostRemoveArgs) -> Result<Exit, Failure> {
    let (app, days) = (&args.app.app, args.keep_days);
    if days == 0 && args.confirm.as_deref() != Some(app.as_str()) {
        return Err(Failure::new(
            Finding::error(
                codes::NEEDS_ANSWER,
                format!("Removing {app} with --keep-days 0 erases its data now, for good."),
            )
            .help(format!("add --confirm {app} to go on")),
        ));
    }
    let answer = socket.json(
        "DELETE",
        &format!("/v1/apps/{app}?days={days}"),
        &Value::Null,
    )?;
    if days == 0 {
        term.line(&format!("  {app} is erased."));
    } else {
        term.line(&format!(
            "  {app} is off the server. Its data waits {days} days in {}, then it is erased.",
            word(&answer, "kept").unwrap_or("removed/")
        ));
        term.next(
            &format!("stackforge host put-back {app}"),
            "puts it back, with its data",
        );
    }
    Ok(term.end(Exit::Done, answer))
}

fn person_path(person: &str) -> String {
    format!("/v1/people/{}", crate::observe::encoded(person))
}

/// `stackforge host removed`.
fn removed(term: &Term, socket: &Socket) -> Result<Exit, Failure> {
    let answer = socket.json("GET", "/v1/removed", &Value::Null)?;
    let apps = answer.get("apps").and_then(Value::as_array);
    if apps.is_none_or(Vec::is_empty) {
        term.line("  No removed app waits.");
    }
    for one in apps.into_iter().flatten() {
        let until = one.get("until").and_then(Value::as_i64).map_or_else(
            || "kept until you erase it".to_owned(),
            |until| format!("until {}", backup::when(until)),
        );
        term.line(&format!("  {}  {until}", word(one, "app").unwrap_or("?")));
    }
    Ok(term.end(Exit::Done, answer))
}

/// `stackforge host put-back <app>`.
fn put_back(term: &Term, socket: &Socket, args: &HostAppArgs) -> Result<Exit, Failure> {
    let app = &args.app;
    let answer = socket.json("POST", &format!("/v1/removed/{app}"), &json!({}))?;
    term.line(&format!("  {app} is back, with its data."));
    Ok(term.end(Exit::Done, answer))
}

fn revocations(term: &Term, socket: &Socket, args: &HostRevocationsArgs) -> Result<Exit, Failure> {
    let list = std::fs::read(&args.list).map_err(|e| Failure::io(&args.list, &e))?;
    let answer = socket.call("POST", "/v1/revocations", "application/json", &list)?;
    let sequence = answer.get("sequence").and_then(Value::as_u64).unwrap_or(0);
    term.line(&format!("  The server holds list {sequence}."));
    let flagged = answer.get("flagged").and_then(Value::as_array);
    for app in flagged.into_iter().flatten() {
        term.line(&revoked_line(app));
    }
    Ok(term.end(Exit::Done, answer))
}

/// A live version that Forgeron's list takes down.
fn revoked_line(app: &Value) -> String {
    let of = |key| word(app, key).unwrap_or("-");
    let state = if app["paused"] == true {
        "paused by Forgeron"
    } else {
        "revoked"
    };
    format!(
        "  {} {} is {state} ({}): update it, or remove it.",
        of("app"),
        of("version"),
        of("reason")
    )
}

fn invite(term: &Term, socket: &Socket, args: &HostInviteArgs) -> Result<Exit, Failure> {
    let answer = socket.json(
        "POST",
        "/v1/invitations",
        &json!({ "email": args.email, "teams": args.team }),
    )?;
    term.line("  Invited. The link, if the mail does not arrive (7 days, one use):");
    term.line(&format!("  {}", word(&answer, "link").unwrap_or_default()));
    Ok(term.end(Exit::Done, answer))
}

/// A number of bytes, for people.
fn size(bytes: u64) -> String {
    const MIB: u64 = 1024 * 1024;
    if bytes < MIB {
        format!("{} KB", bytes.div_ceil(1024))
    } else {
        format!(
            "{}.{} MB",
            bytes / MIB,
            (bytes % MIB).saturating_mul(10) / MIB
        )
    }
}

fn backup_failure(error: &BackupError) -> Failure {
    let finding = Finding::error(codes::IO, error.to_string());
    Failure::new(match error {
        BackupError::Running => finding.help("systemctl stop stackforge, or stop the container"),
        _ => finding,
    })
}

/// Asks the running server, or does it here when none runs.
fn back_up(term: &Term, path: &Path) -> Result<Exit, Failure> {
    let file = HostFile::read(path)?;
    let config = file.backup(path)?.ok_or_else(|| {
        Failure::new(Finding::error(
            codes::USAGE,
            format!("{} has no [backup].", path.display()),
        ))
    })?;
    let written = match backup::create(&file.server.state, &config) {
        Ok(written) => written.json(),
        Err(BackupError::Running) => Socket::at(&file)?.json("POST", "/v1/backups", &json!({}))?,
        Err(e) => return Err(backup_failure(&e)),
    };
    term.line(&format!(
        "  Backup  {} ({})",
        word(&written, "path").unwrap_or_default(),
        size(written.get("bytes").and_then(Value::as_u64).unwrap_or(0))
    ));
    for name in written
        .get("damaged")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        term.line(&format!(
            "  ▲ SQLite finds {name} damaged: it is kept as it is."
        ));
    }
    Ok(term.end(Exit::Done, json!({ "backup": written })))
}

/// Restores this server, or makes it again from the backup alone on a new machine.
fn restore(term: &Term, path: &Path, args: &HostRestoreArgs) -> Result<Exit, Failure> {
    let absolute = |p: &Path| std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
    let from = absolute(&args.backup);
    let known = path.exists();
    let key_file = match (&args.key_file, known) {
        (Some(file), _) => file.clone(),
        (None, true) => HostFile::read(path)?
            .backup
            .map(|b| b.key_file)
            .ok_or_else(|| Failure::new(Finding::error(codes::USAGE, "Give --key-file.")))?,
        (None, false) => {
            return Err(Failure::new(
                Finding::error(codes::USAGE, "A new machine needs --key-file.")
                    .help("write the recovery key that `stackforge host init` showed in a file"),
            ));
        }
    };
    let key = hostfile::recovery_key(&key_file)?;
    let failed = |e: BackupError| backup_failure(&e);
    if args.check {
        let about = backup::check(&from, &key).map_err(failed)?;
        term.line(&format!(
            "  Whole   {} · {} · {}",
            about.organization,
            about.instance,
            backup::when(about.created)
        ));
        return Ok(term.end(Exit::Done, json!({ "about": about })));
    }
    if !known {
        make_again(path, &from, &key)?;
    }
    let file = HostFile::read(path)?;
    let backups = file.backup.as_ref().map(|b| b.folder.as_path());
    let restored = backup::restore(
        &from,
        &key,
        &file.server.state,
        backups,
        Some(&file.instance.id),
    )
    .map_err(failed)?;
    term.line(&format!(
        "  Restored  {} as of {}",
        restored.about.instance,
        backup::when(restored.about.created)
    ));
    if let Some(aside) = &restored.aside {
        term.line(&format!(
            "  What it replaced is in {}: remove it when all is well.",
            aside.display()
        ));
    }
    if !restored.left_out.is_empty() {
        term.line(&format!(
            "  Left out, for they were removed since: {}.",
            restored.left_out.join(", ")
        ));
    }
    term.line("  Everyone signs in again. A person disabled since then must be disabled again.");
    if !known {
        term.line("  This machine does not know which apps were erased since: remove them again.");
    }
    term.next("stackforge host start", "runs the server");
    Ok(term.end(
        Exit::Done,
        json!({
            "about": restored.about,
            "leftOut": restored.left_out,
            "aside": restored.aside.map(|a| a.display().to_string()),
        }),
    ))
}

/// Writes the server's file, and the others that lived outside its state folder, where they were:
/// never over one that is there. The server's own file goes to `path`.
fn make_again(path: &Path, from: &Path, key: &backup::RecoveryKey) -> Result<(), Failure> {
    let files = backup::outside(from, key).map_err(|e| backup_failure(&e))?;
    let mut files = files.into_iter();
    let (_, host) = files
        .next()
        .ok_or_else(|| Failure::bug("the backup has no server file"))?;
    let put = |at: &Path, bytes: &[u8]| -> Result<(), Failure> {
        if let Some(folder) = at.parent() {
            std::fs::create_dir_all(folder).map_err(|e| Failure::io(folder, &e))?;
        }
        sf_serve::private::write(at, bytes).map_err(|e| Failure::io(at, &e))
    };
    for (at, bytes) in files {
        if !at.exists() {
            put(&at, &bytes)?;
        }
    }
    put(path, &host)?;
    // The key the next backups are made with.
    let file = HostFile::read(path)?;
    if let Some(backup) = &file.backup
        && !backup.key_file.exists()
    {
        put(&backup.key_file, format!("{}\n", key.text()).as_bytes())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::read_answer;

    #[test]
    fn reads_an_answer_and_refuses_a_cut_one() {
        let (status, body) =
            read_answer(b"HTTP/1.1 200 OK\r\ncontent-length: 8\r\n\r\n{\"a\": 1}").unwrap();
        assert_eq!((status, &body["a"]), (200, &serde_json::json!(1)));
        assert!(read_answer(b"HTTP/1.1 200 OK\r\ncontent-le").is_none());
        assert!(read_answer(b"HTTP/1.1 200 OK\r\ncontent-length: 8\r\n\r\n{\"a\"").is_none());
    }

    /// Linux tells a reader that the other end closed with bytes it had not read: the answer came
    /// first, and it is whole.
    #[cfg(unix)]
    #[test]
    fn an_answer_counts_when_the_server_leaves_the_rest_of_the_request() {
        use std::io::{Read as _, Write as _};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("admin.sock");
        let listener = std::os::unix::net::UnixListener::bind(&path).unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _some = stream.read(&mut [0; 16]).unwrap();
            // The rest arrives, and is never read.
            std::thread::sleep(std::time::Duration::from_millis(50));
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 8\r\n\r\n{\"a\": 1}")
                .unwrap();
        });
        let socket = super::Socket {
            path,
            token: "t".into(),
        };
        let answer = socket.json("POST", "/v1/x", &serde_json::json!({ "b": 2 }));
        server.join().unwrap();
        assert_eq!(answer.unwrap()["a"], 1);
    }
}
