//! The agent (`stackforge agent`): it runs inside the network of an Organization, calls its cloud
//! over a WebSocket, and makes the calls the apps' connectors send it (`agent://paris/sales`).
//! Nothing listens here, so no port is to open. It reaches what its file names and nothing else.
//!
//! `packages/host-core/src/agents.ts` is the other side; `fixtures/connectors/agent.json` holds
//! both to the same messages.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use futures_util::{SinkExt as _, StreamExt as _};
use rustls::pki_types::ServerName;
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult};
use sf_host::{AgentTarget, Outside};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::sync::{Semaphore, mpsc};
use tokio::time::timeout;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::http::{HeaderValue, StatusCode, Uri};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{Error as SocketError, Message};

use crate::outside::Network;

/// How many calls run at once; the others wait.
const AT_ONCE: usize = 64;
/// How long a step of connecting takes at most.
const STEP: Duration = Duration::from_secs(20);
/// How often the agent says it is there: less than what a proxy keeps a silent connection for.
const PING_EVERY: Duration = Duration::from_secs(30);
/// Without a word for this long, the connection is over.
const SILENCE: Duration = Duration::from_secs(75);
/// The longest wait between two tries.
const LONGEST_WAIT: Duration = Duration::from_secs(60);

/// What an agent is.
pub struct AgentConfig {
    /// The address Administration gives (`https://moreau.forgeron.run/_sf/agent`).
    pub url: String,
    pub token: String,
    pub targets: BTreeMap<String, AgentTarget>,
}

/// What happens to an agent, for its log. Never an address, a statement or a value.
#[derive(Debug)]
pub enum AgentEvent {
    Connected,
    /// The connection ended or could not be made; the next try comes after `wait`.
    Away {
        why: String,
        wait: Duration,
    },
    Answered {
        target: String,
        /// The kind of the refusal, or `None`.
        refused: Option<&'static str>,
        took: Duration,
    },
}

/// Why an agent stops by itself.
#[derive(Debug, thiserror::Error)]
pub enum AgentError {
    #[error("the address of the Organization does not read: {0}")]
    Address(String),
    #[error("the target `{0}`: {1}")]
    Target(String, String),
    #[error(
        "the Organization does not know this token: an admin makes a new one in Administration"
    )]
    Token,
    #[error("the runtime did not start: {0}")]
    Runtime(#[from] std::io::Error),
}

type Events = Arc<dyn Fn(AgentEvent) + Send + Sync>;

struct Agent {
    targets: BTreeMap<String, AgentTarget>,
    network: Box<dyn Outside>,
}

/// Runs an agent until its token is refused. It connects again by itself.
///
/// # Errors
/// When the file cannot work, or the token is refused.
pub fn run(
    config: AgentConfig,
    on_event: impl Fn(AgentEvent) + Send + Sync + 'static,
) -> Result<(), AgentError> {
    let hosts = config
        .targets
        .iter()
        .map(|(name, target)| {
            target
                .host()
                .map_err(|why| AgentError::Target(name.clone(), why))
        })
        .collect::<Result<_, _>>()?;
    let place = Place::read(&config.url)?;
    let agent = Arc::new(Agent {
        targets: config.targets,
        network: Box::new(Network::opening(hosts)),
    });
    let on_event: Events = Arc::new(on_event);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?;
    runtime.block_on(async {
        let mut tries: u32 = 0;
        loop {
            let why = match connect(&place, &config.token).await {
                Ok(socket) => {
                    on_event(AgentEvent::Connected);
                    let since = Instant::now();
                    let why = converse(socket, &agent, &on_event).await;
                    if since.elapsed() > LONGEST_WAIT {
                        tries = 0;
                    }
                    why
                }
                Err(Refusal::Token) => return Err(AgentError::Token),
                Err(Refusal::Away(why)) => why,
            };
            let wait = wait_after(tries);
            tries = tries.saturating_add(1);
            on_event(AgentEvent::Away { why, wait });
            tokio::time::sleep(wait).await;
        }
    })
}

/// Whether each target answers from here, by name: what `stackforge agent check` shows. A
/// statement that reads nothing for a database, a `GET` of its address for an API.
#[must_use]
pub fn check(targets: &BTreeMap<String, AgentTarget>) -> Vec<(String, Result<(), String>)> {
    let one = |target: &AgentTarget| {
        let network = Network::opening(vec![target.host()?]);
        let query = json!({ "sql": "select 1", "params": [] });
        match target.call("connector.query", &query, &network) {
            Err(error) if error.kind == ErrorKind::MalformedCall => target.call(
                "connector.fetch",
                &json!({ "path": "/", "method": "GET", "headers": [] }),
                &network,
            ),
            done => done,
        }
        .map(drop)
        .map_err(|error| error.message)
    };
    targets
        .iter()
        .map(|(name, target)| (name.clone(), one(target)))
        .collect()
}

/// 1 s, 2 s, 4 s... up to a minute, and a part of chance: the agents of everyone do not come back
/// at the same instant after a deploy.
fn wait_after(tries: u32) -> Duration {
    let base = Duration::from_secs(1 << tries.min(6)).min(LONGEST_WAIT);
    let mut chance = [0_u8; 1];
    let drawn = getrandom::fill(&mut chance).map_or(0, |()| u32::from(chance[0]));
    base / 2 + base * drawn / 512
}

/// Where the Organization is.
#[derive(Debug)]
struct Place {
    host: String,
    port: u16,
    tls: bool,
    /// The address of the WebSocket.
    socket: String,
}

impl Place {
    fn read(url: &str) -> Result<Self, AgentError> {
        let wrong = |why: &str| AgentError::Address(why.to_owned());
        let uri: Uri = url.parse().map_err(|_| wrong("it is no address"))?;
        let host = uri.host().unwrap_or_default().to_owned();
        let here = matches!(host.as_str(), "localhost" | "127.0.0.1");
        let tls = match uri.scheme_str() {
            Some("https") => true,
            Some("http") if here => false,
            _ => return Err(wrong("it starts with https://")),
        };
        let port = uri.port_u16().unwrap_or(if tls { 443 } else { 80 });
        let scheme = if tls { "wss" } else { "ws" };
        Ok(Self {
            socket: format!("{scheme}://{host}:{port}{}", uri.path()),
            host,
            port,
            tls,
        })
    }
}

enum Refusal {
    Token,
    Away(String),
}

impl Refusal {
    fn away(error: impl fmt::Display) -> Self {
        Self::Away(error.to_string())
    }
}

trait Stream: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Stream for T {}
type Socket = WebSocketStream<Box<dyn Stream>>;

async fn step<T, E: fmt::Display>(
    what: &str,
    doing: impl Future<Output = Result<T, E>>,
) -> Result<T, Refusal> {
    match timeout(STEP, doing).await {
        Ok(done) => done.map_err(Refusal::away),
        Err(_) => Err(Refusal::Away(format!("{what} takes too long"))),
    }
}

async fn connect(place: &Place, token: &str) -> Result<Socket, Refusal> {
    let proxy = place.tls.then(proxy).flatten();
    let tcp = match &proxy {
        Some(proxy) => {
            let mut tcp = step("the proxy", TcpStream::connect(proxy.address.as_str())).await?;
            step("the proxy", through(&mut tcp, proxy, place)).await?;
            tcp
        }
        None => {
            step(
                "connecting",
                TcpStream::connect((place.host.as_str(), place.port)),
            )
            .await?
        }
    };
    tcp.set_nodelay(true).map_err(Refusal::away)?;
    let stream: Box<dyn Stream> = if place.tls {
        let config = rustls::ClientConfig::builder_with_provider(crate::outside::crypto())
            .with_safe_default_protocol_versions()
            .map_err(Refusal::away)?
            .with_root_certificates(crate::databases::authorities())
            .with_no_client_auth();
        let name = ServerName::try_from(place.host.clone()).map_err(Refusal::away)?;
        let connector = tokio_rustls::TlsConnector::from(Arc::new(config));
        Box::new(step("TLS", connector.connect(name, tcp)).await?)
    } else {
        Box::new(tcp)
    };
    let mut request = place
        .socket
        .as_str()
        .into_client_request()
        .map_err(Refusal::away)?;
    let bearer = HeaderValue::from_str(&format!("Bearer {token}")).map_err(|_| Refusal::Token)?;
    let agent = HeaderValue::from_static(concat!("stackforge-agent/", env!("CARGO_PKG_VERSION")));
    let headers = request.headers_mut();
    headers.insert("authorization", bearer);
    headers.insert("user-agent", agent);
    let config = WebSocketConfig::default().max_frame_size(None);
    let opening = tokio_tungstenite::client_async_with_config(request, stream, Some(config));
    match timeout(STEP, opening).await {
        Ok(Ok((socket, _))) => Ok(socket),
        Ok(Err(SocketError::Http(answer))) if answer.status() == StatusCode::UNAUTHORIZED => {
            Err(Refusal::Token)
        }
        Ok(Err(error)) => Err(Refusal::away(error)),
        Err(_) => Err(Refusal::Away("the Organization does not answer".into())),
    }
}

/// The proxy the network goes out by (`HTTPS_PROXY=http://user:password@proxy.lan:3128`).
struct Proxy {
    address: String,
    login: Option<String>,
}

fn proxy() -> Option<Proxy> {
    let set = std::env::var("HTTPS_PROXY").or_else(|_| std::env::var("https_proxy"));
    read_proxy(&set.ok()?)
}

fn read_proxy(text: &str) -> Option<Proxy> {
    let (url, login) = sf_host::split_login(text);
    let uri: Uri = url.parse().ok()?;
    Some(Proxy {
        address: format!("{}:{}", uri.host()?, uri.port_u16().unwrap_or(80)),
        login: login.map(|(user, password)| STANDARD.encode(format!("{user}:{password}"))),
    })
}

/// Asks the proxy for a way to the Organization (`CONNECT`, RFC 9110).
async fn through(tcp: &mut TcpStream, proxy: &Proxy, place: &Place) -> Result<(), String> {
    let to = format!("{}:{}", place.host, place.port);
    let login = proxy.login.as_ref().map_or_else(String::new, |login| {
        format!("Proxy-Authorization: Basic {login}\r\n")
    });
    let ask = format!("CONNECT {to} HTTP/1.1\r\nHost: {to}\r\n{login}\r\n");
    let failed = |e: std::io::Error| format!("the proxy: {e}");
    tcp.write_all(ask.as_bytes()).await.map_err(failed)?;
    let mut answer = Vec::new();
    // One byte at a time: what follows the empty line is no longer the proxy's.
    while !answer.ends_with(b"\r\n\r\n") {
        if answer.len() > 16_384 {
            return Err("the proxy gives an answer that does not read".into());
        }
        answer.push(tcp.read_u8().await.map_err(failed)?);
    }
    let answer = String::from_utf8_lossy(&answer);
    let line = answer.lines().next().unwrap_or_default();
    match line.split(' ').nth(1) {
        Some("200") => Ok(()),
        _ => Err(format!("the proxy refuses: {line}")),
    }
}

/// Answers the calls until the connection ends, and says why it did.
async fn converse(socket: Socket, agent: &Arc<Agent>, on_event: &Events) -> String {
    let (mut out, mut incoming) = socket.split();
    let (answers, mut ready) = mpsc::channel::<String>(AT_ONCE);
    let places = Arc::new(Semaphore::new(AT_ONCE));
    let mut ping = tokio::time::interval(PING_EVERY);
    let mut heard = Instant::now();
    loop {
        tokio::select! {
            message = incoming.next() => {
                heard = Instant::now();
                let frame = match message {
                    Some(Ok(Message::Text(frame))) => frame,
                    Some(Ok(Message::Close(why))) => {
                        let why = why.map(|w| w.reason.to_string()).filter(|w| !w.is_empty());
                        return why.unwrap_or_else(|| "the Organization ended the connection".into());
                    }
                    Some(Ok(_)) => continue,
                    Some(Err(error)) => return error.to_string(),
                    None => return "the connection ended".into(),
                };
                if frame.as_str() == "pong" {
                    continue;
                }
                let (agent, on_event) = (Arc::clone(agent), Arc::clone(on_event));
                let (answers, places) = (answers.clone(), Arc::clone(&places));
                tokio::spawn(async move {
                    let Ok(place) = places.acquire_owned().await else {
                        return;
                    };
                    let answered = tokio::task::spawn_blocking(move || {
                        let _place = place;
                        agent.answer(&frame, &*on_event)
                    });
                    if let Ok(Some(answer)) = answered.await {
                        // Nobody waits for it once the connection ended.
                        drop(answers.send(answer).await);
                    }
                });
            }
            Some(answer) = ready.recv() => {
                if let Err(error) = out.send(Message::text(answer)).await {
                    return error.to_string();
                }
            }
            _ = ping.tick() => {
                if heard.elapsed() > SILENCE {
                    return "the Organization went silent".into();
                }
                if let Err(error) = out.send(Message::text("ping")).await {
                    return error.to_string();
                }
            }
        }
    }
}

impl Agent {
    /// What to send back to a call, or `None` when it is none.
    fn answer(&self, frame: &str, on_event: &dyn Fn(AgentEvent)) -> Option<String> {
        let call: Value = serde_json::from_str(frame).ok()?;
        let text = |key: &str| call.get(key).and_then(Value::as_str);
        let (id, op, name) = (text("id")?, text("op")?, text("target")?);
        let since = Instant::now();
        let result: OpResult = match self.targets.get(name) {
            Some(target) => target.call(op, &call, &*self.network),
            None => Err(HostError::new(
                ErrorKind::PermissionDenied,
                format!("The file of the agent names no target `{name}`."),
            )),
        };
        on_event(AgentEvent::Answered {
            target: name.to_owned(),
            refused: result.as_ref().err().map(|e| e.kind.as_str()),
            took: since.elapsed(),
        });
        let answer = match result {
            Ok(result) => json!({ "id": id, "ok": true, "result": result }),
            Err(error) => json!({
                "id": id,
                "ok": false,
                "error": { "kind": error.kind.as_str(), "message": error.message },
            }),
        };
        Some(answer.to_string())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use sf_host::{Connection, ConnectionAuth, DatabaseQuery, OutsideReply, OutsideRequest};

    use super::*;

    /// What the targets were asked, in the place of a network.
    #[derive(Default)]
    struct Recorded(Mutex<Vec<Value>>);

    impl Outside for Recorded {
        fn call(&self, r: &OutsideRequest) -> Result<OutsideReply, HostError> {
            self.0.lock().unwrap().push(json!({
                "url": r.url, "method": r.method, "headers": r.headers,
                "body": r.body.as_ref().map(|b| String::from_utf8_lossy(b)),
            }));
            Ok(OutsideReply {
                status: 200,
                headers: vec![("content-type".into(), "text/plain".into())],
                body: b"ok".to_vec(),
            })
        }

        fn query(&self, q: &DatabaseQuery<'_>) -> OpResult {
            self.0.lock().unwrap().push(json!({
                "engine": q.address.engine, "host": q.address.host, "port": q.address.port,
                "database": q.address.database, "user": q.user, "password": q.password,
                "write": q.write,
            }));
            Ok(json!({ "columns": ["n"], "rows": [[4]], "affected": 0, "inserted": null }))
        }
    }

    fn target(url: &str, auth: ConnectionAuth, write: bool) -> AgentTarget {
        let connection = Connection {
            url: url.into(),
            auth,
            account: None,
        };
        AgentTarget { connection, write }
    }

    fn targets() -> BTreeMap<String, AgentTarget> {
        let login = || ConnectionAuth::Basic {
            username: "app".into(),
            password: "p-1".into(),
        };
        let bearer = ConnectionAuth::Bearer {
            token: "t-1".into(),
        };
        BTreeMap::from([
            (
                "stock".into(),
                target("mysql://db.lan/stock", login(), false),
            ),
            (
                "sales".into(),
                target("postgres://10.0.0.5:5433/sales", login(), true),
            ),
            (
                "erp".into(),
                target("http://erp.lan:8069/api", bearer, false),
            ),
        ])
    }

    #[test]
    fn the_calls_are_answered_as_the_fixtures_say() {
        let fixtures: Value =
            serde_json::from_str(include_str!("../../../fixtures/connectors/agent.json")).unwrap();
        for case in fixtures["calls"].as_array().unwrap() {
            let network = Arc::new(Recorded::default());
            struct Shared(Arc<Recorded>);
            impl Outside for Shared {
                fn call(&self, r: &OutsideRequest) -> Result<OutsideReply, HostError> {
                    self.0.call(r)
                }
                fn query(&self, q: &DatabaseQuery<'_>) -> OpResult {
                    self.0.query(q)
                }
            }
            let agent = Agent {
                targets: targets(),
                network: Box::new(Shared(Arc::clone(&network))),
            };
            let answer = agent.answer(&case["frame"].to_string(), &|_| ()).unwrap();
            let answer: Value = serde_json::from_str(&answer).unwrap();
            assert_eq!(answer, case["answer"], "{}", case["name"]);
            let asked = network.0.lock().unwrap().first().cloned();
            assert_eq!(
                asked.unwrap_or(Value::Null),
                case["asked"],
                "{}",
                case["name"]
            );
        }
    }

    #[test]
    fn a_file_that_cannot_work_is_refused_before_anything_starts() {
        let stop = |url: &str, target_url: &str| {
            let targets = BTreeMap::from([(
                "x".to_owned(),
                target(target_url, ConnectionAuth::None, false),
            )]);
            let (url, token) = (url.into(), "t".into());
            run(
                AgentConfig {
                    url,
                    token,
                    targets,
                },
                |_| (),
            )
            .unwrap_err()
        };
        let good = "https://moreau.forgeron.run/_sf/agent";
        assert!(matches!(
            stop("http://moreau.forgeron.run/_sf/agent", "http://erp.lan"),
            AgentError::Address(_)
        ));
        for url in [
            "erp.lan",
            "postgres://me:pw@db.lan/sales",
            "ftp://erp.lan",
            "mysql://db.lan/sales",
        ] {
            assert!(
                matches!(stop(good, url), AgentError::Target(name, _) if name == "x"),
                "{url}"
            );
        }
    }

    #[test]
    fn the_wait_grows_up_to_a_minute() {
        for tries in 0..100 {
            let wait = wait_after(tries);
            assert!(wait >= Duration::from_millis(500) && wait <= LONGEST_WAIT);
            assert!(tries < 6 || wait >= LONGEST_WAIT / 2);
        }
    }

    /// The Organization: takes one agent and asks it for `payroll`, ends the connection, then
    /// takes no token any more. The agent comes back once, and stops.
    #[test]
    fn it_answers_comes_back_and_stops_when_its_token_is_over() {
        use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let listener = runtime
            .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
            .unwrap();
        let port = listener.local_addr().unwrap().port();
        let organization = runtime.spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut proof = None;
            let read = |request: &Request, response: Response| {
                proof = request.headers().get("authorization").cloned();
                assert_eq!(request.uri().path(), "/_sf/agent");
                Ok(response)
            };
            let mut socket = tokio_tungstenite::accept_hdr_async(stream, read)
                .await
                .unwrap();
            assert_eq!(proof.unwrap(), "Bearer sfa.paris.1");
            assert_eq!(
                socket.next().await.unwrap().unwrap().into_text().unwrap(),
                "ping"
            );
            socket.send(Message::text("pong")).await.unwrap();
            let call = json!({ "id": "7", "op": "connector.query", "target": "payroll" });
            socket.send(Message::text(call.to_string())).await.unwrap();
            let answer = socket.next().await.unwrap().unwrap().into_text().unwrap();
            drop(socket);
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut asked = [0; 1024];
            assert!(stream.read(&mut asked).await.unwrap() > 0);
            stream
                .write_all(b"HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n")
                .await
                .unwrap();
            answer.to_string()
        });
        let events = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&events);
        let config = AgentConfig {
            url: format!("http://127.0.0.1:{port}/_sf/agent"),
            token: "sfa.paris.1".into(),
            targets: targets(),
        };
        let stopped = run(config, move |event| seen.lock().unwrap().push(event)).unwrap_err();
        assert!(matches!(stopped, AgentError::Token), "{stopped}");
        let answer = runtime.block_on(organization).unwrap();
        assert!(answer.contains("permission_denied"), "{answer}");
        assert!(matches!(
            events.lock().unwrap().as_slice(),
            [
                AgentEvent::Connected,
                AgentEvent::Answered {
                    refused: Some("permission_denied"),
                    ..
                },
                AgentEvent::Away { .. }
            ]
        ));
    }

    #[test]
    fn it_goes_out_by_a_proxy() {
        let proxy = read_proxy("http://me:p%40ss@proxy.lan:3128").unwrap();
        assert_eq!(proxy.address, "proxy.lan:3128");
        assert_eq!(proxy.login.as_deref(), Some("bWU6cEBzcw=="));
        assert!(read_proxy("nonsense and more").is_none());
        let runtime = tokio::runtime::Runtime::new().unwrap();
        for (status, passes) in [
            ("200 OK", true),
            ("407 Proxy Authentication Required", false),
        ] {
            runtime.block_on(async {
                let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
                let to = listener.local_addr().unwrap();
                let answers = tokio::spawn(async move {
                    let (mut stream, _) = listener.accept().await.unwrap();
                    let mut asked = vec![0; 1024];
                    let read = stream.read(&mut asked).await.unwrap();
                    let line = format!("HTTP/1.1 {status}\r\nx: y\r\n\r\nhello");
                    stream.write_all(line.as_bytes()).await.unwrap();
                    String::from_utf8_lossy(&asked[..read]).into_owned()
                });
                let place = Place::read("https://moreau.forgeron.run/_sf/agent").unwrap();
                let mut tcp = TcpStream::connect(to).await.unwrap();
                let done = through(&mut tcp, &proxy, &place).await;
                assert_eq!(done.is_ok(), passes, "{done:?}");
                let asked = answers.await.unwrap();
                assert!(asked.starts_with("CONNECT moreau.forgeron.run:443 HTTP/1.1\r\n"));
                assert!(asked.contains("Proxy-Authorization: Basic bWU6cEBzcw==\r\n"));
                if passes {
                    let mut rest = [0; 5];
                    tcp.read_exact(&mut rest).await.unwrap();
                    assert_eq!(&rest, b"hello");
                }
            });
        }
    }
}
