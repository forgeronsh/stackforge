//! Who really wrote a mail that arrives: SPF, DKIM and DMARC, read in the DNS of the sender's
//! domain. Only a mail whose domain vouches for it is taken for a person of the Organization.

use std::net::{IpAddr, SocketAddr};
use std::time::Duration;

use hickory_resolver::config::{
    ConnectionConfig, NameServerConfig, ProtocolConfig, ResolverConfig, ResolverOpts,
};
use mail_auth::dmarc::verify::DmarcParameters;
use mail_auth::spf::verify::SpfParameters;
use mail_auth::{AuthenticatedMessage, DkimResult, DmarcResult, MessageAuthenticator, SpfResult};
use sf_host::MailAuth;

/// The most servers a mail goes through: past it, two of them send it to each other for ever.
const HOPS: usize = 50;
/// The longest the whole check may take: the sender's server waits for its answer.
const CHECK: Duration = Duration::from_secs(45);

/// Who gives a mail to the server.
pub(crate) struct Sender<'a> {
    pub ip: IpAddr,
    /// The name it says it has (`EHLO`).
    pub hello: &'a str,
    /// `MAIL FROM`, empty for a mail that tells of another one.
    pub from: &'a str,
}

/// What stops a mail before anything reads it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Unchecked {
    /// The DNS of its domain does not answer: the same mail may pass later.
    Later,
    Unreadable,
    Loop,
}

pub(crate) struct SenderCheck(MessageAuthenticator);

impl SenderCheck {
    /// Asks `resolver`, or the DNS this machine is set to use.
    pub(crate) fn new(resolver: Option<SocketAddr>) -> Result<Self, String> {
        let made = match resolver {
            None => MessageAuthenticator::new_system_conf(),
            Some(address) => {
                let mut connection = ConnectionConfig::new(ProtocolConfig::Udp);
                connection.port = address.port();
                let server = NameServerConfig::new(address.ip(), true, vec![connection]);
                let config = ResolverConfig::from_parts(None, Vec::new(), vec![server]);
                MessageAuthenticator::new(config, ResolverOpts::default())
            }
        };
        made.map(Self).map_err(|e| e.to_string())
    }

    /// What the domain of the sender shown proves of `raw`, given to the server `here`.
    pub(crate) async fn check(
        &self,
        sender: &Sender<'_>,
        here: &str,
        raw: &[u8],
    ) -> Result<MailAuth, Unchecked> {
        tokio::time::timeout(CHECK, self.check_all(sender, here, raw))
            .await
            .unwrap_or(Err(Unchecked::Later))
    }

    async fn check_all(
        &self,
        sender: &Sender<'_>,
        here: &str,
        raw: &[u8],
    ) -> Result<MailAuth, Unchecked> {
        // A signature of a part of the body (`l=`) lets anyone write the rest: it counts for none.
        let message =
            AuthenticatedMessage::parse_with_opts(raw, None, true).ok_or(Unchecked::Unreadable)?;
        if message.received_headers_count() > HOPS {
            return Err(Unchecked::Loop);
        }
        let dkim = self.0.verify_dkim(&message).await;
        let spf = self
            .0
            .verify_spf(SpfParameters::helo_and_mail_from(
                sender.ip,
                sender.hello,
                here,
                sender.from,
            ))
            .await;
        let domain = match sender.from.rsplit_once('@') {
            Some((_, domain)) => domain,
            None => sender.hello,
        };
        let dmarc = self
            .0
            .verify_dmarc(DmarcParameters::new(&message, &dkim, domain, &spf))
            .await;
        let dmarc = match dmarc.result() {
            DmarcResult::Pass => "pass",
            DmarcResult::Fail(_) => "fail",
            DmarcResult::TempError(_) => return Err(Unchecked::Later),
            DmarcResult::PermError(_) => "permerror",
            _ => "none",
        };
        // One good signature of several is enough.
        let signed = |found: &DkimResult| match found {
            DkimResult::Pass => "pass",
            DkimResult::Neutral(_) => "neutral",
            DkimResult::Fail(_) => "fail",
            DkimResult::PermError(_) => "permerror",
            DkimResult::TempError(_) => "temperror",
            _ => "none",
        };
        let results: Vec<&str> = dkim.iter().map(|one| signed(one.result())).collect();
        let dkim = if results.contains(&"pass") {
            "pass"
        } else {
            results.first().copied().unwrap_or("none")
        };
        let spf = match spf.result() {
            SpfResult::Pass => "pass",
            SpfResult::Fail => "fail",
            SpfResult::SoftFail => "softfail",
            SpfResult::Neutral => "neutral",
            SpfResult::TempError => "temperror",
            SpfResult::PermError => "permerror",
            _ => "none",
        };
        Ok(MailAuth {
            spf: spf.to_owned(),
            dkim: dkim.to_owned(),
            dmarc: dmarc.to_owned(),
        })
    }
}
