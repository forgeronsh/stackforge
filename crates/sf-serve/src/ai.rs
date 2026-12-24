//! The AI of a server: one book per server (`<state>/ai.sqlite`: settings, budgets, counts), the
//! keys of its sources in the Vault, and the way to the providers. `stackforge dev` keeps the
//! same book, filled from `.env.local`, or from simulated models without a key.

use std::collections::BTreeMap;
use std::io::Read;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use serde_json::{Value, json};
pub use sf_ai::AiBook as Book;
use sf_ai::{AiBook, Gateway, Keys, NotReached, Provider, ProviderReply, WireRequest};
use sf_core::host::{Ai, AiCall, AiListener, AiOutcome, ErrorKind, HostError, OpResult};
use ureq::http::Uri;
use ureq::unversioned::resolver::{DefaultResolver, ResolvedSocketAddrs, Resolver};
use ureq::unversioned::transport::{DefaultConnector, NextTimeout};

use crate::vault::{Vault, VaultError};

const BOOK_FILE: &str = "ai.sqlite";
/// Where the Vault keeps the keys of the sources: no app has this label, so no app reads them.
const VAULT_LABEL: &str = "sf:ai";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Why the AI of a server did not open.
#[derive(Debug, thiserror::Error)]
pub enum AiError {
    #[error(transparent)]
    Vault(#[from] VaultError),
    #[error("cannot open the AI settings: {0}")]
    Store(#[from] rusqlite::Error),
}

struct VaultKeys(Arc<Vault>);

fn vault_failed(error: &VaultError) -> HostError {
    HostError::new(ErrorKind::Internal, format!("The Vault failed: {error}"))
}

impl Keys for VaultKeys {
    fn known(&self) -> Result<Vec<String>, HostError> {
        let kept = self.0.list(Some(VAULT_LABEL));
        Ok(kept
            .map_err(|e| vault_failed(&e))?
            .into_iter()
            .map(|secret| secret.name)
            .collect())
    }
    fn open(&self, source: &str) -> Result<Option<String>, HostError> {
        let key = self.0.get(VAULT_LABEL, None, source);
        key.map_err(|e| vault_failed(&e))
    }
    fn set(&self, source: &str, key: &str, by: &str) -> Result<(), HostError> {
        let set = self.0.set(VAULT_LABEL, None, source, key, by);
        set.map(drop).map_err(|e| vault_failed(&e))
    }
    fn delete(&self, source: &str, by: &str) -> Result<(), HostError> {
        let gone = self.0.delete(VAULT_LABEL, None, source, by);
        gone.map(drop).map_err(|e| vault_failed(&e))
    }
}

/// The book of a state folder, opened once per process: every app of the server counts in it.
///
/// # Errors
/// When the Vault or the book cannot be opened.
pub fn shared(state_dir: &Path) -> Result<Arc<AiBook>, AiError> {
    static OPEN: OnceLock<Mutex<BTreeMap<PathBuf, Weak<AiBook>>>> = OnceLock::new();
    let mut open = OPEN
        .get_or_init(|| Mutex::new(BTreeMap::new()))
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(book) = open.get(state_dir).and_then(Weak::upgrade) {
        return Ok(book);
    }
    let keys = Box::new(VaultKeys(Vault::shared(state_dir)?));
    let path = state_dir.join(BOOK_FILE);
    let book = Arc::new(AiBook::open(
        Some(&path),
        keys,
        Box::new(crate::vault::now),
    )?);
    open.insert(state_dir.to_path_buf(), Arc::downgrade(&book));
    Ok(book)
}

/// The models of the server as one app reaches them: it counts under `label`, the name an admin
/// gives it.
pub(crate) fn for_app(book: Arc<AiBook>, label: &str) -> Arc<dyn Ai> {
    Arc::new(OneApp {
        gateway: Gateway::new(book, Box::new(Way::new())),
        label: label.to_owned(),
    })
}

struct OneApp {
    gateway: Gateway,
    label: String,
}

impl Ai for OneApp {
    fn models(&self) -> OpResult {
        self.gateway.models()
    }
    fn generate(
        &self,
        call: AiCall<'_>,
        listener: Option<AiListener<'_>>,
    ) -> Result<AiOutcome, HostError> {
        let app = &self.label;
        self.gateway.generate(AiCall { app, ..call }, listener)
    }
}

/// The way to the providers. An admin says where they answer, so it may be the server's own
/// network; never the metadata of a cloud machine.
struct Way {
    tls: ureq::tls::TlsConfig,
}

#[derive(Debug)]
struct NoMetadata(DefaultResolver);

impl Resolver for NoMetadata {
    fn resolve(
        &self,
        uri: &Uri,
        config: &ureq::config::Config,
        timeout: NextTimeout,
    ) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let addresses = self.0.resolve(uri, config, timeout)?;
        let metadata = |ip: IpAddr| match ip {
            IpAddr::V4(v4) => v4.is_link_local(),
            IpAddr::V6(v6) => {
                v6.is_unicast_link_local()
                    || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_link_local())
            }
        };
        if addresses.iter().any(|a| metadata(a.ip())) {
            return Err(ureq::Error::HostNotFound);
        }
        Ok(addresses)
    }
}

impl Way {
    fn new() -> Self {
        Self {
            tls: crate::outside::tls(),
        }
    }

    fn agent(&self, uri: &Uri, within: Duration) -> ureq::Agent {
        let here = matches!(uri.host(), Some("localhost" | "127.0.0.1" | "[::1]"));
        let proxy = ureq::Proxy::try_from_env().filter(|p| !here && !p.is_no_proxy(uri));
        let config = ureq::Agent::config_builder()
            .tls_config(self.tls.clone())
            .proxy(proxy)
            .max_redirects(0)
            .http_status_as_error(false)
            .timeout_global(Some(within))
            .timeout_connect(Some(CONNECT_TIMEOUT))
            .user_agent(concat!("stackforge/", env!("CARGO_PKG_VERSION")))
            .build();
        ureq::Agent::with_parts(
            config,
            DefaultConnector::default(),
            NoMetadata(DefaultResolver::default()),
        )
    }
}

impl Provider for Way {
    fn post(&self, request: &WireRequest, within: Duration) -> Result<ProviderReply, NotReached> {
        let uri: Uri = request.url.parse().map_err(|_| NotReached::Unreachable)?;
        let mut built = ureq::http::Request::builder()
            .method("POST")
            .uri(uri.clone());
        for (name, value) in &request.headers {
            built = built.header(*name, value);
        }
        let call = built
            .body(request.body.to_string())
            .map_err(|_| NotReached::Unreachable)?;
        let reply = self.agent(&uri, within).run(call).map_err(|e| match e {
            ureq::Error::Timeout(ureq::Timeout::Connect | ureq::Timeout::Resolve) => {
                NotReached::Unreachable
            }
            ureq::Error::Timeout(_) => NotReached::Timeout,
            _ => NotReached::Unreachable,
        })?;
        let retry_after = reply
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse().ok());
        Ok(ProviderReply {
            status: reply.status().as_u16(),
            retry_after,
            body: Box::new(reply.into_body().into_reader()) as Box<dyn Read + Send>,
        })
    }
}

/// A provider `.env.local` can give the key of.
/// Mistral publishes no price Stackforge could read, and no name it could pin: the developer
/// names its models.
struct Known {
    variable: &'static str,
    api: &'static str,
    /// What serves `fast` and `smart`.
    models: Option<[&'static str; 2]>,
}

const PROVIDERS: [Known; 3] = [
    Known {
        variable: "ANTHROPIC_API_KEY",
        api: "anthropic",
        models: Some(["claude-haiku-5-5", "claude-opus-5-6"]),
    },
    Known {
        variable: "OPENAI_API_KEY",
        api: "openai",
        models: Some(["gpt-6-luna", "gpt-6.2-sol"]),
    },
    Known {
        variable: "MISTRAL_API_KEY",
        api: "mistral",
        models: None,
    },
];

/// The settings of `stackforge dev`: the server that `SF_AI_URL` names, or the first key found
/// in `.env.local`, serves `fast` and `smart`; without one both are simulated.
fn dev_settings(env: &BTreeMap<String, String>) -> Value {
    let given = |name: &str| env.get(name).map(String::as_str).filter(|v| !v.is_empty());
    let named = [given("SF_AI_FAST"), given("SF_AI_SMART")];
    let settings = |source: Value, id: &str, [fast, smart]: [&str; 2]| {
        json!({
            "enabled": true,
            "sources": [source],
            "models": [
                { "name": "fast", "source": id, "model": fast },
                { "name": "smart", "source": id, "model": smart },
            ],
        })
    };
    if let Some(url) = given("SF_AI_URL") {
        let model = given("SF_AI_MODEL").unwrap_or("default");
        let key = given("SF_AI_KEY");
        let source = json!({ "id": "local", "api": "compatible", "url": url, "key": key });
        return settings(source, "local", named.map(|name| name.unwrap_or(model)));
    }
    for Known {
        variable,
        api,
        models,
    } in PROVIDERS
    {
        let [fast, smart] = models.map_or([None, None], |known| known.map(Some));
        let [own_fast, own_smart] = named;
        if let (Some(key), Some(fast), Some(smart)) =
            (given(variable), own_fast.or(fast), own_smart.or(smart))
        {
            let source = json!({ "id": api, "api": api, "key": key });
            return settings(source, api, [fast, smart]);
        }
    }
    let source = json!({ "id": "simulated", "api": "simulated" });
    settings(source, "simulated", ["simulated"; 2])
}

/// The AI of `stackforge dev`, in memory: the project's own keys stay in `.env.local`.
pub(crate) fn dev(
    env: &BTreeMap<String, String>,
    app: &str,
) -> Result<Option<Arc<dyn Ai>>, String> {
    let keys = Box::new(MemoryKeys::default());
    let book = AiBook::open(None, keys, Box::new(crate::vault::now)).map_err(|e| e.to_string())?;
    book.set(&dev_settings(env), "dev").map_err(|e| e.message)?;
    Ok(Some(for_app(Arc::new(book), app)))
}

#[derive(Default)]
struct MemoryKeys(Mutex<BTreeMap<String, String>>);

impl MemoryKeys {
    fn all(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, String>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

impl Keys for MemoryKeys {
    fn known(&self) -> Result<Vec<String>, HostError> {
        Ok(self.all().keys().cloned().collect())
    }
    fn open(&self, source: &str) -> Result<Option<String>, HostError> {
        Ok(self.all().get(source).cloned())
    }
    fn set(&self, source: &str, key: &str, _by: &str) -> Result<(), HostError> {
        self.all().insert(source.into(), key.into());
        Ok(())
    }
    fn delete(&self, source: &str, _by: &str) -> Result<(), HostError> {
        self.all().remove(source);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead as _, BufReader, Write as _};
    use std::net::TcpListener;

    use super::*;

    /// A provider on this machine: answers `replies` in turn, one connection each, and tells
    /// what it received.
    fn provider(replies: Vec<String>) -> (String, std::thread::JoinHandle<Vec<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!(
            "http://127.0.0.1:{}/v1",
            listener.local_addr().unwrap().port()
        );
        let served = std::thread::spawn(move || {
            let mut heard = Vec::new();
            for reply in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let (mut head, mut length) = (String::new(), 0);
                loop {
                    let mut line = String::new();
                    reader.read_line(&mut line).unwrap();
                    let lower = line.to_lowercase();
                    if let Some(size) = lower.strip_prefix("content-length:") {
                        length = size.trim().parse().unwrap();
                    }
                    if line == "\r\n" {
                        break;
                    }
                    head.push_str(&lower);
                }
                let mut body = vec![0; length];
                reader.read_exact(&mut body).unwrap();
                heard.push(format!("{head}\n{}", String::from_utf8(body).unwrap()));
                stream.write_all(reply.as_bytes()).unwrap();
            }
            heard
        });
        (url, served)
    }

    fn streamed() -> String {
        let said = |v: Value| format!("data: {v}\n\n");
        let body = [
            said(json!({"choices":[{"index":0,"delta":{"content":"Bon"}}]})),
            said(
                json!({"choices":[{"index":0,"delta":{"content":"jour"},"finish_reason":"stop"}]}),
            ),
            said(json!({"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}})),
            "data: [DONE]\n\n".into(),
        ]
        .concat();
        format!(
            "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    fn ask(ai: &dyn Ai, listener: Option<AiListener<'_>>) -> Result<AiOutcome, HostError> {
        let args = json!({ "model": "fast", "messages": [
            { "role": "user", "content": [{ "type": "text", "text": "Hello" }] }] });
        let (app, person) = ("dev.forgeron.notes", Some("dev"));
        ai.generate(
            AiCall {
                app,
                person,
                args: &args,
            },
            listener,
        )
    }

    #[test]
    fn a_key_in_the_vault_serves_a_stream_and_a_busy_provider_is_asked_again() {
        let dir = tempfile::tempdir().unwrap();
        let busy =
            "HTTP/1.1 503 Busy\r\nretry-after: 0\r\ncontent-length: 0\r\nconnection: close\r\n\r\n";
        let (url, served) = provider(vec![busy.into(), streamed()]);
        let book = shared(dir.path()).unwrap();
        let key = "test-key-of-a-fake-provider";
        let set = book
            .set(
                &json!({
                    "enabled": true,
                    "sources": [{ "id": "own", "api": "compatible", "url": url, "key": key }],
                    "models": [{ "name": "fast", "source": "own", "model": "m1",
                        "price": { "input": 1_000_000, "output": 2_000_000, "cached": 0 } }],
                }),
                "admin",
            )
            .unwrap();
        assert_eq!(set["sources"][0]["key_set"], json!(true));
        assert!(!set.to_string().contains(key));

        let ai = for_app(Arc::clone(&book), "notes");
        let mut heard = Vec::new();
        let mut listener = |event: Value| {
            heard.push(event["text"].as_str().unwrap_or_default().to_owned());
            true
        };
        let outcome = ask(&*ai, Some(&mut listener)).unwrap();
        assert_eq!(outcome.answer.unwrap()["reason"], json!("stop"));
        assert_eq!(heard, ["Bon", "jour"]);
        let got = served.join().unwrap();
        assert_eq!(got.len(), 2);
        assert!(got[1].contains(&format!("authorization: bearer {key}")));

        // The count is under the app's label, at its real cost; the key is only in the Vault.
        let usage = book.usage(None).unwrap();
        assert_eq!(usage["by_app"][0]["app"], json!("notes"));
        assert_eq!(usage["total"]["cost_micros"], json!(9));
        for file in std::fs::read_dir(dir.path()).unwrap() {
            let bytes = std::fs::read(file.unwrap().path()).unwrap();
            assert!(!bytes.windows(key.len()).any(|w| w == key.as_bytes()));
        }
    }

    #[test]
    fn a_name_of_the_metadata_is_never_a_model() {
        let agent = ureq::Agent::with_parts(
            ureq::Agent::config_builder().proxy(None).build(),
            DefaultConnector::default(),
            NoMetadata(DefaultResolver::default()),
        );
        let found = agent.get("http://169.254.169.254/v1").call();
        assert!(matches!(found, Err(ureq::Error::HostNotFound)), "{found:?}");
    }

    #[test]
    fn dev_answers_without_a_key_and_takes_the_first_one_given() {
        let env = |pairs: &[(&str, &str)]| {
            let pairs = pairs
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()));
            pairs.collect::<BTreeMap<_, _>>()
        };
        let outcome = ask(&*dev(&env(&[]), "notes").unwrap().unwrap(), None).unwrap();
        assert_eq!(outcome.answer.unwrap()["reason"], json!("stop"));

        let anthropic = dev_settings(&env(&[("ANTHROPIC_API_KEY", "k"), ("SF_AI_SMART", "s1")]));
        assert_eq!(anthropic["sources"][0]["api"], json!("anthropic"));
        assert_eq!(anthropic["models"][0]["model"], json!("claude-haiku-5-5"));
        assert_eq!(anthropic["models"][1]["model"], json!("s1"));
        // Mistral without the names of its models: still simulated.
        let mistral = dev_settings(&env(&[("MISTRAL_API_KEY", "k")]));
        assert_eq!(mistral["sources"][0]["api"], json!("simulated"));
        let own = dev_settings(&env(&[
            ("SF_AI_URL", "http://localhost:11434/v1"),
            ("SF_AI_MODEL", "m"),
        ]));
        assert_eq!(own["models"][1]["model"], json!("m"));
    }
}
