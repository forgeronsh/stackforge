//! The front door of the apps: the HTTP the browser talks to. It serves the bundle's static
//! assets, issues a ticket for every request it forwards to the app (so that the host knows who
//! the app's calls act for), strips what a client may not set, and forwards over the app's Unix
//! socket. It also carries the host's own callbacks to the app ([`post_json`]).

use std::path::{Component, Path, PathBuf};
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

/// What the front door needs.
pub struct Front {
    /// The app's Unix socket.
    pub upstream: PathBuf,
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
    match send(&front.upstream, request).await {
        Ok(response) => {
            // The ticket lives as long as the response: revoked once its body is dropped.
            let tickets = Arc::clone(&front.tickets);
            let guard = Revoke { tickets, ticket };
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
