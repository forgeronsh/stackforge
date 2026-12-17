//! The front door of the apps: the HTTP the browser talks to. It serves the bundle's static
//! assets, issues a ticket for every request it forwards to the app (so that the host knows who
//! the app's calls act for), strips what a client may not set, and forwards over the app's Unix
//! socket. It also carries the host's own callbacks to the app ([`post_json`]).
//!
//! One app ([`router`]) in the Local Runtime; several on a server ([`sites_router`]), chosen by
//! the address the request came to (`notes.<org>`, `tasks.<org>`). The app's socket comes from
//! an [`Upstream`]: a fixed path, or a supervisor that starts the app on demand and holds the
//! request meanwhile.

use std::collections::BTreeMap;
use std::future::Future;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;
use std::time::Instant;

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::{HeaderName, HeaderValue, Response, StatusCode, header};
use axum::response::IntoResponse;
use bytes::Bytes;
use http_body_util::{BodyExt, Full};
use hyper_util::rt::TokioIo;
use sf_core::host::{Actor, TicketIssuer};

/// The headers the front sets on a forwarded request. A client's own are removed.
pub const TICKET_HEADER: &str = "x-stackforge-ticket";
pub const REQUEST_ID_HEADER: &str = "x-stackforge-request-id";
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

/// What the front door needs.
pub struct Front {
    /// Where the app's socket comes from.
    pub upstream: Arc<dyn Upstream>,
    /// The bundle's `assets/` folder, if any.
    pub assets: Option<PathBuf>,
    /// Who the requests act for. In the Local Runtime: the local developer.
    pub actor: Actor,
    pub tickets: Arc<dyn TicketIssuer>,
    pub on_served: Box<dyn Fn(Served) + Send + Sync>,
}

/// The front as an axum router.
pub fn router(front: Arc<Front>) -> axum::Router {
    axum::Router::new().fallback(handle).with_state(front)
}

/// The apps of a server, by the first label of their address.
pub struct Sites {
    /// The domain the apps live under (`acme.forgeron.cloud`): `notes.acme.forgeron.cloud` goes
    /// to `notes`. `None` takes the first label of any address (`notes.localhost`).
    pub base_domain: Option<String>,
    pub apps: BTreeMap<String, Arc<Front>>,
}

impl Sites {
    /// The app an address names (the `Host` header, port allowed), if any.
    #[must_use]
    pub fn app_for(&self, host: &str) -> Option<&Arc<Front>> {
        let host = host.trim().trim_end_matches('.');
        let host = match host.rsplit_once(':') {
            Some((name, port)) if port.bytes().all(|b| b.is_ascii_digit()) => name,
            _ => host,
        };
        let host = host.to_ascii_lowercase();
        let label = match &self.base_domain {
            Some(base) => {
                let base = base.trim_end_matches('.').to_ascii_lowercase();
                let label = host.strip_suffix(&base)?.strip_suffix('.')?;
                (!label.contains('.')).then_some(label)?
            }
            None => host.split_once('.')?.0,
        };
        self.apps.get(label)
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
    match sites.app_for(&host) {
        Some(front) => handle(State(Arc::clone(front)), request).await,
        None => status_page(StatusCode::NOT_FOUND, "No app at this address."),
    }
}

async fn handle(State(front): State<Arc<Front>>, request: Request) -> Response<Body> {
    let started = Instant::now();
    let method = request.method().to_string();
    let path = request.uri().path().to_owned();
    let (response, asset) = if let Some(file) = asset_for(&front, request.method(), &path) {
        (serve_file(&file).await, true)
    } else if path.starts_with(CALLBACK_PREFIX) {
        (status_page(StatusCode::NOT_FOUND, "Not found."), false)
    } else {
        (forward(&front, request).await, false)
    };
    (front.on_served)(Served {
        method,
        path,
        status: response.status().as_u16(),
        ms: started.elapsed().as_secs_f64() * 1000.0,
        asset,
    });
    response
}

fn asset_for(front: &Front, method: &axum::http::Method, path: &str) -> Option<PathBuf> {
    if method != axum::http::Method::GET && method != axum::http::Method::HEAD {
        return None;
    }
    let root = front.assets.as_ref()?;
    let relative = if path == "/" {
        "index.html"
    } else {
        path.trim_start_matches('/')
    };
    let relative = Path::new(relative);
    // Only plain names: no `..`, no root, no prefix.
    if !relative
        .components()
        .all(|c| matches!(c, Component::Normal(_)))
    {
        return None;
    }
    let file = root.join(relative);
    file.is_file().then_some(file)
}

async fn serve_file(file: &Path) -> Response<Body> {
    match tokio::fs::read(file).await {
        Ok(bytes) => {
            let mut response = Response::new(Body::from(bytes));
            if let Ok(value) = HeaderValue::from_str(content_type(file)) {
                response.headers_mut().insert(header::CONTENT_TYPE, value);
            }
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            response
        }
        Err(_) => status_page(StatusCode::NOT_FOUND, "Not found."),
    }
}

fn content_type(file: &Path) -> &'static str {
    match file
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or_default()
    {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn status_page(status: StatusCode, text: &str) -> Response<Body> {
    (
        status,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        text.to_owned(),
    )
        .into_response()
}

fn request_id() -> String {
    let mut bytes = [0_u8; 8];
    // Without randomness the id is zeros: it only ties log lines together.
    let _filled = getrandom::fill(&mut bytes).is_ok();
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("req_{hex}")
}

async fn forward(front: &Front, request: Request) -> Response<Body> {
    let (mut parts, body) = request.into_parts();
    let names: Vec<HeaderName> = parts
        .headers
        .keys()
        .filter(|n| n.as_str().starts_with("x-stackforge-"))
        .cloned()
        .collect();
    for name in names {
        parts.headers.remove(name);
    }
    let Some(ticket) = front.tickets.issue(front.actor.clone()) else {
        return status_page(
            StatusCode::INTERNAL_SERVER_ERROR,
            "No ticket could be issued.",
        );
    };
    if let (Ok(t), Ok(r)) = (
        HeaderValue::from_str(&ticket),
        HeaderValue::from_str(&request_id()),
    ) {
        parts.headers.insert(TICKET_HEADER, t);
        parts.headers.insert(REQUEST_ID_HEADER, r);
    }
    let request = Request::from_parts(parts, body);
    let lease = match front.upstream.acquire().await {
        Ok(lease) => lease,
        Err(error) => {
            front.tickets.revoke(&ticket);
            return status_page(
                StatusCode::BAD_GATEWAY,
                &format!("The app could not start ({error})."),
            );
        }
    };
    match send(&lease.socket, request).await {
        Ok(response) => {
            // The ticket and the lease live as long as the response: let go once its body is
            // dropped.
            let tickets = Arc::clone(&front.tickets);
            let guard = (Revoke { tickets, ticket }, lease.guard);
            response.map(move |incoming| {
                Body::new(incoming.map_frame(move |frame| {
                    let _keep = &guard;
                    frame
                }))
            })
        }
        Err(error) => {
            front.tickets.revoke(&ticket);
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
    ticket: String,
}

impl Drop for Revoke {
    fn drop(&mut self) {
        self.tickets.revoke(&self.ticket);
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

/// Posts JSON to the app (a host callback) and reads its JSON reply.
///
/// # Errors
/// When the app cannot be reached or does not answer JSON.
pub async fn post_json(
    socket: &Path,
    path: &str,
    body: &serde_json::Value,
) -> Result<(u16, serde_json::Value), SendError> {
    let request = Request::post(path)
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
        fn issue(&self, _actor: Actor) -> Option<String> {
            None
        }
        fn revoke(&self, _ticket: &str) {}
    }

    fn front() -> Arc<Front> {
        Arc::new(Front {
            upstream: Arc::new(PathBuf::from("/nowhere")),
            assets: None,
            actor: Actor::None,
            tickets: Arc::new(NoTickets),
            on_served: Box::new(|_| {}),
        })
    }

    fn sites(base: Option<&str>) -> Sites {
        Sites {
            base_domain: base.map(str::to_owned),
            apps: BTreeMap::from([("notes".to_owned(), front()), ("tasks".to_owned(), front())]),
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
