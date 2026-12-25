//! The front door of a server: the ports it listens on, HTTPS, and a clean end.
//!
//! - [`Tls::Off`]: plain HTTP, for a computer (`stackforge serve`) and tests.
//! - [`Tls::Proxy`]: plain HTTP behind the operator's own reverse proxy, which speaks HTTPS.
//! - [`Tls::Files`]: HTTPS with the operator's certificate (a wildcard one), read again when its
//!   files change.
//! - [`Tls::Acme`]: HTTPS with certificates the server gets and renews itself ([`crate::acme`]).
//!
//! Over HTTPS, a second port answers plain HTTP: the certificate authority's checks, and a
//! redirect to HTTPS for the rest. When the server stops, the requests in progress get
//! [`DRAIN`] to end; no new connection is taken.

use std::collections::{BTreeMap, BTreeSet};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, PoisonError, RwLock};
use std::time::{Duration, SystemTime};

use axum::body::Body;
use axum::http::{HeaderValue, Request, Response, StatusCode, Uri, Version, header};
use axum::response::IntoResponse as _;
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use hyper_util::server::conn::auto;
use hyper_util::server::graceful::GracefulShutdown;
use hyper_util::service::TowerToHyperService;
use rustls::pki_types::pem::PemObject as _;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpListener;
use tokio::sync::{Semaphore, watch};
use tokio_rustls::TlsAcceptor;

use crate::acme::{AcmeConfig, CHALLENGE_PREFIX, Challenges};

/// How long the requests in progress get when the server stops.
pub const DRAIN: Duration = Duration::from_secs(10);
/// How long a client may take to say its request's headers, or to shake hands.
const HEADERS_TIMEOUT: Duration = Duration::from_secs(15);
/// Connections open at once: past it, new ones wait in the system's queue.
const MAX_CONNECTIONS: usize = 4096;
/// How often the certificate files are looked at again.
pub(crate) const RELOAD_EVERY: Duration = Duration::from_secs(60);

/// How the front door is protected.
#[derive(Debug, Clone, Default)]
pub enum Tls {
    #[default]
    Off,
    Proxy,
    Files {
        cert: PathBuf,
        key: PathBuf,
    },
    Acme(AcmeConfig),
}

impl Tls {
    /// Whether the server itself speaks HTTPS.
    #[must_use]
    pub fn is_https(&self) -> bool {
        matches!(self, Self::Files { .. } | Self::Acme(_))
    }
}

/// Why a certificate cannot be used.
#[derive(Debug, thiserror::Error)]
pub enum CertError {
    #[error("cannot read {path}: {why}")]
    Read { path: PathBuf, why: String },
    #[error("the certificate cannot be used: {0}")]
    Unusable(String),
}

/// rustls with ring, as every TLS of the runtime.
#[expect(
    deprecated,
    reason = "ring has no post-quantum key exchange yet; aws-lc-rs is refused by the dependency review"
)]
pub(crate) fn crypto() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// A certificate ready to serve, and until when.
#[derive(Clone)]
pub(crate) struct Loaded {
    pub(crate) key: Arc<CertifiedKey>,
    pub not_before: i64,
    pub not_after: i64,
}

/// Reads a certificate chain and its key, in PEM; refuses a key that is not the certificate's.
pub(crate) fn load(chain: &[u8], key: &[u8]) -> Result<Loaded, CertError> {
    let unusable = |e: &dyn std::fmt::Display| CertError::Unusable(e.to_string());
    let chain: Vec<CertificateDer<'static>> = CertificateDer::pem_slice_iter(chain)
        .collect::<Result<_, _>>()
        .map_err(|e| unusable(&e))?;
    let leaf = chain
        .first()
        .ok_or_else(|| unusable(&"the file holds no certificate"))?;
    let (not_before, not_after) = {
        let (_, parsed) = x509_parser::parse_x509_certificate(leaf).map_err(|e| unusable(&e))?;
        let validity = parsed.validity();
        (
            validity.not_before.timestamp(),
            validity.not_after.timestamp(),
        )
    };
    let key = PrivateKeyDer::from_pem_slice(key).map_err(|e| unusable(&e))?;
    let certified = CertifiedKey::from_der(chain, key, &crypto()).map_err(|e| unusable(&e))?;
    Ok(Loaded {
        key: Arc::new(certified),
        not_before,
        not_after,
    })
}

/// [`load`] from two files.
pub(crate) fn load_files(cert: &Path, key: &Path) -> Result<Loaded, CertError> {
    let read = |path: &Path| {
        std::fs::read(path).map_err(|e| CertError::Read {
            path: path.to_path_buf(),
            why: e.to_string(),
        })
    };
    load(&read(cert)?, &read(key)?)
}

/// The certificates the front door serves: one per name, or one for every name.
#[derive(Default)]
pub(crate) struct Certs {
    by_name: RwLock<BTreeMap<String, Loaded>>,
    every: RwLock<Option<Loaded>>,
}

impl std::fmt::Debug for Certs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Certs")
    }
}

impl Certs {
    pub(crate) fn put(&self, name: &str, loaded: Loaded) {
        self.by_name
            .write()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(name.to_owned(), loaded);
    }

    pub(crate) fn put_every(&self, loaded: Loaded) {
        *self.every.write().unwrap_or_else(PoisonError::into_inner) = Some(loaded);
    }

    pub(crate) fn validity(&self, name: &str) -> Option<(i64, i64)> {
        self.by_name
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .get(name)
            .map(|l| (l.not_before, l.not_after))
    }

    /// Until when each certificate is valid, by name (`*`: the operator's own).
    pub(crate) fn expiries(&self) -> BTreeMap<String, i64> {
        let mut out: BTreeMap<String, i64> = self
            .by_name
            .read()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .map(|(name, l)| (name.clone(), l.not_after))
            .collect();
        if let Some(every) = &*self.every.read().unwrap_or_else(PoisonError::into_inner) {
            out.insert("*".to_owned(), every.not_after);
        }
        out
    }
}

impl Certs {
    /// The certificate of this name, or the operator's for every name.
    pub(crate) fn find(&self, name: Option<&str>) -> Option<Arc<CertifiedKey>> {
        let named = name.and_then(|name| {
            self.by_name
                .read()
                .unwrap_or_else(PoisonError::into_inner)
                .get(&name.to_ascii_lowercase())
                .map(|l| Arc::clone(&l.key))
        });
        named.or_else(|| {
            self.every
                .read()
                .unwrap_or_else(PoisonError::into_inner)
                .as_ref()
                .map(|l| Arc::clone(&l.key))
        })
    }
}

impl ResolvesServerCert for Certs {
    fn resolve(&self, hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        self.find(hello.server_name())
    }
}

/// HTTP/2 and HTTP/1.1.
pub(crate) fn acceptor(certs: Arc<Certs>) -> Result<TlsAcceptor, CertError> {
    acceptor_of(certs, vec![b"h2".to_vec(), b"http/1.1".to_vec()])
}

/// TLS 1.2 and 1.3, for these protocols.
pub(crate) fn acceptor_of(
    certs: Arc<dyn ResolvesServerCert>,
    protocols: Vec<Vec<u8>>,
) -> Result<TlsAcceptor, CertError> {
    let mut config = rustls::ServerConfig::builder_with_provider(crypto())
        .with_safe_default_protocol_versions()
        .map_err(|e| CertError::Unusable(e.to_string()))?
        .with_no_client_auth()
        .with_cert_resolver(certs);
    config.alpn_protocols = protocols;
    Ok(TlsAcceptor::from(Arc::new(config)))
}

/// Reads the operator's certificate again when a file changed; a new one that cannot be used
/// is told once and the old one keeps serving.
pub(crate) async fn reload_files(
    cert: PathBuf,
    key: PathBuf,
    certs: Arc<Certs>,
    warn: impl Fn(String) + Send + 'static,
) {
    let stamp = |path: &Path| -> Option<SystemTime> {
        std::fs::metadata(path).and_then(|m| m.modified()).ok()
    };
    let mut seen = (stamp(&cert), stamp(&key));
    loop {
        tokio::time::sleep(RELOAD_EVERY).await;
        let now = (stamp(&cert), stamp(&key));
        if now == seen {
            continue;
        }
        seen = now;
        match load_files(&cert, &key) {
            Ok(loaded) => certs.put_every(loaded),
            Err(e) => warn(format!(
                "The new certificate is not used, the previous one stays: {e}"
            )),
        }
    }
}

/// What every connection of one listener shares.
#[derive(Clone)]
struct Listening {
    router: axum::Router,
    /// `https` when the visitor's own connection is, by this server or the proxy before it.
    https: bool,
    /// The visitor's address comes from the proxy in front.
    behind_proxy: bool,
}

/// The header with the visitor's address and the one with their scheme, as the apps read them.
const FORWARDED_FOR: &str = "x-forwarded-for";
const FORWARDED_PROTO: &str = "x-forwarded-proto";

/// Makes a request the same whatever way it came: HTTP/1.1 with a `Host` and a path (HTTP/2
/// names the host apart), and forwarded headers this server vouches for.
fn normalize(request: &mut Request<Body>, visitor: IpAddr, on: &Listening) {
    if let Some(authority) = request.uri().authority().map(ToString::to_string)
        && let Ok(host) = HeaderValue::from_str(&authority)
    {
        request.headers_mut().insert(header::HOST, host);
        let path = request
            .uri()
            .path_and_query()
            .map_or("/", |p| p.as_str())
            .to_owned();
        if let Ok(uri) = path.parse::<Uri>() {
            *request.uri_mut() = uri;
        }
    }
    *request.version_mut() = Version::HTTP_11;
    let headers = request.headers_mut();
    // Behind a proxy, only what the proxy itself added counts: the last address of the list.
    let told = on
        .behind_proxy
        .then(|| {
            headers
                .get_all(FORWARDED_FOR)
                .iter()
                .filter_map(|v| v.to_str().ok())
                .flat_map(|v| v.split(','))
                .next_back()
                .and_then(|ip| ip.trim().parse::<IpAddr>().ok())
        })
        .flatten();
    headers.remove("forwarded");
    headers.remove("x-real-ip");
    if let Ok(value) = HeaderValue::from_str(&told.unwrap_or(visitor).to_string()) {
        headers.insert(FORWARDED_FOR, value);
    }
    headers.insert(
        FORWARDED_PROTO,
        HeaderValue::from_static(if on.https { "https" } else { "http" }),
    );
}

/// One year: a browser that came over HTTPS never tries plain HTTP again.
const HSTS: HeaderValue = HeaderValue::from_static("max-age=31536000");

/// Serves one connection until it ends.
fn connection<I>(
    stream: I,
    visitor: IpAddr,
    on: Listening,
    builder: &auto::Builder<TokioExecutor>,
    graceful: &GracefulShutdown,
) -> impl Future<Output = ()> + Send + 'static
where
    I: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let service = hyper::service::service_fn(move |request: Request<hyper::body::Incoming>| {
        let on = on.clone();
        async move {
            let mut request = request.map(Body::new);
            normalize(&mut request, visitor, &on);
            let https = on.https;
            let answer =
                hyper::service::Service::call(&TowerToHyperService::new(on.router), request).await;
            answer.map(|mut response: Response<Body>| {
                if https {
                    response
                        .headers_mut()
                        .entry(header::STRICT_TRANSPORT_SECURITY)
                        .or_insert(HSTS);
                }
                response
            })
        }
    });
    let connection = builder
        .serve_connection_with_upgrades(TokioIo::new(stream), service)
        .into_owned();
    let watched = graceful.watch(connection);
    async move {
        // A client that leaves in the middle is not an error of the server.
        let _ended = watched.await;
    }
}

/// Takes connections on `listener` until `stop` changes, then lets the requests in progress end
/// for [`DRAIN`].
pub(crate) async fn listen(
    listener: TcpListener,
    router: axum::Router,
    tls: Option<TlsAcceptor>,
    behind_proxy: bool,
    mut stop: watch::Receiver<bool>,
) {
    let on = Listening {
        router,
        https: tls.is_some() || behind_proxy,
        behind_proxy,
    };
    let mut builder = auto::Builder::new(TokioExecutor::new());
    builder
        .http1()
        .timer(TokioTimer::new())
        .header_read_timeout(HEADERS_TIMEOUT);
    builder
        .http2()
        .timer(TokioTimer::new())
        .keep_alive_interval(Some(Duration::from_secs(30)))
        .max_concurrent_streams(200);
    let builder = Arc::new(builder);
    let graceful = Arc::new(GracefulShutdown::new());
    let room = Arc::new(Semaphore::new(MAX_CONNECTIONS));
    let mut shaking = tokio::task::JoinSet::new();
    loop {
        while shaking.try_join_next().is_some() {}
        let accepted = tokio::select! {
            accepted = async {
                let place = Arc::clone(&room).acquire_owned().await.ok();
                (listener.accept().await, place)
            } => accepted,
            _ = stop.changed() => break,
        };
        let (Ok((stream, address)), place) = accepted else {
            // Out of files, most often: time for some connections to end.
            tokio::time::sleep(Duration::from_millis(100)).await;
            continue;
        };
        let _quick = stream.set_nodelay(true);
        let visitor = address.ip().to_canonical();
        match &tls {
            None => {
                let served = connection(stream, visitor, on.clone(), &builder, &graceful);
                tokio::spawn(async move {
                    let _place = place;
                    served.await;
                });
            }
            Some(tls) => {
                let shaken = tls.accept(stream);
                let (on, builder) = (on.clone(), Arc::clone(&builder));
                let graceful = Arc::clone(&graceful);
                shaking.spawn(async move {
                    if let Ok(Ok(stream)) = tokio::time::timeout(HEADERS_TIMEOUT, shaken).await {
                        let served = connection(stream, visitor, on, &builder, &graceful);
                        // Not kept in `shaking`: it lives past the end of the loop.
                        tokio::spawn(async move {
                            let _place = place;
                            served.await;
                        });
                    }
                });
            }
        }
    }
    drop(listener);
    shaking.shutdown().await;
    if let Some(graceful) = Arc::into_inner(graceful) {
        let _drained = tokio::time::timeout(DRAIN, graceful.shutdown()).await;
    }
}

/// What the plain HTTP port answers when the server speaks HTTPS.
#[derive(Clone)]
pub(crate) struct Plain {
    pub domain: String,
    /// The domains of their own that the apps have.
    pub others: Arc<BTreeSet<String>>,
    pub challenges: Arc<Challenges>,
    /// The HTTPS port visitors use, when not 443.
    pub port: Option<u16>,
}

pub(crate) fn plain_router(plain: Plain) -> axum::Router {
    axum::Router::new().fallback(move |request: Request<Body>| {
        let plain = plain.clone();
        async move { plain_answer(&plain, &request) }
    })
}

fn plain_answer(plain: &Plain, request: &Request<Body>) -> Response<Body> {
    let path = request.uri().path();
    if let Some(token) = path.strip_prefix(CHALLENGE_PREFIX) {
        return match plain.challenges.answer(token) {
            Some(answer) => {
                ([(header::CONTENT_TYPE, "application/octet-stream")], answer).into_response()
            }
            None => StatusCode::NOT_FOUND.into_response(),
        };
    }
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let name = host
        .rsplit_once(':')
        .filter(|(_, port)| port.bytes().all(|b| b.is_ascii_digit()))
        .map_or(host, |(name, _)| name)
        .trim_end_matches('.')
        .to_ascii_lowercase();
    // Only to this server's own addresses: never a redirect to a host a stranger names.
    let ours = name == plain.domain
        || plain.others.contains(&name)
        || name
            .strip_suffix(&plain.domain)
            .is_some_and(|rest| rest.ends_with('.'));
    if !ours {
        return StatusCode::NOT_FOUND.into_response();
    }
    let port = plain.port.map_or_else(String::new, |p| format!(":{p}"));
    let target = request.uri().path_and_query().map_or("/", |p| p.as_str());
    match HeaderValue::from_str(&format!("https://{name}{port}{target}")) {
        Ok(location) => (
            StatusCode::PERMANENT_REDIRECT,
            [(header::LOCATION, location)],
        )
            .into_response(),
        Err(_) => StatusCode::BAD_REQUEST.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn on(behind_proxy: bool) -> Listening {
        Listening {
            router: axum::Router::new(),
            https: true,
            behind_proxy,
        }
    }

    fn header(request: &Request<Body>, name: &str) -> String {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .unwrap_or_default()
            .to_owned()
    }

    #[test]
    fn an_http2_request_gets_its_host_and_no_forged_address() {
        let mut request = Request::get("https://notes.acme.test/a?b=1")
            .header("x-forwarded-for", "6.6.6.6")
            .header("x-forwarded-proto", "http")
            .version(Version::HTTP_2)
            .body(Body::empty())
            .unwrap();
        normalize(&mut request, "9.9.9.9".parse().unwrap(), &on(false));
        assert_eq!(header(&request, "host"), "notes.acme.test");
        assert_eq!(request.uri(), "/a?b=1");
        assert_eq!(request.version(), Version::HTTP_11);
        assert_eq!(header(&request, "x-forwarded-for"), "9.9.9.9");
        assert_eq!(header(&request, "x-forwarded-proto"), "https");
    }

    #[test]
    fn behind_a_proxy_the_last_address_is_the_visitor() {
        let mut request = Request::get("/")
            .header("x-forwarded-for", "6.6.6.6, 9.9.9.9")
            .body(Body::empty())
            .unwrap();
        normalize(&mut request, "127.0.0.1".parse().unwrap(), &on(true));
        assert_eq!(header(&request, "x-forwarded-for"), "9.9.9.9");
    }

    #[test]
    fn plain_http_redirects_to_its_own_addresses_only() {
        let challenges = Arc::new(Challenges::default());
        challenges.put("tok", "tok.key");
        let plain = Plain {
            domain: "acme.test".into(),
            others: Arc::new(BTreeSet::from(["support.acme.example".to_owned()])),
            challenges,
            port: None,
        };
        let ask = |host: &str, path: &str| {
            let request = Request::get(path)
                .header("host", host)
                .body(Body::empty())
                .unwrap();
            let response = plain_answer(&plain, &request);
            let location = response
                .headers()
                .get(header::LOCATION)
                .map(|v| v.to_str().unwrap().to_owned());
            (response.status().as_u16(), location)
        };
        assert_eq!(
            ask("notes.acme.test:80", "/a?b=1"),
            (308, Some("https://notes.acme.test/a?b=1".into()))
        );
        assert_eq!(
            ask("support.acme.example", "/a"),
            (308, Some("https://support.acme.example/a".into()))
        );
        assert_eq!(ask("evil.test", "/"), (404, None));
        assert_eq!(ask("evilacme.test", "/"), (404, None));
        assert_eq!(
            ask("notes.acme.test", "/.well-known/acme-challenge/tok").0,
            200
        );
        assert_eq!(
            ask("notes.acme.test", "/.well-known/acme-challenge/other").0,
            404
        );
    }
}
