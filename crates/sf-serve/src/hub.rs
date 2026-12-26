//! The hub and the launcher (P2-15). A member opens `hub.<domain>` and sees the apps they may
//! use; in every app, the shared bar's launcher lists the same apps and goes from one to the
//! other without signing in again (the C10 handshake sets the other app's cookie).
//!
//! The front door answers what the bar and the hub read, on the address of each app and with
//! that app's own cookie, so that no page reaches another origin:
//!
//! - `GET /_sf/launcher`: the Organization, the person, the hub's address, and the apps where the
//!   person holds at least one access level (the hub itself aside).
//! - `GET /_sf/icons/<app>`: the mark of an app the person may open, from its bundle, so that
//!   the bar of one app shows the marks of the others without reaching their addresses.
//! - `POST /_sf/search`: what the person looks for, in every app they may open (search.rs).
//! - `GET /_sf/notifications/mail`: when the mails that go with the notifications leave, as the
//!   person and the admins chose. `POST /_sf/notifications/mail/<wait|now|never|default>
//!   [?app=<app>[&message=<message>]]` chooses it for them, for an app or one of its messages.
//! - `GET /_sf/notifications/devices`: the browsers that show their pushes, added on the sign-in
//!   site (`GET /_sf/notifications/add-device?return=<path>` leads there and back).
//!   `POST /_sf/notifications/devices/<id>/<delete|hide|show>` removes one, or hides what the
//!   pushes say on it. `GET /_sf/notifications/push` and `POST
//!   /_sf/notifications/push/<on|off|default>[?app=…[&message=…]]` are for the pushes what `mail`
//!   is for the mails.
//! - `GET /_sf/notifications[?before=<id>]`: the person's inbox across the apps they may open,
//!   newest first, 50 a page, with the number of unread ones (`notification.send`).
//!   `POST /_sf/notifications/<id>/read`, `/<id>/unread` and `POST /_sf/notifications/read-all`
//!   mark them, with the same header as below.
//! - `GET /_sf/waiting`: the approvals of the apps they may open that wait for the person, the
//!   nearest deadline first, then the oldest. `POST /_sf/waiting/<app>` with
//!   `{"run", "step", "approved", "comment"}` answers one; the app's own host checks who answers.
//! - On the hub only, the person's account: `GET /_sf/account` (profile and open sessions),
//!   `POST /_sf/account/sessions/<id>/sign-out` and `POST /_sf/account/sign-out-others`. A
//!   `POST` needs the `x-stackforge-request` header, which a page of another site cannot send
//!   without a preflight the front never grants.
//! - The person's own secrets (the Vault): `GET /_sf/account` lists the person secrets of the
//!   apps they may open, set or not (never a value); `POST /_sf/account/secrets/<app>/<NAME>`
//!   with `{"value": "…"}` sets one, `POST /_sf/account/secrets/<app>/<NAME>/delete` removes it.
//! - The accounts they connected (`connectors`, `delegated`): `connections` of the same answer,
//!   and `POST /_sf/account/connections/<app>/<name>/delete` takes one back.
//! - The person's own phone, where the urgent messages reach them: `POST /_sf/account/phone` with
//!   `{"phone": "+33…"}` sends a code there, `/_sf/account/phone/prove` with `{"code": "…"}` keeps
//!   the number, `/_sf/account/phone/delete` forgets it.

use std::path::Path;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError};
use sf_host::MailChoice;
use sf_members::{SessionInfo, Told};

use crate::accounts::Accounts;
use crate::sign_in::{MEMBERS_FILE, Org, SIGN_OUT_PATH};

/// The label of the hub's address: `hub.<domain>`. The hub is an app like the others.
pub const HUB_LABEL: &str = "hub";
pub const LAUNCHER_PATH: &str = "/_sf/launcher";
pub const ACCOUNT_PATH: &str = "/_sf/account";
const NOTIFICATIONS_PATH: &str = "/_sf/notifications";
const NOTIFICATIONS_PREFIX: &str = "/_sf/notifications/";
const MAIL_PATH: &str = "/_sf/notifications/mail";
const PUSH_CHOICE_PATH: &str = "/_sf/notifications/push";
const DEVICES_PATH: &str = "/_sf/notifications/devices";
const ADD_DEVICE_PATH: &str = "/_sf/notifications/add-device";
const WAITING_PATH: &str = "/_sf/waiting";
const WAITING_PREFIX: &str = "/_sf/waiting/";
/// The largest answer to an approval: its comment holds 2000 characters.
const ANSWER_FORM_BYTES: usize = 16 * 1024;
const ICONS_PREFIX: &str = "/_sf/icons/";
/// The largest icon the front serves.
const ICON_BYTES: u64 = 256 * 1024;
const SESSIONS_PREFIX: &str = "/_sf/account/sessions/";
const SIGN_OUT_SUFFIX: &str = "/sign-out";
pub const SIGN_OUT_OTHERS_PATH: &str = "/_sf/account/sign-out-others";
const SECRETS_PREFIX: &str = "/_sf/account/secrets/";
/// The accounts a person connected: `<app>/<name>/delete` takes one back.
const CONNECTIONS_PREFIX: &str = "/_sf/account/connections/";
const PHONE_PATH: &str = "/_sf/account/phone";
const DELETE_SUFFIX: &str = "/delete";
/// The largest form a secret is sent in: the value's bound and room for the JSON around it.
const SECRET_FORM_BYTES: usize = sf_core::host::limits::SECRET_BYTES + 1024;
/// The header a page sends with each `POST` of its account.
pub const REQUEST_HEADER: &str = "x-stackforge-request";

/// One app of the launcher.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LauncherApp {
    /// Its label: `notes` for `notes.<domain>`.
    pub id: String,
    pub name: String,
    pub summary: Option<String>,
    pub url: String,
    /// Where the bar reads its mark, on any app's address (`/_sf/icons/<id>`).
    pub icon: Option<String>,
}

impl LauncherApp {
    /// The address of a path of the app; its first page without one.
    fn address_of(&self, link: Option<&str>) -> String {
        let path = link.unwrap_or("/");
        format!("{}{}", self.url, path.strip_prefix('/').unwrap_or(path))
    }
}

/// The seconds of a time as host-api/1 writes it.
fn seconds(value: Option<&Value>) -> Option<i64> {
    let text = value?.as_str()?;
    let time = chrono::DateTime::parse_from_rfc3339(text).ok()?;
    Some(time.timestamp())
}

impl Org {
    /// The apps a person may open, by name: those where they hold at least one level. A
    /// disabled or unknown person has none. The hub is not one of them: the bar links it apart.
    #[must_use]
    pub fn launcher_apps(&self, person: &str) -> Vec<LauncherApp> {
        let apps = self.apps();
        let members = self.members();
        let mut open: Vec<LauncherApp> = apps
            .into_iter()
            .filter(|(label, _)| label != HUB_LABEL)
            .filter(|(label, info)| {
                members
                    .levels(person, label, &info.access)
                    .is_ok_and(|levels| !levels.is_empty())
            })
            .map(|(label, info)| LauncherApp {
                url: format!("{}/", self.origin(&label)),
                icon: info.icon.as_ref().map(|_| format!("{ICONS_PREFIX}{label}")),
                id: label,
                name: info.name,
                summary: info.summary,
            })
            .collect();
        drop(members);
        open.sort_by(|a, b| {
            a.name
                .to_lowercase()
                .cmp(&b.name.to_lowercase())
                .then_with(|| a.id.cmp(&b.id))
        });
        open
    }

    /// The hub's address, when the server runs one.
    #[must_use]
    pub fn hub_url(&self) -> Option<String> {
        self.apps()
            .contains_key(HUB_LABEL)
            .then(|| format!("{}/", self.origin(HUB_LABEL)))
    }

    fn person_json(&self, person: &str) -> Value {
        let members = self.members();
        let row = members.person(person).ok().flatten();
        let names: std::collections::BTreeMap<String, String> =
            members.teams().unwrap_or_default().into_iter().collect();
        drop(members);
        let teams: Vec<Value> = row
            .as_ref()
            .map(|r| r.teams.clone())
            .unwrap_or_default()
            .into_iter()
            .map(|id| {
                let name = names.get(&id).cloned().unwrap_or_else(|| id.clone());
                json!({ "id": id, "name": name })
            })
            .collect();
        json!({
            "id": person,
            "name": row.as_ref().and_then(|r| r.name.clone()),
            "email": row.as_ref().map(|r| r.email.clone()),
            "teams": teams,
        })
    }

    /// What the shared bar reads in `app`.
    #[must_use]
    pub fn launcher_json(&self, person: &str, app: &str) -> Value {
        let apps: Vec<Value> = self
            .launcher_apps(person)
            .into_iter()
            .map(|a| {
                json!({ "id": a.id, "name": a.name, "summary": a.summary, "url": a.url, "icon": a.icon })
            })
            .collect();
        json!({
            "organization": { "name": self.name() },
            "person": self.person_json(person),
            "current": app,
            "hub": self.hub_url(),
            "account": self.hub_url().map(|hub| format!("{hub}account")),
            "signOut": SIGN_OUT_PATH,
            "mcp": {
                "url": format!("{}{}", self.origin(crate::mcp::MCP_LABEL), crate::mcp::MCP_PATH),
                "name": crate::mcp::connector_name(self.name()),
            },
            "apps": apps,
        })
    }

    /// A page of the person's inbox: what the apps they may open now sent them.
    fn inbox_json(
        &self,
        person: &str,
        before: Option<i64>,
    ) -> Result<Value, sf_members::MemberError> {
        let apps: std::collections::BTreeMap<String, LauncherApp> = self
            .launcher_apps(person)
            .into_iter()
            .map(|a| (a.id.clone(), a))
            .collect();
        let labels: Vec<String> = apps.keys().cloned().collect();
        let page = self.members().inbox(person, &labels, before)?;
        let notifications: Vec<Value> = page
            .notices
            .iter()
            .filter_map(|n| {
                let app = apps.get(&n.app)?;
                Some(json!({
                    "id": n.id.to_string(),
                    "app": app.id,
                    "appName": app.name,
                    "icon": app.icon,
                    "title": n.title,
                    "body": n.body,
                    "url": app.address_of(n.link.as_deref()),
                    "by": n.by.as_ref().map(|(id, name)| json!({ "id": id, "name": name })),
                    "tag": n.tag,
                    "at": n.created,
                    "read": n.read,
                }))
            })
            .collect();
        Ok(json!({
            "unread": page.unread,
            "notifications": notifications,
            "next": page.next.map(|id| id.to_string()),
        }))
    }

    /// The approvals that wait for the person, across the apps they may open. An app that does not
    /// answer is left out: the others show.
    fn waiting_json(&self, person: &str) -> Value {
        let mut waiting = Vec::new();
        for app in self.launcher_apps(person) {
            let Ok(said) = self.call_as(&app.id, person, "approval.list", &json!({})) else {
                continue;
            };
            let approvals = said.get("approvals").and_then(Value::as_array);
            for asked in approvals.into_iter().flatten() {
                let field = |name: &str| asked.get(name).cloned().unwrap_or(Value::Null);
                let approved = asked
                    .get("answers")
                    .and_then(Value::as_array)
                    .map_or(0, |all| {
                        all.iter()
                            .filter(|a| a.get("approved").and_then(Value::as_bool) == Some(true))
                            .count()
                    });
                let by = asked.get("asked_by").and_then(Value::as_str).map(|id| {
                    let row = self.members().person(id).ok().flatten();
                    json!({ "id": id, "name": row.and_then(|r| r.name) })
                });
                let at = seconds(asked.get("asked_at")).unwrap_or_default();
                let until = seconds(asked.get("until"));
                let entry = json!({
                    "app": app.id,
                    "appName": app.name,
                    "icon": app.icon,
                    "run": field("run"),
                    "step": field("step"),
                    "workflow": field("name"),
                    "title": field("title"),
                    "show": field("show"),
                    "need": field("need"),
                    "signAt": Value::Null,
                    "url": app.address_of(asked.get("link").and_then(Value::as_str)),
                    "by": by,
                    "at": at,
                    "until": until,
                    "approved": approved,
                });
                waiting.push((until.unwrap_or(i64::MAX), at, entry));
            }
        }
        waiting.sort_by_key(|(until, at, _)| (*until, *at));
        let waiting: Vec<Value> = waiting.into_iter().map(|(_, _, entry)| entry).collect();
        json!({ "waiting": waiting })
    }

    /// The account page's data: the person and their open sessions, this one marked.
    #[must_use]
    pub fn account_json(&self, info: &SessionInfo, now: i64) -> Value {
        let apps = self.apps();
        let sessions = self
            .members()
            .sessions_of(&info.person, now)
            .unwrap_or_default();
        let sessions: Vec<Value> = sessions
            .into_iter()
            .map(|s| {
                let names: Vec<String> = s
                    .apps
                    .iter()
                    .map(|label| {
                        apps.get(label)
                            .map_or_else(|| label.clone(), |a| a.name.clone())
                    })
                    .collect();
                json!({
                    "id": s.id,
                    "current": s.id == info.session,
                    "method": s.method,
                    "created": s.created,
                    "lastUsed": s.touched,
                    "expires": s.expires,
                    "apps": names,
                })
            })
            .collect();
        json!({
            "person": self.person_json(&info.person),
            "sessions": sessions,
            "secrets": self.person_secrets_json(&info.person),
            "connections": self.person_accounts_json(&info.person),
            "phone": self
                .members()
                .phone_of(&info.person)
                .ok()
                .flatten()
                .map(|phone| crate::sms::masked(&phone)),
        })
    }

    /// The accounts the apps the person may open ask them for, connected or not.
    fn person_accounts_json(&self, person: &str) -> Vec<Value> {
        let mut out = Vec::new();
        for (label, info) in self.apps() {
            if !self.opens(person, &label) {
                continue;
            }
            for mut account in Accounts(self).of_person(&label, person) {
                if let Some(account) = account.as_object_mut() {
                    account.insert("app".into(), json!(label));
                    account.insert("appName".into(), json!(info.name));
                }
                out.push(account);
            }
        }
        out
    }

    /// The person secrets of the apps the person may open: what each is for, and whether they
    /// gave it (when), never its value.
    fn person_secrets_json(&self, person: &str) -> Vec<Value> {
        let set = self.vault().and_then(|v| v.list(None)).unwrap_or_default();
        let mut out = Vec::new();
        for (label, info) in self.apps() {
            if !self.opens(person, &label) {
                continue;
            }
            for decl in info.secrets.iter().filter(|d| d.per_person) {
                let given = set.iter().find(|s| {
                    s.app == label && s.person.as_deref() == Some(person) && s.name == decl.name
                });
                out.push(json!({
                    "app": label,
                    "appName": info.name,
                    "name": decl.name,
                    "label": decl.label.clone().unwrap_or_else(|| decl.name.clone()),
                    "help": decl.help,
                    "why": decl.why,
                    "kind": decl.kind,
                    "set": given.is_some(),
                    "updatedAt": given.map(|g| g.updated_at.clone()),
                }));
            }
        }
        out
    }
}

/// The inboxes of the Organization, for the notifications of one app.
struct AppInbox {
    org: Arc<Org>,
    app: String,
}

/// Where the host of the app `label` leaves its notifications.
pub(crate) fn inbox_for(org: &Arc<Org>, label: &str) -> Arc<dyn sf_host::Inbox> {
    Arc::new(AppInbox {
        org: Arc::clone(org),
        app: label.to_owned(),
    })
}

impl sf_host::Inbox for AppInbox {
    fn deliver(&self, n: &sf_host::Notification) -> Result<String, HostError> {
        let notice = sf_members::Notice {
            app: &self.app,
            person: &n.person,
            title: &n.title,
            body: n.body.as_deref(),
            link: n.link.as_deref(),
            by: n.by.as_deref(),
            tag: n.tag.as_deref(),
            message: n.message.as_deref(),
            pushed: n.push.is_some(),
        };
        let id = self
            .org
            .members()
            .notify(&notice, crate::sign_in::now())
            .map_err(|e| inbox_failed(&e))?;
        if let Some(push) = &n.push {
            crate::push::queue(&self.org, &n.person, id, push).map_err(|e| inbox_failed(&e))?;
        }
        Ok(id.to_string())
    }

    fn notice(
        &self,
        person: &str,
        id: &str,
        tag: Option<&str>,
    ) -> Result<(MailChoice, bool), HostError> {
        let (chosen, read) = self
            .org
            .members()
            .message_mail(person, &self.app, id, tag)
            .map_err(|e| inbox_failed(&e))?;
        let choice = match chosen.as_deref() {
            Some("now") => MailChoice::Now,
            Some("never") => MailChoice::Never,
            _ => MailChoice::Wait,
        };
        Ok((choice, read))
    }
}

fn inbox_failed(error: &sf_members::MemberError) -> HostError {
    HostError::new(
        ErrorKind::Unavailable,
        format!("The inbox failed: {error}."),
    )
}

/// What a person or an admin may choose: the path of it, and its words.
const fn choices_of(what: Told) -> (&'static str, &'static [&'static str]) {
    match what {
        Told::Mail => ("mail", &["wait", "now", "never"]),
        Told::Push => ("push", &["on", "off"]),
    }
}

/// Whether an app can name a message so (the tag of its notifications).
#[must_use]
pub fn is_message(name: &str) -> bool {
    name.len() <= 64
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "_.-".contains(c))
}

/// What was chosen for the mails or the pushes of the messages, by the admins and by `person`, and
/// the messages known here; `shown` says which apps to name.
fn message_choices(
    members: &sf_members::Members,
    what: Told,
    person: Option<&str>,
    shown: impl Fn(&str) -> bool,
) -> Result<Value, sf_members::MemberError> {
    let choices: Vec<Value> = members
        .message_rules(what, person)?
        .into_iter()
        .filter(|rule| rule.app.as_deref().is_none_or(&shown))
        .map(|rule| {
            json!({
                "app": rule.app,
                "message": rule.message,
                (choices_of(what).0): rule.choice,
                "imposed": rule.imposed,
            })
        })
        .collect();
    let messages: Vec<Value> = members
        .messages_told(what, person)?
        .into_iter()
        .filter(|(app, _)| shown(app))
        .map(|(app, message)| json!({ "app": app, "message": message }))
        .collect();
    Ok(json!({ "choices": choices, "messages": messages }))
}

/// What an admin chooses for the mails of the messages of everyone.
#[derive(Debug, Clone, Copy)]
pub struct Imposed<'a> {
    /// Every app when absent.
    pub app: Option<&'a str>,
    /// Every message of the app when absent.
    pub message: Option<&'a str>,
    /// `wait`, `now` or `never`; absent, each person chooses again.
    pub mail: Option<&'a str>,
}

/// What is imposed on the server whose state is in `state_dir`, which may be running, once
/// `change` is done.
///
/// # Errors
/// When its members cannot be read or written.
pub fn imposed_mail(
    state_dir: &Path,
    change: Option<Imposed<'_>>,
) -> Result<Value, sf_members::MemberError> {
    let members = sf_members::Members::file(
        &state_dir.join(MEMBERS_FILE),
        sf_core::access::SessionPolicy::default(),
    )?;
    if let Some(Imposed { app, message, mail }) = change {
        members.choose(Told::Mail, None, (app, message), mail)?;
    }
    message_choices(&members, Told::Mail, None, |_| true)
}

/// `POST /_sf/notifications/<mail|push>/<choice>[?app=<app>[&message=<message>]]`: the person
/// chooses when the mails of their messages leave, or whether their devices show them.
fn choose(
    org: &Org,
    person: &str,
    what: Told,
    choice: &str,
    query: Option<&str>,
) -> Response<Body> {
    let given = |name: &str| {
        query
            .unwrap_or_default()
            .split('&')
            .find_map(|p| p.strip_prefix(name)?.strip_prefix('='))
    };
    let (app, message) = (given("app"), given("message"));
    let chosen = choices_of(what).1.iter().find(|known| **known == choice);
    let known = (chosen.is_some() || choice == "default")
        && app.map_or(message.is_none(), |app| org.opens(person, app))
        && message.is_none_or(is_message);
    if !known {
        return not_found();
    }
    let chosen = chosen.copied();
    match org
        .members()
        .choose(what, Some(person), (app, message), chosen)
    {
        Ok(()) => reply(StatusCode::OK, &json!({ "ok": true })),
        Err(_) => failed(),
    }
}

/// Whether a request carries a form of the person's own: a secret or a phone, on the hub, or the
/// answer to an approval. The front hands it whole ([`own_form`]).
pub(crate) fn takes_body(app: &str, request: &Request) -> bool {
    let path = request.uri().path();
    request.method() == Method::POST
        && (path.starts_with(WAITING_PREFIX)
            || (app == HUB_LABEL
                && [SECRETS_PREFIX, PHONE_PATH]
                    .iter()
                    .any(|start| path.starts_with(start))))
}

/// Answers a request of [`takes_body`].
pub(crate) async fn own_form(
    org: &Arc<Org>,
    info: &SessionInfo,
    request: Request,
) -> Response<Body> {
    if !request.headers().contains_key(REQUEST_HEADER) {
        return not_from_a_page();
    }
    let path = request.uri().path().to_owned();
    if let Some(label) = path.strip_prefix(WAITING_PREFIX) {
        return answer_waiting(org, info, label, request).await;
    }
    match path.strip_prefix(PHONE_PATH) {
        Some(step) => phone_form(org, &info.person, step, request).await,
        None => secret_form(org, info, request).await,
    }
}

/// The person's answer to an approval of one of their apps.
async fn answer_waiting(
    org: &Org,
    info: &SessionInfo,
    label: &str,
    request: Request,
) -> Response<Body> {
    if !org.opens(&info.person, label) || label == HUB_LABEL {
        return not_found();
    }
    let args = axum::body::to_bytes(request.into_body(), ANSWER_FORM_BYTES)
        .await
        .ok()
        .and_then(|body| serde_json::from_slice::<Value>(&body).ok())
        .unwrap_or_default();
    let said = org.call_as(label, &info.person, "approval.answer", &args);
    let error = match said {
        Ok(mut answer) => {
            if let Some(answer) = answer.as_object_mut() {
                answer.insert("ok".to_owned(), true.into());
            }
            return reply(StatusCode::OK, &answer);
        }
        Err(error) => error,
    };
    let (status, code) = match error.kind {
        ErrorKind::MalformedCall => {
            return bad(
                "Send {\"run\": \"...\", \"step\": \"...\", \"approved\": true}, with a \"comment\" or not.",
            );
        }
        ErrorKind::PermissionDenied => (StatusCode::FORBIDDEN, "FORBIDDEN"),
        ErrorKind::PreconditionFailed => (StatusCode::CONFLICT, "PRECONDITION_FAILED"),
        _ => (StatusCode::SERVICE_UNAVAILABLE, "UNAVAILABLE"),
    };
    reply(
        status,
        &json!({ "ok": false, "error": { "code": code, "message": error.message } }),
    )
}

/// One text of the JSON object a small form sends; `None` when it is not there, or too long.
async fn field(request: Request, most: usize, name: &str) -> Option<String> {
    let body = axum::body::to_bytes(request.into_body(), most).await.ok()?;
    let body: Value = serde_json::from_slice(&body).ok()?;
    body.get(name).and_then(Value::as_str).map(str::to_owned)
}

/// Gives, proves or removes the person's own number.
async fn phone_form(org: &Arc<Org>, person: &str, step: &str, request: Request) -> Response<Body> {
    let refused = |code: &str, message: &str| {
        let error = json!({ "code": code, "message": message });
        reply(
            StatusCode::BAD_REQUEST,
            &json!({ "ok": false, "error": error }),
        )
    };
    let done = || reply(StatusCode::OK, &json!({ "ok": true }));
    match step {
        "/delete" => match org.members().forget_phone(person) {
            Ok(()) => done(),
            Err(_) => failed(),
        },
        "/prove" => {
            let Some(code) = field(request, 256, "code").await else {
                return bad("Give the code you received.");
            };
            match org
                .members()
                .prove_phone(person, &code, crate::sign_in::now())
            {
                Ok(true) => done(),
                Ok(false) => refused(
                    "WRONG_CODE",
                    "This code is not the right one, or is too old.",
                ),
                Err(_) => failed(),
            }
        }
        "" => {
            let phone = field(request, 256, "phone").await;
            let Some(phone) = phone.filter(|phone| crate::sms::is_number(phone)) else {
                return bad("Give the number with its country, such as +33612345678.");
            };
            let (org, person) = (Arc::clone(org), person.to_owned());
            // The provider answers in its own time.
            let sent = tokio::task::spawn_blocking(move || send_code(&org, &person, &phone)).await;
            match sent.unwrap_or(Err("not_sent")) {
                Ok(()) => done(),
                Err("not_connected") => {
                    refused("NOT_CONNECTED", "Your organization sends no text messages.")
                }
                Err("country_closed") => refused(
                    "COUNTRY_CLOSED",
                    "Your organization does not send text messages to this country.",
                ),
                Err("too_many") => refused(
                    "TOO_MANY",
                    "Too many codes were sent. Try again in an hour.",
                ),
                Err(_) => refused("NOT_SENT", "The code could not be sent to this number."),
            }
        }
        _ => not_found(),
    }
}

/// Sends a code to the number a person gives as theirs; blocks on the provider.
fn send_code(org: &Org, person: &str, phone: &str) -> Result<(), &'static str> {
    let vault = org.vault().map_err(|_| "not_sent")?;
    crate::sms::may_write(&vault, phone)?;
    let code = org
        .members()
        .phone_code(person, phone, crate::sign_in::now())
        .map_err(|_| "not_sent")?
        .ok_or("too_many")?;
    let text = format!("{code} is your code to receive the urgent messages of your apps here.");
    crate::sms::send_now(&vault, phone, &text).map_err(|_| "not_sent")
}

/// Sets or removes one of the person's own secrets, for an app they may open that declares it.
async fn secret_form(org: &Org, info: &SessionInfo, request: Request) -> Response<Body> {
    let path = request.uri().path().to_owned();
    let rest = path.strip_prefix(SECRETS_PREFIX).unwrap_or_default();
    let (rest, delete) = match rest.strip_suffix(DELETE_SUFFIX) {
        Some(rest) => (rest, true),
        None => (rest, false),
    };
    let Some((label, name)) = rest.split_once('/') else {
        return not_found();
    };
    let declared = org
        .apps()
        .remove(label)
        .is_some_and(|info| info.secrets.iter().any(|d| d.per_person && d.name == name));
    if !declared || !org.opens(&info.person, label) {
        return not_found();
    }
    let Ok(vault) = org.vault() else {
        return failed();
    };
    if delete {
        return match vault.delete(label, Some(&info.person), name, &info.person) {
            Ok(_) => reply(StatusCode::OK, &json!({ "ok": true })),
            Err(_) => failed(),
        };
    }
    let body = match axum::body::to_bytes(request.into_body(), SECRET_FORM_BYTES).await {
        Ok(body) => body,
        Err(_) => return bad("The value is too long."),
    };
    let value = serde_json::from_slice::<Value>(&body)
        .ok()
        .and_then(|v| v.get("value").and_then(Value::as_str).map(str::to_owned));
    let Some(value) =
        value.filter(|v| !v.is_empty() && v.len() <= sf_core::host::limits::SECRET_BYTES)
    else {
        return bad("Send the value as {\"value\": \"...\"}, at most 16 KB.");
    };
    match vault.set(label, Some(&info.person), name, &value, &info.person) {
        Ok(at) => reply(StatusCode::OK, &json!({ "ok": true, "updatedAt": at })),
        Err(_) => failed(),
    }
}

pub(crate) fn bad(message: &str) -> Response<Body> {
    reply(
        StatusCode::BAD_REQUEST,
        &json!({ "ok": false, "error": { "code": "BAD_REQUEST", "message": message } }),
    )
}

fn failed() -> Response<Body> {
    reply(
        StatusCode::INTERNAL_SERVER_ERROR,
        &json!({ "ok": false, "error": { "code": "ERROR", "message": "Try again in a moment." } }),
    )
}

/// Whether the front answers this path itself.
#[must_use]
pub fn is_own_path(path: &str) -> bool {
    path == LAUNCHER_PATH
        || path == crate::search::SEARCH_PATH
        || path == ACCOUNT_PATH
        || path == NOTIFICATIONS_PATH
        || path.starts_with(NOTIFICATIONS_PREFIX)
        || path == WAITING_PATH
        || path.starts_with(WAITING_PREFIX)
        || path.starts_with("/_sf/account/")
        || path.starts_with(ICONS_PREFIX)
}

/// The answer of one of [`is_own_path`]'s paths in `app`; `session` is the request's, if any.
pub(crate) fn answer(
    org: &Org,
    app: &str,
    session: Option<&SessionInfo>,
    request: &Request,
    now: i64,
) -> Response<Body> {
    let path = request.uri().path();
    let Some(info) = session else {
        return reply(
            StatusCode::UNAUTHORIZED,
            &json!({ "ok": false, "error": { "code": "SIGNED_OUT", "message": "Sign in again." } }),
        );
    };
    let method = request.method();
    if path == LAUNCHER_PATH && (method == Method::GET || method == Method::HEAD) {
        return reply(StatusCode::OK, &org.launcher_json(&info.person, app));
    }
    if path == crate::search::SEARCH_PATH {
        return crate::search::wrong_method();
    }
    if let Some(label) = path.strip_prefix(ICONS_PREFIX)
        && (method == Method::GET || method == Method::HEAD)
    {
        return icon(org, &info.person, label);
    }
    if path == NOTIFICATIONS_PATH && (method == Method::GET || method == Method::HEAD) {
        // A `before` that does not read finds nothing.
        let before = request
            .uri()
            .query()
            .and_then(|q| q.split('&').find_map(|p| p.strip_prefix("before=")))
            .map(|id| id.parse().unwrap_or(0));
        return org
            .inbox_json(&info.person, before)
            .map_or_else(|_| failed(), |inbox| reply(StatusCode::OK, &inbox));
    }
    let listed = match path {
        MAIL_PATH => Some(Told::Mail),
        PUSH_CHOICE_PATH => Some(Told::Push),
        _ => None,
    };
    if let Some(what) = listed
        && (method == Method::GET || method == Method::HEAD)
    {
        let opens = |label: &str| org.opens(&info.person, label);
        // Asked before the members are locked: the choices ask it for each app.
        let open: Vec<String> = org
            .apps()
            .into_keys()
            .filter(|label| opens(label))
            .collect();
        return message_choices(&org.members(), what, Some(&info.person), |label| {
            open.iter().any(|known| known == label)
        })
        .map_or_else(|_| failed(), |found| reply(StatusCode::OK, &found));
    }
    if path == DEVICES_PATH && (method == Method::GET || method == Method::HEAD) {
        return org.members().devices_of(&info.person).map_or_else(
            |_| failed(),
            |devices| {
                let devices: Vec<Value> = devices
                    .into_iter()
                    .map(|d| json!({ "id": d.id, "label": d.label, "hidden": d.hidden, "created": d.created }))
                    .collect();
                reply(StatusCode::OK, &json!({ "devices": devices }))
            },
        );
    }
    if path == ADD_DEVICE_PATH && method == Method::GET {
        let query = crate::sign_in::parse_form(request.uri().query().unwrap_or_default());
        let back = crate::sign_in::safe_return(query.get("return").map(String::as_str));
        return crate::sign_in::redirect(&crate::push_page::add_address(org, app, &back), None);
    }
    if let Some(rest) = path.strip_prefix(NOTIFICATIONS_PREFIX) {
        let number = |suffix: &str| rest.strip_suffix(suffix)?.parse::<i64>().ok();
        let (one, back) = (number("/read"), number("/unread"));
        let choice = [Told::Mail, Told::Push].into_iter().find_map(|what| {
            let choice = rest.strip_prefix(choices_of(what).0)?.strip_prefix('/')?;
            Some((what, choice))
        });
        let device = rest
            .strip_prefix("devices/")
            .and_then(|rest| rest.split_once('/'));
        let known =
            one.or(back).is_some() || choice.is_some() || device.is_some() || rest == "read-all";
        if method != Method::POST || !known {
            return not_found();
        }
        if !request.headers().contains_key(REQUEST_HEADER) {
            return not_from_a_page();
        }
        if let Some((what, choice)) = choice {
            return choose(org, &info.person, what, choice, request.uri().query());
        }
        let members = org.members();
        let changed = match device {
            Some((id, "delete")) => members.remove_device(&info.person, id),
            Some((id, word @ ("hide" | "show"))) => {
                members.hide_device(&info.person, id, word == "hide")
            }
            Some(_) => Ok(false),
            None => match back {
                Some(id) => members.mark_unread(&info.person, id),
                None => members.mark_read(&info.person, one, now),
            },
        };
        return match changed {
            Ok(true) => reply(StatusCode::OK, &json!({ "ok": true })),
            Ok(false) => not_found(),
            Err(_) => failed(),
        };
    }
    if path == WAITING_PATH && (method == Method::GET || method == Method::HEAD) {
        return reply(StatusCode::OK, &org.waiting_json(&info.person));
    }
    // The account answers on the hub's address only.
    if app != HUB_LABEL {
        return not_found();
    }
    if path == ACCOUNT_PATH && (method == Method::GET || method == Method::HEAD) {
        return reply(StatusCode::OK, &org.account_json(info, now));
    }
    if method != Method::POST {
        return not_found();
    }
    if !request.headers().contains_key(REQUEST_HEADER) {
        return not_from_a_page();
    }
    if let Some(rest) = path.strip_prefix(CONNECTIONS_PREFIX) {
        let one = rest.strip_suffix(DELETE_SUFFIX);
        let Some((label, name)) = one.and_then(|one| one.split_once('/')) else {
            return not_found();
        };
        if !org.opens(&info.person, label) {
            return not_found();
        }
        return match Accounts(org).disconnect(label, name, &info.person) {
            Ok(true) => reply(StatusCode::OK, &json!({ "ok": true })),
            Ok(false) => not_found(),
            Err(_) => failed(),
        };
    }
    let members = org.members();
    let mine: Vec<String> = members
        .sessions_of(&info.person, now)
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.id)
        .collect();
    let revoke = |ids: &[&String]| ids.iter().all(|id| members.revoke_session(id).is_ok());
    let done = if path == SIGN_OUT_OTHERS_PATH {
        let others: Vec<&String> = mine.iter().filter(|id| **id != info.session).collect();
        revoke(&others)
    } else if let Some(id) = path
        .strip_prefix(SESSIONS_PREFIX)
        .and_then(|rest| rest.strip_suffix(SIGN_OUT_SUFFIX))
    {
        // Only a session of the person's own, and not the one in use: that is the bar's sign-out.
        match mine.iter().find(|s| *s == id) {
            Some(found) if *found != info.session => revoke(&[found]),
            _ => return not_found(),
        }
    } else {
        return not_found();
    };
    drop(members);
    if done {
        reply(StatusCode::OK, &json!({ "ok": true }))
    } else {
        reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            &json!({ "ok": false, "error": { "code": "ERROR", "message": "Try again in a moment." } }),
        )
    }
}

/// The mark of an app the person may open; the same 404 for any other.
fn icon(org: &Org, person: &str, label: &str) -> Response<Body> {
    let file = org
        .apps()
        .remove(label)
        .and_then(|info| info.icon)
        .filter(|_| org.opens(person, label));
    let bytes = file.as_ref().and_then(|file| {
        let size = std::fs::metadata(file).ok()?.len();
        (size <= ICON_BYTES).then(|| std::fs::read(file).ok())?
    });
    let (Some(file), Some(bytes)) = (file, bytes) else {
        return not_found();
    };
    let kind = match file
        .extension()
        .and_then(|e| e.to_str())
        .map(str::to_ascii_lowercase)
    {
        Some(ext) if ext == "svg" => "image/svg+xml",
        Some(ext) if ext == "png" => "image/png",
        _ => "image/webp",
    };
    (
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, kind),
            (header::CACHE_CONTROL, "private, max-age=3600"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            // An SVG opened on its own runs nothing.
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            ),
        ],
        bytes,
    )
        .into_response()
}

pub(crate) fn not_from_a_page() -> Response<Body> {
    reply(
        StatusCode::FORBIDDEN,
        &json!({ "ok": false, "error": { "code": "FORBIDDEN", "message": "Send this from a page of the Organization." } }),
    )
}

fn not_found() -> Response<Body> {
    reply(
        StatusCode::NOT_FOUND,
        &json!({ "ok": false, "error": { "code": "NOT_FOUND", "message": "Not found." } }),
    )
}

pub(crate) fn reply(status: StatusCode, body: &Value) -> Response<Body> {
    (
        status,
        [
            (header::CONTENT_TYPE, "application/json"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body.to_string(),
    )
        .into_response()
}
