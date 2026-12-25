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
//! - `GET /_sf/notifications[?before=<id>]`: the person's inbox across the apps they may open,
//!   newest first, 50 a page, with the number of unread ones (`notification.send`).
//!   `POST /_sf/notifications/<id>/read`, `/<id>/unread` and `POST /_sf/notifications/read-all`
//!   mark them, with the same header as below.
//! - `GET /_sf/notifications/settings`: per app, whether the person is notified in the app and by
//!   mail, and until when they paused everything. A `POST` there changes it, with
//!   `{"app", "inApp", "email"}` (what is left out stays) or `{"pausedUntil"}` (seconds, or null).
//!   Paused, the mails are not sent; the inbox still fills, and pages show no count.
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

use std::sync::Arc;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError};
use sf_members::SessionInfo;

use crate::sign_in::{Org, SIGN_OUT_PATH};

/// The label of the hub's address: `hub.<domain>`. The hub is an app like the others.
pub const HUB_LABEL: &str = "hub";
pub const LAUNCHER_PATH: &str = "/_sf/launcher";
pub const ACCOUNT_PATH: &str = "/_sf/account";
const NOTIFICATIONS_PATH: &str = "/_sf/notifications";
const NOTIFICATIONS_PREFIX: &str = "/_sf/notifications/";
const SETTINGS_PATH: &str = "/_sf/notifications/settings";
const WAITING_PATH: &str = "/_sf/waiting";
const WAITING_PREFIX: &str = "/_sf/waiting/";
/// The largest JSON a page sends here: the comment of an answer holds 2000 characters.
const FORM_BYTES: usize = 16 * 1024;
const ICONS_PREFIX: &str = "/_sf/icons/";
/// The largest icon the front serves.
const ICON_BYTES: u64 = 256 * 1024;
const SESSIONS_PREFIX: &str = "/_sf/account/sessions/";
const SIGN_OUT_SUFFIX: &str = "/sign-out";
pub const SIGN_OUT_OTHERS_PATH: &str = "/_sf/account/sign-out-others";
const SECRETS_PREFIX: &str = "/_sf/account/secrets/";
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
            "pausedUntil": self.members().notices_paused(person, crate::sign_in::now())?,
            "notifications": notifications,
            "next": page.next.map(|id| id.to_string()),
        }))
    }

    /// What the person chose for each app they may open.
    fn settings_json(&self, person: &str) -> Result<Value, sf_members::MemberError> {
        let mut apps = Vec::new();
        for app in self.launcher_apps(person) {
            let choice = self.members().notice_choice(person, &app.id)?;
            apps.push(json!({
                "app": app.id,
                "appName": app.name,
                "icon": app.icon,
                "inApp": choice.in_app,
                "email": choice.email,
            }));
        }
        let until = self
            .members()
            .notices_paused(person, crate::sign_in::now())?;
        Ok(json!({ "pausedUntil": until, "apps": apps }))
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
        })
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
    fn deliver(&self, n: &sf_host::Notification) -> Result<Option<String>, HostError> {
        let notice = sf_members::Notice {
            app: &self.app,
            person: &n.person,
            title: &n.title,
            body: n.body.as_deref(),
            link: n.link.as_deref(),
            by: n.by.as_deref(),
            tag: n.tag.as_deref(),
        };
        self.org
            .members()
            .notify(&notice, crate::sign_in::now())
            .map(|id| id.map(|id| id.to_string()))
            .map_err(|e| HostError::new(ErrorKind::Unavailable, format!("The inbox failed: {e}.")))
    }

    fn mail_muted(&self, person: &str) -> bool {
        let members = self.org.members();
        let off = members
            .notice_choice(person, &self.app)
            .is_ok_and(|choice| !choice.email);
        off || members
            .notices_paused(person, crate::sign_in::now())
            .is_ok_and(|until| until.is_some())
    }
}

/// Whether a request carries a form of the person's own: a secret, on the hub, the answer to an
/// approval, what they are notified of. The front hands it whole ([`form`]).
pub(crate) fn takes_body(app: &str, request: &Request) -> bool {
    let path = request.uri().path();
    request.method() == Method::POST
        && (path == SETTINGS_PATH
            || path.starts_with(WAITING_PREFIX)
            || (app == HUB_LABEL && path.starts_with(SECRETS_PREFIX)))
}

/// The answer to a request that [`takes_body`].
pub(crate) async fn form(org: &Org, info: &SessionInfo, request: Request) -> Response<Body> {
    if !request.headers().contains_key(REQUEST_HEADER) {
        return not_from_a_page();
    }
    if request.uri().path() == SETTINGS_PATH {
        return choose_notifications(org, info, request).await;
    }
    match request.uri().path().strip_prefix(WAITING_PREFIX) {
        Some(label) => {
            let label = label.to_owned();
            answer_waiting(org, info, &label, request).await
        }
        None => secret_form(org, info, request).await,
    }
}

/// The JSON a page sends; null when it does not read, or is too long to be one of these.
async fn json_of(request: Request) -> Value {
    axum::body::to_bytes(request.into_body(), FORM_BYTES)
        .await
        .ok()
        .and_then(|body| serde_json::from_slice(&body).ok())
        .unwrap_or_default()
}

/// Changes what the person is notified of.
async fn choose_notifications(org: &Org, info: &SessionInfo, request: Request) -> Response<Body> {
    let body = json_of(request).await;
    let person = info.person.as_str();
    let done = match (body.get("app"), body.get("pausedUntil")) {
        (None, Some(Value::Null)) => org.members().pause_notices(person, None),
        (None, Some(until)) if until.as_i64().is_some_and(|until| until >= 0) => {
            org.members().pause_notices(person, until.as_i64())
        }
        (Some(Value::String(label)), _) => {
            let said = |key: &str| match body.get(key) {
                None => Some(None),
                Some(value) => value.as_bool().map(Some),
            };
            let (Some(in_app), Some(email)) = (said("inApp"), said("email")) else {
                return bad(CHOICE);
            };
            if label == HUB_LABEL || !org.opens(person, label) {
                return not_found();
            }
            let members = org.members();
            members.notice_choice(person, label).and_then(|before| {
                let choice = sf_members::NoticeChoice {
                    in_app: in_app.unwrap_or(before.in_app),
                    email: email.unwrap_or(before.email),
                };
                members.choose_notices(person, label, choice)
            })
        }
        _ => return bad(CHOICE),
    };
    done.map_or_else(
        |_| failed(),
        |()| reply(StatusCode::OK, &json!({ "ok": true })),
    )
}
const CHOICE: &str =
    "Send {\"app\": \"...\", \"inApp\": true, \"email\": false} or {\"pausedUntil\": null}.";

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
    let args = json_of(request).await;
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

fn bad(message: &str) -> Response<Body> {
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
    if path == SETTINGS_PATH && (method == Method::GET || method == Method::HEAD) {
        return org
            .settings_json(&info.person)
            .map_or_else(|_| failed(), |chosen| reply(StatusCode::OK, &chosen));
    }
    if let Some(rest) = path.strip_prefix(NOTIFICATIONS_PREFIX) {
        let number = |suffix: &str| rest.strip_suffix(suffix)?.parse::<i64>().ok();
        let (one, back) = (number("/read"), number("/unread"));
        if method != Method::POST || (one.or(back).is_none() && rest != "read-all") {
            return not_found();
        }
        if !request.headers().contains_key(REQUEST_HEADER) {
            return not_from_a_page();
        }
        let done = match back {
            Some(id) => org.members().mark_unread(&info.person, id),
            None => org.members().mark_read(&info.person, one, now),
        };
        return match done {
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

fn not_from_a_page() -> Response<Body> {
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

fn reply(status: StatusCode, body: &Value) -> Response<Body> {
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
