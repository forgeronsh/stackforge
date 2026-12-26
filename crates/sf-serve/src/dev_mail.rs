//! The mails a developer makes arrive in the app that `stackforge dev` runs, and what becomes of
//! those it sent (`stackforge simulate mail`, `simulate bounce`). Nothing leaves the computer.

use std::sync::Arc;

use axum::Json;
use axum::extract::State;
use axum::http::StatusCode;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde::Deserialize;
use serde_json::{Value, json};
use sf_host::{
    Attachment, Host, IncomingMail, MailAddress, MailAnswer, MailAuth, MailNews, Mailbox,
};

use crate::dev_control::{Control, Refusal, refuse, store};

/// The boxes the app receives mails at.
pub(crate) async fn addresses(State(control): State<Arc<Control>>) -> Result<Json<Value>, Refusal> {
    let list: Vec<Value> = control
        .host()?
        .mail_addresses()
        .into_iter()
        .map(|(name, address)| json!({ "name": name, "address": address }))
        .collect();
    Ok(Json(json!({ "addresses": list })))
}

#[derive(Deserialize)]
pub(crate) struct File {
    filename: String,
    content: String,
}

/// A mail as the developer describes it.
#[derive(Deserialize)]
pub(crate) struct Written {
    to: Option<String>,
    /// The mail of the app it answers.
    reply: Option<String>,
    from: Option<String>,
    subject: Option<String>,
    text: Option<String>,
    #[serde(default)]
    attachments: Vec<File>,
    /// A whole mail (`.eml`), in base64: who wrote it and what it says are its own.
    raw: Option<String>,
    verified: bool,
    #[serde(default)]
    automatic: bool,
}

fn bad(error: impl std::fmt::Display) -> Refusal {
    refuse(StatusCode::BAD_REQUEST, error)
}

/// A mail the app sent here, by its id or `last`.
fn sent(host: &Host, id: &str) -> Result<Value, Refusal> {
    let mut mails = host.outbox().map_err(store)?;
    let found = match id {
        "last" => mails.pop(),
        _ => mails.into_iter().find(|m| m["message_id"] == id),
    };
    found.ok_or_else(|| {
        refuse(
            StatusCode::NOT_FOUND,
            match id {
                "last" => "the app sent no mail yet".to_owned(),
                _ => format!("the app sent no mail `{id}`"),
            },
        )
    })
}

fn at<'a>(mail: &'a Value, pointer: &str) -> &'a str {
    mail.pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

/// Fills what an answer to a mail of the app takes from it, as a mail program would.
fn answering(host: &Host, written: &mut Written, id: &str) -> Result<String, Refusal> {
    let mail = sent(host, id)?;
    let app = at(&mail, "/from/email");
    let to = match at(&mail, "/reply_to/email") {
        "" => app,
        reply_to => reply_to,
    };
    written.to = Some(to.to_owned());
    if written.from.is_none() {
        written.from = Some(at(&mail, "/to/0/email").to_owned());
    }
    if written.subject.is_none() {
        let subject = at(&mail, "/subject");
        let again = subject.starts_with("Re: ");
        written.subject = Some(format!("{}{subject}", if again { "" } else { "Re: " }));
    }
    if let Some(text) = &mut written.text {
        text.push_str(&format!("\n\nOn {}, {app} wrote:\n", at(&mail, "/at")));
        for line in at(&mail, "/text").lines() {
            text.push_str(&format!("> {line}\n"));
        }
    }
    let domain = app.rsplit('@').next().unwrap_or_default();
    Ok(format!("<{}@{domain}>", at(&mail, "/message_id")))
}

/// Hands the app a mail.
pub(crate) async fn receive(
    State(control): State<Arc<Control>>,
    Json(mut written): Json<Written>,
) -> Result<Json<Value>, Refusal> {
    let host = control.host()?;
    let mut headers = Vec::new();
    if let Some(id) = written.reply.take() {
        let id = answering(&host, &mut written, &id)?;
        headers.push(("in-reply-to".to_owned(), id.clone()));
        headers.push(("references".to_owned(), id));
    }
    if written.automatic {
        headers.push(("auto-submitted".to_owned(), "auto-replied".to_owned()));
    }
    let to = written.to.take().unwrap_or_default();
    // Without its domain, the name of a box alone.
    let mut address = MailAddress::read(to.split('@').next().unwrap_or_default());
    if !to.contains('@') && address.mailbox.is_empty() {
        address.mailbox = std::mem::take(&mut address.app);
    }
    let said = if written.verified { "pass" } else { "fail" };
    let auth = MailAuth {
        spf: said.to_owned(),
        dkim: said.to_owned(),
        dmarc: said.to_owned(),
    };
    let mail = match &written.raw {
        Some(raw) => {
            let raw = STANDARD.decode(raw).map_err(bad)?;
            let mut mail = IncomingMail::read(&raw, address, auth)
                .ok_or_else(|| bad("this file is not a mail: it has no sender"))?;
            if let Some(from) = written.from {
                mail.from = mailbox(from);
            }
            mail
        }
        None => typed(written, &to, address, auth, headers)?,
    };
    let answer = host.receive_mail(&mail).map_err(|e| store(e.message))?;
    Ok(Json(match answer {
        MailAnswer::Accepted => json!({ "to": to, "accepted": true }),
        MailAnswer::Refused { later, reason } => {
            json!({ "to": to, "accepted": false, "refused": reason, "later": later })
        }
    }))
}

fn mailbox(email: String) -> Mailbox {
    Mailbox { email, name: None }
}

fn typed(
    written: Written,
    to: &str,
    address: MailAddress,
    auth: MailAuth,
    headers: Vec<(String, String)>,
) -> Result<IncomingMail, Refusal> {
    let mut size = written.text.as_ref().map_or(0, String::len);
    let mut attachments = Vec::new();
    for file in written.attachments {
        let bytes = STANDARD.decode(file.content).map_err(bad)?;
        size += bytes.len();
        attachments.push(Attachment {
            content_type: type_of(&file.filename).to_owned(),
            filename: file.filename,
            bytes,
            inline_id: None,
        });
    }
    let from = written.from.unwrap_or_else(|| "someone@example.com".into());
    Ok(IncomingMail {
        mailbox: address.mailbox,
        tag: address.tag,
        envelope_from: None,
        from: mailbox(from),
        to: vec![mailbox(to.to_owned())],
        cc: Vec::new(),
        reply_to: None,
        subject: written.subject.unwrap_or_default(),
        text: written.text,
        html: None,
        headers,
        auth,
        attachments,
        size,
    })
}

/// The type a mail program gives a file, for those met most.
fn type_of(filename: &str) -> &'static str {
    let extension = filename.rsplit('.').next().unwrap_or_default();
    match extension.to_ascii_lowercase().as_str() {
        "csv" => "text/csv",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "gif" => "image/gif",
        "jpg" | "jpeg" => "image/jpeg",
        "json" => "application/json",
        "pdf" => "application/pdf",
        "png" => "image/png",
        "txt" => "text/plain",
        "webp" => "image/webp",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "zip" => "application/zip",
        _ => "application/octet-stream",
    }
}

/// What the server of a recipient says of a mail of the app.
#[derive(Deserialize)]
pub(crate) struct Told {
    mail: String,
    to: Option<String>,
    reason: Option<String>,
    #[serde(default)]
    complaint: bool,
}

/// Tells the app that a mail of its own came back, or was called spam.
pub(crate) async fn news(
    State(control): State<Arc<Control>>,
    Json(told): Json<Told>,
) -> Result<Json<Value>, Refusal> {
    let host = control.host()?;
    let mail = sent(&host, &told.mail)?;
    let id = at(&mail, "/message_id");
    let (status, reason) = if told.complaint {
        ("complained", None)
    } else {
        ("bounced", Some("550 5.1.1 This address does not exist."))
    };
    let news = MailNews {
        status,
        email: told.to,
        reason: told.reason.or_else(|| reason.map(str::to_owned)),
    };
    let changed = host.mail_news(id, &news).map_err(|e| store(e.message))?;
    if changed == 0 {
        return Err(bad(format!(
            "nothing changes for the mail `{id}`: it already came back, or went to someone else"
        )));
    }
    Ok(Json(
        json!({ "mail": id, "status": status, "recipients": changed }),
    ))
}
