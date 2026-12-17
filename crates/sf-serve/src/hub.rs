//! The hub and the launcher (P2-15). A member opens `hub.<domain>` and sees the apps they may
//! use; in every app, the shared bar's launcher lists the same apps and goes from one to the
//! other without signing in again (the C10 handshake sets the other app's cookie).
//!
//! The front door answers what the bar and the hub read, on the address of each app and with
//! that app's own cookie, so that no page reaches another origin:
//!
//! - `GET /_sf/launcher`: the Organization, the person, the hub's address, and the apps where the
//!   person holds at least one access level (the hub itself aside).
//! - On the hub only, the person's account: `GET /_sf/account` (profile and open sessions),
//!   `POST /_sf/account/sessions/<id>/sign-out` and `POST /_sf/account/sign-out-others`. A
//!   `POST` needs the `x-stackforge-request` header, which a page of another site cannot send
//!   without a preflight the front never grants.

use axum::body::Body;
use axum::extract::Request;
use axum::http::{Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use serde_json::{Value, json};
use sf_members::SessionInfo;

use crate::sign_in::{Org, SIGN_OUT_PATH};

/// The label of the hub's address: `hub.<domain>`. The hub is an app like the others.
pub const HUB_LABEL: &str = "hub";
pub const LAUNCHER_PATH: &str = "/_sf/launcher";
pub const ACCOUNT_PATH: &str = "/_sf/account";
const SESSIONS_PREFIX: &str = "/_sf/account/sessions/";
const SIGN_OUT_SUFFIX: &str = "/sign-out";
pub const SIGN_OUT_OTHERS_PATH: &str = "/_sf/account/sign-out-others";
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
            .map(|a| json!({ "id": a.id, "name": a.name, "summary": a.summary, "url": a.url }))
            .collect();
        json!({
            "organization": { "name": self.name() },
            "person": self.person_json(person),
            "current": app,
            "hub": self.hub_url(),
            "account": self.hub_url().map(|hub| format!("{hub}account")),
            "signOut": SIGN_OUT_PATH,
            "apps": apps,
        })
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
        json!({ "person": self.person_json(&info.person), "sessions": sessions })
    }
}

/// Whether the front answers this path itself.
#[must_use]
pub fn is_own_path(path: &str) -> bool {
    path == LAUNCHER_PATH || path == ACCOUNT_PATH || path.starts_with("/_sf/account/")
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
        return reply(
            StatusCode::FORBIDDEN,
            &json!({ "ok": false, "error": { "code": "FORBIDDEN", "message": "Send this from the account page." } }),
        );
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
