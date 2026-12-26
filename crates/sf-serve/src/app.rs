//! What the Local Runtime and the server share for one app: its data host behind the HTTP
//! binding of host-api/1, the environment of its process, and the loop that calls it back for
//! its jobs (waking it first when it sleeps).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use sf_core::host::{Actor, TicketIssuer};
use sf_front::Upstream;
use sf_host::{
    Clock, Host, HostEvent, LeasedRun, RunEnd, RunStart, SignedTickets, Storage, Telemetry,
    TicketBook,
};
use sf_jobs::{CronJob, Jobs};
use sf_supervisor::Launch;
use tokio::net::UnixListener;
use tokio::task::{JoinHandle as Task, JoinSet};

use crate::dev::{DevError, DevEvent, Sink};
use crate::host_http::{self, HostHttp};
use crate::older::{Older, follows, steps_at_rest};
use crate::runs::{OpenRun, stopped};

/// The folder of the sockets under `state`. A Unix socket path holds about 100 bytes: a deep
/// state folder gets its sockets in the temporary folder, under a name of its own.
pub(crate) fn socket_dir(state: &Path) -> PathBuf {
    let sockets = state.join("run");
    if sockets.as_os_str().len() <= 80 {
        return sockets;
    }
    let digest = sockets
        .as_os_str()
        .to_string_lossy()
        .bytes()
        .fold(0xcbf2_9ce4_8422_2325_u64, |h, b| {
            (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3)
        });
    std::env::temp_dir().join(format!("stackforge-{digest:016x}"))
}

/// The front's realtime sockets, where the host hands the app's messages.
struct HubSink(Arc<sf_front::realtime::Hub>);

impl sf_host::Realtime for HubSink {
    fn publish(&self, channel: &str, key: Option<&str>, event: &str, data: &Value) -> usize {
        self.0.publish(channel, key, event, data)
    }
}

/// What the host serves beyond its own data: the Organization's admin and the front's sockets.
#[derive(Default)]
pub(crate) struct Extras {
    pub admin: Option<Arc<dyn sf_host::Admin>>,
    pub realtime: Option<Arc<sf_front::realtime::Hub>>,
    /// The inboxes of the Organization's people; `None`: there is no Organization.
    pub inbox: Option<Arc<dyn sf_host::Inbox>>,
    /// The origin that serves the app's file addresses (`blob.url`); `None`: none are handed out.
    pub file_origin: Option<Arc<dyn Fn() -> String + Send + Sync>>,
    /// The other apps it reaches through bridges (Bridges v1); `None`: none.
    pub bridges: Option<HostBridges>,
    /// Who knows where its connectors lead; `None`: none is connected.
    pub connections: Option<Arc<dyn sf_host::Connections>>,
    /// What was given to its settings and flags.
    pub settings: Option<Arc<dyn sf_host::SettingSource>>,
    /// The models of the Organization; `None`: it has none.
    pub ai: Option<Arc<dyn sf_core::host::Ai>>,
    /// Who sends the app's mails; `None`: they are kept as files.
    pub mailer: Option<Arc<dyn sf_host::Mailer>>,
    /// What other services may post to it (`webhooks` of the manifest).
    pub webhooks: std::collections::BTreeMap<String, sf_host::Webhook>,
    /// The heavy work it may ask for (`resources.computes` of the manifest).
    pub computes: std::collections::BTreeMap<String, sf_host::Compute>,
    /// Its events that leave it, and who knows where to; `None`: nobody gave an address.
    pub leaving: Vec<String>,
    pub webhooks_out: Option<Arc<dyn sf_host::WebhookTargets>>,
    /// What it opens to anyone (the targets of `public.expose`).
    pub open: Vec<String>,
    /// How its guests come in; `None`: it takes none.
    pub guests: Option<sf_host::GuestEntry>,
    /// What it does of mails (`mail` of the manifest).
    pub mail_triggers: std::collections::BTreeMap<String, sf_host::MailTrigger>,
    /// The addresses it receives mails at; `None`: it receives none.
    pub mailboxes: Option<sf_host::Mailboxes>,
    /// Who posts in its chat channels; `None`: what it posts is shown, never sent.
    pub chat: Option<Arc<dyn sf_host::Chat>>,
    /// Who sends its text messages; `None`: they are shown, never sent.
    pub sms: Option<Arc<dyn sf_host::Sms>>,
    /// The Enclave fields it asks for (`data` of the manifest), and who keeps them.
    pub enclave: Option<(Value, crate::agreements::Keeper)>,
    /// The failures a developer asks for; `None` but in `stackforge dev`.
    pub faults: Option<Arc<sf_host::Faults>>,
}

/// An app's host, open and served.
pub(crate) struct OpenHost {
    pub jobs: Arc<Jobs>,
    /// The host itself, for the runtime's self-check to update its integrity.
    pub host: Arc<Host>,
    /// The HTTP binding on the host socket.
    pub server: Task<()>,
    /// The token the app's process sends (`authorization: Bearer`).
    pub token: String,
}

/// The other apps a host reaches: the operations its manifest consumes, and who reaches them.
pub(crate) type HostBridges = (
    std::collections::BTreeMap<String, sf_host::Consumed>,
    Arc<dyn sf_host::Bridges>,
);

/// Opens the app's data (migrations applied) and serves host-api/1 on `host_socket`.
pub(crate) fn open_host(
    setup: sf_host::Setup,
    expires_at: Option<&str>,
    data: &Path,
    host_socket: &Path,
    tickets: &Arc<SignedTickets>,
    sink: &Sink,
    extras: Extras,
) -> Result<OpenHost, DevError> {
    let jobs = Arc::new(tokio::task::block_in_place(|| {
        Jobs::file(&data.join("jobs.sqlite"))
    })?);
    let (mut host, events) = tokio::task::block_in_place(|| {
        Host::open(
            setup,
            &Storage::Folder(data.to_path_buf()),
            Arc::clone(tickets) as Arc<dyn sf_core::host::Tickets>,
            Some(Arc::clone(&jobs) as Arc<dyn sf_core::host::OpHandler>),
        )
    })?;
    for event in events {
        match event {
            HostEvent::Migrated { database, name } => sink(DevEvent::Migrated { database, name }),
            HostEvent::AuditChainBroken { seq } => sink(DevEvent::Warning {
                message: format!(
                    "SF6014 The audit log chain is broken at event {seq}: the store was changed outside the host."
                ),
            }),
            HostEvent::Audit(_)
            | HostEvent::Mail(_)
            | HostEvent::Notification(_)
            | HostEvent::Chat(_)
            | HostEvent::Sms(_)
            | HostEvent::NearQuota { .. } => {}
        }
    }
    if let Some(at) = expires_at {
        host.expire_at(at);
    }
    if let Some(admin) = extras.admin {
        host.serve_admin(admin);
    }
    host.serve_webhooks(extras.webhooks);
    host.serve_computes(extras.computes, data);
    host.serve_webhooks_out(extras.leaving, extras.webhooks_out);
    host.expose(extras.open);
    if let Some(guests) = extras.guests {
        host.serve_guests(guests);
    }
    host.follow_mails(extras.mail_triggers);
    if let Some(mailboxes) = extras.mailboxes {
        host.serve_mailboxes(mailboxes);
    }
    if let Some(mailer) = extras.mailer {
        host.serve_mail(mailer);
    }
    if let Some(settings) = extras.settings {
        host.serve_settings(settings);
    }
    if let Some((data, keeper)) = extras.enclave {
        let uses = sf_host::EnclaveUse::list(&data);
        host.serve_enclave(uses, &keeper.key, keeper.agreements);
    }
    if let Some(connections) = extras.connections {
        host.serve_connections(connections);
    }
    if let Some(ai) = extras.ai {
        host.serve_ai(ai);
    }
    if let Some((consumes, bridges)) = extras.bridges {
        host.serve_bridges(consumes, bridges);
    }
    if let Some(faults) = extras.faults {
        host.serve_faults(faults);
    }
    if let Some(inbox) = extras.inbox {
        host.serve_inbox(inbox);
    }
    if let Some(chat) = extras.chat {
        host.serve_chat(chat);
    }
    if let Some(sms) = extras.sms {
        host.serve_sms(sms);
    }
    host.serve_outside(Arc::new(crate::outside::Network::new()));
    if let Some(hub) = extras.realtime {
        host.serve_realtime(Arc::new(HubSink(hub)));
    }
    // The addresses of its files (`blob.url`): the front of this origin serves them.
    if let Some(origin) = extras.file_origin {
        host.serve_file_urls(sf_host::FileUrls::random(origin).map_err(DevError::Random)?);
    }
    let audit_sink = Arc::clone(sink);
    host.on_event(move |event| match event {
        HostEvent::Audit(event) => audit_sink(DevEvent::Audit { event: event.0 }),
        HostEvent::Mail(mail) => audit_sink(DevEvent::Mail {
            message_id: mail.message_id.clone(),
            to: mail
                .to
                .iter()
                .chain(&mail.cc)
                .chain(&mail.bcc)
                .map(|m| m.email.clone())
                .collect(),
            subject: mail.subject.clone(),
            path: mail.path.clone(),
        }),
        HostEvent::Sms(message) => {
            let text = |at: &str| message.pointer(at).and_then(serde_json::Value::as_str);
            audit_sink(DevEvent::Sms {
                to: text("/to/person")
                    .or(text("/to"))
                    .unwrap_or_default()
                    .to_owned(),
                text: text("/text").unwrap_or_default().to_owned(),
            });
        }
        HostEvent::Chat(message) => {
            let text = |key: &str| message.get(key).and_then(serde_json::Value::as_str);
            audit_sink(DevEvent::Chat {
                channel: text("channel").unwrap_or_default().to_owned(),
                title: text("title")
                    .or(text("text"))
                    .unwrap_or_default()
                    .to_owned(),
            });
        }
        HostEvent::Notification(n) => audit_sink(DevEvent::Notification {
            person: n.person.clone(),
            title: n.title.clone(),
            link: n.link.clone(),
        }),
        HostEvent::NearQuota { name, used, limit } => audit_sink(DevEvent::Warning {
            message: format!(
                "The app is close to its limit: {} so far, and it may use {}.",
                sf_host::quota_text(name, used),
                sf_host::quota_text(name, limit)
            ),
        }),
        HostEvent::Migrated { .. } | HostEvent::AuditChainBroken { .. } => {}
    });
    let host = Arc::new(host);
    let token = TicketBook::new()
        .issue(Actor::None)
        .unwrap_or_else(|_| "tkt_dev".into())
        .replacen("tkt_", "sfh_", 1);

    let _removed = std::fs::remove_file(host_socket);
    let listener = UnixListener::bind(host_socket).map_err(|source| DevError::Socket {
        path: host_socket.to_path_buf(),
        source,
    })?;
    restrict(host_socket);
    let call_sink = Arc::clone(sink);
    let state = Arc::new(HostHttp {
        host: Arc::clone(&host),
        token: token.clone(),
        on_call: Box::new(move |a| {
            call_sink(DevEvent::HostCall {
                op: a.op,
                resource: a.resource,
                code: a.code,
                ms: a.ms,
            });
        }),
    });
    let server = tokio::spawn(async move {
        let _ended = axum::serve(listener, host_http::router(state)).await;
    });
    Ok(OpenHost {
        jobs,
        host,
        server,
        token,
    })
}

/// Runs a server's processes confined: the program that confines itself then becomes another
/// (`stackforge sandbox`). Without one, a process has the server's own reach.
#[derive(Debug, Clone, Default)]
pub(crate) struct Fence(pub Option<PathBuf>);

impl Fence {
    /// The program and arguments that run `program` with `args`, reading and writing only these.
    pub(crate) fn around(
        &self,
        program: &Path,
        args: Vec<String>,
        read: &[&Path],
        write: &[&Path],
    ) -> (PathBuf, Vec<String>) {
        let Some(sandbox) = &self.0 else {
            return (program.to_path_buf(), args);
        };
        let mut all = vec!["sandbox".to_owned(), "--app".to_owned()];
        for path in read.iter().chain([&program]) {
            all.extend(["--read".to_owned(), path.display().to_string()]);
        }
        for path in write {
            all.extend(["--write".to_owned(), path.display().to_string()]);
        }
        all.extend(["--".to_owned(), program.display().to_string()]);
        all.extend(args);
        (sandbox.clone(), all)
    }
}

/// The sockets of an app: the host's, and the app's in a folder of its own, the only one it may
/// write to (its scratch files go there too). That folder's name is drawn at each start: another
/// app of the server cannot find it, so cannot speak to this one behind the front door's back.
pub(crate) fn app_sockets(sockets: &Path, name: &str) -> std::io::Result<(PathBuf, PathBuf)> {
    let mut own = [0; 8];
    getrandom::fill(&mut own).map_err(std::io::Error::other)?;
    Ok((
        sockets.join(format!("{name}.host.sock")),
        sockets
            .join(format!("{:016x}", u64::from_be_bytes(own)))
            .join("app.sock"),
    ))
}

/// How a server starts an app: `entry` in `folder`, the version's own.
pub(crate) fn launch(
    fence: &Fence,
    js_runtime: &Path,
    launcher: &Path,
    (folder, entry): (&Path, &Path),
    (host_socket, app_socket): (&Path, &Path),
    token: String,
    origin: Option<String>,
) -> std::io::Result<Launch> {
    let own = app_socket.parent().unwrap_or(Path::new("/"));
    // What a run left there ends with it.
    let _absent = std::fs::remove_dir_all(own);
    std::fs::create_dir_all(own)?;
    let mut env = app_env(host_socket, token, app_socket, false, origin);
    env.insert("TMPDIR".into(), own.display().to_string());
    // The version's folder may be a link: the rule is on what it names.
    let folder = std::fs::canonicalize(folder)?;
    let (runtime, args) = fence.around(
        js_runtime,
        vec![launcher.display().to_string(), entry.display().to_string()],
        &[launcher.parent().unwrap_or(launcher), &folder],
        &[own],
    );
    Ok(Launch {
        runtime,
        args,
        cwd: folder,
        env,
        inherit_env: false,
    })
}

/// The environment of the app's process: where the host is, its token, where to listen, and
/// where people reach the app (`app.url`).
pub(crate) fn app_env(
    host_socket: &Path,
    token: String,
    app_socket: &Path,
    dev: bool,
    origin: Option<String>,
) -> BTreeMap<String, String> {
    let mut env = BTreeMap::new();
    env.insert(
        "STACKFORGE_HOST_URL".into(),
        format!("unix:{}", host_socket.display()),
    );
    env.insert("STACKFORGE_HOST_TOKEN".into(), token);
    env.insert(
        "STACKFORGE_APP_URL".into(),
        format!("unix:{}", app_socket.display()),
    );
    if let Some(origin) = origin {
        env.insert("STACKFORGE_APP_ORIGIN".into(), origin);
    }
    if dev {
        env.insert("STACKFORGE_DEV".into(), "1".into());
    }
    env
}

#[cfg(unix)]
pub(crate) fn restrict(path: &Path) {
    use std::os::unix::fs::PermissionsExt as _;
    let _set = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
pub(crate) fn restrict(_path: &Path) {}

/// Calls the app back for what is due: its runs, side by side, and the messages and timers of an
/// app built before runs, each with a ticket of its own, so that the calls the app makes while
/// handling it act for the job. The app is woken (`upstream`) only when something is due, and
/// kept awake while it is handled.
pub(crate) async fn jobs_loop(
    host: Arc<Host>,
    jobs: Arc<Jobs>,
    crons: Vec<CronJob>,
    upstream: Arc<dyn Upstream>,
    tickets: Arc<SignedTickets>,
    sink: Sink,
    older: Option<Arc<Older>>,
) {
    let computes = crate::compute::computes_loop(Arc::clone(&host), Arc::clone(&sink));
    let app = App {
        host,
        tickets,
        sink,
        older,
    };
    tokio::join!(
        runs_loop(&app, &jobs, &crons, &upstream),
        older_jobs_loop(&app, &jobs, &upstream),
        computes,
    );
}

/// How often what is due is looked for.
const TICK: Duration = Duration::from_millis(250);
/// How long the runs of an app that does not start wait before the next try, in seconds.
const NO_APP_WAIT: i64 = 10;

/// An app as its jobs see it.
#[derive(Clone)]
pub(crate) struct App {
    pub host: Arc<Host>,
    pub tickets: Arc<SignedTickets>,
    pub sink: Sink,
    /// The versions before the live one, where the app is installed.
    pub older: Option<Arc<Older>>,
}

/// Hands the runs that are due to the app (sf-host's `work.rs`), and starts those of its crons.
async fn runs_loop(app: &App, jobs: &Jobs, crons: &[CronJob], upstream: &Arc<dyn Upstream>) {
    let warn = |message: String| (app.sink)(DevEvent::Warning { message });
    let clock = Clock::System;
    let mut told = String::new();
    // Stopped with this loop: a run cut off starts again at the next start.
    let mut in_hand = JoinSet::new();
    // What the last host had in hand: nothing runs yet.
    if let Err(error) = tokio::task::block_in_place(|| app.host.reclaim_runs()) {
        warn(error.to_string());
    }
    loop {
        tokio::time::sleep(TICK).await;
        while in_hand.try_join_next().is_some() {}
        let due = tokio::task::block_in_place(|| {
            // An app that went quiet has no next run to write its last counters.
            app.host.telemetry().flush();
            let started = start_crons(&app.host, jobs, crons, &clock.now());
            let leased = app.host.lease_runs().map_err(|e| e.to_string());
            started.and(leased)
        });
        let leased = match due {
            Ok(leased) => leased,
            // The same trouble at each tick is told once.
            Err(error) => {
                if told != error {
                    warn(error.clone());
                    told = error;
                }
                continue;
            }
        };
        if leased.is_empty() {
            continue;
        }
        let Some(lease) = wake(upstream, &app.sink).await else {
            let released =
                tokio::task::block_in_place(|| app.host.release_runs(&leased, NO_APP_WAIT));
            if let Err(error) = released {
                warn(error.to_string());
            }
            continue;
        };
        let lease = Arc::new(lease);
        for run in leased {
            let (app, lease) = (app.clone(), Arc::clone(&lease));
            in_hand.spawn(async move {
                let _over = advance(&app, &lease.socket, &run).await;
            });
        }
    }
}

/// Makes a run of each cron firing that is due, then moves the cron on: a host that stops in
/// between starts the same run again, which changes nothing.
fn start_crons(host: &Host, jobs: &Jobs, crons: &[CronJob], now: &str) -> Result<(), String> {
    // Over its quota of jobs, a cron stays due: it fires once there is room again.
    if host.jobs_left(1) == 0 {
        return Ok(());
    }
    for fire in jobs.due_crons(now, crons).map_err(|e| e.to_string())? {
        host.start_cron(&fire.name, &fire.scheduled_at)
            .map_err(|e| e.to_string())?;
        if let Some(job) = crons.iter().find(|job| job.name == fire.name) {
            jobs.cron_fired(now, job).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// One attempt of a run: the app does it, the host keeps what became of it.
///
/// # Errors
/// Why the app did not run it to its end, in words.
pub(crate) async fn advance(app: &App, socket: &Path, run: &LeasedRun) -> Result<(), String> {
    match version_for(app, socket, run).await {
        Ok(Some(lease)) => advance_on(app, &lease.socket, run).await,
        Ok(None) => advance_on(app, socket, run).await,
        Err(why) => {
            let why: String = why.chars().take(2000).collect();
            tokio::task::block_in_place(|| app.host.finish_run(&run.attempt(), Some(&why)))
                .map_err(|e| e.to_string())?;
            (app.sink)(DevEvent::Warning {
                message: format!("`{}` ({}): {why}", run.name, run.id),
            });
            Err(why)
        }
    }
}

/// The older version a workflow goes on with, or `None` for the live one: when its code takes the
/// same path to where the run stands.
async fn version_for(
    app: &App,
    socket: &Path,
    run: &LeasedRun,
) -> Result<Option<sf_front::Lease>, String> {
    let Some(older) = app.older.as_ref().filter(|_| run.kind == "workflow") else {
        return Ok(None);
    };
    if run.code.as_ref() == Some(&older.live) {
        return Ok(None);
    }
    if let Some(last) = &run.code {
        let body = json!({
            "type": "run.replay",
            "run": run_json(run),
            "steps": steps_at_rest(run),
        });
        let id = sf_front::request_id();
        let reply = call_back(socket, "/__stackforge/host/replay", &body, &id).await;
        if !matches!(&reply, Ok((200, reply)) if follows(run, reply)) {
            return older.acquire(last).await.map(Some);
        }
    }
    tokio::task::block_in_place(|| app.host.ran_by(&run.attempt(), &older.live))
        .map_err(|e| e.to_string())?;
    Ok(None)
}

/// A run as the callbacks carry it.
fn run_json(run: &LeasedRun) -> Value {
    json!({
        "id": run.id,
        "kind": run.kind,
        "name": run.name,
        "input": run.input,
        "person": run.person,
        "attempt": run.attempt,
        "tries": run.tries,
        "scheduled_at": run.scheduled_at,
    })
}

async fn advance_on(app: &App, socket: &Path, run: &LeasedRun) -> Result<(), String> {
    let (kind, source) = match run.kind.as_str() {
        "cron" => ("cron", "cron"),
        "timer" => ("timer", "timer"),
        "webhook" => ("webhook", "webhook"),
        "mail" => ("mail", "mail"),
        "workflow" => ("workflow", "workflow"),
        _ => ("queue", "queue"),
    };
    let mut body = json!({
        "type": "run.advance",
        "run": run_json(run),
        "steps": run.steps,
    });
    let ticket = TicketIssuer::issue(&*app.tickets, Actor::Job(run.name.clone()));
    let (Some(ticket), Some(map)) = (ticket, body.as_object_mut()) else {
        return Err("no ticket could be issued".into());
    };
    map.insert("ticket".into(), json!(ticket));
    let id = sf_front::request_id();
    let open = OpenRun::begin(
        app.host.telemetry(),
        RunStart {
            id: id.clone(),
            kind,
            name: run.name.clone(),
            ..RunStart::default()
        },
    );
    let mut reply = call_back(socket, "/__stackforge/host/run", &body, &id).await;
    // An app built before runs knows its crons by their own callback.
    let older = kind == "cron" && matches!(&reply, Ok((404, _)));
    if older {
        let mut fire = cron_fire(&run.name, &run.id, &run.scheduled_at);
        if let Some(map) = fire.as_object_mut() {
            map.insert("ticket".into(), json!(ticket));
        }
        reply = call_back(socket, "/__stackforge/host/schedule", &fire, &id).await;
    }
    app.tickets.revoke(&ticket);
    let ok = matches!(&reply, Ok((200, value))
        if value.get("state") == Some(&json!("done")) || (older && value.get("ok") == Some(&json!(true))));
    open.end(&end_of(ok, &reply));
    let failure = (!ok).then(|| match &reply {
        Ok((200, value)) => value
            .get("error")
            .and_then(Value::as_str)
            .map_or_else(|| "the app did not finish it".to_owned(), str::to_owned),
        _ => refusal(&reply),
    });
    let kept = tokio::task::block_in_place(|| {
        let failure: Option<String> = failure
            .as_deref()
            .map(|why| why.chars().take(2000).collect());
        app.host.finish_run(&run.attempt(), failure.as_deref())
    });
    let error = failure.map(|why| match kept {
        Ok(Some(wait)) => format!("{why} (attempt {}: tried again in {wait} s)", run.tries),
        Ok(None) => format!("{why} (attempt {}: given up)", run.tries),
        Err(error) => format!("{why} (attempt {}: {error})", run.tries),
    });
    (app.sink)(DevEvent::Fired {
        source,
        name: run.name.clone(),
        run_id: run.id.clone(),
        ok: error.is_none(),
        error: error.clone(),
    });
    error.map_or(Ok(()), Err)
}

/// The messages and the timers an app built before runs keeps in sf-jobs, one after the other.
async fn older_jobs_loop(app: &App, jobs: &Jobs, upstream: &Arc<dyn Upstream>) {
    let App {
        host,
        tickets,
        sink,
        older: _,
    } = app;
    let telemetry = host.telemetry();
    let clock = Clock::System;
    loop {
        tokio::time::sleep(TICK).await;
        let now = clock.now();
        match tokio::task::block_in_place(|| {
            let leased = jobs.lease_messages(&now, host.jobs_left(100))?;
            host.jobs_handed(leased.iter().map(|(_, messages)| messages.len()).sum());
            Ok::<_, sf_jobs::JobsError>(leased)
        }) {
            Ok(batches) if !batches.is_empty() => {
                // A message left leased comes back once its lease is over.
                if let Some(lease) = wake(upstream, sink).await {
                    for (queue, messages) in batches {
                        deliver(
                            jobs,
                            &lease.socket,
                            tickets,
                            telemetry,
                            sink,
                            &queue,
                            messages,
                            &now,
                        )
                        .await;
                    }
                }
            }
            Ok(_) => {}
            Err(error) => sink(DevEvent::Warning {
                message: error.to_string(),
            }),
        }
        match tokio::task::block_in_place(|| {
            let due = jobs.due_timers(&now, host.jobs_left(usize::MAX))?;
            host.jobs_handed(due.len());
            Ok::<_, sf_jobs::JobsError>(due)
        }) {
            Ok(timers) if !timers.is_empty() => {
                let Some(lease) = wake(upstream, sink).await else {
                    continue;
                };
                let socket = &lease.socket;
                for timer in timers {
                    let body = json!({
                        "type": "schedule.fire",
                        "schedule": timer.schedule,
                        "source": "timer",
                        "timer_id": timer.id,
                        "run_id": timer.id,
                        "scheduled_at": timer.run_at,
                        "payload": timer.payload,
                    });
                    let error = fire(socket, tickets, telemetry, &timer.schedule, body)
                        .await
                        .err();
                    if error.is_none() {
                        let _done = tokio::task::block_in_place(|| jobs.timer_done(&timer.id));
                    }
                    // The run just made counts: `attempts` is how many came before it.
                    let error = error.map(|e| attempt(&e, timer.attempts + 1));
                    sink(DevEvent::Fired {
                        source: "timer",
                        name: timer.schedule,
                        run_id: timer.id,
                        ok: error.is_none(),
                        error,
                    });
                }
            }
            Ok(_) => {}
            Err(error) => sink(DevEvent::Warning {
                message: error.to_string(),
            }),
        }
    }
}

/// Wakes the app for its jobs; a warning when it cannot start.
async fn wake(upstream: &Arc<dyn Upstream>, sink: &Sink) -> Option<sf_front::Lease> {
    match upstream.acquire().await {
        Ok(lease) => Some(lease),
        Err(error) => {
            sink(DevEvent::Warning {
                message: format!("The app could not start for its jobs ({error})."),
            });
            None
        }
    }
}

/// How long the app has to answer one of its jobs: one that never ends must not keep the
/// others waiting.
const CALLBACK_WITHIN: Duration = Duration::from_secs(300);

/// What the app holds of a person of the Organization, or their erasure (`person.ask`): the
/// `report` or the `copy` it answers, or why it could not, for the operator.
pub(crate) async fn ask_person(
    upstream: &dyn Upstream,
    tickets: &SignedTickets,
    person: &str,
    ask: &str,
) -> Result<Value, String> {
    let lease = upstream.acquire().await?;
    let ticket = TicketIssuer::issue(tickets, Actor::Job("_sf.person".to_owned()))
        .ok_or("no ticket could be issued")?;
    let body = json!({ "type": "person.ask", "ticket": ticket, "person": person, "ask": ask });
    let id = sf_front::request_id();
    let reply = call_back(&lease.socket, "/__stackforge/host/person", &body, &id).await;
    tickets.revoke(&ticket);
    match reply {
        Ok((404, _)) => Err("it was built before it could: update it".to_owned()),
        Ok((200, mut answer)) => {
            let state = answer.as_object_mut().and_then(|a| a.remove("state"));
            if state.is_some_and(|state| state != "failed") {
                return Ok(answer);
            }
            let why = answer.get("error").and_then(Value::as_str);
            Err(why.unwrap_or("it gave no answer").to_owned())
        }
        other => Err(refusal(&other)),
    }
}

/// The app's reply to a job, or why there is none, in words.
async fn call_back(
    socket: &Path,
    path: &str,
    body: &Value,
    request_id: &str,
) -> Result<(u16, Value), String> {
    let reply = sf_front::post_json(socket, path, body, request_id);
    match tokio::time::timeout(CALLBACK_WITHIN, reply).await {
        Ok(reply) => reply.map_err(|error| error.to_string()),
        Err(_) => Err(format!(
            "the app did not answer within {} seconds",
            CALLBACK_WITHIN.as_secs()
        )),
    }
}

/// How a job ended, for the log of its run: an error of the app is in what the app wrote, one
/// here is why it did not answer.
fn end_of(ok: bool, reply: &Result<(u16, Value), String>) -> RunEnd {
    RunEnd {
        status: None,
        ok: Some(ok),
        error: reply.as_ref().err().map(|why| stopped(why)),
    }
}

/// Why a run failed, with what happens next: it is tried again, or given up.
fn attempt(error: &str, attempts: i64) -> String {
    let max = sf_jobs::MAX_ATTEMPTS;
    if attempts >= max {
        format!("{error} (attempt {attempts} of {max}: given up)")
    } else {
        format!("{error} (attempt {attempts} of {max}: it will be tried again)")
    }
}

/// The callback of one firing of a cron, for an app built before runs.
fn cron_fire(name: &str, run_id: &str, scheduled_at: &str) -> Value {
    json!({
        "type": "schedule.fire",
        "schedule": name,
        "source": "cron",
        "timer_id": null,
        "run_id": run_id,
        "scheduled_at": scheduled_at,
        "payload": null,
    })
}

/// Why a callback failed, from the app's reply: its error's code and message when it gives them.
fn refusal(reply: &Result<(u16, Value), String>) -> String {
    match reply {
        Err(error) => error.clone(),
        Ok((status, value)) => {
            let text = |key: &str| {
                value
                    .pointer(&format!("/error/{key}"))
                    .and_then(Value::as_str)
            };
            match (text("code"), text("message")) {
                (Some(code), Some(message)) => format!("{code}: {message}"),
                _ => format!("the app answered {status}"),
            }
        }
    }
}

/// Hands one timer to an app built before runs, with a ticket of the job's own.
///
/// # Errors
/// Why the app did not run it to its end, in words.
async fn fire(
    socket: &Path,
    tickets: &SignedTickets,
    telemetry: &Arc<Telemetry>,
    name: &str,
    mut body: Value,
) -> Result<(), String> {
    let Some(ticket) = TicketIssuer::issue(tickets, Actor::Job(name.to_owned())) else {
        return Err("no ticket could be issued".into());
    };
    if let Some(map) = body.as_object_mut() {
        map.insert("ticket".into(), json!(ticket));
    }
    let id = sf_front::request_id();
    let run = OpenRun::begin(
        telemetry,
        RunStart {
            id: id.clone(),
            kind: "timer",
            name: name.to_owned(),
            ..RunStart::default()
        },
    );
    let reply = call_back(socket, "/__stackforge/host/schedule", &body, &id).await;
    tickets.revoke(&ticket);
    let ok = matches!(&reply, Ok((200, value)) if value.get("ok") == Some(&json!(true)));
    run.end(&end_of(ok, &reply));
    if ok { Ok(()) } else { Err(refusal(&reply)) }
}

#[expect(clippy::too_many_arguments, reason = "the parts one delivery ties")]
async fn deliver(
    jobs: &Jobs,
    socket: &Path,
    tickets: &SignedTickets,
    telemetry: &Arc<Telemetry>,
    sink: &Sink,
    queue: &str,
    messages: Vec<sf_jobs::Message>,
    now: &str,
) {
    let Some(ticket) = TicketIssuer::issue(tickets, Actor::Job(format!("queue:{queue}"))) else {
        return;
    };
    let ids: Vec<(String, i64)> = messages
        .iter()
        .map(|m| (m.id.clone(), m.attempts))
        .collect();
    let body = json!({
        "type": "queue.deliver",
        "queue": queue,
        "ticket": ticket,
        "messages": messages.iter().map(|m| json!({
            "id": m.id, "body": m.body, "attempts": m.attempts, "enqueued_at": m.enqueued_at,
        })).collect::<Vec<_>>(),
    });
    // Each message is a run of its own, under the id the app gives it (the SDK's worker).
    let batch = sf_front::request_id();
    let runs: Vec<(String, OpenRun)> = messages
        .iter()
        .map(|m| {
            let start = RunStart {
                id: format!("{batch}:{}", m.id),
                kind: "queue",
                name: queue.to_owned(),
                ..RunStart::default()
            };
            (m.id.clone(), OpenRun::begin(telemetry, start))
        })
        .collect();
    let reply = call_back(socket, "/__stackforge/host/queue", &body, &batch).await;
    tickets.revoke(&ticket);
    let missing = end_of(false, &reply);
    let failure = match &reply {
        Ok((200, _)) => "the app did not acknowledge the message".to_owned(),
        _ => refusal(&reply),
    };
    let (acked, retried) = match reply {
        Ok((200, value)) => {
            let acked: Vec<String> = value
                .get("ack")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            let retried: Vec<(String, i64)> = value
                .get("retry")
                .and_then(Value::as_array)
                .map(|r| {
                    r.iter()
                        .filter_map(|e| {
                            Some((
                                e.get("id")?.as_str()?.to_owned(),
                                e.get("delay_seconds").and_then(Value::as_i64).unwrap_or(0),
                            ))
                        })
                        .collect()
                })
                .unwrap_or_default();
            (acked, retried)
        }
        _ => (Vec::new(), Vec::new()),
    };
    let _acked = tokio::task::block_in_place(|| jobs.ack(&acked));
    for (id, run) in runs {
        if acked.contains(&id) {
            run.end(&end_of(true, &Ok((200, Value::Null))));
        } else {
            run.end(&missing);
        }
    }
    for (id, delay) in &retried {
        let _retried = tokio::task::block_in_place(|| jobs.retry(id, *delay, now));
    }
    for (id, attempts) in ids {
        let error = (!acked.contains(&id)).then(|| attempt(&failure, attempts));
        sink(DevEvent::Fired {
            source: "queue",
            name: queue.to_owned(),
            run_id: id,
            ok: error.is_none(),
            error,
        });
    }
}
