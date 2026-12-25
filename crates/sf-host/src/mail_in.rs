//! A mail received at an address of an app: who may write, and what its trigger is given. The
//! same as `mail-in.ts` of `@stackforge/host-core`.

use std::sync::LazyLock;

use mail_parser::{AddressList, HeaderForm, MessageParser};
use regex::Regex;
use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};

use crate::mail::{Attachment, Mailbox};
use crate::mail_states::MailTrigger;
use crate::mail_text::{reply_of, safe_html, text_of_html};

/// What the sender's domain proved, in the words of `Authentication-Results`: `pass`, `fail`, …
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailAuth {
    pub spf: String,
    pub dkim: String,
    pub dmarc: String,
}

/// A mail as the host's door read it, before anything is decided.
#[derive(Debug, Clone)]
pub struct IncomingMail {
    /// The part of the address that names what is written to: `support`, or `r-…`.
    pub mailbox: String,
    /// What followed `+` in the address.
    pub tag: Option<String>,
    /// The sender the server gave (`MAIL FROM`); empty for a mail that tells of another one.
    pub envelope_from: Option<String>,
    pub from: Mailbox,
    pub to: Vec<Mailbox>,
    pub cc: Vec<Mailbox>,
    pub reply_to: Option<Mailbox>,
    pub subject: String,
    pub text: Option<String>,
    pub html: Option<String>,
    /// By lowercase name, each once.
    pub headers: Vec<(String, String)>,
    pub auth: MailAuth,
    pub attachments: Vec<Attachment>,
    /// The bytes of the whole mail, as it came.
    pub size: usize,
}

/// What the part before the `@` says.
#[derive(Debug, PartialEq, Eq)]
pub struct MailAddress {
    pub mailbox: String,
    pub app: String,
    pub tag: Option<String>,
}

impl MailAddress {
    /// `support.helpdesk-moreau+paris` is the box `support` of `helpdesk-moreau`, with the tag
    /// `paris`. Without a dot, no box: the address an app sends from.
    #[must_use]
    pub fn read(local: &str) -> Self {
        let (name, tag) = match local.split_once('+') {
            Some((name, tag)) => (name, Some(tag.chars().take(200).collect())),
            None => (local, None),
        };
        let (mailbox, app) = name.split_once('.').unwrap_or(("", name));
        Self {
            mailbox: mailbox.to_lowercase(),
            app: app.to_lowercase(),
            tag,
        }
    }
}

/// What the sender's server is told.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MailAnswer {
    /// It is kept, or dropped on purpose.
    Accepted,
    /// For good, or `later` when the same mail may pass then.
    Refused { later: bool, reason: String },
}

/// Mails an app may receive in a day: past it, the sender's server is asked to come back.
pub(crate) const MAILS_RECEIVED_A_DAY: i64 = 1000;
/// What an app may answer by itself to one address in a day: two robots must not write for ever.
pub(crate) const AUTO_ANSWERS_A_DAY: i64 = 20;

/// The bytes of text and of HTML handed over; what is longer is cut.
const TEXT_BYTES: usize = 262_144;
const HTML_BYTES: usize = 524_288;
const HEADERS: usize = 100;
const HEADER_CHARS: usize = 2000;

impl IncomingMail {
    /// Reads a mail as it goes between servers, written to `address`. `None` when it is none.
    #[must_use]
    pub fn read(raw: &[u8], address: MailAddress, auth: MailAuth) -> Option<Self> {
        let message = MessageParser::new().parse(raw)?;
        // With two senders, a reader could show another than the one the domain was checked for.
        let is_from = |name: &str| name.trim().eq_ignore_ascii_case("from");
        if message
            .headers()
            .iter()
            .filter(|h| is_from(h.raw_name()))
            .count()
            > 1
        {
            return None;
        }
        let list = |all: Option<AddressList<'_>>| -> Vec<Mailbox> {
            all.iter()
                .flat_map(AddressList::mailboxes)
                .filter_map(|one| {
                    Some(Mailbox {
                        email: one.address()?.to_owned(),
                        name: one.name().map(str::to_owned),
                    })
                })
                .collect()
        };
        let mut headers: Vec<(String, String)> = Vec::new();
        for header in message.headers().iter() {
            let name = header.raw_name().trim().to_lowercase();
            if !headers.iter().any(|(n, _)| *n == name) {
                let value = header.parse_as(HeaderForm::Raw);
                headers.push((name, unfolded(value.value().as_text().unwrap_or_default())));
            }
        }
        // A mail with HTML alone has no text: the parser would make one of it.
        let body = |html: bool| -> Option<String> {
            let parts: Vec<String> = if html {
                message.html_body().collect::<Vec<_>>()
            } else {
                message.text_body().collect()
            }
            .iter()
            .filter(|part| part.is_text() && part.is_content_type("text", "html") == html)
            .filter_map(|part| part.text().map(std::borrow::Cow::into_owned))
            .collect();
            (!parts.is_empty()).then(|| parts.join("\n").replace("\r\n", "\n"))
        };
        // An image between the texts is a body for the parser, and a file here.
        let files: Vec<_> = message
            .attachments()
            .chain(message.text_body().filter(|part| !part.is_text()))
            .chain(message.html_body().filter(|part| !part.is_text()))
            .map(|part| part.id())
            .collect();
        let attachments = message
            .parts()
            .filter(|part| files.contains(&part.id()))
            .map(|part| Attachment {
                filename: part.attachment_name().unwrap_or_default().to_owned(),
                content_type: part.content_type().map_or_else(
                    || "application/octet-stream".to_owned(),
                    |t| format!("{}/{}", t.ctype(), t.subtype().unwrap_or("octet-stream")),
                ),
                bytes: part.decoded().into_owned(),
                inline_id: part
                    .content_id()
                    .map(|id| id.trim_matches(['<', '>']).to_owned()),
            })
            .collect();
        Some(Self {
            mailbox: address.mailbox,
            tag: address.tag,
            envelope_from: None,
            from: list(message.from()).into_iter().next()?,
            to: list(message.to()),
            cc: list(message.cc()),
            reply_to: list(message.reply_to()).into_iter().next(),
            subject: message.subject().unwrap_or_default().to_owned(),
            text: body(false),
            html: body(true),
            headers,
            auth,
            attachments,
            size: raw.len(),
        })
    }

    pub(crate) fn header(&self, name: &str) -> Option<&str> {
        let (_, value) = self.headers.iter().find(|(n, _)| n == name)?;
        Some(value.trim()).filter(|value| !value.is_empty())
    }

    /// Absence messages, mailing robots, and mails that tell of a mail: nobody wrote them.
    pub(crate) fn is_automatic(&self) -> bool {
        let first_word = |name: &str| -> Option<String> {
            let value = self.header(name)?.to_ascii_lowercase();
            let word = value.split(|c: char| !c.is_ascii_alphanumeric() && c != '_');
            word.map(str::to_owned).next()
        };
        self.envelope_from.as_deref() == Some("")
            || first_word("auto-submitted").is_some_and(|word| word != "no")
            || first_word("precedence")
                .is_some_and(|word| ["bulk", "junk", "list", "auto_reply"].contains(&word.as_str()))
            || ["x-autoreply", "x-autorespond"]
                .iter()
                .any(|name| self.headers.iter().any(|(n, _)| n == name))
    }

    /// The same mail sent again has the same id; `None` for one that names itself in no way.
    pub(crate) fn id(&self) -> Option<String> {
        let parts = json!([
            self.mailbox,
            self.tag,
            self.from.email.to_lowercase(),
            self.header("message-id")?
        ]);
        let hash = crate::hex(&Sha256::digest(parts.to_string()));
        Some(format!("rcv_{}", hash.get(..32)?))
    }

    /// Why this sender may not write there, or `None`. An answer to a mail of the app
    /// (`answered`) came by an address only its recipients know: who may write first is not
    /// asked again.
    pub(crate) fn refusal(
        &self,
        trigger: &MailTrigger,
        verified: bool,
        person: Option<&str>,
        answered: bool,
    ) -> Option<String> {
        if self.size > trigger.max_bytes {
            return Some(format!(
                "This address takes mails of at most {} bytes.",
                trigger.max_bytes
            ));
        }
        if trigger.unverified == "reject" && !verified {
            return Some(
                "This address takes mails only from senders whose domain proves them (DMARC)."
                    .to_owned(),
            );
        }
        let from = self.from.email.to_lowercase();
        let domain = from.rsplit('@').next().unwrap_or_default();
        let allowed = answered
            || match trigger.from.as_str() {
                "anyone" => true,
                "members" => person.is_some(),
                _ => trigger.domains.iter().any(|d| {
                    domain
                        .strip_suffix(d.as_str())
                        .is_some_and(|before| before.is_empty() || before.ends_with('.'))
                }),
            };
        (!allowed).then(|| "This address does not take mails from you.".to_owned())
    }

    /// The mail as the app reads it (`ReceivedMail` of the SDK).
    pub(crate) fn to_app(&self, is: &Received<'_>) -> Value {
        let html = self
            .html
            .as_ref()
            .map(|html| safe_html(cut(html, HTML_BYTES)));
        let words = match (&self.text, &html) {
            (Some(text), _) if !text.trim().is_empty() => text.clone(),
            (_, Some(html)) => text_of_html(html),
            _ => String::new(),
        };
        let text = cut(&words, TEXT_BYTES);
        let list = |all: &[Mailbox]| -> Vec<Value> {
            all.iter().take(100).map(Mailbox::to_json).collect()
        };
        let headers: Map<String, Value> = self
            .headers
            .iter()
            .take(HEADERS)
            .map(|(name, value)| {
                let value: String = value.chars().take(HEADER_CHARS).collect();
                (name.clone(), value.into())
            })
            .collect();
        let mut mail = json!({
            "id": is.id,
            "receivedAt": is.at,
            "address": is.address,
            "verified": is.verified,
            "from": self.from.to_json(),
            "auth": {
                "spf": self.auth.spf,
                "dkim": self.auth.dkim,
                "dmarc": self.auth.dmarc,
            },
            "to": list(&self.to),
            "cc": list(&self.cc),
            "subject": self.subject.chars().take(998).collect::<String>(),
            "text": text,
            "reply": reply_of(text),
            "attachments": is.attachments,
            "headers": headers,
        });
        let given = [
            ("tag", self.tag.clone().map(Value::from)),
            ("thread", is.thread.map(Value::from)),
            ("person", is.person.map(Value::from)),
            ("replyTo", self.reply_to.as_ref().map(Mailbox::to_json)),
            ("html", html.map(Value::from)),
            ("messageId", self.header("message-id").map(Value::from)),
        ];
        if let Some(fields) = mail.as_object_mut() {
            for (key, value) in given {
                if let Some(value) = value {
                    fields.insert(key.to_owned(), value);
                }
            }
        }
        mail
    }
}

/// What the host found out of a mail.
pub(crate) struct Received<'a> {
    pub id: &'a str,
    pub at: &'a str,
    pub address: &'a str,
    pub verified: bool,
    pub thread: Option<&'a str>,
    pub person: Option<&'a str>,
    pub attachments: Vec<Value>,
}

/// What a header says on several lines, on one.
fn unfolded(value: &str) -> String {
    value.lines().map(str::trim).collect::<Vec<_>>().join(" ")
}

/// The start of `text`, of at most `bytes` bytes.
fn cut(text: &str, bytes: usize) -> &str {
    let mut end = bytes.min(text.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.get(..end).unwrap_or_default()
}

/// A file name with nothing that means a folder, a drive or a command.
pub(crate) fn file_name(given: &str, n: usize) -> String {
    let mut name = String::new();
    for c in given.chars() {
        if !c.is_control() && !r#"/\:*?"<>|"#.contains(c) {
            name.push(c);
        } else if !name.ends_with('\u{0}') {
            name.push('\u{0}');
        }
    }
    let name = name.replace('\u{0}', "-");
    let name: String = name
        .trim()
        .trim_start_matches('.')
        .chars()
        .take(120)
        .collect();
    if name.is_empty() {
        format!("attachment-{n}")
    } else {
        name
    }
}

static NAMED: LazyLock<Option<Regex>> = LazyLock::new(|| Regex::new(r"<[^\s<>]{1,900}>").ok());

/// What puts an answer in the conversation of the mail received.
pub(crate) fn answer_headers(
    message_id: Option<&str>,
    references: Option<&str>,
) -> Vec<(String, String)> {
    let Some(named) = NAMED.as_ref() else {
        return Vec::new();
    };
    let whole = |id: &&str| named.find(id).is_some_and(|m| m.as_str() == *id);
    let Some(id) = message_id.filter(whole) else {
        return Vec::new();
    };
    let before: Vec<&str> = named
        .find_iter(references.unwrap_or_default())
        .map(|m| m.as_str())
        .collect();
    // The first, which started the conversation, then the last ten.
    let mut all: Vec<&str> = before
        .iter()
        .enumerate()
        .filter(|(i, _)| *i == 0 || i + 10 >= before.len())
        .map(|(_, id)| *id)
        .collect();
    all.push(id);
    while all.len() > 1 && all.join(" ").len() > 1900 {
        all.remove(0);
    }
    vec![
        ("In-Reply-To".to_owned(), id.to_owned()),
        ("References".to_owned(), all.join(" ")),
    ]
}

#[cfg(test)]
mod tests {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD as BASE64;

    use super::*;

    const RAW: &str = "Return-Path: <lea@client.fr>\r\n\
        From: =?utf-8?Q?L=C3=A9a_Martin?= <Lea@client.fr>\r\n\
        To: support.helpdesk-moreau+paris@forgeron.run, \"B, C\" <b@c.fr>\r\n\
        Cc: Team: d@e.fr, f@g.fr;\r\n\
        Subject: =?iso-8859-1?Q?Panne_d'imprim=E9?=\r\n\
        Message-ID: <1@client.fr>\r\n\
        References: <a@b.fr>\r\n\t<c@d.fr>\r\n\
        X-Long: one\r\n  two\r\n\
        MIME-Version: 1.0\r\n\
        Content-Type: multipart/mixed; boundary=m\r\n\r\n\
        --m\r\nContent-Type: multipart/alternative; boundary=a\r\n\r\n\
        --a\r\nContent-Type: text/plain; charset=iso-8859-1\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n\
        Plus d'encre =E0 l'atelier.\r\n\
        --a\r\nContent-Type: text/html; charset=utf-8\r\n\r\n\
        <p onclick=x()>Plus d'encre</p>\r\n\
        --a--\r\n\
        --m\r\nContent-Type: application/pdf; name=\"a.pdf\"\r\nContent-Disposition: attachment; filename=\"a.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\n\
        aGk=\r\n--m--\r\n";

    fn auth() -> MailAuth {
        let pass = || "pass".to_owned();
        MailAuth {
            spf: pass(),
            dkim: pass(),
            dmarc: pass(),
        }
    }

    #[test]
    fn reads_a_mail_as_it_goes_between_servers() {
        let address = MailAddress::read("Support.helpdesk-moreau+paris+2");
        assert_eq!(address.app, "helpdesk-moreau");
        let mail = IncomingMail::read(RAW.as_bytes(), address, auth()).unwrap();
        assert_eq!(mail.mailbox, "support");
        assert_eq!(mail.tag.as_deref(), Some("paris+2"));
        assert_eq!(mail.from.name.as_deref(), Some("Léa Martin"));
        assert_eq!(mail.to.len(), 2);
        assert_eq!(mail.cc.len(), 2);
        assert_eq!(mail.subject, "Panne d'imprimé");
        assert_eq!(
            mail.text.as_deref().map(str::trim),
            Some("Plus d'encre à l'atelier.")
        );
        assert_eq!(
            mail.html.as_deref().map(str::trim),
            Some("<p onclick=x()>Plus d'encre</p>")
        );
        assert_eq!(mail.header("x-long"), Some("one two"));
        assert_eq!(mail.header("message-id"), Some("<1@client.fr>"));
        assert_eq!(mail.header("references"), Some("<a@b.fr> <c@d.fr>"));
        let file = mail.attachments.first().unwrap();
        assert_eq!(
            (file.filename.as_str(), file.bytes.as_slice()),
            ("a.pdf", &b"hi"[..])
        );
        assert_eq!(file.content_type, "application/pdf");
        assert!(!mail.is_automatic());
    }

    /// `readMail` of `@stackforge/host-core` reads the same ones.
    #[test]
    fn reads_the_shared_mails() {
        let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/mail-raw/");
        let file = |name: &str| std::fs::read_to_string(format!("{folder}{name}")).unwrap();
        let cases: Value = serde_json::from_str(&file("cases.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let (name, expected) = (case["file"].as_str().unwrap(), &case["mail"]);
            // The repository keeps LF alone.
            let raw = file(name).replace('\n', "\r\n");
            let mail = IncomingMail::read(raw.as_bytes(), MailAddress::read("a.b"), auth());
            let Some(mail) = mail else {
                assert!(expected.is_null(), "{name}");
                continue;
            };
            let list = |all: &[Mailbox]| all.iter().map(Mailbox::to_json).collect::<Vec<_>>();
            let attachments: Vec<Value> = mail
                .attachments
                .iter()
                .map(|f| {
                    json!({
                        "filename": Some(&f.filename).filter(|n| !n.is_empty()),
                        "content_type": f.content_type,
                        "content": BASE64.encode(&f.bytes),
                        "inline_id": f.inline_id,
                    })
                })
                .collect();
            let read = json!({
                "from": mail.from.to_json(),
                "to": list(&mail.to),
                "cc": list(&mail.cc),
                "reply_to": mail.reply_to.as_ref().map(Mailbox::to_json),
                "subject": mail.subject,
                "text": mail.text.as_deref().map(str::trim),
                "html": mail.html.as_deref().map(str::trim),
                "headers": expected["headers"],
                "attachments": attachments,
            });
            assert_eq!(&read, expected, "{name}");
            for (header, value) in expected["headers"].as_object().unwrap() {
                assert_eq!(mail.header(header), value.as_str(), "{name}: {header}");
            }
        }
    }

    #[test]
    fn a_mail_of_html_alone_has_no_text() {
        let raw = "From: a@b.fr\r\nContent-Type: text/html\r\n\r\n<p>Hi</p>";
        let mail = IncomingMail::read(raw.as_bytes(), MailAddress::read("a.b"), auth()).unwrap();
        assert_eq!((mail.text, mail.html.as_deref()), (None, Some("<p>Hi</p>")));
        assert!(IncomingMail::read(b"\r\nno sender", MailAddress::read("a.b"), auth()).is_none());
    }

    #[test]
    fn a_file_name_stays_in_its_folder() {
        assert_eq!(file_name("../../etc/pass\u{0}wd", 1), "-..-etc-pass-wd");
        assert_eq!(file_name("...", 2), "attachment-2");
        assert_eq!(file_name("Facture été.pdf", 1), "Facture été.pdf");
    }

    #[test]
    fn an_answer_goes_on_with_the_conversation() {
        let many: String = (0..20).map(|n| format!("<{n}@a.fr> ")).collect();
        let headers = answer_headers(Some("<x@a.fr>"), Some(&many));
        let references = &headers[1].1;
        assert!(
            references.starts_with("<0@a.fr> <10@a.fr> "),
            "{references}"
        );
        assert!(references.ends_with("<19@a.fr> <x@a.fr>"), "{references}");
        assert!(answer_headers(Some("<x@a.fr>\r\nBcc: a"), None).is_empty());
    }
}
