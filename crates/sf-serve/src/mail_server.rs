//! The mails that come to the apps of a server: a small SMTP server (RFC 5321) that takes what is
//! written to `<box>.<app>@<domain>`, and nothing else. It relays no mail and knows no account.
//! A mail is answered for once its app keeps it, so one that is refused goes back to its sender,
//! and one that came while the server was down comes again.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use rustls::server::{ClientHello, ResolvesServerCert};
use rustls::sign::CertifiedKey;
use sf_host::{Host, IncomingMail, MailAddress, MailAnswer, Mailboxes};
use sha2::{Digest as _, Sha256};
use tokio::io::{
    AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _, BufReader,
};
use tokio::net::TcpListener;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use tokio_rustls::TlsAcceptor;

use crate::door::{self, CertError, Certs};
use crate::mail_auth::{Sender, SenderCheck, Unchecked};
use crate::smtp::MailEvent;

/// Where the mails for the apps come in.
#[derive(Debug, Clone)]
pub struct ReceiveConfig {
    /// The apps receive at `<box>.<app>@<domain>`: its MX record names this server.
    pub domain: String,
    pub listen: SocketAddr,
    /// Asked for what the senders' domains say; `None`: the DNS this machine uses.
    pub resolver: Option<SocketAddr>,
}

/// The largest mail, as in the cloud.
const MAIL_BYTES: usize = 25 * 1024 * 1024;
const LINE_BYTES: u64 = 4096;
/// Connections at once: in all, then from one address.
const CONNECTIONS: usize = 100;
const FROM_ONE: usize = 10;
/// Mails read at once: each is held in memory.
const READING: usize = 8;
/// Mistakes before the connection ends.
const MISTAKES: u32 = 10;
/// The longest silence, and the longest connection.
const SILENCE: Duration = Duration::from_secs(120);
const SESSION: Duration = Duration::from_secs(20 * 60);

/// The part before the `@` holds this many characters, and `r-` and its secret are 22 of them.
const LOCAL_CHARS: usize = 64;
const REPLY_CHARS: usize = 22;

/// What stands in an address for the name of an app too long for it: `_` is in no name. The same
/// as `mailCode` of the cloud.
fn code_of(app: &str) -> String {
    let digest = Sha256::digest(app.as_bytes());
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("x_{hex}")
}

/// The whole addresses of an app's boxes.
pub(crate) fn mailboxes(domain: Option<&String>, app: &str) -> Option<Mailboxes> {
    let domain = domain?.clone();
    let app = app.to_owned();
    Some(Arc::new(move |name| {
        let chars = name.len().max(REPLY_CHARS) + 1 + app.len();
        if chars > LOCAL_CHARS {
            format!("{name}.{}@{domain}", code_of(&app))
        } else {
            format!("{name}.{app}@{domain}")
        }
    }))
}

/// The host of an app: `None` while it is replaced.
pub(crate) type HostOf = Arc<dyn Fn() -> Option<Arc<Host>> + Send + Sync>;

type Find<T> = Box<dyn Fn(&str) -> Option<T> + Send + Sync>;

/// The apps by the name in their address.
pub(crate) struct Apps {
    pub names: Box<dyn Fn() -> Vec<String> + Send + Sync>,
    pub get: Find<HostOf>,
}

impl Apps {
    fn find(&self, name: &str) -> Option<(String, HostOf)> {
        let app = if name.starts_with("x_") {
            (self.names)()
                .into_iter()
                .find(|app| code_of(app) == name)?
        } else {
            name.to_owned()
        };
        let host = (self.get)(&app)?;
        Some((app, host))
    }
}

/// The certificate of the name asked for when the server has it. Else one of its own: a mail
/// server encrypts for whoever answers, and would send in clear rather than not at all.
struct MailCerts {
    certs: Arc<Certs>,
    own: Arc<CertifiedKey>,
}

impl std::fmt::Debug for MailCerts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("MailCerts")
    }
}

impl ResolvesServerCert for MailCerts {
    fn resolve(&self, hello: ClientHello<'_>) -> Option<Arc<CertifiedKey>> {
        let found = self.certs.find(hello.server_name());
        Some(found.unwrap_or_else(|| Arc::clone(&self.own)))
    }
}

pub(crate) struct MailServer {
    domain: String,
    tls: TlsAcceptor,
    check: SenderCheck,
    apps: Apps,
    reading: Semaphore,
    told: Box<dyn Fn(MailEvent) + Send + Sync>,
}

/// What one connection said so far.
#[derive(Default)]
struct Envelope {
    hello: Option<String>,
    from: Option<String>,
    to: Option<(String, HostOf, MailAddress)>,
}

/// How a connection goes on after a command.
enum Next {
    Say(&'static str),
    Read,
    Encrypt,
    End,
}

impl MailServer {
    pub(crate) fn new(
        config: &ReceiveConfig,
        certs: Arc<Certs>,
        apps: Apps,
        told: impl Fn(MailEvent) + Send + Sync + 'static,
    ) -> Result<Self, CertError> {
        let unusable = |e: String| CertError::Unusable(e);
        let own = rcgen::generate_simple_self_signed(vec![config.domain.clone()])
            .map_err(|e| unusable(e.to_string()))?;
        let own = door::load(
            own.cert.pem().as_bytes(),
            own.signing_key.serialize_pem().as_bytes(),
        )?;
        let certs = MailCerts {
            certs,
            own: own.key,
        };
        Ok(Self {
            domain: config.domain.to_lowercase(),
            tls: door::acceptor_of(Arc::new(certs), Vec::new())?,
            check: SenderCheck::new(config.resolver)
                .map_err(|e| unusable(format!("the DNS of this machine cannot be read: {e}")))?,
            apps,
            reading: Semaphore::new(READING),
            told: Box::new(told),
        })
    }

    /// Answers until the task is aborted.
    pub(crate) async fn run(self: Arc<Self>, listener: TcpListener) {
        let from: Arc<Mutex<HashMap<IpAddr, usize>>> = Arc::default();
        let mut open = JoinSet::new();
        loop {
            while open.try_join_next().is_some() {}
            let (mut stream, peer) = match listener.accept().await {
                Ok(accepted) => accepted,
                Err(_) => {
                    // Out of file descriptors, most often: it passes.
                    tokio::time::sleep(Duration::from_millis(200)).await;
                    continue;
                }
            };
            let ip = peer.ip().to_canonical();
            let count = |step: isize| {
                let mut from = from.lock().unwrap_or_else(PoisonError::into_inner);
                let held = from.entry(ip).or_default();
                *held = held.saturating_add_signed(step);
                let held = *held;
                if held == 0 {
                    from.remove(&ip);
                }
                held
            };
            if open.len() >= CONNECTIONS || count(1) > FROM_ONE {
                if open.len() < CONNECTIONS {
                    count(-1);
                }
                open.spawn(async move {
                    let busy = b"421 4.7.0 Too many connections\r\n";
                    let _gone = stream.write_all(busy).await;
                });
                continue;
            }
            let server = Arc::clone(&self);
            let held = Held(Arc::clone(&from), ip);
            open.spawn(async move {
                let _held = held;
                // What breaks a connection is its sender's to try again.
                let _ended = tokio::time::timeout(SESSION, server.connection(stream, ip)).await;
            });
        }
    }

    async fn connection(
        &self,
        mut stream: tokio::net::TcpStream,
        ip: IpAddr,
    ) -> std::io::Result<()> {
        stream
            .write_all(format!("220 {} ESMTP\r\n", self.domain).as_bytes())
            .await?;
        if let Some(stream) = self.talk(stream, ip, false).await? {
            let stream = tokio::time::timeout(SILENCE, self.tls.accept(stream)).await??;
            self.talk(stream, ip, true).await?;
        }
        Ok(())
    }

    /// One conversation; gives the stream back when it goes on encrypted.
    async fn talk<S: AsyncRead + AsyncWrite + Unpin>(
        &self,
        stream: S,
        ip: IpAddr,
        encrypted: bool,
    ) -> std::io::Result<Option<S>> {
        let mut stream = BufReader::new(stream);
        let mut envelope = Envelope::default();
        let mut mistakes = 0;
        loop {
            let mut line = Vec::new();
            let mut limited = (&mut stream).take(LINE_BYTES);
            let read = limited.read_until(b'\n', &mut line);
            if tokio::time::timeout(SILENCE, read).await?? == 0 {
                return Ok(None);
            }
            let answer = match line.strip_suffix(b"\r\n").map(std::str::from_utf8) {
                Some(Ok(command)) => self.command(command, &mut envelope, encrypted),
                // The rest of a longer line would be read as commands.
                _ if !line.ends_with(b"\n") => Next::End,
                _ => Next::Say("500 5.5.2 Unreadable command"),
            };
            let said = match answer {
                Next::Say(text) => text.to_owned(),
                Next::Encrypt => {
                    // What came behind the command, in clear, is not the sender's.
                    if !stream.buffer().is_empty() {
                        return Ok(None);
                    }
                    let mut stream = stream.into_inner();
                    stream.write_all(b"220 2.0.0 Go ahead\r\n").await?;
                    return Ok(Some(stream));
                }
                Next::End => {
                    stream.write_all(b"221 2.0.0 Bye\r\n").await?;
                    return Ok(None);
                }
                Next::Read => {
                    let Ok(_place) = self.reading.acquire().await else {
                        return Ok(None);
                    };
                    stream.write_all(b"354 Go on\r\n").await?;
                    stream.flush().await?;
                    let answer = match content(&mut stream).await? {
                        Some(raw) => self.deliver(&mut envelope, ip, raw).await,
                        None => "552 5.3.4 This mail is too large".to_owned(),
                    };
                    envelope.from = None;
                    envelope.to = None;
                    answer
                }
            };
            // `EHLO` tells what the server does, and which name it has.
            let said = said.replace("{domain}", &self.domain);
            stream.write_all(format!("{said}\r\n").as_bytes()).await?;
            stream.flush().await?;
            if said.starts_with('5') {
                mistakes += 1;
                if mistakes >= MISTAKES {
                    return Ok(None);
                }
            }
        }
    }

    fn command(&self, line: &str, envelope: &mut Envelope, encrypted: bool) -> Next {
        let (verb, rest) = line.split_once(' ').unwrap_or((line, ""));
        match verb.to_ascii_uppercase().as_str() {
            "EHLO" | "HELO" if rest.trim().is_empty() => Next::Say("501 5.5.4 Say your name"),
            "HELO" => {
                *envelope = Envelope {
                    hello: Some(rest.trim().to_owned()),
                    ..Envelope::default()
                };
                Next::Say("250 {domain}")
            }
            "EHLO" => {
                *envelope = Envelope {
                    hello: Some(rest.trim().to_owned()),
                    ..Envelope::default()
                };
                // 25 MiB: the size of `MAIL_BYTES`.
                Next::Say(if encrypted {
                    "250-{domain}\r\n250-SIZE 26214400\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250 ENHANCEDSTATUSCODES"
                } else {
                    "250-{domain}\r\n250-SIZE 26214400\r\n250-8BITMIME\r\n250-SMTPUTF8\r\n250-ENHANCEDSTATUSCODES\r\n250 STARTTLS"
                })
            }
            "STARTTLS" if !encrypted => Next::Encrypt,
            "MAIL" if envelope.hello.is_none() => Next::Say("503 5.5.1 Say EHLO first"),
            "MAIL" if envelope.from.is_some() => Next::Say("503 5.5.1 One mail at a time"),
            "MAIL" => match path(rest, "FROM:") {
                Some((_, options)) if too_large(options) => {
                    Next::Say("552 5.3.4 This mail is too large")
                }
                Some((from, _)) => {
                    envelope.from = Some(from.to_owned());
                    Next::Say("250 2.1.0 OK")
                }
                None => Next::Say("501 5.1.7 Unreadable sender"),
            },
            "RCPT" if envelope.from.is_none() => Next::Say("503 5.5.1 Say MAIL first"),
            // The answer to a mail is for one app: the sender's server gives it again for the
            // next one (RFC 5321, 4.5.3.1.10).
            "RCPT" if envelope.to.is_some() => Next::Say("452 4.5.3 One recipient at a time"),
            "RCPT" => match path(rest, "TO:") {
                Some((to, _)) => match self.recipient(to) {
                    Ok(found) => {
                        envelope.to = Some(found);
                        Next::Say("250 2.1.5 OK")
                    }
                    Err(answer) => Next::Say(answer),
                },
                None => Next::Say("501 5.1.3 Unreadable recipient"),
            },
            "DATA" if envelope.to.is_none() => Next::Say("503 5.5.1 Say RCPT first"),
            "DATA" => Next::Read,
            "RSET" => {
                envelope.from = None;
                envelope.to = None;
                Next::Say("250 2.0.0 OK")
            }
            "NOOP" => Next::Say("250 2.0.0 OK"),
            "VRFY" => Next::Say("252 2.5.2 Write to it, and see"),
            "QUIT" => Next::End,
            _ => Next::Say("502 5.5.1 Unknown command"),
        }
    }

    /// The app an address names, when it has such a box.
    fn recipient(&self, to: &str) -> Result<(String, HostOf, MailAddress), &'static str> {
        let nobody = "550 5.1.1 There is no such address.";
        let (local, domain) = to.rsplit_once('@').ok_or(nobody)?;
        if !domain.eq_ignore_ascii_case(&self.domain) {
            return Err("550 5.7.1 This server relays no mail.");
        }
        let address = MailAddress::read(local);
        let (app, host) = self.apps.find(&address.app).ok_or(nobody)?;
        let open = host().ok_or("451 4.3.2 This app is being updated.")?;
        let known = address.mailbox.starts_with("r-")
            || open
                .mail_addresses()
                .iter()
                .any(|(name, _)| *name == address.mailbox);
        known.then_some((app, host, address)).ok_or(nobody)
    }

    /// Hands a mail to its app; the answer to its sender's server.
    async fn deliver(&self, envelope: &mut Envelope, ip: IpAddr, raw: Vec<u8>) -> String {
        let (Some(hello), Some(from), Some((app, host, address))) =
            (&envelope.hello, envelope.from.take(), envelope.to.take())
        else {
            return "503 5.5.1 Say RCPT first".to_owned();
        };
        let sender = Sender {
            ip,
            hello,
            from: &from,
        };
        let unreadable = "550 5.6.0 This mail is unreadable.";
        let auth = match self.check.check(&sender, &self.domain, &raw).await {
            Ok(auth) => auth,
            Err(Unchecked::Later) => {
                return "451 4.7.0 The DNS of your domain does not answer.".to_owned();
            }
            Err(Unchecked::Unreadable) => return unreadable.to_owned(),
            Err(Unchecked::Loop) => return "554 5.4.6 This mail goes round in circles.".to_owned(),
        };
        let Some(host) = host() else {
            return "451 4.3.2 This app is being updated.".to_owned();
        };
        let kept = tokio::task::spawn_blocking(move || {
            let mut mail = IncomingMail::read(&raw, address, auth)?;
            mail.envelope_from = Some(from);
            Some(host.receive_mail(&mail).map_err(|e| e.to_string()))
        })
        .await;
        let (event, answer) = match kept {
            Ok(None) => return unreadable.to_owned(),
            Ok(Some(Ok(MailAnswer::Accepted))) => {
                (MailEvent::Received { app }, "250 2.0.0 Kept".to_owned())
            }
            Ok(Some(Ok(MailAnswer::Refused { later, reason }))) => {
                let code = if later { "451 4.7.1" } else { "550 5.7.1" };
                let line: String = reason
                    .chars()
                    .map(|c| if c.is_control() { ' ' } else { c })
                    .collect();
                let answer = format!("{code} {line}");
                (MailEvent::Refused { app, reason }, answer)
            }
            Ok(Some(Err(error))) => (
                MailEvent::Refused { app, reason: error },
                "451 4.3.0 Come back later.".to_owned(),
            ),
            Err(error) => (
                MailEvent::Refused {
                    app,
                    reason: error.to_string(),
                },
                "451 4.3.0 Come back later.".to_owned(),
            ),
        };
        (self.told)(event);
        answer
    }
}

/// One connection of an address, until it ends however it does.
struct Held(Arc<Mutex<HashMap<IpAddr, usize>>>, IpAddr);

impl Drop for Held {
    fn drop(&mut self) {
        let mut from = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(held) = from.get_mut(&self.1) {
            *held = held.saturating_sub(1);
            if *held == 0 {
                from.remove(&self.1);
            }
        }
    }
}

/// The address of `FROM:<a@b> SIZE=1`, and what follows it.
fn path<'a>(rest: &'a str, word: &str) -> Option<(&'a str, &'a str)> {
    let start = rest.get(..word.len())?;
    if !start.eq_ignore_ascii_case(word) {
        return None;
    }
    let rest = rest.get(word.len()..)?.trim_start().strip_prefix('<')?;
    let (address, options) = rest.split_once('>')?;
    // The servers to go through (`@a,@b:c@d`) are of another age: only the address counts.
    let address = match address.strip_prefix('@') {
        Some(route) => route.split_once(':')?.1,
        None => address,
    };
    let plain = !address.chars().any(|c| c.is_control() || c.is_whitespace());
    (plain && address.len() <= 320).then_some((address, options))
}

/// `SIZE=`, as the sender's server announces it.
fn too_large(options: &str) -> bool {
    options
        .split_ascii_whitespace()
        .filter_map(|option| option.split_once('='))
        .filter(|(name, _)| name.eq_ignore_ascii_case("SIZE"))
        .any(|(_, size)| size.parse::<usize>().map_or(true, |size| size > MAIL_BYTES))
}

/// A mail up to its `.`; `None` when it is too large. Only a dot between two whole ends of line
/// (`\r\n`) ends it: a server that takes less reads a second mail, with a sender of its choice,
/// where another saw one.
async fn content<S: AsyncRead + Unpin>(
    stream: &mut BufReader<S>,
) -> std::io::Result<Option<Vec<u8>>> {
    let mut mail = Vec::new();
    let mut thrown = 0_usize;
    let mut fresh = true;
    loop {
        let mut line = Vec::new();
        let mut limited = (&mut *stream).take(64 * 1024);
        let read = limited.read_until(b'\n', &mut line);
        if tokio::time::timeout(SILENCE, read).await?? == 0 {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        if fresh && line == b".\r\n" {
            return Ok((thrown == 0).then_some(mail));
        }
        let kept = match line.strip_prefix(b".") {
            Some(rest) if fresh => rest,
            _ => line.as_slice(),
        };
        fresh = line.ends_with(b"\r\n");
        if thrown > 0 || mail.len() + kept.len() > MAIL_BYTES {
            // Read to its end, to be told, but not for ever.
            mail = Vec::new();
            thrown = thrown.saturating_add(line.len());
            if thrown > MAIL_BYTES {
                return Err(std::io::ErrorKind::FileTooLarge.into());
            }
        } else {
            mail.extend_from_slice(kept);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_a_whole_end_of_line_ends_a_mail() {
        let read = async |text: &str| {
            let mut stream = BufReader::new(text.as_bytes());
            let mail = content(&mut stream).await.map(Option::unwrap);
            (mail.ok(), stream.buffer().to_vec())
        };
        let (mail, rest) = read("Hi\r\n..dot\r\n.\r\nQUIT\r\n").await;
        assert_eq!(mail.unwrap(), b"Hi\r\n.dot\r\n");
        assert_eq!(rest, b"QUIT\r\n");
        // Two mails for a server that takes `\n.\r\n` for an end, or `\r\n.\n`.
        for smuggled in [
            "Hi\n.\r\nMAIL FROM:<a@b.c>\r\n",
            "Hi\r\n.\nMAIL FROM:<a@b.c>\r\n",
        ] {
            let (mail, _) = read(&format!("{smuggled}.\r\n")).await;
            assert!(
                String::from_utf8(mail.unwrap())
                    .unwrap()
                    .contains("MAIL FROM")
            );
        }
        // Cut before its end, it is none.
        assert_eq!(read("Hi\r\n").await.0, None);
    }

    #[test]
    fn an_envelope_is_read_as_servers_write_it() {
        assert_eq!(
            path("FROM:<a@b.fr> SIZE=12", "FROM:"),
            Some(("a@b.fr", " SIZE=12"))
        );
        assert_eq!(path("from: <>", "FROM:"), Some(("", "")));
        assert_eq!(path("TO:<@x.fr,@y.fr:a@b.fr>", "TO:"), Some(("a@b.fr", "")));
        for wrong in [
            "",
            "FROM:a@b.fr",
            "FROM:<a b@c.fr>",
            "TO:<a@b.fr>",
            "FROM:<a@b.fr",
        ] {
            assert_eq!(path(wrong, "FROM:"), None, "{wrong}");
        }
        assert!(too_large(" BODY=8BITMIME size=99999999"));
        assert!(!too_large(" SIZE=26214400"));
    }

    #[test]
    fn a_long_name_has_a_code_in_its_addresses() {
        let domain = "in.acme.test".to_owned();
        let of = |app: &str| mailboxes(Some(&domain), app).unwrap()("support");
        assert_eq!(of("helpdesk"), "support.helpdesk@in.acme.test");
        let long = "a".repeat(60);
        let address = of(&long);
        // The cloud makes the same (`mailCode`).
        assert_eq!(address, format!("support.{}@in.acme.test", code_of(&long)));
        assert_eq!(code_of(&long).len(), 18);
        assert!(mailboxes(None, "helpdesk").is_none());
    }
}
