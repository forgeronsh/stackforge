//! The addresses of an app's files (`blob.url`, `blob.upload`) in the Local Runtime: the front
//! checks the signature of the token with the app's host, then the bytes go between the network
//! and the disk piece by piece, whatever the size of the file. The answers are those of
//! host-core's `file-http.ts`, which serves the same addresses on Forgeron Cloud.

use std::io;
use std::ops::Range;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use axum::body::Body;
use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue, Method, Response, StatusCode, header};
use bytes::{Bytes, BytesMut};
use http_body::Frame;
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError};
use sf_front::{BoxFuture, OwnRight};
use sf_host::{FileGrant, Host, Incoming, IncomingPart, StoredFile};
use tokio::sync::mpsc;

/// How many bytes go to or come from the disk at once.
const PIECE: usize = 256 * 1024;

/// Answers `/_sf/files/<token>` for the host that signed it.
pub(crate) struct HostFiles {
    host: Box<dyn Fn() -> Option<Arc<Host>> + Send + Sync>,
}

impl HostFiles {
    pub(crate) fn new(host: impl Fn() -> Option<Arc<Host>> + Send + Sync + 'static) -> Self {
        Self {
            host: Box::new(host),
        }
    }
}

fn answer(status: StatusCode, body: &Value) -> Response<Body> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::CACHE_CONTROL, "no-store")
        .body(Body::from(body.to_string()))
        .unwrap_or_default()
}

/// Why a request at an address is refused: its status, its code, and why in words.
struct Refusal(StatusCode, &'static str, String);

impl Refusal {
    fn answer(self) -> Response<Body> {
        let Self(status, code, message) = self;
        answer(
            status,
            &json!({ "error": { "code": code, "message": message } }),
        )
    }

    /// The disk or the connection failed.
    fn failed(what: &str) -> Self {
        Self(StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL", what.into())
    }
}

impl From<HostError> for Refusal {
    fn from(error: HostError) -> Self {
        let (status, code) = match error.kind {
            ErrorKind::TooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "TOO_LARGE"),
            ErrorKind::ConstraintFailed => (StatusCode::UNSUPPORTED_MEDIA_TYPE, "UNSUPPORTED_TYPE"),
            ErrorKind::PreconditionFailed => (StatusCode::CONFLICT, "PRECONDITION_FAILED"),
            ErrorKind::MalformedCall => (StatusCode::BAD_REQUEST, "INVALID_INPUT"),
            _ => (StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL"),
        };
        Self(status, code, error.message)
    }
}

type Answer = Result<Response<Body>, Refusal>;

/// Runs work on the disk or in the store without holding the async runtime.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, Refusal> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| Refusal::failed("The host stopped meanwhile."))
}

/// Whether a media type may show in the browser; the rest is offered as a download.
fn inline_type(media: &str) -> bool {
    let media = media.to_lowercase();
    (media.starts_with("image/") && !media.starts_with("image/svg"))
        || media.starts_with("audio/")
        || media.starts_with("video/")
        || media == "application/pdf"
}

/// `attachment`, with a name that any browser reads (RFC 6266).
fn attachment(filename: &str) -> String {
    let clean: String = filename
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let ascii: String = clean
        .chars()
        .map(|c| {
            if matches!(c, ' '..='~') && !matches!(c, '"' | '%') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let encoded: String = clean
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'!' => {
                char::from(b).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{encoded}")
}

/// The range a request asks for: `None` for the whole file (none asked, several asked, or not
/// readable), an empty one when it starts past the end.
fn range_of(headers: &HeaderMap, etag: &str, size: u64) -> Option<Range<u64>> {
    if headers
        .get(header::IF_RANGE)
        .is_some_and(|v| v.as_bytes() != etag.as_bytes())
    {
        return None;
    }
    let text = headers.get(header::RANGE)?.to_str().ok()?.trim();
    let (from, to) = text.strip_prefix("bytes=")?.split_once('-')?;
    let number = |digits: &str| {
        digits
            .bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| digits.parse::<u64>().unwrap_or(u64::MAX))
    };
    if from.is_empty() {
        let last = if to.is_empty() { None } else { number(to) }?;
        return Some(size - last.min(size)..size);
    }
    let from = number(from)?;
    let end = if to.is_empty() {
        size
    } else {
        let to = number(to)?;
        if to < from {
            return None;
        }
        to.saturating_add(1).min(size)
    };
    Some(from..end.max(from))
}

/// The bytes of a file as they are read; a read that fails cuts the connection.
struct Pieces(mpsc::Receiver<io::Result<Bytes>>);

impl http_body::Body for Pieces {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<io::Result<Frame<Bytes>>>> {
        self.0.poll_recv(cx).map(|b| b.map(|b| b.map(Frame::data)))
    }
}

/// Reads `range` of the file ahead of who downloads it, by two pieces at most.
fn pieces(mut file: StoredFile, range: Range<u64>) -> Body {
    let (tx, rx) = mpsc::channel(1);
    tokio::spawn(async move {
        let mut at = range.start;
        while at < range.end {
            let length = usize::try_from(range.end - at).unwrap_or(PIECE).min(PIECE);
            let read = tokio::task::spawn_blocking(move || {
                let bytes = file.read(at, length);
                (file, bytes)
            });
            let Ok((back, bytes)) = read.await else {
                return;
            };
            file = back;
            at += length as u64;
            let failed = bytes.is_err();
            if tx.send(bytes.map(Bytes::from)).await.is_err() || failed {
                return;
            }
        }
    });
    Body::new(Pieces(rx))
}

fn text_of<'a>(object: &'a Value, key: &str) -> Option<&'a str> {
    object.get(key).and_then(Value::as_str)
}

async fn download(host: Arc<Host>, grant: FileGrant, request: Request) -> Answer {
    let filename = grant.n.clone();
    let Some(file) = blocking(move || host.read_file(&grant)).await?? else {
        return Err(Refusal(
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
            "This file does not exist.".into(),
        ));
    };
    let size = file.size;
    let etag = format!("\"{}\"", text_of(&file.object, "etag").unwrap_or_default());
    let media = text_of(&file.object, "content_type")
        .unwrap_or("application/octet-stream")
        .to_owned();
    let mut builder = Response::builder()
        .header(header::CONTENT_TYPE, media.as_str())
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::ETAG, etag.as_str())
        .header(header::CACHE_CONTROL, "private, no-store")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "sandbox; default-src 'none'");
    if let Some(name) = filename {
        builder = builder.header(header::CONTENT_DISPOSITION, attachment(&name));
    } else if !inline_type(&media) {
        builder = builder.header(header::CONTENT_DISPOSITION, "attachment");
    }
    if request.method() == Method::HEAD {
        return Ok(builder
            .header(header::CONTENT_LENGTH, size)
            .body(Body::empty())
            .unwrap_or_default());
    }
    let (status, range) = match range_of(request.headers(), &etag, size) {
        None => (StatusCode::OK, 0..size),
        Some(range) if range.is_empty() => {
            let mut refused = Refusal(
                StatusCode::RANGE_NOT_SATISFIABLE,
                "RANGE_NOT_SATISFIABLE",
                format!("This file has {size} bytes."),
            )
            .answer();
            if let Ok(value) = HeaderValue::from_str(&format!("bytes */{size}")) {
                refused.headers_mut().insert(header::CONTENT_RANGE, value);
            }
            return Ok(refused);
        }
        Some(range) => {
            builder = builder.header(
                header::CONTENT_RANGE,
                format!("bytes {}-{}/{size}", range.start, range.end - 1),
            );
            (StatusCode::PARTIAL_CONTENT, range)
        }
    };
    Ok(builder
        .status(status)
        .header(header::CONTENT_LENGTH, range.end - range.start)
        .body(pieces(file, range))
        .unwrap_or_default())
}

/// What a body is written to as it arrives.
trait Sink: Send + 'static {
    fn add(&mut self, bytes: &[u8]) -> io::Result<()>;
}

impl Sink for Incoming {
    fn add(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.write(bytes)
    }
}

impl Sink for IncomingPart {
    fn add(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.write(bytes)
    }
}

/// Writes a whole body, `max` bytes at most.
async fn receive<S: Sink>(mut sink: S, mut body: Body, max: u64) -> Result<S, Refusal> {
    let mut held = BytesMut::new();
    let mut left = max;
    loop {
        let frame = body.frame().await;
        let last = frame.is_none();
        if let Some(frame) = frame {
            let frame = frame.map_err(|_| {
                Refusal(
                    StatusCode::BAD_REQUEST,
                    "CUT",
                    "The bytes stopped before the end.".into(),
                )
            })?;
            if let Ok(data) = frame.into_data() {
                left = left.checked_sub(data.len() as u64).ok_or_else(|| {
                    Refusal(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "TOO_LARGE",
                        format!("This address takes {max} bytes at most."),
                    )
                })?;
                held.extend_from_slice(&data);
            }
        }
        if held.len() >= PIECE || (last && !held.is_empty()) {
            let piece = held.split().freeze();
            let (back, written) = blocking(move || {
                let written = sink.add(&piece);
                (sink, written)
            })
            .await?;
            sink = back;
            written.map_err(|_| Refusal::failed("The disk refused the file."))?;
        }
        if last {
            return Ok(sink);
        }
    }
}

fn declared_length(headers: &HeaderMap) -> Option<u64> {
    headers
        .get(header::CONTENT_LENGTH)?
        .to_str()
        .ok()?
        .parse()
        .ok()
}

async fn upload_whole(host: Arc<Host>, grant: FileGrant, request: Request) -> Answer {
    let media = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned);
    let max = host.accept_file(&grant, media.as_deref())?;
    // Refused before its bytes come, when their number is told.
    if declared_length(request.headers()).is_some_and(|size| size > max) {
        return Err(Refusal(
            StatusCode::PAYLOAD_TOO_LARGE,
            "TOO_LARGE",
            format!("This address takes {max} bytes at most."),
        ));
    }
    let incoming = receive(host.receive_file()?, request.into_body(), max).await?;
    let mut kept = blocking(move || host.keep_file(&grant, media.as_deref(), incoming)).await??;
    let object = kept.get("object").cloned().unwrap_or(Value::Null);
    if let Some(map) = kept.as_object_mut() {
        for name in ["key", "size", "etag"] {
            map.insert(
                name.into(),
                object.get(name).cloned().unwrap_or(Value::Null),
            );
        }
    }
    Ok(answer(StatusCode::CREATED, &kept))
}

async fn upload_parts(host: Arc<Host>, id: String, request: Request) -> Answer {
    match *request.method() {
        Method::GET => match blocking(move || host.upload_status(&id)).await?? {
            Some(upload) => Ok(answer(StatusCode::OK, &json!({ "upload": upload }))),
            None => Err(Refusal(
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
                "This upload is unknown, given up or expired: start another.".into(),
            )),
        },
        Method::PUT => {
            let part = request
                .uri()
                .query()
                .unwrap_or_default()
                .split('&')
                .find_map(|pair| pair.strip_prefix("part="))
                .and_then(|n| n.parse::<u64>().ok())
                .unwrap_or(0);
            let size = declared_length(request.headers()).ok_or_else(|| {
                Refusal(
                    StatusCode::LENGTH_REQUIRED,
                    "LENGTH_REQUIRED",
                    "Send a Content-Length with the part.".into(),
                )
            })?;
            let incoming = {
                let host = Arc::clone(&host);
                blocking(move || host.begin_part(&id, part, size)).await??
            };
            let incoming = receive(incoming, request.into_body(), size).await?;
            let etag = blocking(move || host.end_part(&incoming)).await??;
            Ok(answer(
                StatusCode::OK,
                &json!({ "part": part, "etag": etag }),
            ))
        }
        Method::POST => {
            let object = blocking(move || host.complete_upload(&id)).await??;
            Ok(answer(StatusCode::CREATED, &json!({ "object": object })))
        }
        Method::DELETE => {
            let aborted = blocking(move || host.abort_upload(&id)).await??;
            Ok(answer(StatusCode::OK, &json!({ "aborted": aborted })))
        }
        _ => Err(Refusal(
            StatusCode::METHOD_NOT_ALLOWED,
            "METHOD_NOT_ALLOWED",
            "This address takes GET (what arrived), PUT ?part=n, POST (finish) and DELETE.".into(),
        )),
    }
}

impl OwnRight for HostFiles {
    fn answer(&self, token: String, request: Request) -> BoxFuture<'_, Response<Body>> {
        Box::pin(async move {
            let Some(host) = (self.host)() else {
                return Refusal(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "UNAVAILABLE",
                    "The app is not running.".into(),
                )
                .answer();
            };
            let Some(grant) = host.open_file_url(&token) else {
                return Refusal(
                    StatusCode::FORBIDDEN,
                    "FORBIDDEN",
                    "This file address is wrong or has expired.".into(),
                )
                .answer();
            };
            let method = request.method();
            let done = match (grant.m.as_str(), grant.u.clone()) {
                ("GET", _) if method == Method::GET || method == Method::HEAD => {
                    download(host, grant, request).await
                }
                ("PUT", _) if method == Method::PUT => upload_whole(host, grant, request).await,
                ("UPLOAD", Some(id)) => upload_parts(host, id, request).await,
                _ => Err(Refusal(
                    StatusCode::METHOD_NOT_ALLOWED,
                    "METHOD_NOT_ALLOWED",
                    format!("This address takes {} only.", grant.m),
                )),
            };
            done.unwrap_or_else(Refusal::answer)
        })
    }
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use serde_json::{Value, json};
    use sf_core::host::ResourceKind;
    use sf_host::{
        Clock, FileLimits, FileUrls, Integrity, People, Resource, Setup, Storage, TicketBook,
    };

    use super::*;

    fn host() -> Arc<Host> {
        host_with("1KB")
    }

    fn host_with(max: &str) -> Arc<Host> {
        let mut blob = Resource::new(ResourceKind::Blob, "main");
        blob.files = FileLimits::parse(max, &["image/*".to_owned()]);
        let setup = Setup {
            app_id: "lea.todo".into(),
            app_version: "0.3.0".into(),
            host_version: "test".into(),
            resources: vec![blob],
            agreements: Vec::new(),
            secrets: BTreeMap::new(),
            grants: Vec::new(),
            people: People::Local,
            integrity: Integrity::Official,
            clock: Clock::System,
            network: Vec::new(),
            vault: None,
        };
        let (mut host, _) =
            Host::open(setup, &Storage::Memory, Arc::new(TicketBook::new()), None).unwrap();
        host.serve_file_urls(FileUrls::new(
            "http://tasks.localhost:3000",
            b"k".repeat(32),
        ));
        Arc::new(host)
    }

    fn address(host: &Host, method: &str, key: &str) -> String {
        let reply = host
            .call(
                &json!({ "op": "blob.url", "resource": "main",
                    "args": { "key": key, "method": method } }),
                true,
            )
            .unwrap();
        let url = reply["url"].as_str().unwrap().to_owned();
        url.rsplit('/').next().unwrap().to_owned()
    }

    async fn send(
        files: &HostFiles,
        token: String,
        method: &str,
        media: &str,
        body: &str,
    ) -> Response<Body> {
        let request = Request::builder()
            .method(method)
            .uri("/_sf/files/x")
            .header(header::CONTENT_TYPE, media)
            .body(Body::from(body.to_owned()))
            .unwrap();
        files.answer(token, request).await
    }

    async fn text(response: Response<Body>) -> String {
        let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
            .await
            .unwrap();
        String::from_utf8_lossy(&bytes).into_owned()
    }

    #[tokio::test]
    async fn an_upload_then_a_download_by_address() {
        let host = host();
        let files = HostFiles::new({
            let host = Arc::clone(&host);
            move || Some(Arc::clone(&host))
        });
        let put = address(&host, "PUT", "a.png");
        let stored = send(&files, put.clone(), "PUT", "image/png", "pixels").await;
        assert_eq!(stored.status(), StatusCode::CREATED);
        let value: Value = serde_json::from_str(&text(stored).await).unwrap();
        assert_eq!(value["object"]["size"], 6);

        // A PUT address does not download, and a wrong type or size is refused.
        assert_eq!(
            send(&files, put.clone(), "GET", "x", "").await.status(),
            StatusCode::METHOD_NOT_ALLOWED
        );
        assert_eq!(
            send(&files, put.clone(), "PUT", "text/plain", "x")
                .await
                .status(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE
        );
        let big = "x".repeat(2000);
        assert_eq!(
            send(&files, put, "PUT", "image/png", &big).await.status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );

        let get = address(&host, "GET", "a.png");
        let downloaded = send(&files, get, "GET", "x", "").await;
        assert_eq!(downloaded.status(), StatusCode::OK);
        assert_eq!(downloaded.headers()["x-content-type-options"], "nosniff");
        assert_eq!(text(downloaded).await, "pixels");
    }

    #[tokio::test]
    async fn a_made_up_address_is_refused() {
        let files = HostFiles::new(|| Some(host()));
        let answer = send(&files, "x.y".into(), "GET", "x", "").await;
        assert_eq!(answer.status(), StatusCode::FORBIDDEN);
    }

    async fn ask(
        files: &HostFiles,
        token: &str,
        method: &str,
        query: &str,
        range: Option<&str>,
        body: Vec<u8>,
    ) -> Response<Body> {
        let mut request = Request::builder()
            .method(method)
            .uri(format!("/_sf/files/x{query}"))
            .header(header::CONTENT_LENGTH, body.len());
        if let Some(range) = range {
            request = request.header(header::RANGE, range);
        }
        files
            .answer(token.to_owned(), request.body(Body::from(body)).unwrap())
            .await
    }

    #[tokio::test]
    async fn an_upload_in_parts_then_ranges_of_the_file() {
        const PART: usize = 8 * 1024 * 1024;
        let host = host_with("20MB");
        let files = HostFiles::new({
            let host = Arc::clone(&host);
            move || Some(Arc::clone(&host))
        });
        let whole: Vec<u8> = (0..PART + 10).map(|i| (i % 251) as u8).collect();
        let reply = host
            .call(
                &json!({ "op": "blob.upload", "resource": "main",
                    "args": { "key": "a.png", "size": whole.len(), "content_type": "image/png" } }),
                true,
            )
            .unwrap();
        let url = reply["upload"]["url"].as_str().unwrap();
        let token = url.rsplit('/').next().unwrap();

        let last = whole[PART..].to_vec();
        let sent = ask(&files, token, "PUT", "?part=2", None, last).await;
        assert_eq!(sent.status(), StatusCode::OK);
        let short = ask(&files, token, "PUT", "?part=1", None, vec![1; 9]).await;
        assert_eq!(short.status(), StatusCode::BAD_REQUEST);
        let state = text(ask(&files, token, "GET", "", None, Vec::new()).await).await;
        assert!(state.contains("\"received\":[2]"), "{state}");
        let early = ask(&files, token, "POST", "", None, Vec::new()).await;
        assert_eq!(early.status(), StatusCode::CONFLICT);
        let first = whole[..PART].to_vec();
        ask(&files, token, "PUT", "?part=1", None, first).await;
        for _ in 0..2 {
            let done = ask(&files, token, "POST", "", None, Vec::new()).await;
            assert_eq!(done.status(), StatusCode::CREATED);
        }

        let get = address(&host, "GET", "a.png");
        let asked = format!("bytes={}-{}", PART - 2, PART + 1);
        let part = ask(&files, &get, "GET", "", Some(&asked), Vec::new()).await;
        assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            part.headers()[header::CONTENT_RANGE],
            format!("bytes {}-{}/{}", PART - 2, PART + 1, whole.len())
        );
        let bytes = axum::body::to_bytes(part.into_body(), 100).await.unwrap();
        assert_eq!(bytes, whole[PART - 2..PART + 2]);
        let past = ask(&files, &get, "GET", "", Some("bytes=99999999-"), Vec::new()).await;
        assert_eq!(past.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        let all = ask(&files, &get, "GET", "", None, Vec::new()).await;
        let bytes = axum::body::to_bytes(all.into_body(), 1 << 24)
            .await
            .unwrap();
        assert!(bytes == whole);
    }
}
