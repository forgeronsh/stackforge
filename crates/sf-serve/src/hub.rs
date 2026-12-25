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
//!   `POST /_sf/notifications/<id>/read` and `POST /_sf/notifications/read-all` mark them read,
//!   with the same header as below.
//! - On the hub only, the person's account: `GET /_sf/account` (profile and open sessions),
//!   `POST /_sf/account/sessions/<id>/sign-out` and `POST /_sf/account/sign-out-others`. A
//!   `POST` needs the `x-stackforge-request` header, which a page of another site cannot send
//!   without a preflight the front never grants.
//! - The person's own secrets (the Vault): `GET /_sf/account` lists the person secrets of the
//!   apps they may open, set or not (never a value); `POST /_sf/account/secrets/<app>/<NAME>`
//!   with `{"value": "…"}` sets one, `POST /_sf/account/secrets/<app>/<NAME>/delete` removes it.
//! - The accounts they connected (`connectors`, `delegated`): `connections` of the same answer,
//!   and `POST /_sf/account/connections/<app>/<name>/delete` takes one back.

use std::sync::Arc;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError};
use sf_members::SessionInfo;

use crate::accounts::Accounts;
use crate::sign_in::{Org, SIGN_OUT_PATH};

/// The label of the hub's address: `hub.<domain>`. The hub is an app like the others.
pub const HUB_LABEL: &str = "hub";
pub const LAUNCHER_PATH: &str = "/_sf/launcher";
pub const ACCOUNT_PATH: &str = "/_sf/account";
const NOTIFICATIONS_PATH: &str = "/_sf/notifications";
const NOTIFICATIONS_PREFIX: &str = "/_sf/notifications/";
const ICONS_PREFIX: &str = "/_sf/icons/";
/// The largest icon the front serves.
const ICON_BYTES: u64 = 256 * 1024;
const SESSIONS_PREFIX: &str = "/_sf/account/sessions/";
const SIGN_OUT_SUFFIX: &str = "/sign-out";
pub const SIGN_OUT_OTHERS_PATH: &str = "/_sf/account/sign-out-others";
const SECRETS_PREFIX: &str = "/_sf/account/secrets/";
/// The accounts a person connected: `<app>/<name>/delete` takes one back.
const CONNECTIONS_PREFIX: &str = "/_sf/account/connections/";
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
                let path = n.link.as_deref().unwrap_or("/");
                Some(json!({
                    "id": n.id.to_string(),
                    "app": app.id,
                    "appName": app.name,
                    "icon": app.icon,
                    "title": n.title,
                    "body": n.body,
                    "url": format!("{}{}", app.url, path.strip_prefix('/').unwrap_or(path)),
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
            tag: n.tag.as_deref(),
        };
        self.org
            .members()
            .notify(&notice, crate::sign_in::now())
            .map(|id| id.to_string())
            .map_err(|e| HostError::new(ErrorKind::Unavailable, format!("The inbox failed: {e}.")))
    }
}

/// Whether a request sets or removes a person secret on the hub: the front hands it whole
/// ([`secret_form`]), since its body holds the value.
pub(crate) fn takes_body(app: &str, request: &Request) -> bool {
    app == HUB_LABEL
        && request.method() == Method::POST
        && request.uri().path().starts_with(SECRETS_PREFIX)
}

/// Sets or removes one of the person's own secrets, for an app they may open that declares it.
pub(crate) async fn secret_form(org: &Org, info: &SessionInfo, request: Request) -> Response<Body> {
    if !request.headers().contains_key(REQUEST_HEADER) {
        return not_from_a_page();
    }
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
    if let Some(rest) = path.strip_prefix(NOTIFICATIONS_PREFIX) {
        let one = rest
            .strip_suffix("/read")
            .and_then(|id| id.parse::<i64>().ok());
        if method != Method::POST || (one.is_none() && rest != "read-all") {
            return not_found();
        }
        if !request.headers().contains_key(REQUEST_HEADER) {
            return not_from_a_page();
        }
        return match org.members().mark_read(&info.person, one, now) {
            Ok(true) => reply(StatusCode::OK, &json!({ "ok": true })),
            Ok(false) => not_found(),
            Err(_) => failed(),
        };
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
