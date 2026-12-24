//! The HTTP binding of host-api/1, served on the app's Unix socket:
//! `POST /host-api/1/{op}` with `{ resource, args, ctx }`, and the streaming blob binding
//! `GET|PUT|HEAD|DELETE /host-api/1/blob/{resource}/{key}`. An answer that comes little by little
//! is `POST /host-api/1/stream/{op}`: one JSON object per line, the last one the reply. The app's token comes as
//! `authorization: Bearer <token>`; the status mirrors the error, the body is authoritative.

use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Instant;

use axum::Router;
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{HeaderMap, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{any, post};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use http_body::Frame;
use serde_json::{Map, Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits, reply_json};
use sf_host::Host;
use tokio::sync::mpsc;

/// A call the host answered, for the developer's terminal.
#[derive(Debug, Clone)]
pub struct Answered {
    pub op: String,
    pub resource: Option<String>,
    /// The error code, `None` on success.
    pub code: Option<&'static str>,
    pub ms: f64,
}

pub struct HostHttp {
    pub host: Arc<Host>,
    pub token: String,
    pub on_call: Box<dyn Fn(Answered) + Send + Sync>,
}

/// The largest body of a call: a whole blob, and what goes around it.
const BODY_BYTES: usize = limits::BLOB_BYTES + 64 * 1024;

pub fn router(state: Arc<HostHttp>) -> Router {
    Router::new()
        .route("/host-api/1/blob/{resource}/{*key}", any(blob))
        .route("/host-api/1/stream/{op}", post(stream))
        .route("/host-api/1/{op}", post(call))
        .layer(DefaultBodyLimit::max(BODY_BYTES))
        .with_state(state)
}

fn authenticated(state: &HostHttp, headers: &HeaderMap) -> bool {
    headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .is_some_and(|token| constant_time_eq(token.as_bytes(), state.token.as_bytes()))
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0_u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn status_of(result: &OpResult) -> StatusCode {
    match result {
        Ok(_) => StatusCode::OK,
        Err(error) => {
            StatusCode::from_u16(error.kind.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

fn json_reply(result: &OpResult) -> Response {
    (status_of(result), axum::Json(reply_json(result))).into_response()
}

/// Runs a call on the host without holding the async runtime: SQLite work blocks.
/// Only called once the token is accepted.
async fn run(state: &Arc<HostHttp>, raw: Value, streamed: bool) -> OpResult {
    let started = Instant::now();
    let result = tokio::task::block_in_place(|| {
        if streamed {
            state.host.call_streamed(&raw, true)
        } else {
            state.host.call(&raw, true)
        }
    });
    answered(state, &raw, &result, started);
    result
}

async fn call(
    State(state): State<Arc<HostHttp>>,
    Path(op): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    respond(state, op, headers, body, false).await
}

/// Answers a call at once, or line by line.
async fn respond(
    state: Arc<HostHttp>,
    op: String,
    headers: HeaderMap,
    body: Bytes,
    streamed: bool,
) -> Response {
    // The token is checked before the body is read: an unauthenticated caller gets nothing parsed.
    if !authenticated(&state, &headers) {
        return json_reply(&Err(unauthenticated()));
    }
    // The router refuses such a body first: this holds if a route is ever added without its layer.
    if body.len() > BODY_BYTES {
        let error = HostError::new(
            ErrorKind::TooLarge,
            format!("Invalid call to {op}: the body is over {BODY_BYTES} bytes."),
        );
        return json_reply(&Err(error));
    }
    let mut raw = match serde_json::from_slice::<Value>(&body) {
        Ok(Value::Object(map)) => map,
        _ => {
            let error = HostError::new(
                ErrorKind::MalformedCall,
                format!("Invalid call to {op}: the body is not a JSON object."),
            );
            return json_reply(&Err(error));
        }
    };
    if raw.contains_key("op") {
        let error = HostError::new(
            ErrorKind::MalformedCall,
            format!("Invalid call to {op}: the op is in the path."),
        );
        return json_reply(&Err(error));
    }
    raw.insert("op".into(), Value::String(op));
    let raw = Value::Object(raw);
    if streamed {
        lines_of(state, raw)
    } else {
        json_reply(&run(&state, raw, false).await)
    }
}

/// What a stream holds before the app reads it: past that, the model waits.
const STREAM_LINES: usize = 64;

/// The lines of a stream, as the host writes them.
struct Lines(mpsc::Receiver<Bytes>);

impl http_body::Body for Lines {
    type Data = Bytes;
    type Error = std::convert::Infallible;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Self::Error>>> {
        let line = self.0.poll_recv(cx);
        line.map(|line| line.map(|line| Ok(Frame::data(line))))
    }
}

async fn stream(
    State(state): State<Arc<HostHttp>>,
    Path(op): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    respond(state, op, headers, body, true).await
}

/// `AiEvent` lines as the host hears them, then the reply. An app that goes away stops the call.
fn lines_of(state: Arc<HostHttp>, raw: Value) -> Response {
    let (lines, read) = mpsc::channel(STREAM_LINES);
    tokio::task::spawn_blocking(move || {
        let started = Instant::now();
        let line = |value: &Value| Bytes::from(format!("{value}\n"));
        let mut listener = |event: Value| lines.blocking_send(line(&event)).is_ok();
        let result = state.host.call_heard(&raw, true, &mut listener);
        answered(&state, &raw, &result, started);
        let last = json!({ "type": "reply", "reply": reply_json(&result) });
        // Nobody may be left to read it.
        let _sent = lines.blocking_send(line(&last));
    });
    let mut response = Response::new(Body::new(Lines(read)));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/x-ndjson"),
    );
    response
}

/// Tells the terminal about a call.
fn answered(state: &HostHttp, raw: &Value, result: &OpResult, started: Instant) {
    let text = |key: &str| raw.get(key).and_then(Value::as_str).map(str::to_owned);
    (state.on_call)(Answered {
        op: text("op").unwrap_or_default(),
        resource: text("resource"),
        code: result.as_ref().err().map(|e| e.kind.code()),
        ms: started.elapsed().as_secs_f64() * 1000.0,
    });
}

fn ctx_from(headers: &HeaderMap) -> Option<Value> {
    let get = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    let request_id = get("x-stackforge-request-id")?;
    let mut ctx = Map::new();
    ctx.insert("request_id".into(), json!(request_id));
    if let Some(ticket) = get("x-stackforge-ticket") {
        ctx.insert("ticket".into(), json!(ticket));
    }
    Some(Value::Object(ctx))
}

fn meta_from(headers: &HeaderMap) -> Map<String, Value> {
    headers
        .iter()
        .filter_map(|(name, value)| {
            let key = name.as_str().strip_prefix("x-sf-meta-")?;
            Some((key.to_owned(), json!(value.to_str().ok()?)))
        })
        .collect()
}

/// `bytes=a-b` or `bytes=a-` as a blob.get range.
fn range_from(headers: &HeaderMap) -> Option<Value> {
    let text = headers
        .get(header::RANGE)?
        .to_str()
        .ok()?
        .strip_prefix("bytes=")?;
    let (from, to) = text.split_once('-')?;
    let from: u64 = from.parse().ok()?;
    match to {
        "" => Some(json!({ "offset": from })),
        to => {
            let to: u64 = to.parse().ok()?;
            (to >= from).then(|| json!({ "offset": from, "length": to - from + 1 }))
        }
    }
}

fn object_headers(response: &mut Response, object: &Value) {
    let headers = response.headers_mut();
    let mut set = |name: &str, value: Option<&str>| {
        if let (Some(value), Ok(name)) = (value, header::HeaderName::try_from(name))
            && let Ok(value) = HeaderValue::from_str(value)
        {
            headers.insert(name, value);
        }
    };
    set("etag", object.get("etag").and_then(Value::as_str));
    set(
        "content-type",
        object.get("content_type").and_then(Value::as_str),
    );
    set(
        "last-modified",
        object.get("uploaded_at").and_then(Value::as_str),
    );
    if let Some(meta) = object.get("metadata").and_then(Value::as_object) {
        for (key, value) in meta {
            set(&format!("x-sf-meta-{key}"), value.as_str());
        }
    }
    let size = object.get("size").map(Value::to_string);
    set("x-sf-size", size.as_deref());
}

async fn blob(
    State(state): State<Arc<HostHttp>>,
    Path((resource, key)): Path<(String, String)>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !authenticated(&state, &headers) {
        return json_reply(&Err(unauthenticated()));
    }
    let mut raw = Map::new();
    raw.insert("resource".into(), json!(resource));
    if let Some(ctx) = ctx_from(&headers) {
        raw.insert("ctx".into(), ctx);
    }
    let header = |name: &str| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_owned)
    };
    let (op, args) = match method {
        Method::PUT => {
            let mut args = Map::new();
            args.insert("key".into(), json!(key));
            args.insert("body".into(), json!(STANDARD.encode(&body)));
            if let Some(t) = header("content-type") {
                args.insert("content_type".into(), json!(t));
            }
            let meta = meta_from(&headers);
            if !meta.is_empty() {
                args.insert("metadata".into(), Value::Object(meta));
            }
            if let Some(m) = header("if-match") {
                args.insert("if_match".into(), json!(m));
            }
            if header("if-none-match").as_deref() == Some("*") {
                args.insert("if_none_match".into(), json!("*"));
            }
            ("blob.put", Value::Object(args))
        }
        Method::GET => {
            let mut args = Map::new();
            args.insert("key".into(), json!(key));
            if let Some(range) = range_from(&headers) {
                args.insert("range".into(), range);
            }
            ("blob.get", Value::Object(args))
        }
        Method::HEAD => ("blob.head", json!({ "key": key })),
        Method::DELETE => ("blob.delete", json!({ "keys": [key] })),
        _ => return StatusCode::METHOD_NOT_ALLOWED.into_response(),
    };
    raw.insert("op".into(), json!(op));
    raw.insert("args".into(), args);
    let result = run(
        &state,
        Value::Object(raw),
        matches!(method, Method::PUT | Method::GET),
    )
    .await;
    let value = match result {
        Ok(value) => value,
        Err(error) => return json_reply(&Err(error)),
    };
    match op {
        "blob.get" | "blob.head" => {
            let Some(object) = value.get("object").filter(|o| !o.is_null()) else {
                return StatusCode::NOT_FOUND.into_response();
            };
            let bytes = value
                .get("body")
                .and_then(Value::as_str)
                .and_then(|b| STANDARD.decode(b).ok())
                .unwrap_or_default();
            let status = if op == "blob.get" && headers.contains_key(header::RANGE) {
                StatusCode::PARTIAL_CONTENT
            } else {
                StatusCode::OK
            };
            let mut response = (status, Body::from(bytes)).into_response();
            object_headers(&mut response, object);
            response
        }
        _ => json_reply(&Ok(value)),
    }
}

fn unauthenticated() -> HostError {
    HostError::new(
        ErrorKind::Unauthenticated,
        "The app token is missing or invalid.",
    )
}
