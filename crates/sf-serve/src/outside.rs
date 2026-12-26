//! How a server calls outside: the apps' `http.fetch`, and the client metadata documents of the
//! MCP address. Names are resolved here and every address checked before the connection, which
//! then goes to the checked address: a public name that points inside the network leads nowhere.

use std::net::IpAddr;
use std::sync::Arc;
use std::time::Duration;

use sf_core::host::{ErrorKind, HostError, OpResult, limits};
use sf_host::{DatabaseQuery, Outside, OutsideReply, OutsideRequest};
use ureq::config::Config;
use ureq::http::Uri;
use ureq::unversioned::resolver::{DefaultResolver, ResolvedSocketAddrs, Resolver};
use ureq::unversioned::transport::{DefaultConnector, NextTimeout};

use crate::databases::Databases;

/// rustls with ring, as the CLI's client (sf-identity): see the reason there.
#[expect(
    deprecated,
    reason = "ring has no post-quantum key exchange yet; aws-lc-rs is refused by the dependency review"
)]
pub(crate) fn crypto() -> Arc<rustls::crypto::CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// TLS with the system's authorities.
pub(crate) fn tls() -> ureq::tls::TlsConfig {
    let roots: Vec<_> = rustls_native_certs::load_native_certs()
        .certs
        .iter()
        .map(|der| ureq::tls::Certificate::from_der(der.as_ref()).to_owned())
        .collect();
    ureq::tls::TlsConfig::builder()
        .provider(ureq::tls::TlsProvider::Rustls)
        .unversioned_rustls_crypto_provider(crypto())
        .root_certs(ureq::tls::RootCerts::Specific(Arc::new(roots)))
        .build()
}

/// Whether an address of the network is one the server must not be sent to: this machine, a
/// private network, a link-local one (the metadata of a cloud), a shared or a reserved range.
pub(crate) fn private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_broadcast()
                || v4.is_multicast()
                || a == 0
                || (a == 100 && (b & 0xC0) == 64)
                || (a == 192 && b == 0 && c == 0)
                || (a == 198 && (b & 0xFE) == 18)
                || a >= 240
        }
        IpAddr::V6(v6) => {
            let [first, second, ..] = v6.segments();
            let [.., high, low] = v6.segments();
            let embedded = || {
                let [a, b] = high.to_be_bytes();
                let [c, d] = low.to_be_bytes();
                IpAddr::from([a, b, c, d])
            };
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
                || v6.to_ipv4_mapped().is_some_and(|v4| private(IpAddr::V4(v4)))
                // NAT64 (64:ff9b::/96) and 6to4 (2002::/16) carry an IPv4 address.
                || (first == 0x64 && second == 0xff9b && private(embedded()))
                || first == 0x2002
        }
    }
}

/// Hosts inside the network that the operator of the server opens to the apps, by name or by
/// address, with commas in between: an ERP, a database's API. None unless set.
pub const PRIVATE_HOSTS_ENV: &str = "STACKFORGE_PRIVATE_HOSTS";

/// The hosts [`PRIVATE_HOSTS_ENV`] opens.
pub(crate) fn private_hosts() -> Vec<String> {
    std::env::var(PRIVATE_HOSTS_ENV)
        .unwrap_or_default()
        .split(',')
        .map(|host| host.trim().to_lowercase())
        .filter(|host| !host.is_empty())
        .collect()
}

/// The system's resolver, which gives a name only when all its addresses are public.
#[derive(Debug)]
struct PublicOnly(DefaultResolver);

impl Resolver for PublicOnly {
    fn resolve(
        &self,
        uri: &Uri,
        config: &Config,
        timeout: NextTimeout,
    ) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let addresses = self.0.resolve(uri, config, timeout)?;
        if addresses.iter().any(|a| private(a.ip())) {
            return Err(ureq::Error::HostNotFound);
        }
        Ok(addresses)
    }
}

/// The server's way outside. The server's operator may set the usual `HTTPS_PROXY` and
/// `NO_PROXY`: the calls then leave through that proxy, which resolves the names itself.
pub(crate) struct Network {
    tls: ureq::tls::TlsConfig,
    timeout: Duration,
    max_bytes: u64,
    /// The hosts inside the network the operator opened.
    open: Vec<String>,
    databases: Databases,
}

impl Network {
    pub(crate) fn new() -> Self {
        Self {
            tls: tls(),
            timeout: Duration::from_millis(limits::CALL_TIMEOUT_MS),
            max_bytes: limits::HTTP_BODY_BYTES as u64,
            open: private_hosts(),
            databases: Databases::default(),
        }
    }

    /// The same, where these hosts are open instead: those the file of an agent names.
    pub(crate) fn opening(open: Vec<String>) -> Self {
        Self {
            open,
            ..Self::new()
        }
    }

    /// The same, with less time and room: for a small document, never inside the network.
    pub(crate) fn within(timeout: Duration, max_bytes: u64) -> Self {
        Self {
            timeout,
            max_bytes,
            open: Vec::new(),
            ..Self::new()
        }
    }

    fn agent(&self, uri: &Uri) -> ureq::Agent {
        let config = |proxy| {
            ureq::Agent::config_builder()
                .tls_config(self.tls.clone())
                .proxy(proxy)
                .max_redirects(0)
                .http_status_as_error(false)
                .timeout_global(Some(self.timeout))
                .user_agent(concat!("stackforge/", env!("CARGO_PKG_VERSION")))
                .build()
        };
        // Only a development host lets an app call its own machine (sf-host checked it).
        if matches!(uri.host(), Some("localhost" | "127.0.0.1")) {
            return config(None).new_agent();
        }
        if uri.host().is_some_and(|host| self.opens(host)) {
            return config(None).new_agent();
        }
        match ureq::Proxy::try_from_env().filter(|p| !p.is_no_proxy(uri)) {
            Some(proxy) => config(Some(proxy)).new_agent(),
            None => ureq::Agent::with_parts(
                config(None),
                DefaultConnector::default(),
                PublicOnly(DefaultResolver::default()),
            ),
        }
    }
}

fn refusal(host: &str, seconds: u64, error: &ureq::Error) -> HostError {
    match error {
        ureq::Error::Timeout(_) => HostError::new(
            ErrorKind::Timeout,
            format!("`{host}` did not answer in {seconds} seconds."),
        ),
        ureq::Error::BodyExceedsLimit(bytes) => HostError::new(
            ErrorKind::TooLarge,
            format!("The answer is larger than {bytes} bytes of body."),
        ),
        _ => HostError::new(
            ErrorKind::Unavailable,
            format!("`{host}` cannot be reached."),
        ),
    }
}

impl Outside for Network {
    fn opens(&self, host: &str) -> bool {
        self.open.iter().any(|open| open.eq_ignore_ascii_case(host))
    }

    fn query(&self, query: &DatabaseQuery<'_>) -> OpResult {
        // The operator opened it, or it is the developer's own.
        let host = query.address.host.as_str();
        let inside = self.opens(host) || matches!(host, "localhost" | "127.0.0.1");
        self.databases.query(query, inside)
    }

    fn call(&self, request: &OutsideRequest) -> Result<OutsideReply, HostError> {
        let malformed = || {
            HostError::new(
                ErrorKind::MalformedCall,
                "Invalid call to http.fetch at url.",
            )
        };
        let uri: Uri = request.url.parse().map_err(|_| malformed())?;
        let host = uri.host().unwrap_or_default().to_owned();
        let refused = |error: ureq::Error| refusal(&host, self.timeout.as_secs(), &error);
        let agent = self.agent(&uri);
        let mut built = ureq::http::Request::builder()
            .method(request.method.as_str())
            .uri(uri.clone());
        for (name, value) in &request.headers {
            built = built.header(name, value);
        }
        let mut response = match &request.body {
            Some(body) => {
                let call = built.body(body.as_slice()).map_err(|_| malformed())?;
                agent.run(
                    agent
                        .configure_request(call)
                        .allow_non_standard_methods(true)
                        .build(),
                )
            }
            None => agent.run(built.body(()).map_err(|_| malformed())?),
        }
        .map_err(refused)?;
        let body = response
            .body_mut()
            .with_config()
            .limit(self.max_bytes)
            .read_to_vec()
            .map_err(refused)?;
        Ok(OutsideReply {
            status: response.status().as_u16(),
            headers: response
                .headers()
                .iter()
                .filter(|(name, _)| name.as_str() != "content-length")
                .map(|(name, value)| {
                    (
                        name.as_str().to_owned(),
                        String::from_utf8_lossy(value.as_bytes()).into_owned(),
                    )
                })
                .collect(),
            body,
        })
    }
}

#[cfg(test)]
mod tests {
    use std::io::{Read as _, Write as _};

    use super::*;

    #[test]
    fn private_addresses_are_refused() {
        for ip in [
            "0.0.0.0",
            "127.0.0.1",
            "10.1.2.3",
            "192.168.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "198.18.0.1",
            "224.0.0.1",
            "240.0.0.1",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:10.0.0.1",
            "64:ff9b::a00:1",
            "2002:a00:1::1",
        ] {
            assert!(private(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "1.1.1.1",
            "160.79.104.10",
            "2606:4700::1111",
            "64:ff9b::101:101",
        ] {
            assert!(!private(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn a_name_that_resolves_inside_is_not_found() {
        let agent = ureq::Agent::with_parts(
            ureq::Agent::config_builder().proxy(None).build(),
            DefaultConnector::default(),
            PublicOnly(DefaultResolver::default()),
        );
        let found = agent.get("http://localhost:9/").call();
        assert!(matches!(found, Err(ureq::Error::HostNotFound)), "{found:?}");
    }

    /// Answers one connection with `response`, and gives back what it received.
    fn once(response: &'static str) -> (u16, std::thread::JoinHandle<String>) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let served = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut got = Vec::new();
            let mut buffer = [0_u8; 1024];
            while !String::from_utf8_lossy(&got).ends_with("ping") {
                let read = stream.read(&mut buffer).unwrap();
                if read == 0 {
                    break;
                }
                got.extend_from_slice(buffer.get(..read).unwrap_or_default());
            }
            stream.write_all(response.as_bytes()).unwrap();
            String::from_utf8_lossy(&got).into_owned()
        });
        (port, served)
    }

    fn post(port: u16) -> OutsideRequest {
        OutsideRequest {
            url: format!("http://127.0.0.1:{port}/hook"),
            method: "DELETE".into(),
            headers: vec![("x-key".into(), "k1".into())],
            body: Some(b"ping".to_vec()),
        }
    }

    #[test]
    fn a_call_goes_out_and_a_redirect_comes_back_as_it_is() {
        let (port, served) = once(
            "HTTP/1.1 302 Found\r\nLocation: http://169.254.169.254/\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok",
        );
        let reply = Network::new().call(&post(port)).unwrap();
        assert_eq!((reply.status, reply.body.as_slice()), (302, &b"ok"[..]));
        assert!(
            reply
                .headers
                .contains(&("location".into(), "http://169.254.169.254/".into()))
        );
        let got = served.join().unwrap().to_lowercase();
        assert!(got.starts_with("delete /hook http/1.1") && got.contains("x-key: k1"));
    }

    #[test]
    fn an_answer_past_the_limit_is_refused() {
        let (port, served) =
            once("HTTP/1.1 200 OK\r\nContent-Length: 12\r\nConnection: close\r\n\r\ntwelve bytes");
        let small = Network::within(Duration::from_secs(5), 4);
        let refused = small.call(&post(port)).unwrap_err();
        assert_eq!(refused.kind, ErrorKind::TooLarge);
        served.join().unwrap();
    }

    #[test]
    fn a_closed_port_is_unavailable() {
        let port = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        let refused = Network::new().call(&post(port)).unwrap_err();
        assert_eq!(refused.kind, ErrorKind::Unavailable);
    }
}
