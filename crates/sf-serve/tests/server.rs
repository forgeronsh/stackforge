//! The production side of a server, on real sockets: HTTPS with the operator's certificate, the
//! redirect from plain HTTP, the numbers of `/metrics`, one server per folder, and a stop that
//! lets the requests in progress end. Needs Bun on the PATH (`scripts/setup`), or
//! STACKFORGE_TEST_JS.

#![cfg(test)]
#![cfg(unix)]

use std::collections::BTreeMap;
use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use sf_serve::acme::{AcmeConfig, CertEvent};
use sf_serve::door::Tls;
use sf_serve::mail_server::ReceiveConfig;
use sf_serve::serve::{AppConfig, ServeConfig, ServeError, ServeEvent, quick_policy, serve};
use sf_serve::server::{ServerConfig, ServerEvent};
use sf_serve::sign_in::SignInConfig;
use sf_serve::smtp::{MailEvent, Security, SmtpConfig};

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.file_type().unwrap().is_dir() {
            copy_dir(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}

/// A folder with the test app, and a port no one listens on.
fn root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!("sf-server-{name}-{}", std::process::id()));
    let _fresh = std::fs::remove_dir_all(&root).is_ok();
    let crate_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    copy_dir(&crate_dir.join("tests/app"), &root.join("bundle"));
    let _pinned = std::fs::copy(
        crate_dir.join("../../.prototools"),
        root.join(".prototools"),
    )
    .is_ok();
    root
}

fn free_port() -> SocketAddr {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    listener.local_addr().unwrap()
}

fn config(root: &Path, server: ServerConfig) -> ServeConfig {
    ServeConfig {
        server: Some(server),
        apps: vec![AppConfig {
            name: "notes".into(),
            bundle_dir: root.join("bundle"),
            secrets: BTreeMap::new(),
            always_on: false,
        }],
        state_dir: root.join("state"),
        listen: "127.0.0.1:0".parse().unwrap(),
        base_domain: Some("acme.test".into()),
        js_runtime: std::env::var_os("STACKFORGE_TEST_JS")
            .map_or_else(|| "bun".into(), PathBuf::from),
        policy: quick_policy(None),
        trust: None,
        install: None,
        sign_in: None,
    }
}

/// One plain exchange: the whole answer as text.
fn plain(address: SocketAddr, host: &str, path: &str) -> String {
    let mut stream = TcpStream::connect(address).unwrap();
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    let mut answer = String::new();
    stream.read_to_string(&mut answer).unwrap();
    answer
}

/// The same over TLS, believing `ca` only.
fn secure(address: SocketAddr, ca: &str, host: &str, path: &str) -> Result<String, String> {
    use rustls::pki_types::pem::PemObject as _;
    let mut roots = rustls::RootCertStore::empty();
    roots
        .add(rustls::pki_types::CertificateDer::from_pem_slice(ca.as_bytes()).unwrap())
        .unwrap();
    #[expect(deprecated, reason = "ring, as the server")]
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_root_certificates(roots)
        .with_no_client_auth();
    let name = host.to_owned().try_into().unwrap();
    let mut session = rustls::ClientConnection::new(Arc::new(config), name).unwrap();
    let mut socket = TcpStream::connect(address).unwrap();
    let mut stream = rustls::Stream::new(&mut session, &mut socket);
    write!(
        stream,
        "GET {path} HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n"
    )
    .map_err(|e| e.to_string())?;
    let mut answer = Vec::new();
    let _closed = stream.read_to_end(&mut answer);
    Ok(String::from_utf8_lossy(&answer).into_owned())
}

fn address(url: &str) -> SocketAddr {
    url.split_once("://").unwrap().1.parse().unwrap()
}

#[test]
fn https_with_the_operators_certificate_and_a_redirect_from_http() {
    let root = root("https");
    let key = rcgen::KeyPair::generate().unwrap();
    let cert = rcgen::CertificateParams::new(vec!["*.acme.test".to_owned()])
        .unwrap()
        .self_signed(&key)
        .unwrap();
    std::fs::write(root.join("cert.pem"), cert.pem()).unwrap();
    std::fs::write(root.join("key.pem"), key.serialize_pem()).unwrap();
    let (plain_port, metrics) = (free_port(), free_port());
    let server = ServerConfig {
        tls: Tls::Files {
            cert: root.join("cert.pem"),
            key: root.join("key.pem"),
        },
        plain_listen: Some(plain_port),
        metrics_listen: Some(metrics),
        backup: None,
        sandbox: None,
        revocations: None,
        ..ServerConfig::default()
    };
    let handle = serve(config(&root, server.clone()), |_| {}).expect("the server starts");
    assert!(handle.url().starts_with("https://"), "{}", handle.url());
    let front = address(handle.url());

    let answer = secure(front, &cert.pem(), "notes.acme.test", "/notes").unwrap();
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    let lower = answer.to_ascii_lowercase();
    assert!(
        lower.contains("strict-transport-security: max-age="),
        "{answer}"
    );

    let moved = plain(plain_port, "notes.acme.test", "/notes?a=1");
    assert!(moved.starts_with("HTTP/1.1 308"), "{moved}");
    let to = format!(
        "location: https://notes.acme.test:{}/notes?a=1",
        front.port()
    );
    assert!(moved.to_ascii_lowercase().contains(&to), "{moved}");

    let numbers = plain(metrics, "127.0.0.1", "/metrics");
    assert!(
        numbers.contains("stackforge_http_requests_total{app=\"notes\",code=\"2xx\"} 1"),
        "{numbers}"
    );
    assert!(numbers.contains("stackforge_certificate_expiry_seconds{name=\"*\"}"));
    assert!(plain(metrics, "127.0.0.1", "/healthz").ends_with("ok"));

    // A second server on the same folder would run the same jobs twice.
    let mut second = config(&root, ServerConfig::default());
    second.listen = "127.0.0.1:0".parse().unwrap();
    let refused = serve(second, |_| {}).err();
    assert!(
        matches!(&refused, Some(ServeError::State { source, .. }) if source.to_string().contains("already runs")),
        "{refused:?}"
    );
    handle.shutdown();

    // A key that is not the certificate's is told at the start.
    let other = rcgen::KeyPair::generate().unwrap();
    std::fs::write(root.join("key.pem"), other.serialize_pem()).unwrap();
    let refused = serve(config(&root, server), |_| {}).err();
    assert!(
        matches!(refused, Some(ServeError::Certificate(_))),
        "{refused:?}"
    );
    let _cleaned = std::fs::remove_dir_all(&root);
}

#[test]
fn a_stop_lets_the_request_in_progress_end() {
    let root = root("drain");
    let handle = serve(config(&root, ServerConfig::default()), |_| {}).expect("the server starts");
    let front = address(handle.url());
    // The app runs, then holds this answer for a second.
    assert!(plain(front, "notes.acme.test", "/notes").starts_with("HTTP/1.1 200"));
    let slow = std::thread::spawn(move || plain(front, "notes.acme.test", "/slow"));
    std::thread::sleep(Duration::from_millis(300));
    let started = Instant::now();
    handle.shutdown();
    let answer = slow.join().unwrap();
    assert!(answer.starts_with("HTTP/1.1 200"), "{answer}");
    assert!(answer.ends_with("\"slow\""), "{answer}");
    assert!(started.elapsed() < Duration::from_secs(8));
    assert!(TcpStream::connect(front).is_err(), "the door is closed");
    let _cleaned = std::fs::remove_dir_all(&root);
}

/// A mail provider that refuses every recipient.
fn refusing_provider() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let lines = BufReader::new(stream.try_clone().unwrap()).lines();
            stream.write_all(b"220 test\r\n").unwrap();
            for line in lines.map_while(Result::ok) {
                let answer: &[u8] = if line.starts_with("RCPT") {
                    b"550 5.1.1 no such person\r\n"
                } else {
                    b"250 ok\r\n"
                };
                if stream.write_all(answer).is_err() {
                    break;
                }
            }
        }
    });
    port
}

#[test]
fn an_app_reads_what_became_of_its_mail() {
    let root = root("mail");
    let manifest = root.join("bundle/manifest.json");
    let mut asked: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
    asked["permissions"]["email.send"] =
        serde_json::json!({ "level": "sensitive", "why": "Tests." });
    std::fs::write(&manifest, asked.to_string()).unwrap();
    let server = ServerConfig {
        mail: Some(SmtpConfig {
            host: "127.0.0.1".into(),
            port: refusing_provider(),
            security: Security::None,
            user: None,
            password: None,
            from: "apps@acme.test".into(),
            ca: None,
        }),
        ..ServerConfig::default()
    };
    let handle = serve(config(&root, server), |_| {}).expect("the server starts");
    let front = address(handle.url());
    let sent = plain(front, "notes.acme.test", "/mail/send");
    assert!(sent.contains(r#""status":"queued""#), "{sent}");
    let started = Instant::now();
    loop {
        let state = plain(front, "notes.acme.test", "/mail/state");
        if state.contains(r#""status":"bounced""#) {
            assert!(state.contains("no such person"), "{state}");
            break;
        }
        assert!(started.elapsed() < Duration::from_secs(10), "{state}");
        std::thread::sleep(Duration::from_millis(50));
    }
    handle.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}

/// The real exchange, with a real authority and a real mail server, both on this machine:
///
/// - Pebble (`letsencrypt/pebble`), whose DNS says 127.0.0.1 for every name
///   (`pebble-challtestsrv`) and that checks on port 5002 as its own configuration says;
/// - Mailpit (`axllent/mailpit`), with STARTTLS and a password required.
///
/// `SF_TEST_ACME` the directory, `SF_TEST_CA` the authority both answer HTTPS with,
/// `SF_TEST_ACME_ROOT` the root Pebble issues from, `SF_TEST_SMTP` and `SF_TEST_MAILPIT` the
/// addresses of Mailpit, `SF_TEST_SMTP_USER` as `name:password`.
#[test]
#[ignore = "needs Pebble and Mailpit, run by hand"]
fn a_certificate_from_an_authority_and_a_mail_through_a_provider() {
    let env = |name: &str| std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
    let root = root("outside");
    let smtp: SocketAddr = env("SF_TEST_SMTP").parse().unwrap();
    let user = env("SF_TEST_SMTP_USER");
    let (user, password) = user.split_once(':').unwrap();
    let ca = PathBuf::from(env("SF_TEST_CA"));
    let mut config = config(
        &root,
        ServerConfig {
            instance: None,
            tls: Tls::Acme(AcmeConfig {
                directory: env("SF_TEST_ACME"),
                contact: Some("ops@acme.test".into()),
                ca: Some(ca.clone()),
            }),
            plain_listen: Some("127.0.0.1:5002".parse().unwrap()),
            mail: Some(SmtpConfig {
                host: "localhost".into(),
                port: smtp.port(),
                security: Security::StartTls,
                user: Some(user.to_owned()),
                password: Some(password.to_owned()),
                from: "apps@acme.test".into(),
                ca: Some(ca),
            }),
            metrics_listen: None,
            backup: None,
            sandbox: None,
            revocations: None,
            receive: None,
        },
    );
    config.sign_in = Some(SignInConfig {
        org_name: "Acme".into(),
        ..SignInConfig::default()
    });
    let (tell, told) = std::sync::mpsc::channel();
    let start = |config: ServeConfig| {
        let tell = tell.clone();
        serve(config, move |event| {
            if let ServeEvent::Server(event) = event {
                let _heard = tell.send(event).is_ok();
            }
        })
        .expect("the server starts")
    };
    let handle = start(config.clone());
    let link = handle
        .org()
        .unwrap()
        .invite("ada@acme.test", &[], None)
        .unwrap();

    let mut issued = Vec::new();
    let mut sent = false;
    while issued.len() < 3 || !sent {
        match told.recv_timeout(Duration::from_secs(60)).unwrap() {
            ServerEvent::Certificate(CertEvent::Issued { name, .. }) => issued.push(name),
            ServerEvent::Mail(MailEvent::Sent { .. }) => sent = true,
            other => panic!("{other:?}"),
        }
    }
    issued.sort();
    assert_eq!(
        issued,
        ["mcp.acme.test", "notes.acme.test", "sign-in.acme.test"]
    );
    let authority = std::fs::read_to_string(env("SF_TEST_ACME_ROOT")).unwrap();
    let page = |handle: &sf_serve::serve::ServeHandle| {
        secure(address(handle.url()), &authority, "sign-in.acme.test", "/").unwrap()
    };
    assert!(page(&handle).starts_with("HTTP/1.1 200"));

    let mailpit = env("SF_TEST_MAILPIT").parse().unwrap();
    let mail = plain(mailpit, "localhost", "/view/latest.txt");
    assert!(mail.contains(&link), "{mail}");
    handle.shutdown();

    // The next start has them already: it asks the authority for nothing.
    let handle = start(config);
    assert!(page(&handle).starts_with("HTTP/1.1 200"));
    let quiet = told.recv_timeout(Duration::from_secs(3));
    assert!(quiet.is_err(), "{quiet:?}");
    handle.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}

/// The DNS of a world where `acme.test` sends its mails from this machine, and `bank.test` from
/// another one; every other name is unknown.
fn dns() -> SocketAddr {
    let socket = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let address = socket.local_addr().unwrap();
    std::thread::spawn(move || {
        let mut packet = [0_u8; 1500];
        while let Ok((size, from)) = socket.recv_from(&mut packet) {
            let mut labels = Vec::new();
            let mut at = 12;
            while packet[at] != 0 {
                let end = at + 1 + usize::from(packet[at]);
                labels.push(String::from_utf8_lossy(&packet[at + 1..end]).to_lowercase());
                at = end;
            }
            let question = &packet[12..at + 5];
            let asks_text = packet[at + 1..at + 3] == [0, 16];
            let text = match labels.join(".").as_str() {
                "acme.test" => "v=spf1 ip4:127.0.0.1 -all",
                "bank.test" => "v=spf1 ip4:192.0.2.1 -all",
                "_dmarc.acme.test" | "_dmarc.bank.test" => "v=DMARC1; p=reject",
                _ => "",
            };
            let mut answer = packet[..2].to_vec();
            let found = asks_text && !text.is_empty();
            // An answer, recursion included; no such name otherwise.
            answer.extend([0x81, if found { 0x80 } else { 0x83 }]);
            answer.extend([0, 1, 0, u8::from(found), 0, 0, 0, 0]);
            answer.extend(question);
            if found {
                let length = u8::try_from(text.len()).unwrap();
                answer.extend([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 60, 0, length + 1, length]);
                answer.extend(text.as_bytes());
            }
            assert!(size > 12);
            socket.send_to(&answer, from).unwrap();
        }
    });
    address
}

#[test]
fn a_mail_from_outside_reaches_its_app() {
    use lettre::Transport as _;
    use lettre::address::Envelope;
    use lettre::transport::smtp::client::{Tls as MailTls, TlsParameters};

    let root = root("receive");
    let manifest = root.join("bundle/manifest.json");
    let mut asked: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&manifest).unwrap()).unwrap();
    asked["permissions"]["email.receive"] =
        serde_json::json!({ "level": "sensitive", "why": "Tests." });
    asked["mail"] = serde_json::json!({
        "support": { "module": "notes", "on": "received", "address": "support", "unverified": "reject" },
    });
    std::fs::write(&manifest, asked.to_string()).unwrap();
    let listen = free_port();
    let server = ServerConfig {
        receive: Some(ReceiveConfig {
            domain: "in.acme.test".into(),
            listen,
            resolver: Some(dns()),
        }),
        ..ServerConfig::default()
    };
    let (tell, told) = std::sync::mpsc::channel();
    let handle = serve(config(&root, server), move |event| {
        if let ServeEvent::Server(ServerEvent::Mail(event)) = event {
            let _heard = tell.send(event).is_ok();
        }
    })
    .expect("the server starts");

    let encryption = TlsParameters::builder("in.acme.test".into())
        .dangerous_accept_invalid_certs(true)
        .build()
        .unwrap();
    let post = |from: &str, to: &str| {
        let envelope =
            Envelope::new(Some(from.parse().unwrap()), vec![to.parse().unwrap()]).unwrap();
        let mail = format!(
            "From: {from}\r\nTo: {to}\r\nSubject: Printer\r\nMessage-ID: <1.{from}>\r\n\r\nIt burns.\r\n.\r\n"
        );
        lettre::SmtpTransport::builder_dangerous("127.0.0.1")
            .port(listen.port())
            .tls(MailTls::Required(encryption.clone()))
            .build()
            .send_raw(&envelope, mail.as_bytes())
            .map(|answer| answer.code().to_string())
            .map_err(|e| e.status().map_or(e.to_string(), |code| code.to_string()))
    };
    assert_eq!(
        post("ada@acme.test", "Support.Notes+1@in.acme.test").unwrap(),
        "250"
    );
    assert_eq!(
        told.recv().unwrap(),
        MailEvent::Received {
            app: "notes".into()
        }
    );
    // Somebody else, who says they are the bank.
    let spoofed = post("ceo@bank.test", "support.notes@in.acme.test").unwrap_err();
    assert_eq!(spoofed, "550");
    assert!(matches!(told.recv().unwrap(), MailEvent::Refused { .. }));
    for nobody in [
        "sales.notes@in.acme.test",
        "support.crm@in.acme.test",
        "ada@acme.test",
    ] {
        let refused = post("ada@acme.test", nobody).unwrap_err();
        assert_eq!(refused, "550");
    }

    let mails = sf_host::read_mails(&root.join("state/apps/notes/data"), 10).unwrap();
    assert_eq!(mails.as_array().unwrap().len(), 1, "{mails}");
    assert_eq!(mails[0]["email"], "ada@acme.test");
    assert_eq!(mails[0]["box"], "support");
    handle.shutdown();
    let _cleaned = std::fs::remove_dir_all(&root);
}
