//! The page of the sign-in site where a person adds the browser they are in, so that it shows the
//! pushes of every app ([`crate::push`]), and what goes with it. Forgeron Cloud has the same at
//! the Organization's address (`packages/provider-cloudflare/src/push-page.tsx`):
//!
//! - `GET /_sf/push[?app=<app>&return=<path>]`: the page, with the way back to the app one came
//!   from. `/_sf/push/sw.js` is the service worker that shows the pushes, and
//!   `/_sf/push/app.webmanifest` lets an iPhone keep the page on its home screen, which iOS asks
//!   for first.
//! - `POST /_sf/push/devices`: adds the browser of this session.
//! - `GET /_sf/push/open/<id>`: what a click on a push opens: the page of the app its
//!   notification leads to, which is read from then on.

use std::sync::{Arc, LazyLock};

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderValue, Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use base64::Engine as _;
use serde_json::{Value, json};
use sf_front::cookie;
use sf_members::{DEVICE_PREFIX, NewDevice, SessionInfo};

use crate::push::PushKey;
use crate::sign_in::{
    ORG_COOKIE, Org, SIGN_IN_LABEL, email_form, error_page, escape, key_link, now, page, redirect,
    session_cookie,
};

pub(crate) const PUSH_PATH: &str = "/_sf/push";
const PUSH_PREFIX: &str = "/_sf/push/";
/// The browser that was added, to follow who signs in on it.
const DEVICE_COOKIE: &str = "__Host-sf_device";
const DEVICE_SECONDS: i64 = 400 * 86_400;
/// The largest answer of a browser that subscribed.
const DEVICE_BYTES: usize = 4 * 1024;

/// What runs in the browser, written by the tests of `@stackforge/host-core` (`push-browser.ts`).
const WORKER: &str = include_str!("push-worker.js");
const SCRIPT: &str = include_str!("push-page.js");

/// Whether the sign-in leads back to this path: a page of this module, asked for signed out.
pub(crate) fn comes_back(back: &str) -> bool {
    let path = back.split('?').next().unwrap_or_default();
    path == PUSH_PATH || opened(path).is_some()
}

/// The notification a click on a push opens.
fn opened(path: &str) -> Option<i64> {
    path.strip_prefix(PUSH_PREFIX)?
        .strip_prefix("open/")
        .filter(|id| id.len() <= 15 && id.bytes().all(|b| b.is_ascii_digit()))?
        .parse()
        .ok()
}

/// Somebody signed in on this browser: when it shows pushes, they are theirs from now on, or
/// nobody's.
pub(crate) fn signed_in(org: &Org, device: Option<&str>, token: &str) {
    if let Some(device) = device.filter(|id| id.starts_with(DEVICE_PREFIX)) {
        let members = org.members();
        if let Ok(info) = members.session(token, now()) {
            let _followed = members.device_signed_in(device, &info.person, &info.session);
        }
    }
}

pub(crate) fn device_of(request: &Request) -> Option<String> {
    cookie(request.headers(), DEVICE_COOKIE)
}

/// Whether the sign-in site answers this path here.
pub(crate) fn is_own_path(path: &str) -> bool {
    path == PUSH_PATH || path.starts_with(PUSH_PREFIX)
}

/// Answers a request of [`is_own_path`].
pub(crate) async fn answer(org: &Arc<Org>, request: Request) -> Response<Body> {
    let path = request.uri().path().to_owned();
    let session = cookie(request.headers(), ORG_COOKIE)
        .and_then(|token| org.members().session(&token, now()).ok());
    if request.method() == Method::POST {
        return match path.strip_prefix(PUSH_PREFIX) {
            Some("devices") => add(org, session.as_ref(), request).await,
            _ => page(StatusCode::NOT_FOUND, "Not found", ""),
        };
    }
    match path.strip_prefix(PUSH_PREFIX) {
        Some("sw.js") => return file("text/javascript; charset=utf-8", WORKER.to_owned()),
        Some("app.webmanifest") => {
            let manifest = json!({
                "name": org.name(),
                "short_name": org.name(),
                "start_url": PUSH_PATH,
                "scope": "/",
                "display": "standalone",
            });
            return file("application/manifest+json", manifest.to_string());
        }
        _ => {}
    }
    let id = opened(&path);
    if path != PUSH_PATH && id.is_none() {
        return page(StatusCode::NOT_FOUND, "Not found", "");
    }
    let Some(info) = session else {
        let back = request.uri().path_and_query().map_or("/", |p| p.as_str());
        return email_form(org, "", back, None);
    };
    match id {
        Some(id) => open(org, &info, id),
        None => ask(org, request.uri().query().unwrap_or_default()),
    }
}

fn file(kind: &'static str, text: String) -> Response<Body> {
    let headers = [
        (header::CONTENT_TYPE, kind),
        (header::CACHE_CONTROL, "no-cache"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
    ];
    (StatusCode::OK, headers, text).into_response()
}

/// The page a push leads to. One that is gone, or somebody else's: nothing says which.
fn open(org: &Org, info: &SessionInfo, id: i64) -> Response<Body> {
    let found = org.members().open_notice(&info.person, id, now());
    match found {
        Ok(Some((app, link))) if org.opens(&info.person, &app) => {
            let link = link.unwrap_or_else(|| "/".to_owned());
            redirect(&format!("{}{link}", org.origin(&app)), None)
        }
        Ok(_) => page(
            StatusCode::NOT_FOUND,
            "Nothing to open",
            "<p class=\"fg-muted\">This notification is gone, or is for somebody else.</p>",
        ),
        Err(_) => error_page(),
    }
}

/// Adds the browser of this session.
async fn add(org: &Arc<Org>, session: Option<&SessionInfo>, request: Request) -> Response<Body> {
    let refused = |status: StatusCode, code: &str, message: &str| {
        let error = json!({ "code": code, "message": message });
        (status, axum::Json(json!({ "ok": false, "error": error }))).into_response()
    };
    let Some(info) = session else {
        return refused(
            StatusCode::UNAUTHORIZED,
            "UNAUTHENTICATED",
            "Sign in first.",
        );
    };
    let agent = request
        .headers()
        .get(header::USER_AGENT)
        .and_then(|agent| agent.to_str().ok());
    let label = crate::push::device_label(agent.unwrap_or_default());
    let body = axum::body::to_bytes(request.into_body(), DEVICE_BYTES).await;
    let given: Value = body
        .ok()
        .and_then(|body| serde_json::from_slice(&body).ok())
        .unwrap_or_default();
    let text = |name: &str| given.get(name).and_then(Value::as_str).unwrap_or_default();
    let (endpoint, p256dh, auth) = (text("endpoint"), text("p256dh"), text("auth"));
    if !crate::push::is_target(endpoint, p256dh, auth) {
        return refused(
            StatusCode::BAD_REQUEST,
            "BAD_REQUEST",
            "This browser gave no address to send to.",
        );
    }
    let device = NewDevice {
        label: &label,
        endpoint,
        p256dh,
        auth,
    };
    let added = org
        .members()
        .add_device(&info.person, &info.session, device, now());
    match added {
        Ok(id) => {
            let cookie = session_cookie(DEVICE_COOKIE, &id, DEVICE_SECONDS);
            let headers = [
                (header::CACHE_CONTROL, "no-store".to_owned()),
                (header::SET_COOKIE, cookie),
            ];
            (headers, axum::Json(json!({ "ok": true, "id": id }))).into_response()
        }
        Err(_) => error_page(),
    }
}

/// The page itself; its parts and ids are those [`SCRIPT`] shows and fills.
fn ask(org: &Org, query: &str) -> Response<Body> {
    let given = crate::sign_in::parse_form(query);
    let back = given
        .get("app")
        .filter(|app| org.access(app).is_some())
        .map(|app| {
            let path = crate::sign_in::safe_return(given.get("return").map(String::as_str));
            let path = path.split('#').next().unwrap_or_default();
            (format!("{}{path}", org.origin(app)), app)
        });
    let key = org
        .vault()
        .map_err(crate::push::PushError::from)
        .and_then(|vault| PushKey::of(&vault));
    let Ok(key) = key else {
        return error_page();
    };
    let about = json!({ "key": key.public });
    let name = escape(org.name());
    let on = back.as_ref().map_or_else(
        || key_link("/", "Open your apps"),
        |(url, app)| {
            let label = org.app_name(app).unwrap_or_else(|| (*app).clone());
            key_link(url, &format!("Back to {label}")).replacen("<a ", "<a id=\"push-back\" ", 1)
        },
    );
    let mut response = page(
        StatusCode::OK,
        "Notifications on this device",
        &format!(
            "<script type=\"application/json\" id=\"push\">{about}</script>\
             <form data-part=\"ask\"><p class=\"fg-muted\">Your apps of {name} can tell you here when something needs you.</p>\
             <button type=\"button\" id=\"push-add\" class=\"fg-btn fg-btn-primary fg-btn-lg\">Turn on notifications</button>\
             <div role=\"alert\" id=\"push-error\" hidden></div>\
             <p class=\"fg-auth-hint\">Once for all your apps. On a device you share, sign out when you leave: it stops them.</p></form>\
             <form data-part=\"on\" hidden><p class=\"fg-muted\">This device now shows the notifications of your apps.</p>{on}</form>\
             <div data-part=\"denied\" hidden><p class=\"fg-muted\">This browser blocks the notifications of {name}. Allow them in its settings for this site, then open this page again.</p></div>\
             <div data-part=\"home\" hidden><p class=\"fg-muted\">On an iPhone or an iPad, tap Share, then Add to Home Screen, and open {name} from there to turn on its notifications.</p></div>\
             <div data-part=\"none\" hidden><p class=\"fg-muted\">This browser cannot show notifications. Try another one.</p></div>\
             <script>{SCRIPT}</script>",
            about = about.to_string().replace('<', "\\u003c"),
        ),
    );
    allow_script(&mut response);
    response
}

/// Lets the page run its own script and nothing else, and register the worker.
fn allow_script(response: &mut Response<Body>) {
    static SOURCE: LazyLock<String> = LazyLock::new(|| {
        let digest = ring::digest::digest(&ring::digest::SHA256, SCRIPT.as_bytes());
        base64::engine::general_purpose::STANDARD.encode(digest)
    });
    let headers = response.headers_mut();
    let policy = headers
        .get(header::CONTENT_SECURITY_POLICY)
        .and_then(|policy| policy.to_str().ok())
        .map(|policy| {
            format!(
                "{policy}; script-src 'sha256-{}'; connect-src 'self'; worker-src 'self'; manifest-src 'self'",
                *SOURCE
            )
        });
    if let Some(policy) = policy.and_then(|policy| HeaderValue::from_str(&policy).ok()) {
        headers.insert(header::CONTENT_SECURITY_POLICY, policy);
    }
}

/// Where an app sends a person to add their browser, and the way back.
pub(crate) fn add_address(org: &Org, app: &str, back: &str) -> String {
    format!(
        "{}{PUSH_PATH}?app={}&return={}",
        org.origin(SIGN_IN_LABEL),
        crate::sign_in::encode(app),
        crate::sign_in::encode(back)
    )
}
