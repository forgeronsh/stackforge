//! The public address of an app, `<app>-public`: what its live version opens to anyone, for
//! whoever asks, and what it opens to its guests, for those who signed in. The only session read
//! there is a guest's, which another site's page cannot use. The app checks who asks too, by who the ticket is for. The cloud's door
//! follows the same rules (`publicApp` of `door.ts`).

use std::fmt::Write as _;
use std::net::IpAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Instant;

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue, Method, Response, StatusCode, Uri, header};
use axum::response::IntoResponse as _;
use http_body_util::{BodyExt, LengthLimitError, Limited};
use sf_core::host::Actor;

use crate::{
    Front, GUEST_COOKIE, GUEST_PATH, GuestDoor, Served, assets, cookie, forward, from_own_pages,
    live, routes, strip_own_cookies,
};

/// What follows the app's label in its public address.
const SUFFIX: &str = "-public";

/// Where a visitor's browser gives the proof of work of an action.
const PROOF_HEADER: &str = "x-stackforge-proof";

/// Where a page gives the secret of the link that led to it.
const LINK_HEADER: &str = "x-stackforge-link";

/// What a visitor may send at most.
const VISITOR_BYTES: usize = 1 << 20;

/// The label of the public address of the app at `label`.
pub(crate) fn address_of(label: &str) -> String {
    format!("{label}{SUFFIX}")
}

/// The app whose public address `label` is.
pub(crate) fn app_of(label: &str) -> Option<&str> {
    label.strip_suffix(SUFFIX).filter(|app| !app.is_empty())
}

/// Whether `host` names the public address of the one app of a development server
/// (`notes-public.localhost:3000`).
pub(crate) fn is_local(headers: &HeaderMap) -> bool {
    let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
    let name = host.map(|h| h.split(':').next().unwrap_or_default().to_ascii_lowercase());
    name.as_deref()
        .and_then(|name| name.strip_suffix(".localhost"))
        .and_then(app_of)
        .is_some()
}

/// The network an address belongs to: an IPv6 visitor has 2^64 addresses of their own, and counts
/// once for all of them.
fn network_of(ip: IpAddr) -> String {
    match ip.to_canonical() {
        IpAddr::V4(ip) => ip.to_string(),
        IpAddr::V6(ip) => {
            let [a, b, c, d, ..] = ip.segments();
            format!("{a:x}:{b:x}:{c:x}:{d:x}")
        }
    }
}

/// The network a request came from, as the server's own door wrote it; without it, all are one
/// visitor.
fn network(headers: &HeaderMap) -> String {
    headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|ip| ip.trim().parse().ok())
        .map(network_of)
        .unwrap_or_default()
}

fn refuse(status: StatusCode, code: &str, message: &str) -> Response<Body> {
    refuse_with(
        status,
        &serde_json::json!({ "code": code, "message": message }),
    )
}

fn refuse_with(status: StatusCode, error: &serde_json::Value) -> Response<Body> {
    let body = serde_json::json!({ "ok": false, "error": error });
    let mut response = Response::new(Body::from(body.to_string()));
    *response.status_mut() = status;
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// Answers a request at the public address of `front`'s app.
pub(crate) async fn visit(front: &Arc<Front>, request: Request) -> Response<Body> {
    let started = Instant::now();
    let method = request.method().to_string();
    let path = request.uri().path().to_owned();
    let response = answer(front, request).await;
    (front.on_served)(Served {
        method,
        path,
        status: response.status().as_u16(),
        ms: started.elapsed().as_secs_f64() * 1000.0,
        asset: false,
    });
    response
}

/// JSON as a header holds it: ASCII, the rest as escapes.
fn ascii(json: &str) -> String {
    let mut out = String::with_capacity(json.len());
    for unit in json.encode_utf16() {
        match u8::try_from(unit) {
            Ok(byte) if (0x20..0x7f).contains(&byte) => out.push(char::from(byte)),
            _ => {
                let _written = write!(out, "\\u{unit:04x}");
            }
        }
    }
    out
}

/// Whether `path` is a page of `targets`.
fn is_page(targets: &[String], path: &str) -> bool {
    let mut pages = targets.iter().filter(|target| target.starts_with('/'));
    pages.any(|page| routes::takes(page, path))
}

/// Whether the page at `path` may be shown by other sites (`embed` of its declaration).
fn is_embeddable(targets: &[String], path: &str) -> bool {
    let pages = targets.iter().map(String::as_str);
    routes::most_precise(pages.filter(|target| target.starts_with('/')), path).is_some_and(|page| {
        let framed = targets.iter().filter_map(|t| t.strip_prefix("embed:"));
        framed.into_iter().any(|framed| framed == page)
    })
}

/// The policy of a page that its own address and `sites` may show in a frame.
#[must_use]
pub fn frame_ancestors(sites: &[String]) -> String {
    let mut policy = "frame-ancestors 'self'".to_owned();
    for site in sites {
        policy.push(' ');
        policy.push_str(site);
    }
    policy
}

/// Sends a browser without a guest's session to sign in, and back to `from` then.
fn to_sign_in(from: &Uri) -> Response<Body> {
    let back = from.path_and_query().map_or("/", |p| p.as_str());
    let mut query = String::new();
    for byte in back.bytes() {
        if byte.is_ascii_alphanumeric() || b"/-_.~".contains(&byte) {
            query.push(char::from(byte));
        } else {
            let _written = write!(query, "%{byte:02X}");
        }
    }
    let mut response = StatusCode::SEE_OTHER.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(to) = HeaderValue::from_str(&format!("{GUEST_PATH}?return={query}")) {
        headers.insert(header::LOCATION, to);
    }
    response
}

/// The file of the pages open there that answers `path`, if one does: a part of them, or the
/// document of the page declared there.
fn page_file(front: &Front, open: &[String], path: &str) -> Option<PathBuf> {
    let root = front.assets.as_deref()?;
    if path.starts_with(assets::PUBLIC_PREFIX) {
        return assets::file_for(root, path);
    }
    is_page(open, path)
        .then(|| root.join("_sf/public/index.html"))
        .filter(|document| document.is_file())
}

async fn answer(front: &Front, request: Request) -> Response<Body> {
    let open = front.open();
    let path = request.uri().path().to_owned();
    let nothing = || {
        refuse(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            "Nothing is open at this address.",
        )
    };
    let to_guests = front.open_to_guests();
    if open.is_empty() && to_guests.is_empty() {
        return nothing();
    }
    // Why is for the members.
    if front.paused(false).is_some() {
        return refuse(
            StatusCode::SERVICE_UNAVAILABLE,
            "UNAVAILABLE",
            "This app is paused: try again later.",
        );
    }
    if let (Some(reloads), true) = (&front.live_reload, path == live::RELOAD_PATH) {
        return live::events(reloads.clone());
    }
    let visitor = front.tickets.visitor(&network(request.headers()));
    let door = front.guests.as_ref().filter(|_| !to_guests.is_empty());
    let signing = path.strip_prefix(GUEST_PATH);
    if signing.is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
        && let (Some(door), Some(visitor)) = (door, &visitor)
    {
        return door.answer(visitor.clone(), request).await;
    }
    let token = door.and_then(|_| cookie(request.headers(), GUEST_COOKIE));
    let known = |door: &Arc<dyn GuestDoor>| door.known(token.as_ref()?);
    let guest = door.and_then(known);
    let method = request.method();
    let read = matches!(*method, Method::GET | Method::HEAD);
    if read && guest.is_none() && is_page(&to_guests, &path) {
        return to_sign_in(request.uri());
    }
    let opens = [open.as_slice(), &to_guests].concat();
    if read && let Some(file) = page_file(front, &opens, &path) {
        let inject = front.live_reload.as_ref().map(|_| live::RELOAD_SCRIPT);
        let mut page = assets::serve(&file, &path, method, request.headers(), inject).await;
        if is_embeddable(&opens, &path)
            && let Some(runs) = &front.runs
            && let Ok(policy) = HeaderValue::from_str(&frame_ancestors(&runs.embeds()))
        {
            let headers = page.headers_mut();
            headers.insert(header::CONTENT_SECURITY_POLICY, policy);
        }
        return page;
    }
    let reserved = assets::is_app_path(&path) || path == "/_sf" || path.starts_with("/_sf/");
    let called = path.strip_prefix("/api/");
    if reserved && !opens.iter().any(|name| Some(name.as_str()) == called) {
        return nothing();
    }
    if token.is_some() && !from_own_pages(&request) {
        return refuse(
            StatusCode::FORBIDDEN,
            "FORBIDDEN",
            "Send this from the app's own pages.",
        );
    }
    let Some(visitor) = visitor else {
        return refuse(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            "This server has no public address.",
        );
    };
    let (mut parts, body) = request.into_parts();
    // Read whole before the app wakes for it.
    let body = match Limited::new(body, VISITOR_BYTES).collect().await {
        Ok(body) => body.to_bytes(),
        Err(error) if error.is::<LengthLimitError>() => {
            return refuse(
                StatusCode::PAYLOAD_TOO_LARGE,
                "TOO_LARGE",
                "A visitor sends 1 MiB at most.",
            );
        }
        Err(_) => {
            return refuse(
                StatusCode::BAD_REQUEST,
                "INVALID_INPUT",
                "The request did not arrive whole.",
            );
        }
    };
    let (kind, id) = match &guest {
        Some(guest) => ("guest", guest.clone()),
        None => ("anyone", visitor),
    };
    let actor = match guest {
        Some(guest) => Actor::Guest(guest),
        None => Actor::Anyone(id.clone()),
    };
    let secret = parts.headers.remove(LINK_HEADER);
    let secret = secret.as_ref().and_then(|v| v.to_str().ok());
    let link = secret.and_then(|secret| front.guests.as_ref()?.link(secret));
    let given = parts.headers.remove(PROOF_HEADER);
    if parts.method == Method::POST
        && kind == "anyone"
        && let Some(action) = called.filter(|name| open.iter().any(|o| o == name))
        && let given = given.as_ref().and_then(|v| v.to_str().ok())
        && let Some(challenge) = front.tickets.challenge(action, given)
    {
        // It counts as any other call.
        if let Some(runs) = &front.runs
            && let Err(limited) = runs.admit(&actor)
        {
            return limited.into_response();
        }
        return refuse_with(
            StatusCode::PRECONDITION_REQUIRED,
            &serde_json::json!({
                "code": "PROOF_REQUIRED",
                "message": "An action open to anyone runs after a proof of work.",
                "challenge": challenge,
            }),
        );
    }
    parts.headers.remove(header::TRANSFER_ENCODING);
    strip_own_cookies(&mut parts.headers);
    let mut who = serde_json::json!({ "kind": kind, "id": id, "levels": [] });
    if let (Some(link), Some(who)) = (link, who.as_object_mut()) {
        who.insert("link".to_owned(), link);
    }
    let who = ascii(&who.to_string());
    let request = Request::from_parts(parts, Body::from(body));
    forward(front, request, actor, Some(who), None).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_public_address() {
        assert_eq!(app_of("notes-public"), Some("notes"));
        assert_eq!(app_of("notes"), None);
        assert_eq!(app_of("-public"), None);
        let local = |host: &'static str| {
            is_local(&HeaderMap::from_iter([(
                header::HOST,
                HeaderValue::from_static(host),
            )]))
        };
        assert!(local("notes-public.localhost:3000"));
        assert!(!local("notes.localhost:3000"));
        assert!(!local("notes-public.example.com"));
    }

    #[test]
    fn counts_a_network_once() {
        let of = |ip: &str| network_of(ip.parse().unwrap());
        assert_eq!(of("203.0.113.7"), "203.0.113.7");
        assert_eq!(of("::ffff:203.0.113.7"), "203.0.113.7");
        assert_eq!(of("2001:db8:0:1::5"), of("2001:db8:0:1:ffff::9"));
        assert_ne!(of("2001:db8:0:1::5"), of("2001:db8:0:2::5"));
    }
}
