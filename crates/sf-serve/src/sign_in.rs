//! The sign-in of members on a server (P2-13, C10). The server is the Organization's own
//! identity provider: people, teams and sessions live in its `members.sqlite` (sf-members).
//!
//! - `sign-in.<domain>` is the only place a person signs in: a code by mail, or an invitation's
//!   link. It keeps the Organization session in its own cookie (`__Host-sf_org`).
//! - Each app has its own cookie (`__Host-sf_session`), host-only, set by a handshake: an app
//!   sends a person without a session to `sign-in.<domain>`, which sends them back to
//!   `/_sf/session?code=` with a one-time code of 30 seconds. Signing in once opens every app.
//! - The front door checks the cookie before anything of the app answers, gives the request the
//!   person's actor and levels, and never forwards the cookie.
//!
//! A server with a mail provider sends its mails ([`crate::smtp`]); without one they stay in
//! `outbox/` as `.eml`, as the mails of apps do. The company's own accounts sign in too, once an
//! admin declared them ([`crate::company`]). Passkeys come later.

use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError, RwLock, Weak};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderValue, Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use http_body_util::BodyExt;
use serde_json::json;
use sf_core::access::machine;
use sf_core::access::{ADMIN_TEAM, AppAccess, Method as ProofMethod, SessionPolicy};
use sf_core::host::Actor;
use sf_front::{Admission, BoxFuture, Gate, SESSION_COOKIE, Site, cookie, from_own_pages};
use sf_host::oidc::COMPANY_PATH;
use sf_host::trust::MACHINE_TOKEN_PATH;
use sf_host::{CapturedMail, Directory, Mailbox, Person, PersonKind};
use sf_members::{
    MemberError, Members, SCIM_BODY_MAX, SCIM_PATH, ScimReply, ScimRequest, scim_error,
};

use crate::accounts::{Accounts, CONNECTED_PATH, Connected, Place, Running};
use crate::company::{COMPANY_START, FLOW_COOKIE, FLOW_SECONDS, Flow};
use crate::people::{ascii_json, machine_header};

/// The label of the sign-in site: `sign-in.<domain>`.
pub const SIGN_IN_LABEL: &str = "sign-in";
/// The cookie of the Organization session, on the sign-in site only.
pub const ORG_COOKIE: &str = "__Host-sf_org";
/// The paths an app's front answers itself.
pub const SESSION_PATH: &str = "/_sf/session";
pub const SIGN_OUT_PATH: &str = "/_sf/sign-out";
/// How long a mailed code and an invitation's link work, as their mails say.
const CODE_SECONDS: i64 = 10 * 60;
const INVITATION_SECONDS: i64 = 7 * 86_400;
/// The largest form the sign-in site reads.
const FORM_BYTES: usize = 16 * 1024;

/// How members sign in to a server.
#[derive(Debug, Clone)]
pub struct SignInConfig {
    /// `https` in production. Browsers keep `__Host-` cookies over `http` only on `localhost`.
    pub scheme: String,
    /// The port in the addresses the server writes (links in mails, redirects); `None` uses the
    /// port it listens on, none when that is the scheme's own.
    pub port: Option<u16>,
    pub policy: SessionPolicy,
    /// The domains of their own that apps have, by the app's label (`support.acme.com` for
    /// `helpdesk`): the first is where people are, the others lead there.
    pub domains: BTreeMap<String, Vec<String>>,
    /// The name mails and pages show.
    pub org_name: String,
    /// How the MCP address reads the metadata document of a client (`client_id` an https
    /// address): over HTTPS by default.
    pub client_documents: crate::mcp::ClientDocuments,
    /// What the MCP address offers: code mode (`search` and `execute`) by default, or one tool
    /// per operation.
    pub mcp_tools: crate::McpTools,
}

impl Default for SignInConfig {
    fn default() -> Self {
        Self {
            scheme: "https".to_owned(),
            port: None,
            policy: SessionPolicy::default(),
            domains: BTreeMap::new(),
            org_name: "Organization".to_owned(),
            client_documents: crate::mcp::ClientDocuments::default(),
            mcp_tools: crate::McpTools::default(),
        }
    }
}

/// An app of the server, as the sign-in and the launcher know it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AppInfo {
    pub access: AppAccess,
    /// The name people see (`app.name`).
    pub name: String,
    /// One sentence for the people who use it (`app.summary`).
    pub summary: Option<String>,
    /// Its mark: a file of its bundle (`app.icon`).
    pub icon: Option<std::path::PathBuf>,
    /// The secrets it declares (the Vault's screens).
    pub secrets: Vec<crate::manifest::SecretDecl>,
    /// The connectors it declares.
    pub connectors: Vec<crate::manifest::ConnectorDecl>,
    /// Its events that leave it.
    pub leaving: Vec<String>,
    /// Its settings and flags (`declared_settings`); `None` when it has none.
    pub settings: Option<serde_json::Value>,
}

impl AppInfo {
    /// What a bundle declares.
    #[must_use]
    pub fn of(bundle: &crate::manifest::AppBundle) -> Self {
        Self {
            access: bundle.access.clone(),
            name: bundle.name.clone(),
            summary: bundle.summary.clone(),
            icon: bundle.icon.clone(),
            secrets: bundle.secrets.clone(),
            connectors: bundle.connectors.clone(),
            leaving: bundle.leaving.clone(),
            settings: bundle.settings.clone(),
        }
    }
}

/// A mail the sign-in sent, for the server's logs.
#[derive(Debug, Clone)]
pub struct SentMail {
    pub to: String,
    pub subject: String,
    /// Its text: sign-in codes and invitation links, which a local server shows in its log.
    pub text: String,
    pub path: Option<PathBuf>,
}

/// Why the members store could not open.
#[derive(Debug, thiserror::Error)]
pub enum SignInError {
    #[error(transparent)]
    Members(#[from] MemberError),
    #[error("the server has no base domain: sign-in needs one (sign-in.<domain>)")]
    NoDomain,
}

type Answers = Box<dyn Fn(&str) -> bool + Send + Sync>;
/// The host of an app and the tickets it accepts.
type AppHost = (Weak<sf_host::Host>, Arc<sf_host::SignedTickets>);

/// The members of the Organization and how they sign in: one per server.
pub struct Org {
    members: Mutex<Members>,
    config: SignInConfig,
    domain: String,
    /// `:port` or empty, known once the server listens.
    port: OnceLock<String>,
    /// Each app, by its label: given at boot, or by an installed version when it starts.
    apps: RwLock<BTreeMap<String, AppInfo>>,
    /// The host of each app that runs, by its label.
    hosts: RwLock<BTreeMap<String, AppHost>>,
    outbox: PathBuf,
    /// Who sends the mails; none: they stay in `outbox`.
    mail: OnceLock<Arc<crate::smtp::MailQueue>>,
    /// Whether an app's own domain can be used; none: all can.
    answers: OnceLock<Answers>,
    /// The server's state folder: where its Vault is.
    state_dir: PathBuf,
    /// The accounts being connected or renewed.
    accounts: Running,
    on_mail: Box<dyn Fn(SentMail) + Send + Sync>,
    /// Woken when a push is to leave ([`crate::push::run`]).
    pub(crate) pushes: tokio::sync::Notify,
}

/// The members' database, in the state folder.
pub(crate) const MEMBERS_FILE: &str = "members.sqlite";

/// The members of the server whose state folder this is, while it runs too (`stackforge
/// machines`); `None` when it signs nobody in.
///
/// # Errors
/// When the store fails.
pub fn members_of(state_dir: &Path) -> Result<Option<Members>, MemberError> {
    let file = state_dir.join(MEMBERS_FILE);
    file.is_file()
        .then(|| Members::file(&file, SessionPolicy::default()))
        .transpose()
}

/// Seconds since the epoch.
pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

impl Org {
    /// Opens `<state>/members.sqlite`; each app gets its default grants on its first install.
    ///
    /// # Errors
    /// When the store fails.
    pub fn open(
        state_dir: &Path,
        domain: &str,
        config: SignInConfig,
        apps: BTreeMap<String, AppInfo>,
        on_mail: impl Fn(SentMail) + Send + Sync + 'static,
    ) -> Result<Self, SignInError> {
        let members = Members::file(&state_dir.join(MEMBERS_FILE), config.policy)?;
        for (name, info) in &apps {
            members.install_app(name, &info.access)?;
            members.keep_webhook_events(name, &info.leaving)?;
            members.keep_settings(name, info.settings.as_ref())?;
        }
        Ok(Self {
            members: Mutex::new(members),
            config,
            domain: domain.trim_end_matches('.').to_ascii_lowercase(),
            port: OnceLock::new(),
            apps: RwLock::new(apps),
            hosts: RwLock::new(BTreeMap::new()),
            outbox: state_dir.join("outbox"),
            mail: OnceLock::new(),
            answers: OnceLock::new(),
            state_dir: state_dir.to_path_buf(),
            accounts: Running::default(),
            on_mail: Box::new(on_mail),
            pushes: tokio::sync::Notify::new(),
        })
    }

    /// Sends the sign-in's mails through `queue` from now on.
    pub(crate) fn send_through(&self, queue: Arc<crate::smtp::MailQueue>) {
        let _set = self.mail.set(queue);
    }

    /// The queue of the server's mails, when it has a provider.
    pub(crate) fn mail_queue(&self) -> Option<&Arc<crate::smtp::MailQueue>> {
        self.mail.get()
    }

    /// What an app's running version declares: its access gives the default grants on its
    /// first install; its name shows in the launcher.
    ///
    /// # Errors
    /// When the store fails.
    pub fn register_app(&self, name: &str, info: AppInfo) -> Result<(), MemberError> {
        {
            let members = self.members();
            members.install_app(name, &info.access)?;
            members.keep_webhook_events(name, &info.leaving)?;
            members.keep_settings(name, info.settings.as_ref())?;
        }
        self.apps
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(name.to_owned(), info);
        Ok(())
    }

    /// The host of the version of `name` that serves: what the front asks of an app for a person.
    pub(crate) fn serve_host(
        &self,
        name: &str,
        host: &Arc<sf_host::Host>,
        tickets: &Arc<sf_host::SignedTickets>,
    ) {
        self.hosts
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(name.to_owned(), (Arc::downgrade(host), Arc::clone(tickets)));
    }

    /// Calls the host of an app as a person, with a ticket of its own: the checks and the audit
    /// are those of a call the app makes for them.
    pub(crate) fn call_as(
        &self,
        name: &str,
        person: &str,
        op: &str,
        args: &serde_json::Value,
    ) -> sf_core::host::OpResult {
        use sf_core::host::TicketIssuer as _;
        use sf_core::host::{ErrorKind, HostError};
        let found = self
            .hosts
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(name)
            .and_then(|(host, tickets)| Some((host.upgrade()?, Arc::clone(tickets))));
        let unavailable = || HostError::new(ErrorKind::Unavailable, "This app does not answer.");
        let (host, tickets) = found.ok_or_else(unavailable)?;
        let ticket = tickets
            .issue(Actor::User(person.to_owned()))
            .ok_or_else(unavailable)?;
        let call = json!({
            "op": op,
            "resource": "main",
            "args": args,
            "ctx": { "request_id": "front", "ticket": ticket },
        });
        let result = tokio::task::block_in_place(|| host.call(&call, true));
        tickets.revoke(&ticket);
        result
    }

    /// The app of an address was removed: it leaves the launcher.
    pub(crate) fn forget_app(&self, name: &str) {
        let _forgotten = self.members().forget_app_of_machines(name);
        let _forgotten = self.members().undeclare_settings(name);
        let webhooks = self.members().forget_app_webhooks(name);
        if let (Ok(ids), Ok(vault)) = (webhooks, self.vault()) {
            for id in ids {
                let _gone = crate::webhooks_out::forget(&vault, &id, "server");
            }
        }
        self.apps
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(name);
    }

    /// The way outside.
    pub(crate) fn outside(&self) -> &dyn sf_host::Outside {
        self.accounts.outside()
    }

    /// A test answers the calls itself.
    #[cfg(test)]
    pub(crate) fn call_outside(&self, outside: Box<dyn sf_host::Outside>) {
        self.accounts.set_outside(outside);
    }

    /// The server's Vault.
    ///
    /// # Errors
    /// When its key or store cannot be opened.
    pub fn vault(&self) -> Result<Arc<crate::vault::Vault>, crate::vault::VaultError> {
        crate::vault::Vault::shared(&self.state_dir)
    }

    pub(crate) fn access(&self, app: &str) -> Option<AppAccess> {
        self.apps
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(app)
            .map(|info| info.access.clone())
    }

    /// Every app the server runs, by label.
    pub(crate) fn apps(&self) -> BTreeMap<String, AppInfo> {
        self.apps
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    /// Whether a person holds at least one access level in an app: the launcher lists it, and
    /// its pages open.
    #[must_use]
    pub fn opens(&self, person: &str, app: &str) -> bool {
        self.access(app).is_some_and(|access| {
            self.members()
                .levels(person, app, &access)
                .is_ok_and(|levels| !levels.is_empty())
        })
    }

    /// The access levels a person holds in an app (none: they may not open it).
    pub(crate) fn levels_of(&self, person: &str, app: &str) -> Vec<String> {
        self.access(app)
            .and_then(|access| self.members().levels(person, app, &access).ok())
            .unwrap_or_default()
    }

    /// The page of an app a person was given no access to.
    fn no_access_page(&self, app: &str) -> Response<Body> {
        let name = self
            .apps()
            .get(app)
            .map_or_else(|| app.to_owned(), |info| info.name.clone());
        let back = crate::hub::HUB_LABEL;
        let hub = (app != back && self.apps().contains_key(back))
            .then(|| key_link(&format!("{}/", self.origin(back)), "Back to the hub"));
        page(
            StatusCode::FORBIDDEN,
            &format!("No access to {name}"),
            &format!(
                "<p class=\"fg-muted\">None of your teams was given {}. Ask an admin of {} for it.</p>{}",
                escape(&name),
                escape(&self.config.org_name),
                hub.unwrap_or_default()
            ),
        )
    }

    /// The name people see for the app at `label`.
    pub(crate) fn app_name(&self, label: &str) -> Option<String> {
        self.apps().get(label).map(|info| info.name.clone())
    }

    /// The name people see for the Organization.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.config.org_name
    }

    /// The apps the server runs, by label.
    pub(crate) fn app_labels(&self) -> Vec<String> {
        self.apps
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .keys()
            .cloned()
            .collect()
    }

    /// The name mails and pages show.
    #[must_use]
    pub fn org_name(&self) -> &str {
        &self.config.org_name
    }

    pub(crate) fn client_documents(&self) -> &crate::mcp::ClientDocuments {
        &self.config.client_documents
    }

    /// The port the server listens on, for the addresses it writes.
    pub fn listening_on(&self, port: u16) {
        let port = self.config.port.unwrap_or(port);
        let default = matches!(
            (self.config.scheme.as_str(), port),
            ("https", 443) | ("http", 80)
        );
        let _set = self.port.set(if default {
            String::new()
        } else {
            format!(":{port}")
        });
    }

    /// The members store. A poisoned lock still holds a consistent store: SQLite commits
    /// each statement.
    pub fn members(&self) -> MutexGuard<'_, Members> {
        self.members.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn at(&self, host: &str) -> String {
        let port = self.port.get().map_or("", String::as_str);
        format!("{}://{host}{port}", self.config.scheme)
    }

    /// Where people are in an app or a site: `scheme://<label>.<domain>[:port]`, or the app's own
    /// domain once it answers.
    #[must_use]
    pub fn origin(&self, label: &str) -> String {
        match self.moved(label) {
            Some(own) => self.at(own),
            None => self.at(&format!("{label}.{}", self.domain)),
        }
    }

    /// [`Self::origin`], asked each time: an app's domain starts to answer while it runs.
    pub(crate) fn origin_now(
        org: &Arc<Self>,
        label: &str,
    ) -> Arc<dyn Fn() -> String + Send + Sync> {
        let (org, label) = (Arc::clone(org), label.to_owned());
        Arc::new(move || org.origin(&label))
    }

    /// The address an app writes in its mails (`app.url`): its own domain as soon as it has one,
    /// since a mail is read later.
    pub(crate) fn own_origin(&self, app: &str) -> String {
        match self.config.domains.get(app).and_then(|own| own.first()) {
            Some(own) => self.at(own),
            None => self.origin(app),
        }
    }

    /// The first domain of an app, when it answers: until then people stay where they were.
    fn moved(&self, app: &str) -> Option<&str> {
        let own = self.config.domains.get(app)?.first()?;
        self.answers
            .get()
            .is_none_or(|answers| answers(own))
            .then_some(own)
    }

    /// Says from now on which of the apps' domains answer.
    pub(crate) fn answers_when(&self, answers: impl Fn(&str) -> bool + Send + Sync + 'static) {
        let _set = self.answers.set(Box::new(answers));
    }

    /// Every address an app may be at, for a content security policy.
    fn every_app(&self) -> String {
        let own = self.domains().into_keys().map(|name| self.at(&name));
        std::iter::once(self.origin("*"))
            .chain(own)
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// Every domain of an app, and its app.
    pub(crate) fn domains(&self) -> BTreeMap<String, String> {
        let of = |(app, own): (&String, &Vec<String>)| {
            let app = app.clone();
            own.iter()
                .map(move |name| (name.clone(), app.clone()))
                .collect::<Vec<_>>()
        };
        self.config.domains.iter().flat_map(of).collect()
    }

    /// Invites an address into teams: mails the link, and returns it.
    ///
    /// # Errors
    /// When the address is already a person's, a team is unknown, or the store fails.
    pub fn invite(
        &self,
        email: &str,
        teams: &[&str],
        invited_by: Option<&str>,
    ) -> Result<String, MemberError> {
        let (_id, token) = self.members().invite(email, teams, invited_by, now())?;
        let link = format!("{}/invite?token={token}", self.origin(SIGN_IN_LABEL));
        let org = &self.config.org_name;
        self.mail(
            email,
            &format!("You are invited to {org}"),
            &format!(
                "You are invited to join {org}.\n\nOpen this link within 7 days to accept:\n{link}\n\nIf you did not expect this invitation, ignore this mail.\n"
            ),
            INVITATION_SECONDS,
        );
        Ok(link)
    }

    /// The directory as apps read it (`people.*`, `teams.list`, mail to `{ person }`).
    #[must_use]
    pub fn directory(&self) -> Directory {
        let members = self.members();
        let mut directory = Directory::default();
        if let Ok(teams) = members.teams() {
            directory.teams = teams.into_iter().collect();
        }
        if let Ok(people) = members.people() {
            for p in people {
                let person = Person {
                    mailbox: Mailbox {
                        email: p.email,
                        name: p.name,
                    },
                    kind: PersonKind::parse(&p.kind).unwrap_or(PersonKind::Member),
                    teams: p.teams,
                    locale: p.locale,
                    time_zone: p.time_zone,
                    disabled: p.disabled,
                };
                directory.people.insert(p.id, person);
            }
        }
        directory
    }

    /// Mails every admin.
    pub(crate) fn warn_admins(&self, subject: &str, text: &str) {
        let people = self.members().people().unwrap_or_default();
        for person in people {
            if !person.disabled && person.teams.iter().any(|t| t == ADMIN_TEAM) {
                self.mail(&person.email, subject, text, INVITATION_SECONDS);
            }
        }
    }

    /// Mails `text`. `ttl`: how many seconds it is worth something, for a mail that waits.
    pub(crate) fn mail(&self, to: &str, subject: &str, text: &str, ttl: i64) {
        let from = self.mail.get().map_or_else(
            || format!("no-reply@{}", self.domain),
            |queue| queue.from().to_owned(),
        );
        let name = Some(self.config.org_name.clone());
        let mut mail = server_mail(&from, name, to, subject, text);
        if let Some(queue) = self.mail.get() {
            let kept = queue.push(SIGN_IN_LABEL, &mail, Some(ttl));
            // The text holds a code or a link: it goes to the person only, never to the logs.
            (self.on_mail)(SentMail {
                to: to.to_owned(),
                subject: subject.to_owned(),
                text: kept.err().map(|e| e.to_string()).unwrap_or_default(),
                path: None,
            });
            return;
        }
        let path = self.outbox.join(format!("{}.eml", mail.message_id));
        if std::fs::create_dir_all(&self.outbox).is_ok()
            && std::fs::write(&path, mail.to_eml()).is_ok()
        {
            mail.path = Some(path);
        }
        (self.on_mail)(SentMail {
            to: to.to_owned(),
            subject: subject.to_owned(),
            text: text.to_owned(),
            path: mail.path,
        });
    }

    /// The `x-stackforge-actor` of a person in an app.
    pub(crate) fn actor_header(
        &self,
        person: &str,
        app: &str,
        assurance: &serde_json::Value,
    ) -> String {
        let access = self.access(app);
        let members = self.members();
        let row = members.person(person).ok().flatten();
        let levels = access
            .and_then(|access| members.levels(person, app, &access).ok())
            .unwrap_or_default();
        let header = json!({
            "kind": "user",
            "id": person,
            "name": row.as_ref().and_then(|r| r.name.clone()).unwrap_or_else(|| person.to_owned()),
            "teams": row.as_ref().map(|r| r.teams.clone()).unwrap_or_default(),
            "locale": row.as_ref().and_then(|r| r.locale.clone()),
            "time_zone": row.as_ref().and_then(|r| r.time_zone.clone()),
            "levels": levels,
            "assurance": assurance,
        });
        ascii_json(&header)
    }

    /// Sends the browser to an app with a one-time code, from a valid Organization session.
    fn handshake(&self, org_token: &str, app: &str, back: &str) -> Option<Response<Body>> {
        // An app the server does not run gets no code; the MCP address is no app, but signs
        // in the same way.
        if app != crate::mcp::MCP_LABEL {
            self.access(app)?;
        }
        let code = self.members().handshake_code(org_token, app, now()).ok()?;
        Some(redirect(
            &format!(
                "{}{SESSION_PATH}?code={code}&return={}",
                self.origin(app),
                encode(back)
            ),
            None,
        ))
    }
}

/// A mail of the server itself: a code or an invitation.
pub(crate) fn server_mail(
    from: &str,
    name: Option<String>,
    to: &str,
    subject: &str,
    text: &str,
) -> CapturedMail {
    let mut id = [0_u8; 8];
    let _filled = getrandom::fill(&mut id).is_ok();
    let hex: String = id.iter().map(|b| format!("{b:02x}")).collect();
    CapturedMail {
        message_id: format!("eml_sign_in_{hex}"),
        at: chrono::DateTime::<chrono::Utc>::from(SystemTime::now())
            .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        from: Mailbox {
            email: from.to_owned(),
            name,
        },
        to: vec![Mailbox {
            email: to.to_owned(),
            name: None,
        }],
        cc: Vec::new(),
        bcc: Vec::new(),
        reply_to: None,
        subject: subject.to_owned(),
        text: Some(text.to_owned()),
        html: None,
        attachments: Vec::new(),
        tag: Some("sign-in".to_owned()),
        headers: Vec::new(),
        request_id: None,
        actor: Actor::None,
        path: None,
    }
}

impl Place for Org {
    fn running(&self) -> &Running {
        &self.accounts
    }

    fn vault(&self) -> Result<Arc<crate::vault::Vault>, crate::vault::VaultError> {
        Self::vault(self)
    }

    fn declared(&self, app: &str) -> Vec<crate::manifest::ConnectorDecl> {
        self.apps()
            .remove(app)
            .map(|info| info.connectors)
            .unwrap_or_default()
    }

    fn callback(&self) -> String {
        format!("{}{CONNECTED_PATH}", self.origin(SIGN_IN_LABEL))
    }
}

/// The gate of one app.
pub struct AppGate {
    pub app: String,
    pub org: Arc<Org>,
    /// The apps a search asks; weak, since they hold this gate through their fronts.
    pub(crate) bridges: std::sync::Weak<crate::bridges::ServerBridges>,
}

/// The key of a machine a request carries: no cookie counts then.
fn key_of(request: &Request) -> Option<&str> {
    let header = request.headers().get(header::AUTHORIZATION)?;
    machine::bearer_key(header.to_str().ok()?)
}

/// A refusal a program reads.
fn refusal(status: StatusCode, code: &str, message: &str) -> Admission {
    let body = json!({ "ok": false, "error": { "code": code, "message": message } });
    let mut response = (
        status,
        [(header::CACHE_CONTROL, "no-store")],
        axum::Json(body),
    )
        .into_response();
    if status == StatusCode::UNAUTHORIZED {
        response
            .headers_mut()
            .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
    }
    Admission::Answer(response)
}

impl AppGate {
    /// A machine calls the actions of the app and its own routes, not what is made for people.
    fn machine(&self, key: &str, path: &str) -> Admission {
        // A mistyped key is known without asking the store.
        let holder = machine::is_machine_key(key)
            .then(|| self.org.members().holder(key, &self.app, now()))
            .transpose();
        let holder = match holder {
            Ok(Some(Some(holder))) => holder,
            Ok(_) => {
                return refusal(
                    StatusCode::UNAUTHORIZED,
                    "UNAUTHENTICATED",
                    "This key opens nothing here: it is wrong, ended or expired.",
                );
            }
            Err(_) => {
                return refusal(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "UNAVAILABLE",
                    "The server cannot read its keys now.",
                );
            }
        };
        if holder.levels.is_empty() {
            return refusal(
                StatusCode::FORBIDDEN,
                "FORBIDDEN",
                &format!("The machine {} was not given this app.", holder.name),
            );
        }
        if !path.starts_with("/api/")
            && (sf_front::assets::is_app_path(path) || path == "/_sf" || path.starts_with("/_sf/"))
        {
            return refusal(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                "A machine calls /api and the app's own routes.",
            );
        }
        Admission::Pass {
            header: Some(machine_header(&holder.id, &holder.name, &holder.levels)),
            actor: Actor::Machine {
                id: holder.id,
                key: holder.key,
            },
        }
    }
}

impl Gate for AppGate {
    fn admit(&self, request: &Request) -> Admission {
        let org = &self.org;
        let path = request.uri().path();
        if let Some(key) = key_of(request) {
            return self.machine(key, path);
        }
        // A page asked at another address of the app: people have one session, at one address.
        if let Some(own) = org.moved(&self.app)
            && sf_front::assets::is_navigation(request.method(), request.headers())
            && let Some(host) = request.headers().get(header::HOST)
            && sf_front::host_name(host.to_str().unwrap_or_default()) != own
        {
            let rest = request.uri().path_and_query().map_or("/", |p| p.as_str());
            return Admission::Answer(redirect(&format!("{}{rest}", org.at(own)), None));
        }
        let query = parse_form(request.uri().query().unwrap_or(""));
        if path == SESSION_PATH {
            let code = query.get("code").map_or("", String::as_str);
            let back = safe_return(query.get("return").map(String::as_str));
            return Admission::Answer(match org.members().exchange_code(code, &self.app, now()) {
                Ok(session) => {
                    let age = session.expires.saturating_sub(now()).max(0);
                    redirect(
                        &back,
                        Some(&session_cookie(SESSION_COOKIE, &session.token, age)),
                    )
                }
                Err(_) => page(
                    StatusCode::BAD_REQUEST,
                    "Sign-in link expired",
                    &format!(
                        "<p>This link has expired. <a href=\"{}\">Open the app again</a>.</p>",
                        escape(&back)
                    ),
                ),
            });
        }
        let token = cookie(request.headers(), SESSION_COOKIE);
        let session = token
            .as_deref()
            .and_then(|t| org.members().app_session(t, &self.app, now()).ok());
        if let (Some(info), true) = (&session, crate::hub::takes_body(&self.app, request)) {
            // A form of the person's own: the front hands the whole request, body included.
            let (org, info) = (Arc::clone(org), info.clone());
            return Admission::Take(Box::new(move |request| {
                Box::pin(async move { crate::hub::own_form(&org, &info, request).await })
            }));
        }
        if let (Some(info), true, Some(bridges)) = (
            &session,
            crate::search::takes(request),
            self.bridges.upgrade(),
        ) {
            let (org, info) = (Arc::clone(org), info.clone());
            return Admission::Take(Box::new(move |request| {
                Box::pin(async move { crate::search::answer(org, bridges, info, request).await })
            }));
        }
        if crate::hub::is_own_path(path) {
            return Admission::Answer(crate::hub::answer(
                org,
                &self.app,
                session.as_ref(),
                request,
                now(),
            ));
        }
        if path == SIGN_OUT_PATH {
            if let Some(info) = &session {
                let _revoked = org.members().revoke_session(&info.session);
            }
            return Admission::Answer(redirect(
                &format!("{}/signed-out", org.origin(SIGN_IN_LABEL)),
                Some(&session_cookie(SESSION_COOKIE, "", 0)),
            ));
        }
        match session {
            Some(info)
                if sf_front::assets::is_navigation(request.method(), request.headers())
                    && !org.opens(&info.person, &self.app) =>
            {
                Admission::Answer(org.no_access_page(&self.app))
            }
            Some(info)
                if request.method() == Method::GET && path.starts_with(sf_host::CONNECT_PATH) =>
            {
                if !org.opens(&info.person, &self.app) {
                    return Admission::Answer(org.no_access_page(&self.app));
                }
                // Off to the service, which sends the person back to the sign-in site, then here.
                let name = path.strip_prefix(sf_host::CONNECT_PATH).unwrap_or_default();
                let back = safe_return(query.get("return").map(String::as_str));
                let back = format!("{}{back}", org.origin(&self.app));
                let started =
                    Accounts(&**org).start(&self.app, name, &info.person, Some(back), true);
                Admission::Answer(
                    started.map_or_else(|why| not_connected_page(&why), |url| leave_for(&url)),
                )
            }
            Some(info) => {
                let assurance = json!({
                    "method": info.assurance.method.as_str(),
                    "at": info.assurance.at,
                });
                let header = org.actor_header(&info.person, &self.app, &assurance);
                Admission::Pass {
                    actor: Actor::User(info.person),
                    header: Some(header),
                }
            }
            None if request.method() == Method::GET || request.method() == Method::HEAD => {
                let back = request
                    .uri()
                    .path_and_query()
                    .map_or("/", |p| p.as_str())
                    .to_owned();
                Admission::Answer(redirect(
                    &format!(
                        "{}/?app={}&return={}",
                        org.origin(SIGN_IN_LABEL),
                        encode(&self.app),
                        encode(&back)
                    ),
                    None,
                ))
            }
            None => Admission::Answer(page(
                StatusCode::UNAUTHORIZED,
                "Signed out",
                "<p>Your session has ended: sign in again.</p>",
            )),
        }
    }
}

/// The sign-in site.
pub struct SignInSite(pub Arc<Org>);

impl Site for SignInSite {
    fn answer(&self, request: Request) -> BoxFuture<'_, Response<Body>> {
        Box::pin(async move {
            let mut response = self.serve(request).await;
            // A form posted here ends in a redirect to an app's address, and browsers hold
            // `form-action` to the redirect's target too: the apps of the domain are allowed.
            let csp = response
                .headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .and_then(|v| v.to_str().ok())
                .map(|v| {
                    v.replace(
                        "form-action 'self'",
                        &format!("form-action 'self' {}", self.0.every_app()),
                    )
                });
            if let Some(value) = csp.and_then(|v| HeaderValue::from_str(&v).ok()) {
                response
                    .headers_mut()
                    .insert(header::CONTENT_SECURITY_POLICY, value);
            }
            response
        })
    }
}

impl SignInSite {
    async fn serve(&self, request: Request) -> Response<Body> {
        let org = &self.0;
        if let Some(path) = request.uri().path().strip_prefix(SCIM_PATH)
            && (path.is_empty() || path.starts_with('/'))
        {
            let path = path.to_owned();
            return self.directory(request, &path).await;
        }
        if request.uri().path() == MACHINE_TOKEN_PATH {
            return crate::machines::token(org, request).await;
        }
        // The forms of this site are its own pages': no other page signs a browser in or out.
        if !from_own_pages(&request) {
            return page(StatusCode::FORBIDDEN, "Not from this address", "");
        }
        if crate::push_page::is_own_path(request.uri().path()) {
            return crate::push_page::answer(org, request).await;
        }
        let device = crate::push_page::device_of(&request);
        let method = request.method().clone();
        let path = request.uri().path().to_owned();
        let query = parse_form(request.uri().query().unwrap_or(""));
        let org_token = cookie(request.headers(), ORG_COOKIE);
        let flow = cookie(request.headers(), FLOW_COOKIE);
        let form = if method == Method::POST {
            match read_form(request).await {
                Some(form) => form,
                None => return page(StatusCode::PAYLOAD_TOO_LARGE, "Too large", ""),
            }
        } else {
            BTreeMap::new()
        };
        let field = |name: &str| {
            form.get(name)
                .or_else(|| query.get(name))
                .map_or("", String::as_str)
                .to_owned()
        };
        let app = field("app");
        let back = safe_return(Some(&field("return")));
        let signed_in = org_token
            .as_deref()
            .filter(|t| org.members().session(t, now()).is_ok());
        match (method, path.as_str()) {
            (Method::GET, "/") => {
                if let Some(token) = signed_in {
                    if app.is_empty() && crate::push_page::comes_back(&back) {
                        return redirect(&back, None);
                    }
                    return org.handshake(token, &app, &back).unwrap_or_else(|| {
                        page(StatusCode::OK, "Signed in", "<p>You are signed in.</p>")
                    });
                }
                email_form(org, &app, &back, None)
            }
            (Method::POST, "/code") => {
                let email = field("email");
                let code = org.members().sign_in_code(&email, now());
                if let Ok(Some(code)) = code {
                    org.mail(
                        &email,
                        &format!("Your sign-in code for {}", org.config.org_name),
                        &format!(
                            "Your sign-in code: {code}\n\nIt works once, for 10 minutes. If you did not ask for it, ignore this mail.\n"
                        ),
                        CODE_SECONDS,
                    );
                }
                // The same page whether the address is someone's or not.
                code_form(&email, &app, &back, None)
            }
            (Method::POST, "/verify") => {
                let email = field("email");
                let checked = org
                    .members()
                    .check_sign_in_code(&email, &field("code"), now());
                match checked {
                    Ok(person) => self.signed_in(&person, &app, &back, device.as_deref()),
                    Err(MemberError::Code(_)) => code_form(
                        &email,
                        &app,
                        &back,
                        Some("This code is not valid. Check the last mail, or ask for a new code."),
                    ),
                    Err(_) => error_page(),
                }
            }
            (Method::GET, "/invite") => invite_form(org, &field("token"), None),
            (Method::POST, "/invite") => {
                let token = field("token");
                let name = field("name");
                let name = name.trim();
                let accepted = org.members().accept_invitation(
                    &token,
                    &field("email"),
                    (!name.is_empty()).then_some(name),
                    now(),
                );
                match accepted {
                    Ok(person) => self.signed_in(&person, &app, &back, device.as_deref()),
                    Err(MemberError::Invitation(_) | MemberError::InvitationUnknown) => {
                        invite_form(
                            org,
                            &token,
                            Some(
                                "This invitation cannot be accepted: it has expired, was used, or was sent to another address.",
                            ),
                        )
                    }
                    Err(MemberError::EmailTaken(_)) => email_form(
                        org,
                        &app,
                        &back,
                        Some("This address already has an account: sign in."),
                    ),
                    Err(_) => error_page(),
                }
            }
            (Method::POST, "/sign-out") => {
                if let Some(info) = signed_in.and_then(|t| org.members().session(t, now()).ok()) {
                    let _revoked = org.members().revoke_session(&info.session);
                }
                redirect("/signed-out", Some(&session_cookie(ORG_COOKIE, "", 0)))
            }
            (Method::GET, "/signed-out") => page(
                StatusCode::OK,
                "Signed out",
                &format!(
                    "<p class=\"fg-muted\">You are signed out of every app.</p>{}",
                    key_link("/", "Sign in again")
                ),
            ),
            (Method::GET, COMPANY_START) => {
                match crate::company::start(org, &app, &back, &field("invitation")) {
                    None => redirect("/", None),
                    Some((address, flow)) => {
                        let kept = session_cookie(FLOW_COOKIE, &flow.written(), FLOW_SECONDS);
                        with_cookie(leave_for(&address), &kept)
                    }
                }
            }
            (Method::GET, COMPANY_PATH) => {
                let flow = Flow::read(flow.as_deref());
                let (app, back) = flow.as_ref().map_or_else(
                    || (String::new(), "/".to_owned()),
                    |flow| (flow.app.clone(), safe_return(Some(&flow.back))),
                );
                let ours = Arc::clone(org);
                // It calls the service.
                let done = tokio::task::spawn_blocking(move || {
                    crate::company::finish(&ours, &query, flow.as_ref())
                });
                let response = match done.await {
                    Ok(Ok(token)) => self.opened(&token, &app, &back, device.as_deref()),
                    Ok(Err(why)) => email_form(org, &app, &back, Some(why)),
                    Err(_) => error_page(),
                };
                with_cookie(response, &session_cookie(FLOW_COOKIE, "", 0))
            }
            (Method::GET, CONNECTED_PATH) => {
                let by = signed_in
                    .and_then(|t| org.members().session(t, now()).ok())
                    .map(|info| info.person);
                let org = Arc::clone(org);
                // It calls the service.
                let done = tokio::task::spawn_blocking(move || {
                    connected_page(Accounts(&*org).finish(&query, by.as_deref()))
                });
                done.await.unwrap_or_else(|_| error_page())
            }
            _ => page(StatusCode::NOT_FOUND, "Not found", ""),
        }
    }

    /// Starts the Organization session, sets its cookie, and goes on to the app.
    fn signed_in(
        &self,
        person: &str,
        app: &str,
        back: &str,
        device: Option<&str>,
    ) -> Response<Body> {
        let org = &self.0;
        let Ok((_id, token)) = org
            .members()
            .start_session(person, ProofMethod::EmailCode, now())
        else {
            return error_page();
        };
        self.opened(&token, app, back, device)
    }

    /// Answers the company's directory (SCIM 2.0), which gives its token and no cookie.
    async fn directory(&self, request: Request, path: &str) -> Response<Body> {
        let org = &self.0;
        let given = request.headers().get(header::AUTHORIZATION);
        let given = given.and_then(|value| value.to_str().ok()).unwrap_or("");
        let (scheme, token) = given.split_once(' ').unwrap_or_default();
        let token = if scheme.eq_ignore_ascii_case("bearer") {
            token.trim()
        } else {
            ""
        };
        match org.members().directory_opens(token, now()) {
            Ok(true) => {}
            Ok(false) => {
                let detail = "This is not the token of this Organization's directory.";
                let mut reply = scim_reply(scim_error(401, None, detail));
                let asks = HeaderValue::from_static("Bearer");
                reply.headers_mut().insert(header::WWW_AUTHENTICATE, asks);
                return reply;
            }
            Err(_) => return scim_reply(scim_error(500, None, "Something went wrong here.")),
        }
        let method = request.method().clone();
        let query = parse_form(request.uri().query().unwrap_or(""));
        let limited = http_body_util::Limited::new(request.into_body(), SCIM_BODY_MAX);
        let Ok(body) = limited.collect().await else {
            return scim_reply(scim_error(413, None, "The request is too big."));
        };
        let (ours, path) = (Arc::clone(org), path.to_owned());
        // A group of thousands takes a moment.
        let done = tokio::task::spawn_blocking(move || {
            let base = format!("{}{SCIM_PATH}", ours.origin(SIGN_IN_LABEL));
            let request = ScimRequest {
                method: method.as_str(),
                path: &path,
                query: &query,
                body: &body.to_bytes(),
                base: &base,
            };
            ours.members().scim(&request, now())
        });
        scim_reply(match done.await {
            Ok(Ok(reply)) => reply,
            _ => scim_error(500, None, "Something went wrong here."),
        })
    }

    /// Sets the cookie of the Organization session just started, and goes on to the app. `device`:
    /// the browser, when it shows pushes.
    fn opened(&self, token: &str, app: &str, back: &str, device: Option<&str>) -> Response<Body> {
        let org = &self.0;
        crate::push_page::signed_in(org, device, token);
        let cookie = session_cookie(ORG_COOKIE, token, org.config.policy.idle);
        let response = if app.is_empty() && crate::push_page::comes_back(back) {
            redirect(back, None)
        } else {
            org.handshake(token, app, back)
                .unwrap_or_else(|| page(StatusCode::OK, "Signed in", "<p>You are signed in.</p>"))
        };
        with_cookie(response, &cookie)
    }
}

pub(crate) fn session_cookie(name: &str, value: &str, max_age: i64) -> String {
    format!("{name}={value}; Path=/; Max-Age={max_age}; HttpOnly; Secure; SameSite=Lax")
}

/// A path of the same site to go back to: anything else goes to `/`.
pub(crate) fn safe_return(back: Option<&str>) -> String {
    match back {
        Some(b) if b.starts_with('/') && !b.starts_with("//") && !b.contains('\\') => b.to_owned(),
        _ => "/".to_owned(),
    }
}

pub(crate) fn redirect(to: &str, cookie: Option<&str>) -> Response<Body> {
    let mut response =
        (StatusCode::SEE_OTHER, [(header::CACHE_CONTROL, "no-store")]).into_response();
    if let Ok(location) = HeaderValue::from_str(to) {
        response.headers_mut().insert(header::LOCATION, location);
    }
    if let Some(value) = cookie.and_then(|c| HeaderValue::from_str(c).ok()) {
        response.headers_mut().append(header::SET_COOKIE, value);
    }
    response
}

fn scim_reply(reply: ScimReply) -> Response<Body> {
    let body = reply.body.map_or(String::new(), |body| body.to_string());
    let mut response = Response::new(Body::from(body));
    *response.status_mut() =
        StatusCode::from_u16(reply.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let headers = response.headers_mut();
    for (name, value) in [
        (header::CONTENT_TYPE, "application/scim+json"),
        (header::CACHE_CONTROL, "no-store"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    response
}

fn with_cookie(mut response: Response<Body>, cookie: &str) -> Response<Body> {
    if let Ok(value) = HeaderValue::from_str(cookie) {
        response.headers_mut().append(header::SET_COOKIE, value);
    }
    response
}

/// The stylesheet of the pages drawn here: @forgeron/ui's tokens, keys, fields and sign-in block,
/// generated by `bun run sign-in-css` (scripts/sign-in-css.ts). Served inline, under its hash.
const KIT_CSS: &str = include_str!("sign-in.css");

/// The `style-src` source of [`KIT_CSS`]: its SHA-256, so that no other style runs.
fn kit_css_source() -> &'static str {
    static SOURCE: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        use base64::Engine as _;
        use sha2::Digest as _;
        let digest = sha2::Sha256::digest(KIT_CSS.as_bytes());
        format!(
            "'sha256-{}'",
            base64::engine::general_purpose::STANDARD.encode(digest)
        )
    });
    &SOURCE
}

/// The policy of a page of the runtime, which `ancestors` alone may show in a frame.
fn page_policy(ancestors: &str) -> String {
    format!(
        "default-src 'none'; style-src {}; font-src data:; img-src data:; form-action 'self'; {ancestors}",
        kit_css_source()
    )
}

/// Lets `sites` show a [`page`] in a frame.
pub(crate) fn framed_by(mut page: Response<Body>, sites: &[String]) -> Response<Body> {
    let policy = page_policy(&sf_front::frame_ancestors(sites));
    if let Ok(policy) = HeaderValue::from_str(&policy) {
        let headers = page.headers_mut();
        headers.insert(header::CONTENT_SECURITY_POLICY, policy);
        headers.remove(header::X_FRAME_OPTIONS);
    }
    page
}

/// A page of the runtime itself (sign in, a refusal, a consent), as a card of the kit's sign-in
/// block in the middle of the page. `body` is HTML: paragraphs, a form of `fg-field`s and
/// `fg-btn`s, links.
pub(crate) fn page(status: StatusCode, title: &str, body: &str) -> Response<Body> {
    let html = format!(
        "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><meta name=\"referrer\" content=\"no-referrer\"><title>{}</title><style>{KIT_CSS}</style></head><body class=\"fg-auth-page\"><main class=\"fg-slab fg-auth\"><div class=\"fg-auth-head\"><span class=\"fg-auth-mark\" aria-hidden=\"true\"></span><h1 class=\"fg-b-h2\">{}</h1></div>{body}</main></body></html>",
        escape(title),
        escape(title)
    );
    let policy = page_policy("frame-ancestors 'none'");
    let mut response = (
        status,
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
            (header::X_FRAME_OPTIONS, "DENY"),
        ],
        html,
    )
        .into_response();
    if let Ok(value) = HeaderValue::from_str(&policy) {
        response
            .headers_mut()
            .insert(header::CONTENT_SECURITY_POLICY, value);
    }
    response
}

/// What a person who opens a paused app reads (C9).
pub(crate) fn paused_page(
    text: &str,
    since: chrono::DateTime<chrono::Utc>,
    org: Option<&str>,
) -> Response<Body> {
    page(
        StatusCode::SERVICE_UNAVAILABLE,
        "This app is paused",
        &format!(
            "<p>{}</p><p class=\"fg-muted\">Since {}. Its data is kept. An admin of {} can say when it is back.</p>",
            escape(text),
            since.format("%Y-%m-%d"),
            escape(org.unwrap_or("the server")),
        ),
    )
}

/// A link drawn as a key of the kit, for the way on from a page.
pub(crate) fn key_link(href: &str, label: &str) -> String {
    format!(
        "<a class=\"fg-btn fg-btn-secondary fg-btn-lg\" href=\"{}\">{}</a>",
        escape(href),
        escape(label)
    )
}

/// Sends a person to a service, which does not hear from where.
pub(crate) fn leave_for(url: &str) -> Response<Body> {
    let mut response = redirect(url, None);
    let policy = HeaderValue::from_static("no-referrer");
    response
        .headers_mut()
        .insert(header::REFERRER_POLICY, policy);
    response
}

/// How connecting an account ended: back where the person was, or why it did not work.
pub(crate) fn connected_page(done: Result<Connected, String>) -> Response<Body> {
    match done {
        Ok(Connected { back: Some(back) }) => redirect(&back, None),
        Ok(Connected { back: None }) => page(
            StatusCode::OK,
            "The account is connected",
            "<p class=\"fg-muted\">You can close this page.</p>",
        ),
        Err(why) => not_connected_page(&why),
    }
}

pub(crate) fn not_connected_page(why: &str) -> Response<Body> {
    page(
        StatusCode::BAD_REQUEST,
        "Nothing was connected",
        &format!("<p>{}</p>", escape(why)),
    )
}

pub(crate) fn error_page() -> Response<Body> {
    page(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Something went wrong",
        "<p>Try again in a moment.</p>",
    )
}

fn hidden(app: &str, back: &str) -> String {
    format!(
        "<input type=\"hidden\" name=\"app\" value=\"{}\"><input type=\"hidden\" name=\"return\" value=\"{}\">",
        escape(app),
        escape(back)
    )
}

pub(crate) fn notice(message: Option<&str>) -> String {
    message.map_or_else(String::new, |m| {
        format!(
            "<div role=\"alert\" class=\"fg-alert fg-c-red\"><p class=\"fg-alert-body\">{}</p></div>",
            escape(m)
        )
    })
}

/// A field of a form, as the kit's `Field` draws it.
pub(crate) fn field(id: &str, label: &str, input: &str) -> String {
    format!(
        "<div class=\"fg-field\"><label class=\"fg-field-label\" for=\"{id}\">{label}</label><input class=\"fg-input\" id=\"{id}\" {input}></div>"
    )
}

/// The field of the code sent by mail.
pub(crate) fn code_field() -> String {
    field(
        "code",
        "Code",
        "name=\"code\" inputmode=\"numeric\" autocomplete=\"one-time-code\" pattern=\"[0-9]{6}\" placeholder=\"6 digits\" required autofocus",
    )
}

/// The primary key of a form.
pub(crate) fn submit(label: &str) -> String {
    format!("<button type=\"submit\" class=\"fg-btn fg-btn-primary fg-btn-lg\">{label}</button>")
}

/// The way in with the company's account, when there is one, above the others. `query`: what
/// the person came with.
fn company_link(org: &Org, query: &str) -> (String, bool) {
    let Some(company) = org.members().company().ok().flatten() else {
        return (String::new(), false);
    };
    let link = format!(
        "<a class=\"fg-btn fg-btn-primary fg-btn-lg\" href=\"{}\">Continue with {}</a>",
        escape(&format!("{COMPANY_START}?{query}")),
        escape(&company.name)
    );
    (link, company.required)
}

fn or(text: &str) -> String {
    format!("<div class=\"fg-or\">{text}</div>")
}

pub(crate) fn email_form(
    org: &Org,
    app: &str,
    back: &str,
    message: Option<&str>,
) -> Response<Body> {
    let query = format!("app={}&return={}", encode(app), encode(back));
    let (company, only) = company_link(org, &query);
    let company = match (company.as_str(), only) {
        ("", _) => company,
        (_, true) => company + &or("for admins"),
        (_, false) => company + &or("or"),
    };
    page(
        StatusCode::OK,
        &format!("Sign in to {}", org.config.org_name),
        &format!(
            "{}{company}<form method=\"post\" action=\"/code\">{}{}{}</form><p class=\"fg-auth-hint\">No password: the code we mail you signs you in to every app of {}.</p>",
            notice(message),
            field(
                "email",
                "Work email",
                "type=\"email\" name=\"email\" placeholder=\"name@company.com\" autocomplete=\"username\" required autofocus"
            ),
            hidden(app, back),
            submit("Send me a code"),
            escape(&org.config.org_name)
        ),
    )
}

fn code_form(email: &str, app: &str, back: &str, message: Option<&str>) -> Response<Body> {
    page(
        StatusCode::OK,
        "Check your mail",
        &format!(
            "{}<p class=\"fg-muted\">If {} has an account, a code is on its way.</p><form method=\"post\" action=\"/verify\"><input type=\"hidden\" name=\"email\" value=\"{}\">{}{}{}</form><p class=\"fg-auth-hint\">It works once, for 10 minutes. <a href=\"/\">Use another address</a>.</p>",
            notice(message),
            escape(email),
            escape(email),
            code_field(),
            hidden(app, back),
            submit("Sign in")
        ),
    )
}

fn invite_form(org: &Org, token: &str, message: Option<&str>) -> Response<Body> {
    let (company, only) = company_link(org, &format!("invitation={}", encode(token)));
    if only {
        return page(
            StatusCode::OK,
            "Accept the invitation",
            &format!("{}{company}", notice(message)),
        );
    }
    let company = if company.is_empty() {
        company
    } else {
        company + &or("or")
    };
    page(
        StatusCode::OK,
        "Accept the invitation",
        &format!(
            "{}{company}<form method=\"post\" action=\"/invite\"><input type=\"hidden\" name=\"token\" value=\"{}\">{}{}{}</form>",
            notice(message),
            escape(token),
            field(
                "email",
                "The address this invitation was sent to",
                "type=\"email\" name=\"email\" autocomplete=\"username\" required autofocus"
            ),
            field("name", "Your name", "name=\"name\" autocomplete=\"name\""),
            submit("Join")
        ),
    )
}

/// HTML text and attribute values.
pub(crate) fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

/// Percent-encodes a query value.
pub(crate) fn encode(text: &str) -> String {
    let mut out = String::new();
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~' | b'/') {
            out.push(char::from(b));
        } else {
            let _written = write!(out, "%{b:02X}");
        }
    }
    out
}

/// `application/x-www-form-urlencoded`, the form of queries and of HTML forms.
pub(crate) fn parse_form(text: &str) -> BTreeMap<String, String> {
    text.split('&')
        .filter(|pair| !pair.is_empty())
        .map(|pair| {
            let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
            (decode(k), decode(v))
        })
        .collect()
}

fn decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while let Some(&b) = bytes.get(i) {
        match b {
            b'+' => out.push(b' '),
            b'%' => {
                let hex = bytes
                    .get(i + 1..i + 3)
                    .and_then(|h| std::str::from_utf8(h).ok())
                    .and_then(|h| u8::from_str_radix(h, 16).ok());
                if let Some(value) = hex {
                    out.push(value);
                    i += 2;
                } else {
                    out.push(b'%');
                }
            }
            _ => out.push(b),
        }
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) async fn read_form(request: Request) -> Option<BTreeMap<String, String>> {
    let limited = http_body_util::Limited::new(request.into_body(), FORM_BYTES);
    let bytes = limited.collect().await.ok()?.to_bytes();
    Some(parse_form(std::str::from_utf8(&bytes).ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forms_decode_and_values_encode() {
        let form = parse_form("email=ada%40b.c&name=Ada+L%C3%A9a&return=%2Fx%3Fa%3D1&bad=%zz");
        assert_eq!(form["email"], "ada@b.c");
        assert_eq!(form["name"], "Ada Léa");
        assert_eq!(form["return"], "/x?a=1");
        assert_eq!(form["bad"], "%zz");
        assert_eq!(decode(&encode("/x?a=1&b=é")), "/x?a=1&b=é");
    }

    #[test]
    fn only_paths_of_the_same_site_are_returned_to() {
        assert_eq!(safe_return(Some("/tasks/1?x=2")), "/tasks/1?x=2");
        assert_eq!(safe_return(Some("//evil.example")), "/");
        assert_eq!(safe_return(Some("https://evil.example")), "/");
        assert_eq!(safe_return(Some("/\\evil.example")), "/");
        assert_eq!(safe_return(None), "/");
    }

    #[test]
    fn escapes_what_a_page_echoes() {
        assert_eq!(
            escape("<a href=\"x\">'&"),
            "&lt;a href=&quot;x&quot;&gt;&#39;&amp;"
        );
    }
}
