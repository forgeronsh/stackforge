//! The front door of the apps: the HTTP the browser talks to. It serves the bundle's static
//! assets, issues a ticket for every request it forwards to the app (so that the host knows who
//! the app's calls act for), strips what a client may not set, and forwards over the app's Unix
//! socket. It also carries the host's own callbacks to the app ([`post_json`]).
//!
//! What the browser gets from `assets/` and what goes to the app follows [`assets`], the same
//! rules as the cloud runtime's static assets.
//!
//! One app ([`router`]) in the Local Runtime; several on a server ([`sites_router`]), chosen by
//! the address the request came to (`notes.<org>`, `tasks.<org>`). The app's socket comes from
//! an [`Upstream`]: a fixed path, or a supervisor that starts the app on demand and holds the
//! request meanwhile.

pub mod assets;
mod labels;
mod lasting;
pub mod live;
mod public;
pub mod realtime;
pub mod routes;

pub use labels::ByLabel;
pub use public::frame_ancestors;

use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Instant;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderName, HeaderValue, Method, Response, StatusCode, header};
use axum::response::IntoResponse;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper_util::rt::TokioIo;
use sf_core::host::{Actor, TicketIssuer};

/// The headers the front sets on a forwarded request. A client's own are removed.
pub const TICKET_HEADER: &str = "x-stackforge-ticket";
pub const REQUEST_ID_HEADER: &str = "x-stackforge-request-id";
/// Who the request acts for, as the app's code reads it (`ctx.person`): JSON
/// `{ kind, id, levels, name?, teams?, locale?, time_zone? }`.
pub const ACTOR_HEADER: &str = "x-stackforge-actor";
/// The cookie of a member's session in one app (C10): host-only, never forwarded to the app.
pub const SESSION_COOKIE: &str = "__Host-sf_session";
/// The paths of the app's server where only the host posts (C4 callbacks).
pub const CALLBACK_PREFIX: &str = "/__stackforge/host/";

/// A request the front answered, for the developer's terminal.
#[derive(Debug, Clone)]
pub struct Served {
    pub method: String,
    pub path: String,
    pub status: u16,
    pub ms: f64,
    /// `true` when a static asset answered, without the app.
    pub asset: bool,
}

/// A boxed future, for the [`Upstream`] trait.
pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// The app's socket for one request, and what keeps the app awake while the request lasts.
pub struct Lease {
    pub socket: PathBuf,
    /// Dropped when the response's body is: the supervisor counts the requests in flight.
    pub guard: Option<Box<dyn Send + Sync>>,
}

/// Where the front sends a request.
pub trait Upstream: Send + Sync {
    /// Gives the app's socket once the app accepts connections, starting it when it sleeps.
    /// The error is a sentence for the 502 page.
    fn acquire(&self) -> BoxFuture<'_, Result<Lease, String>>;
}

/// A socket that is always there: the Local Runtime's app.
impl Upstream for PathBuf {
    fn acquire(&self) -> BoxFuture<'_, Result<Lease, String>> {
        let socket = self.clone();
        Box::pin(async move {
            Ok(Lease {
                socket,
                guard: None,
            })
        })
    }
}

/// What a [`Gate`] decides for one request.
pub enum Admission {
    /// The request goes on to the app, for this actor, with this `x-stackforge-actor`.
    Pass {
        actor: Actor,
        header: Option<String>,
    },
    /// The gate answers itself: a redirect to sign in, the end of a session handshake.
    Answer(Response<Body>),
    /// The gate answers itself from the whole request, its body included (a form of the
    /// account it keeps).
    Take(Box<dyn FnOnce(Request) -> BoxFuture<'static, Response<Body>> + Send>),
}

/// Who may reach an app (C10): reads the session cookie and decides before anything of the
/// app answers, its static assets included. Without a gate, every request acts for
/// [`Front::actor`].
pub trait Gate: Send + Sync {
    fn admit(&self, request: &Request) -> Admission;
}

/// Answers addresses that carry their own right (a token, a signature), so before any session is
/// asked for.
pub trait OwnRight: Send + Sync {
    /// The answer to `request`; `rest` is what follows the prefix in its path.
    fn answer(&self, rest: String, request: Request) -> BoxFuture<'_, Response<Body>>;
}

/// The cookie of a guest's session, at the public address of an app alone.
pub const GUEST_COOKIE: &str = "__Host-sf_guest";
/// Where the guests of an app sign in, at its public address.
pub const GUEST_PATH: &str = "/_sf/guest";

/// Lets the guests of an app in, at its public address.
pub trait GuestDoor: Send + Sync {
    /// What the live version opens to its guests (the targets of `guests.sign-in`). Empty: it
    /// takes none.
    fn open(&self) -> Vec<String>;
    /// The id of the guest whose session `token` is, still open.
    fn known(&self, token: &str) -> Option<String>;
    /// What the link to one page whose secret is `token` opens, as the app reads it.
    fn link(&self, token: &str) -> Option<serde_json::Value>;
    /// Answers [`GUEST_PATH`] and what is below; `visitor` is who asks, without their address.
    fn answer(&self, visitor: String, request: Request) -> BoxFuture<'_, Response<Body>>;
}

/// Where the front answers the addresses of files (`/_sf/files/<token>`, from `blob.url`).
pub const FILES_PREFIX: &str = "/_sf/files/";
/// Where the front receives webhooks (`/_sf/hooks/<name>`).
pub const HOOKS_PREFIX: &str = "/_sf/hooks/";

/// Whether an app is paused (C9): nothing of it answers then, its files and webhooks included.
pub trait Pause: Send + Sync {
    /// What a caller hears of a paused app, as a page when `page`; `None` when it runs.
    fn answer(&self, page: bool) -> Option<Response<Body>>;
}

/// A site of a server that is not an app (the sign-in of members).
pub trait Site: Send + Sync {
    fn answer(&self, request: Request) -> BoxFuture<'_, Response<Body>>;
}

/// A request the front hands to the app, as whoever keeps the app's log hears of it.
#[derive(Debug, Clone, Copy)]
pub struct Handed<'a> {
    /// Its request id, which the app gets too.
    pub id: &'a str,
    pub path: &'a str,
    pub actor: &'a Actor,
    /// Another app calls it through a bridge ([`ByBridge`]).
    pub by_bridge: bool,
}

/// How the app answered.
#[derive(Debug, Clone, Default)]
pub struct Ending {
    /// `None`: whoever asked left before the answer.
    pub status: Option<u16>,
    /// Why there was no answer: the app stopped, or could not start.
    pub error: Option<String>,
}

/// Follows a request until its [`Ending`].
pub type OnEnding = Box<dyn FnOnce(Ending) + Send>;

/// Why a request does not reach the app now: a person, or all of them, asked too much.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Limited {
    pub message: String,
    /// In seconds.
    pub retry_after: u64,
}

impl IntoResponse for Limited {
    fn into_response(self) -> Response<Body> {
        let body = serde_json::json!({
            "ok": false,
            "error": {
                "code": "RATE_LIMITED",
                "message": self.message,
                "retryAfter": self.retry_after,
            },
        });
        (
            StatusCode::TOO_MANY_REQUESTS,
            [(header::RETRY_AFTER, self.retry_after.to_string())],
            axum::Json(body),
        )
            .into_response()
    }
}

/// Keeps the log of what an app runs, and says when it runs too much.
pub trait Runs: Send + Sync {
    /// Counts a request of `actor` before anything of it reaches the app.
    ///
    /// # Errors
    /// When the person, the visitor or the app is over what it may do in a minute.
    fn admit(&self, _actor: &Actor) -> Result<(), Limited> {
        Ok(())
    }

    /// What the live version opens to anyone, at its public address (the targets of
    /// `public.expose`). Empty: it has no public address.
    fn open(&self) -> Vec<String> {
        Vec::new()
    }

    /// The sites that may show the `embed` pages of the app in a frame.
    fn embeds(&self) -> Vec<String> {
        Vec::new()
    }

    /// A request goes to the app; what it returns hears how it ended. `None`: nobody follows it.
    fn begin(&self, handed: &Handed<'_>) -> Option<OnEnding>;
}

/// Marks a request (its extensions) that another app makes through a bridge.
#[derive(Debug, Clone, Copy)]
pub struct ByBridge {
    /// How many apps led each other to it, this call included: its ticket says so.
    pub hops: u32,
}

/// Tells the ending of a request, even when whoever asked leaves before the answer.
struct Following(Option<OnEnding>);

impl Following {
    fn ended(&mut self, status: u16, error: Option<String>) {
        if let Some(tell) = self.0.take() {
            tell(Ending {
                status: Some(status),
                error,
            });
        }
    }
}

impl Drop for Following {
    fn drop(&mut self) {
        if let Some(tell) = self.0.take() {
            tell(Ending::default());
        }
    }
}

/// The value of one cookie of a request.
#[must_use]
pub fn cookie(headers: &axum::http::HeaderMap, name: &str) -> Option<String> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find(|(n, _)| *n == name)
        .map(|(_, v)| v.to_owned())
}

/// Whether a request that changes something was made by a page of the very address it came to.
///
/// Browsers say where a request comes from (`Sec-Fetch-Site`; the older ones and plain HTTP,
/// `Origin`) and no page can forge either; a client that is no browser sends neither.
#[must_use]
pub fn from_own_pages(request: &Request) -> bool {
    if matches!(*request.method(), Method::GET | Method::HEAD) {
        return true;
    }
    let headers = request.headers();
    if let Some(site) = headers.get("sec-fetch-site") {
        return site == "same-origin" || site == "none";
    }
    !headers.contains_key(header::ORIGIN) || same_origin(headers)
}

/// Whether `Origin` names the address of `Host`.
fn same_origin(headers: &axum::http::HeaderMap) -> bool {
    let text = |name| headers.get(name).and_then(|v| v.to_str().ok());
    match (text(header::ORIGIN), text(header::HOST)) {
        (Some(origin), Some(host)) => origin
            .split_once("://")
            .is_some_and(|(_, rest)| rest.eq_ignore_ascii_case(host)),
        _ => false,
    }
}

/// Removes the cookies the front keeps for itself (`__Host-sf_*`): the app never sees them.
fn strip_own_cookies(headers: &mut axum::http::HeaderMap) {
    let kept: Vec<String> = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .map(str::trim)
        .filter(|pair| !pair.is_empty() && !pair.starts_with("__Host-sf_"))
        .map(str::to_owned)
        .collect();
    headers.remove(header::COOKIE);
    if !kept.is_empty()
        && let Ok(value) = HeaderValue::from_str(&kept.join("; "))
    {
        headers.insert(header::COOKIE, value);
    }
}

/// Keeps the cookies an app sets to its own address: no `Domain`, and none under the front's
/// own names.
fn own_cookies(headers: &mut axum::http::HeaderMap) {
    let set: Vec<HeaderValue> = headers
        .get_all(header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter(|line| {
            let line = line.trim_start().to_ascii_lowercase();
            !line.starts_with("__host-sf_")
        })
        .map(|line| {
            let mut parts = line.split(';');
            let pair = parts.next().unwrap_or_default();
            let kept = parts.filter(|attribute| {
                let name = attribute.split('=').next().unwrap_or_default();
                !name.trim().eq_ignore_ascii_case("domain")
            });
            std::iter::once(pair)
                .chain(kept)
                .collect::<Vec<_>>()
                .join(";")
        })
        .filter_map(|line| HeaderValue::from_str(&line).ok())
        .collect();
    headers.remove(header::SET_COOKIE);
    for line in set {
        headers.append(header::SET_COOKIE, line);
    }
}

/// What the front door needs.
pub struct Front {
    /// Where the app's socket comes from.
    pub upstream: Arc<dyn Upstream>,
    /// The bundle's `assets/` folder, if any.
    pub assets: Option<PathBuf>,
    /// Who the requests act for. In the Local Runtime: the local developer.
    pub actor: Actor,
    /// The `x-stackforge-actor` of each request (the person, their teams and levels), read
    /// at each request so that a reload can change it. `None`: the header is not sent.
    pub actor_header: Option<Box<dyn Fn() -> Option<String> + Send + Sync>>,
    /// Decides who each request acts for, in place of `actor` and `actor_header`.
    pub gate: Option<Arc<dyn Gate>>,
    pub tickets: Arc<dyn TicketIssuer>,
    pub on_served: Box<dyn Fn(Served) + Send + Sync>,
    /// The Local Runtime's count of reloads: pages opened in dev reload when it changes.
    pub live_reload: Option<tokio::sync::watch::Receiver<u64>>,
    /// The app's realtime channels, served at [`realtime::REALTIME_PATH`]. `None`: not served.
    pub realtime: Option<Arc<realtime::Hub>>,
    /// The addresses of the app's files, when its host hands them out.
    pub files: Option<Arc<dyn OwnRight>>,
    /// What other services post to the app.
    pub hooks: Option<Arc<dyn OwnRight>>,
    /// Who lets the guests of the app in. `None`: it takes none.
    pub guests: Option<Arc<dyn GuestDoor>>,
    /// Who keeps the log of what the app runs.
    pub runs: Option<Arc<dyn Runs>>,
    /// Whether it is paused. `None`: nothing pauses it.
    pub paused: Option<Arc<dyn Pause>>,
}

impl Front {
    fn paused(&self, page: bool) -> Option<Response<Body>> {
        self.paused.as_ref()?.answer(page)
    }
}

impl Front {
    /// What the app opens to anyone now.
    fn open(&self) -> Vec<String> {
        self.runs.as_ref().map(|r| r.open()).unwrap_or_default()
    }

    /// What the app opens to its guests now.
    fn open_to_guests(&self) -> Vec<String> {
        self.guests.as_ref().map(|g| g.open()).unwrap_or_default()
    }

    /// Whether the app has a public address now.
    fn is_public(&self) -> bool {
        !self.open().is_empty() || !self.open_to_guests().is_empty()
    }
}

/// The front as an axum router: the app at every address, and what it opens to anyone at
/// `<app>-public.localhost`.
pub fn router(front: Arc<Front>) -> axum::Router {
    axum::Router::new().fallback(only).with_state(front)
}

async fn only(State(front): State<Arc<Front>>, request: Request) -> Response<Body> {
    if public::is_local(request.headers()) {
        return public::visit(&front, request).await;
    }
    handle(State(front), request).await
}

/// The apps of a server, by the first label of their address.
pub struct Sites {
    /// The domain the apps live under (`acme.forgeron.cloud`): `notes.acme.forgeron.cloud` goes
    /// to `notes`. `None` takes the first label of any address (`notes.localhost`).
    pub base_domain: Option<String>,
    /// The domains of their own that apps have, and the label of each one's app:
    /// `support.acme.com` goes to `helpdesk`.
    pub domains: BTreeMap<String, String>,
    /// The apps, which may come and go while the server runs.
    pub apps: ByLabel<Arc<Front>>,
    /// Sites that are not apps, by their label (`sign-in`).
    pub sites: BTreeMap<String, Arc<dyn Site>>,
}

/// The name in a `Host` header, without its port, in lower case.
#[must_use]
pub fn host_name(host: &str) -> String {
    let host = host.trim();
    let name = match host.rsplit_once(':') {
        Some((name, port)) if port.bytes().all(|b| b.is_ascii_digit()) => name,
        _ => host,
    };
    name.trim_end_matches('.').to_ascii_lowercase()
}

impl Sites {
    /// The app an address names (the `Host` header, port allowed), if any.
    #[must_use]
    pub fn app_for(&self, host: &str) -> Option<Arc<Front>> {
        self.apps.get(self.label(host)?.as_str())
    }

    /// Every label something answers at, apps and sites.
    #[must_use]
    pub fn labels(&self) -> Vec<String> {
        let mut labels = self.apps.labels();
        let open = self.apps.all().into_iter();
        labels.extend(
            open.filter(|(_, front)| front.is_public())
                .map(|(label, _)| public::address_of(&label)),
        );
        labels.extend(self.sites.keys().cloned());
        labels
    }

    /// The first label of an address under the base domain, or of the app whose domain it is.
    fn label(&self, host: &str) -> Option<String> {
        let host = host_name(host);
        if let Some(label) = self.domains.get(&host) {
            return Some(label.clone());
        }
        let label = match &self.base_domain {
            Some(base) => {
                let base = base.trim_end_matches('.').to_ascii_lowercase();
                let label = host.strip_suffix(&base)?.strip_suffix('.')?;
                (!label.contains('.')).then_some(label)?
            }
            None => host.split_once('.')?.0,
        };
        Some(label.to_owned())
    }
}

/// The front of a server: each request goes to the app its address names; an address that
/// names none gets a 404 that tells nothing about the other apps.
pub fn sites_router(sites: Arc<Sites>) -> axum::Router {
    axum::Router::new().fallback(route).with_state(sites)
}

async fn route(State(sites): State<Arc<Sites>>, request: Request) -> Response<Body> {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .or_else(|| request.uri().authority().map(|a| a.as_str().to_owned()))
        .unwrap_or_default();
    let label = sites.label(&host).unwrap_or_default();
    if let Some(front) = sites.apps.get(&label) {
        return handle(State(front), request).await;
    }
    if let Some(site) = sites.sites.get(&label) {
        return site.answer(request).await;
    }
    // After the apps and the sites: an app named `notes-public` keeps its address.
    if let Some(front) = public::app_of(&label).and_then(|app| sites.apps.get(app)) {
        return public::visit(&front, request).await;
    }
    status_page(StatusCode::NOT_FOUND, "No app at this address.")
}

async fn handle(State(front): State<Arc<Front>>, request: Request) -> Response<Body> {
    let started = Instant::now();
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    let own_right = [(FILES_PREFIX, &front.files), (HOOKS_PREFIX, &front.hooks)]
        .into_iter()
        .find_map(|(prefix, answers)| Some((path.strip_prefix(prefix)?, answers.as_ref()?)));
    if let Some((rest, answers)) = own_right {
        let response = match front.paused(false) {
            Some(paused) => paused,
            None => answers.answer(rest.to_owned(), request).await,
        };
        (front.on_served)(Served {
            method: method.to_string(),
            path,
            status: response.status().as_u16(),
            ms: started.elapsed().as_secs_f64() * 1000.0,
            asset: false,
        });
        return response;
    }
    // Without a gate, every request acts for the developer, with or without a cookie.
    let acts = front.gate.is_none() || cookie(request.headers(), SESSION_COOKIE).is_some();
    let admission = if path.starts_with(CALLBACK_PREFIX) {
        None
    } else if acts && !from_own_pages(&request) {
        Some(Admission::Answer(status_page(
            StatusCode::FORBIDDEN,
            "Send this from the app's own pages.",
        )))
    } else {
        Some(match &front.gate {
            Some(gate) => gate.admit(&request),
            None => Admission::Pass {
                actor: front.actor.clone(),
                header: front.actor_header.as_ref().and_then(|header| header()),
            },
        })
    };
    // Said to those who may reach the app; to others, the gate answers as ever.
    let admission = match admission {
        Some(Admission::Pass { actor, header }) => {
            let page = assets::is_navigation(&method, request.headers());
            Some(match front.paused(page) {
                Some(paused) => Admission::Answer(paused),
                None => Admission::Pass { actor, header },
            })
        }
        admission => admission,
    };
    let answer = match &admission {
        // A machine calls the API: what is made for browsers is not for it.
        Some(Admission::Pass {
            actor: Actor::Machine { .. },
            ..
        }) => assets::Answer::App,
        _ => assets::answer(front.assets.as_deref(), &method, &path, request.headers()),
    };
    let (response, asset) = if path.starts_with(CALLBACK_PREFIX) {
        (status_page(StatusCode::NOT_FOUND, "Not found."), false)
    } else if let Some(Admission::Answer(response)) = admission {
        (response, false)
    } else if let (Some(hub), true, Some(Admission::Pass { actor, header })) =
        (&front.realtime, path == realtime::REALTIME_PATH, &admission)
    {
        (
            open_realtime(
                &front,
                Arc::clone(hub),
                request,
                actor.clone(),
                header.clone(),
            )
            .await,
            false,
        )
    } else if let Some(Admission::Take(take)) = admission {
        (take(request).await, false)
    } else if let (Some(reloads), true) = (&front.live_reload, path == live::RELOAD_PATH) {
        (live::events(reloads.clone()), true)
    } else if let assets::Answer::File { path: file, .. } = answer {
        let inject = front.live_reload.as_ref().map(|_| live::RELOAD_SCRIPT);
        (
            assets::serve(&file, &path, &method, request.headers(), inject).await,
            true,
        )
    } else if let Some(Admission::Pass { actor, header }) = admission {
        // An action answers at once; a route may stream for as long as it wants.
        let allowed = (!assets::is_app_path(&path))
            .then(|| lasting::still_allowed(&front, &request, &actor, header.as_deref()));
        (
            forward_while(&front, request, actor, header, None, allowed).await,
            false,
        )
    } else {
        (status_page(StatusCode::NOT_FOUND, "Not found."), false)
    };
    (front.on_served)(Served {
        method: method.to_string(),
        path,
        status: response.status().as_u16(),
        ms: started.elapsed().as_secs_f64() * 1000.0,
        asset,
    });
    response
}

/// A page's realtime socket: for a person signed in, from a page of the app's own address.
async fn open_realtime(
    front: &Arc<Front>,
    hub: Arc<realtime::Hub>,
    request: Request,
    actor: Actor,
    header: Option<String>,
) -> Response<Body> {
    use axum::extract::FromRequestParts;
    let Some(person) = header
        .as_deref()
        .and_then(realtime::Person::from_actor_header)
    else {
        return status_page(StatusCode::UNAUTHORIZED, "Sign in to use this app.");
    };
    let (mut parts, _body) = request.into_parts();
    // Another site's page never opens a socket in a person's name.
    if !same_origin(&parts.headers) {
        return status_page(
            StatusCode::FORBIDDEN,
            "Open the socket from the app's own pages.",
        );
    }
    let upgrade =
        match axum::extract::ws::WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
            Ok(upgrade) => upgrade,
            Err(rejection) => return rejection.into_response(),
        };
    let front = Arc::clone(front);
    upgrade
        .on_upgrade(move |socket| async move {
            let authorize = move |action: String, channel: String, key: Option<String>| {
                let front = Arc::clone(&front);
                let actor = actor.clone();
                let header = header.clone();
                async move { authorize_join(&front, actor, header, &action, &channel, key).await }
            };
            realtime::serve(socket, hub, person, authorize).await;
        })
        .into_response()
}

/// Asks the app's `authorize` action, as the person, whether they may join one instance of a
/// channel: yes only on `true` or `{ allow: true }`; `None` when the app could not answer.
async fn authorize_join(
    front: &Front,
    actor: Actor,
    header: Option<String>,
    action: &str,
    channel: &str,
    key: Option<String>,
) -> Option<bool> {
    let body = serde_json::json!({ "channel": channel, "key": key }).to_string();
    let request = Request::post(format!("/api/{action}"))
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .ok()?;
    let response = forward(front, request, actor, header, None).await;
    if response.status().is_server_error() {
        return None;
    }
    let bytes = response.into_body().collect().await.ok()?.to_bytes();
    let reply: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    Some(
        reply.get("ok") == Some(&serde_json::Value::Bool(true))
            && (reply.get("result") == Some(&serde_json::Value::Bool(true))
                || reply.pointer("/result/allow") == Some(&serde_json::Value::Bool(true))),
    )
}

fn status_page(status: StatusCode, text: &str) -> Response<Body> {
    (
        status,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        text.to_owned(),
    )
        .into_response()
}

/// A new request id, `req_` and 16 hex digits.
#[must_use]
pub fn request_id() -> String {
    let mut bytes = [0_u8; 8];
    // Without randomness the id is zeros: it only ties log lines together.
    let _filled = getrandom::fill(&mut bytes).is_ok();
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("req_{hex}")
}

/// Sends a request to the app as `actor`, past its gate: with a ticket, the `x-stackforge-actor`
/// header and the request id (a new one when `None`). The server's own sites use it (the MCP
/// address of the Organization calls each app's `/mcp` for the member).
pub async fn forward(
    front: &Front,
    request: Request,
    actor: Actor,
    actor_header: Option<String>,
    request_id: Option<&str>,
) -> Response<Body> {
    forward_while(front, request, actor, actor_header, request_id, None).await
}

/// [`forward`], for an answer that may last: while it is sent, `allowed` is asked again.
async fn forward_while(
    front: &Front,
    request: Request,
    actor: Actor,
    actor_header: Option<String>,
    request_id: Option<&str>,
    allowed: Option<lasting::Allowed>,
) -> Response<Body> {
    // A bridge and the MCP address come here past `handle`.
    if let Some(paused) = front.paused(false) {
        return paused;
    }
    let (mut parts, body) = request.into_parts();
    if front.gate.is_some() {
        strip_own_cookies(&mut parts.headers);
    }
    let names: Vec<HeaderName> = parts
        .headers
        .keys()
        .filter(|n| n.as_str().starts_with("x-stackforge-"))
        .cloned()
        .collect();
    for name in names {
        parts.headers.remove(name);
    }
    let by_bridge = parts.extensions.get::<ByBridge>().copied();
    if matches!(actor, Actor::Machine { .. }) {
        // The app gets the machine's name and levels, never its key.
        parts.headers.remove(header::AUTHORIZATION);
    }
    if let Some(runs) = &front.runs
        && let Err(limited) = runs.admit(&actor)
    {
        return limited.into_response();
    }
    // Nobody signed in: the request goes without a ticket, and its calls act for nobody.
    let ticket = match &actor {
        Actor::None => None,
        actor => {
            let Some(ticket) = front
                .tickets
                .issue_after(actor.clone(), by_bridge.map_or(0, |b| b.hops))
            else {
                return status_page(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "No ticket could be issued.",
                );
            };
            Some(ticket)
        }
    };
    if let Some(t) = ticket
        .as_deref()
        .and_then(|t| HeaderValue::from_str(t).ok())
    {
        parts.headers.insert(TICKET_HEADER, t);
    }
    let id = request_id.map_or_else(self::request_id, str::to_owned);
    if let Ok(r) = HeaderValue::from_str(&id) {
        parts.headers.insert(REQUEST_ID_HEADER, r);
    }
    let mut following = Following(front.runs.as_ref().and_then(|runs| {
        runs.begin(&Handed {
            id: &id,
            path: parts.uri.path(),
            actor: &actor,
            by_bridge: by_bridge.is_some(),
        })
    }));
    if let Some(actor) = actor_header.and_then(|json| HeaderValue::from_str(&json).ok()) {
        parts.headers.insert(ACTOR_HEADER, actor);
    }
    let request = Request::from_parts(parts, body);
    let lease = match front.upstream.acquire().await {
        Ok(lease) => lease,
        Err(error) => {
            revoke(&front.tickets, ticket.as_deref());
            let why = format!("The app could not start ({error}).");
            following.ended(StatusCode::BAD_GATEWAY.as_u16(), Some(why.clone()));
            return status_page(StatusCode::BAD_GATEWAY, &why);
        }
    };
    match send(&lease.socket, request).await {
        Ok(mut response) => {
            following.ended(response.status().as_u16(), None);
            own_cookies(response.headers_mut());
            // The ticket and the lease live as long as the response: let go once its body is
            // dropped.
            let tickets = Arc::clone(&front.tickets);
            let lasts = !response.headers().contains_key(header::CONTENT_LENGTH);
            let lasting = allowed
                .filter(|_| lasts)
                .map(|allowed| (allowed, Arc::clone(&tickets), ticket.clone()));
            let guard = (Revoke { tickets, ticket }, lease.guard);
            response.map(move |incoming| {
                let body = incoming.map_frame(move |frame| {
                    let _keep = &guard;
                    frame
                });
                let Some((allowed, tickets, ticket)) = lasting else {
                    return Body::new(body);
                };
                let every = lasting::AGAIN_EVERY;
                Body::new(lasting::Lasting {
                    body,
                    allowed,
                    again: tokio::time::interval_at(tokio::time::Instant::now() + every, every),
                    tickets,
                    ticket,
                })
            })
        }
        Err(error) => {
            revoke(&front.tickets, ticket.as_deref());
            following.ended(
                StatusCode::BAD_GATEWAY.as_u16(),
                Some(format!("The app stopped on this request ({error}).")),
            );
            status_page(
                StatusCode::BAD_GATEWAY,
                &format!(
                    "The app is not answering ({error}). It may be starting, or have stopped: see the terminal."
                ),
            )
        }
    }
}

struct Revoke {
    tickets: Arc<dyn TicketIssuer>,
    ticket: Option<String>,
}

impl Drop for Revoke {
    fn drop(&mut self) {
        revoke(&self.tickets, self.ticket.as_deref());
    }
}

fn revoke(tickets: &Arc<dyn TicketIssuer>, ticket: Option<&str>) {
    if let Some(ticket) = ticket {
        tickets.revoke(ticket);
    }
}

/// Why a request to the app failed.
#[derive(Debug, thiserror::Error)]
pub enum SendError {
    #[error("cannot connect to {0}: {1}")]
    Connect(PathBuf, std::io::Error),
    #[error("{0}")]
    Http(#[from] hyper::Error),
    #[error("the app's reply is not JSON: {0}")]
    Json(#[from] serde_json::Error),
}

/// Sends one request over a Unix socket.
///
/// # Errors
/// When the socket cannot be reached or the exchange fails.
#[cfg(unix)]
pub async fn send<B>(
    socket: &Path,
    request: Request<B>,
) -> Result<Response<hyper::body::Incoming>, SendError>
where
    B: hyper::body::Body + Send + 'static,
    B::Data: Send,
    B::Error: Into<Box<dyn std::error::Error + Send + Sync>>,
{
    let stream = tokio::net::UnixStream::connect(socket)
        .await
        .map_err(|e| SendError::Connect(socket.to_path_buf(), e))?;
    let (mut sender, connection) =
        hyper::client::conn::http1::handshake(TokioIo::new(stream)).await?;
    tokio::spawn(async move {
        let _closed = connection.await;
    });
    let mut request = request;
    if !request.headers().contains_key(header::HOST) {
        request
            .headers_mut()
            .insert(header::HOST, HeaderValue::from_static("localhost"));
    }
    Ok(sender.send_request(request).await?)
}

/// Posts JSON to the app (a host callback) under `request_id`, and reads its JSON reply.
///
/// # Errors
/// When the app cannot be reached or does not answer JSON.
pub async fn post_json(
    socket: &Path,
    path: &str,
    body: &serde_json::Value,
    request_id: &str,
) -> Result<(u16, serde_json::Value), SendError> {
    let request = Request::post(path)
        .header(REQUEST_ID_HEADER, request_id)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Full::new(Bytes::from(body.to_string())))
        .map_err(|e| SendError::Connect(socket.to_path_buf(), std::io::Error::other(e)))?;
    let response = send(socket, request).await?;
    let status = response.status().as_u16();
    let bytes = response.into_body().collect().await?.to_bytes();
    let value = if bytes.is_empty() {
        serde_json::Value::Null
    } else {
        serde_json::from_slice(&bytes)?
    };
    Ok((status, value))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct NoTickets;
    impl TicketIssuer for NoTickets {
        fn issue_after(&self, _actor: Actor, _hops: u32) -> Option<String> {
            None
        }
        fn revoke(&self, _ticket: &str) {}
    }

    fn front() -> Arc<Front> {
        Arc::new(Front {
            upstream: Arc::new(PathBuf::from("/nowhere")),
            assets: None,
            actor: Actor::None,
            actor_header: None,
            gate: None,
            tickets: Arc::new(NoTickets),
            on_served: Box::new(|_| {}),
            live_reload: None,
            realtime: None,
            files: None,
            hooks: None,
            guests: None,
            paused: None,
            runs: None,
        })
    }

    fn sites(base: Option<&str>) -> Sites {
        Sites {
            base_domain: base.map(str::to_owned),
            domains: BTreeMap::from([("support.acme.example".to_owned(), "tasks".to_owned())]),
            apps: BTreeMap::from([("notes".to_owned(), front()), ("tasks".to_owned(), front())])
                .into(),
            sites: BTreeMap::new(),
        }
    }

    #[test]
    fn reads_a_cookie_and_keeps_its_own_from_the_app() {
        let mut headers = axum::http::HeaderMap::new();
        headers.append(
            header::COOKIE,
            HeaderValue::from_static("a=1; __Host-sf_session=t0k"),
        );
        headers.append(header::COOKIE, HeaderValue::from_static("b=2"));
        assert_eq!(cookie(&headers, SESSION_COOKIE).as_deref(), Some("t0k"));
        assert_eq!(cookie(&headers, "b").as_deref(), Some("2"));
        assert_eq!(cookie(&headers, "c"), None);
        strip_own_cookies(&mut headers);
        let left: Vec<_> = headers.get_all(header::COOKIE).iter().collect();
        assert_eq!(left, vec![HeaderValue::from_static("a=1; b=2")]);
    }

    #[test]
    fn an_app_sets_cookies_for_its_own_address_only() {
        let mut headers = axum::http::HeaderMap::new();
        for line in [
            "theme=dark; Path=/; Domain=example.com; Secure",
            "__Host-sf_session=forged; Path=/",
            "a=1",
        ] {
            headers.append(header::SET_COOKIE, HeaderValue::from_static(line));
        }
        own_cookies(&mut headers);
        let left: Vec<_> = headers.get_all(header::SET_COOKIE).iter().collect();
        assert_eq!(left, ["theme=dark; Path=/; Secure", "a=1"]);
    }

    #[tokio::test]
    async fn a_write_comes_from_the_apps_own_pages() {
        /// Lets everyone in, as a member whose session is good.
        struct Open;
        impl Gate for Open {
            fn admit(&self, _request: &Request) -> Admission {
                Admission::Answer(StatusCode::NO_CONTENT.into_response())
            }
        }
        let mut gated = Arc::into_inner(front()).unwrap();
        gated.gate = Some(Arc::new(Open));
        let gated = Arc::new(gated);
        let session = ("cookie", "__Host-sf_session=t0k");
        let ask = async |front: &Arc<Front>, method: &str, headers: &[(&str, &str)]| {
            let mut request = Request::builder()
                .method(method)
                .uri("/api/notes.add")
                .header("host", "notes.acme.test:8443");
            for (name, value) in headers {
                request = request.header(*name, *value);
            }
            handle(
                State(Arc::clone(front)),
                request.body(Body::empty()).unwrap(),
            )
            .await
            .status()
            .as_u16()
        };
        let other = ("origin", "https://tasks.acme.test:8443");
        let own = ("origin", "https://notes.acme.test:8443");
        for foreign in [
            &[session, ("sec-fetch-site", "same-site"), other][..],
            &[session, ("sec-fetch-site", "cross-site")],
            &[session, other],
            &[session, ("origin", "null")],
        ] {
            assert_eq!(ask(&gated, "POST", foreign).await, 403, "{foreign:?}");
            assert_eq!(ask(&gated, "PUT", foreign).await, 403, "{foreign:?}");
            assert_eq!(ask(&gated, "GET", foreign).await, 204, "{foreign:?}");
            // On a developer's machine every request acts for them, with no cookie to show.
            assert_eq!(ask(&front(), "POST", &foreign[1..]).await, 403);
        }
        for good in [
            &[session, ("sec-fetch-site", "same-origin"), own][..],
            &[session, ("sec-fetch-site", "none")],
            &[session, own],
            &[session],
            // Without a session, the gate says what it thinks of it.
            &[other],
        ] {
            assert_eq!(ask(&gated, "POST", good).await, 204, "{good:?}");
        }
    }

    #[test]
    fn routes_by_the_first_label_under_the_base_domain() {
        let s = sites(Some("acme.forgeron.cloud"));
        assert!(s.app_for("notes.acme.forgeron.cloud").is_some());
        assert!(s.app_for("Tasks.ACME.forgeron.cloud:443").is_some());
        assert!(s.app_for("notes.acme.forgeron.cloud.").is_some());
        assert!(s.app_for("acme.forgeron.cloud").is_none());
        assert!(s.app_for("crm.acme.forgeron.cloud").is_none());
        assert!(s.app_for("x.notes.acme.forgeron.cloud").is_none());
        assert!(s.app_for("notes.other.forgeron.cloud").is_none());
        assert!(s.app_for("notesacme.forgeron.cloud").is_none());
        assert!(s.app_for("Support.acme.example:443").is_some());
        assert!(s.app_for("acme.example").is_none());
    }

    #[test]
    fn without_a_base_domain_takes_the_first_label() {
        let s = sites(None);
        assert!(s.app_for("notes.localhost:4400").is_some());
        assert!(s.app_for("tasks.127.0.0.1.nip.io").is_some());
        assert!(s.app_for("localhost").is_none());
        assert!(s.app_for("").is_none());
    }
}
