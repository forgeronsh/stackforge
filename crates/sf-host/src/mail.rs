//! Mail (P2-07): the op `email.send`. A host of this crate never sends anything: it keeps each
//! mail in its store and, when it has a folder, writes it as an `.eml` file that any mail reader
//! opens. Forgeron Cloud hands mails to the Organization's provider instead. The in-memory host
//! of `@stackforge/testing` does the same, line for line, so both answer the recordings alike.

use std::fmt::Write as _;
use std::path::PathBuf;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, HostError, limits};

use crate::people::People;

/// An address, and the name shown beside it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mailbox {
    pub email: String,
    pub name: Option<String>,
}

impl Mailbox {
    pub(crate) fn read(value: &Value) -> Option<Self> {
        Some(Self {
            email: value.get("email")?.as_str()?.to_owned(),
            name: value.get("name").and_then(Value::as_str).map(str::to_owned),
        })
    }

    pub(crate) fn to_json(&self) -> Value {
        match &self.name {
            Some(name) => json!({ "email": self.email, "name": name }),
            None => json!({ "email": self.email }),
        }
    }

    /// The mailbox as a header writes it: `"Name" <a@b>`, the name encoded when not ASCII.
    fn header(&self) -> String {
        match &self.name {
            Some(name) => format!("{} <{}>", phrase(name), self.email),
            None => self.email.clone(),
        }
    }
}

/// The address a host of this crate sends from; on Forgeron Cloud, the Organization's own.
#[must_use]
pub fn dev_sender(app_id: &str) -> String {
    format!("{app_id}@apps.localhost")
}

/// A file joined to a mail.
#[derive(Debug, Clone)]
pub struct Attachment {
    pub filename: String,
    pub content_type: String,
    pub bytes: Vec<u8>,
    /// Shown inside the HTML (`cid:<id>`) rather than attached.
    pub inline_id: Option<String>,
}

/// A mail the host kept instead of sending it.
#[derive(Debug, Clone)]
pub struct CapturedMail {
    pub message_id: String,
    pub at: String,
    pub from: Mailbox,
    pub to: Vec<Mailbox>,
    pub cc: Vec<Mailbox>,
    pub bcc: Vec<Mailbox>,
    pub reply_to: Option<Mailbox>,
    pub subject: String,
    pub text: Option<String>,
    pub html: Option<String>,
    pub attachments: Vec<Attachment>,
    pub tag: Option<String>,
    /// What puts it in the conversation it answers (`In-Reply-To`, …).
    pub headers: Vec<(String, String)>,
    pub request_id: Option<String>,
    pub actor: Actor,
    /// The `.eml` file, when the host has a folder.
    pub path: Option<PathBuf>,
}

/// Someone a mail goes to: the address, and the person's id when the app gave that instead.
pub(crate) struct Recipient {
    pub email: String,
    pub person: Option<String>,
}

/// What a call asks, before the host gives it an id.
pub(crate) struct Draft {
    pub mail: CapturedMail,
    pub idempotency_key: Option<String>,
    /// The id the SDK drew for it.
    pub id: Option<String>,
    pub thread: Option<String>,
    /// The recipients in order, each with the person the app named.
    pub recipients: Vec<Recipient>,
}

/// Reads the arguments of `email.send` (their form was checked): resolves the people, measures
/// the message.
pub(crate) fn draft(
    args: &Value,
    people: &People,
    app_id: &str,
    at: String,
    request_id: Option<String>,
    actor: Actor,
) -> Result<Draft, HostError> {
    let resolve = |list: Option<&Value>| -> Result<Vec<Mailbox>, HostError> {
        list.and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or_default()
            .iter()
            .map(|item| match item.get("person").and_then(Value::as_str) {
                Some(id) => people.mailbox(id).ok_or_else(|| {
                    HostError::new(
                        ErrorKind::PreconditionFailed,
                        format!("No person `{id}` with an address in this organization."),
                    )
                }),
                None => Mailbox::read(item).ok_or_else(|| malformed("recipient")),
            })
            .collect()
    };
    let text_of = |key: &str| args.get(key).and_then(Value::as_str).map(str::to_owned);
    let mut attachments = Vec::new();
    for item in args
        .get("attachments")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
    {
        let field = |key: &str| item.get(key).and_then(Value::as_str);
        attachments.push(Attachment {
            filename: field("filename").unwrap_or_default().to_owned(),
            content_type: field("content_type").unwrap_or_default().to_owned(),
            bytes: STANDARD
                .decode(field("content").unwrap_or_default())
                .map_err(|_| malformed("attachments"))?,
            inline_id: field("inline_id").map(str::to_owned),
        });
    }
    let mail = CapturedMail {
        message_id: String::new(),
        at,
        from: Mailbox {
            email: dev_sender(app_id),
            name: Some(text_of("from_name").unwrap_or_else(|| app_id.to_owned())),
        },
        to: resolve(args.get("to"))?,
        cc: resolve(args.get("cc"))?,
        bcc: resolve(args.get("bcc"))?,
        reply_to: args.get("reply_to").and_then(Mailbox::read),
        subject: text_of("subject").unwrap_or_default(),
        text: text_of("text"),
        html: text_of("html"),
        attachments,
        tag: text_of("tag"),
        headers: Vec::new(),
        request_id,
        actor,
        path: None,
    };
    let size = mail.subject.len()
        + mail.text.as_ref().map_or(0, String::len)
        + mail.html.as_ref().map_or(0, String::len)
        + mail
            .attachments
            .iter()
            .map(|a| a.bytes.len())
            .sum::<usize>();
    if size > limits::EMAIL_BYTES {
        return Err(HostError::new(
            ErrorKind::TooLarge,
            format!("A mail holds at most {} bytes.", limits::EMAIL_BYTES),
        ));
    }
    let asked = ["to", "cc", "bcc"]
        .into_iter()
        .filter_map(|key| args.get(key).and_then(Value::as_array))
        .flatten();
    let recipients = (mail.to.iter().chain(&mail.cc).chain(&mail.bcc))
        .zip(asked)
        .map(|(mailbox, item)| Recipient {
            email: mailbox.email.clone(),
            person: item
                .get("person")
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
        .collect();
    Ok(Draft {
        recipients,
        id: text_of("id"),
        thread: text_of("thread"),
        mail,
        idempotency_key: text_of("idempotency_key"),
    })
}

fn malformed(at: &str) -> HostError {
    HostError::new(
        ErrorKind::MalformedCall,
        format!("Invalid call to email.send at {at}."),
    )
}

impl CapturedMail {
    /// The mail as JSON, as the store keeps it and the CLI prints it (attachments by size).
    #[must_use]
    pub fn to_json(&self) -> Value {
        let list = |l: &[Mailbox]| l.iter().map(Mailbox::to_json).collect::<Vec<_>>();
        let attachments: Vec<Value> = self
            .attachments
            .iter()
            .map(|a| {
                json!({
                    "filename": a.filename,
                    "content_type": a.content_type,
                    "size": a.bytes.len(),
                    "inline_id": a.inline_id,
                })
            })
            .collect();
        json!({
            "message_id": self.message_id,
            "at": self.at,
            "from": self.from.to_json(),
            "to": list(&self.to),
            "cc": list(&self.cc),
            "bcc": list(&self.bcc),
            "reply_to": self.reply_to.as_ref().map(Mailbox::to_json),
            "subject": self.subject,
            "text": self.text,
            "html": self.html,
            "attachments": attachments,
            "tag": self.tag,
            "request_id": self.request_id,
            "actor": self.actor.to_json(),
        })
    }

    /// The mail as an RFC 5322 message (MIME), for any mail reader. Bcc is kept as a header,
    /// since the file is the sender's copy.
    #[must_use]
    pub fn to_eml(&self) -> String {
        let mut out = String::new();
        let mut header = |name: &str, value: &str| {
            let _infallible = write!(out, "{name}: {value}\r\n");
        };
        let join = |l: &[Mailbox]| l.iter().map(Mailbox::header).collect::<Vec<_>>().join(", ");
        header("From", &self.from.header());
        header("To", &join(&self.to));
        if !self.cc.is_empty() {
            header("Cc", &join(&self.cc));
        }
        if !self.bcc.is_empty() {
            header("Bcc", &join(&self.bcc));
        }
        if let Some(reply_to) = &self.reply_to {
            header("Reply-To", &reply_to.header());
        }
        header("Subject", &encode_word(&self.subject));
        if let Some(date) = rfc2822(&self.at) {
            header("Date", &date);
        }
        let domain = self.from.email.rsplit('@').next().unwrap_or("localhost");
        header("Message-ID", &format!("<{}@{domain}>", self.message_id));
        if let Some(tag) = &self.tag {
            header("X-Stackforge-Tag", &encode_word(tag));
        }
        for (name, value) in &self.headers {
            header(name, value);
        }
        header("MIME-Version", "1.0");
        let boundary = format!("sf-mixed-{}", self.message_id);
        header(
            "Content-Type",
            &format!("multipart/mixed; boundary=\"{boundary}\""),
        );
        out.push_str("\r\n");
        let _infallible = write!(out, "--{boundary}\r\n");
        out.push_str(&self.body_part());
        for attachment in &self.attachments {
            let _infallible = write!(out, "--{boundary}\r\n");
            let disposition = if attachment.inline_id.is_some() {
                "inline"
            } else {
                "attachment"
            };
            // Nothing an app gives may end the header it is written in.
            let plain = |text: &str| text.replace(|c: char| c.is_control() || c == '"', "");
            let name = encode_word(&plain(&attachment.filename));
            let _infallible = write!(
                out,
                "Content-Type: {}; name=\"{name}\"\r\nContent-Disposition: {disposition}; filename=\"{name}\"\r\nContent-Transfer-Encoding: base64\r\n",
                plain(&attachment.content_type)
            );
            if let Some(id) = &attachment.inline_id {
                let _infallible = write!(out, "Content-ID: <{}>\r\n", plain(id));
            }
            out.push_str("\r\n");
            out.push_str(&wrapped_base64(&attachment.bytes));
        }
        let _infallible = write!(out, "--{boundary}--\r\n");
        out
    }

    fn body_part(&self) -> String {
        let part = |kind: &str, body: &str| {
            format!(
                "Content-Type: text/{kind}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n{}",
                wrapped_base64(body.as_bytes())
            )
        };
        match (&self.text, &self.html) {
            (Some(text), Some(html)) => {
                let boundary = format!("sf-alt-{}", self.message_id);
                format!(
                    "Content-Type: multipart/alternative; boundary=\"{boundary}\"\r\n\r\n--{boundary}\r\n{}--{boundary}\r\n{}--{boundary}--\r\n",
                    part("plain", text),
                    part("html", html)
                )
            }
            (None, Some(html)) => part("html", html),
            (text, None) => part("plain", text.as_deref().unwrap_or_default()),
        }
    }
}

fn wrapped_base64(bytes: &[u8]) -> String {
    let encoded = STANDARD.encode(bytes);
    let mut out = String::with_capacity(encoded.len() + encoded.len() / 38 + 2);
    let mut rest = encoded.as_str();
    while !rest.is_empty() {
        let (line, tail) = rest.split_at(rest.len().min(76));
        out.push_str(line);
        out.push_str("\r\n");
        rest = tail;
    }
    out
}

/// A header value as is when it is plain ASCII, else an RFC 2047 encoded word.
fn encode_word(text: &str) -> String {
    if text.chars().all(|c| c.is_ascii() && !c.is_ascii_control()) {
        text.to_owned()
    } else {
        format!("=?utf-8?B?{}?=", STANDARD.encode(text.as_bytes()))
    }
}

/// A display name: quoted when plain ASCII, encoded otherwise.
fn phrase(name: &str) -> String {
    if name.chars().all(|c| c.is_ascii() && !c.is_ascii_control()) {
        format!("\"{}\"", name.replace(['"', '\\'], ""))
    } else {
        encode_word(name)
    }
}

fn rfc2822(at: &str) -> Option<String> {
    let at: jiff::Timestamp = at.parse().ok()?;
    jiff::fmt::rfc2822::DateTimePrinter::new()
        .timestamp_to_string(&at)
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> CapturedMail {
        let args = json!({
            "to": [{ "person": "usr_42" }],
            "cc": [{ "email": "jeanne@moreau.fr", "name": "Jeanne Moreau" }],
            "subject": "Réunion à 10 h",
            "text": "Bonjour",
            "html": "<p>Bonjour</p>",
            "attachments": [{ "filename": "a.txt", "content_type": "text/plain", "content": "aGk=" }],
            "tag": "invitation",
        });
        let mut draft = draft(
            &args,
            &People::Local,
            "moreau.crm",
            "2026-12-17T09:00:00Z".into(),
            Some("req_1".into()),
            Actor::None,
        )
        .unwrap()
        .mail;
        draft.message_id = "eml_0001".into();
        draft
    }

    #[test]
    fn writes_a_message_a_reader_opens() {
        let eml = sample().to_eml();
        assert!(eml.contains("From: \"moreau.crm\" <moreau.crm@apps.localhost>\r\n"));
        assert!(eml.contains("To: \"usr_42\" <usr_42@people.localhost>\r\n"));
        assert!(eml.contains("Subject: =?utf-8?B?"));
        assert!(eml.contains("Date: Thu, 17 Dec 2026 09:00:00 "), "{eml}");
        assert!(eml.contains("multipart/alternative"));
        assert!(eml.contains("filename=\"a.txt\""));
        assert!(eml.ends_with("--sf-mixed-eml_0001--\r\n"));
    }

    #[test]
    fn an_app_cannot_write_headers_of_its_own() {
        let mut mail = sample();
        mail.tag = Some("a\r\nBcc: x@y.z".into());
        for attachment in &mut mail.attachments {
            attachment.filename = "a\r\nX-Evil: 1.txt".into();
            attachment.content_type = "text/plain\r\nX-Evil: 1".into();
        }
        let eml = mail.to_eml();
        assert!(!eml.contains("\r\nX-Evil"), "{eml}");
        assert!(!eml.contains("\r\nBcc"), "{eml}");
    }

    #[test]
    fn refuses_an_unknown_person_and_a_mail_too_large() {
        let people = People::Listed(crate::people::Directory::default());
        let args = json!({ "to": [{ "person": "usr_x" }], "subject": "s", "text": "t" });
        let error = draft(&args, &people, "a.b", String::new(), None, Actor::None)
            .err()
            .map(|e| e.kind);
        assert_eq!(error, Some(ErrorKind::PreconditionFailed));
        let big = "x".repeat(limits::EMAIL_BYTES);
        let args = json!({ "to": [{ "email": "a@b.fr" }], "subject": "s", "text": big });
        let error = draft(&args, &people, "a.b", String::new(), None, Actor::None)
            .err()
            .map(|e| e.kind);
        assert_eq!(error, Some(ErrorKind::TooLarge));
    }
}
