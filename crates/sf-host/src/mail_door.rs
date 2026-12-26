//! The door of an app for mails: what it takes, the addresses it gives, and what a developer
//! makes arrive ([`Host::receive_mail`]).

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sf_core::host::{Actor, ErrorKind, HostError, OpResult, ResourceKind, limits};

use crate::mail::{Attachment, Mailbox};
use crate::mail_in::{
    AUTO_ANSWERS_A_DAY, IncomingMail, MAILS_RECEIVED_A_DAY, MailAnswer, Received, answer_headers,
    file_name,
};
use crate::store::{Rate, ReceivedTrace, text};
use crate::{Host, Integrity, disk, internal, lock, quotas};

/// The whole address of a box of the app (`support`, or `r-…` for the answers to a subject).
pub type Mailboxes = Arc<dyn Fn(&str) -> String + Send + Sync>;

/// Where a mail of the app comes from and where its answers go, when a box of its own is named.
#[derive(Default)]
pub(crate) struct SentFrom {
    pub address: Option<String>,
    pub reply_to: Option<Mailbox>,
}

const RECEIVED: &str = "mail:received";

impl Host {
    /// Receives mails for the app: whoever serves the addresses hands them to
    /// [`Host::receive_mail`].
    pub fn serve_mailboxes(&mut self, address: Mailboxes) {
        self.mailboxes = Some(address);
    }

    /// The boxes the app receives mails at, whole addresses; none on a host that receives none.
    #[must_use]
    pub fn mail_addresses(&self) -> Vec<(String, String)> {
        let Some(address) = &self.mailboxes else {
            return Vec::new();
        };
        self.boxes().map(|b| (b.to_owned(), address(b))).collect()
    }

    fn boxes(&self) -> impl Iterator<Item = &str> {
        self.mail_triggers
            .values()
            .filter(|t| t.receives())
            .map(|t| t.address.as_str())
    }

    /// The whole address of a box; refused when it is none of the manifest's.
    fn mailbox(&self, name: &str) -> Result<String, HostError> {
        let Some(address) = &self.mailboxes else {
            return Err(HostError::new(
                ErrorKind::Unavailable,
                "This host receives no mail.",
            ));
        };
        if !self.boxes().any(|b| b == name) {
            return Err(HostError::new(
                ErrorKind::PreconditionFailed,
                format!(
                    "The app receives no mail at `{name}`: add a trigger `on.mail({{ address: \"{name}\" }})`."
                ),
            ));
        }
        Ok(address(name))
    }

    fn thread_address(&self, name: &str, thread: &str) -> Result<String, HostError> {
        // Refuses a box the app does not have.
        self.mailbox(name)?;
        let secret = lock(&self.store).reply_secret(name, thread)?;
        let address = self.mailboxes.as_ref();
        Ok(address.map_or_else(String::new, |address| address(&format!("r-{secret}"))))
    }

    /// `email.address`: where the answers to a subject of the app are written to.
    pub(crate) fn reply_address(&self, args: &Value) -> OpResult {
        let of = |key: &str| text(args, key).unwrap_or_default();
        Ok(json!({ "address": self.thread_address(of("to"), of("thread"))? }))
    }

    /// A host that receives no mail has one address to send from, and no answer to expect.
    pub(crate) fn sent_from(
        &self,
        args: &Value,
        thread: Option<&str>,
    ) -> Result<SentFrom, HostError> {
        if self.mailboxes.is_none() {
            return Ok(SentFrom::default());
        }
        let asked = text(args, "from");
        let boxes: Vec<&str> = self.boxes().collect();
        let only = match boxes.as_slice() {
            [only] => Some(*only),
            _ => None,
        };
        let reply_to = match (thread, asked.or(only)) {
            (Some(thread), Some(name)) if text(args, "reply_to").is_none() => Some(Mailbox {
                email: self.thread_address(name, thread)?,
                name: None,
            }),
            _ => None,
        };
        Ok(SentFrom {
            address: asked.map(|name| self.mailbox(name)).transpose()?,
            reply_to,
        })
    }

    /// What puts an answer in the conversation of the mail received, and stops two robots.
    pub(crate) fn answer_headers(
        &self,
        id: &str,
        actor: &Actor,
    ) -> Result<Vec<(String, String)>, HostError> {
        let store = lock(&self.store);
        let Some(mail) = store.received(id)? else {
            return Ok(Vec::new());
        };
        let mut headers = answer_headers(mail.message_id.as_deref(), mail.references.as_deref());
        if matches!(actor, Actor::User(_)) {
            return Ok(headers);
        }
        let key = format!("mail:answered:{}", mail.sender);
        let now = self.setup.clock.now();
        if let Rate::Full { retry_after } =
            store.rate_take(&key, AUTO_ANSWERS_A_DAY, 1, quotas::DAY, &now)?
        {
            let mut error = HostError::new(
                ErrorKind::RateLimited,
                format!(
                    "The app already answered {AUTO_ANSWERS_A_DAY} mails of this address by itself today."
                ),
            );
            error.retry_after = u64::try_from(retry_after).ok();
            return Err(error);
        }
        headers.push(("Auto-Submitted".to_owned(), "auto-replied".to_owned()));
        Ok(headers)
    }

    /// Takes a mail for the app, or refuses it. Once accepted it is not lost by a crash: the run
    /// of its trigger is kept.
    ///
    /// # Errors
    /// When it cannot be kept: the sender's server is to try again.
    pub fn receive_mail(&self, mail: &IncomingMail) -> Result<MailAnswer, HostError> {
        let refuse = |later: bool, reason: &str| {
            Ok(MailAnswer::Refused {
                later,
                reason: reason.to_owned(),
            })
        };
        let answered = match mail.mailbox.strip_prefix("r-") {
            Some(secret) => lock(&self.store).replied_to(secret)?,
            None => None,
        };
        let (address, thread) = match &answered {
            Some((address, thread)) => (address.as_str(), Some(thread.as_str())),
            None => (mail.mailbox.as_str(), None),
        };
        let mut triggers = self.mail_triggers.iter();
        let found = triggers.find(|(_, t)| t.receives() && t.address == address);
        let Some((name, trigger)) = found.filter(|_| self.mailboxes.is_some()) else {
            return refuse(false, "There is no such address.");
        };
        if self.integrity() == Integrity::Modified {
            return refuse(true, "This app is paused.");
        }
        let verified = mail.auth.dmarc == "pass";
        let person = verified.then(|| self.setup.people.at(&mail.from.email));
        let person = person.flatten();
        if let Some(reason) = mail.refusal(trigger, verified, person.as_deref(), thread.is_some()) {
            return refuse(false, &reason);
        }
        if trigger.auto_replies == "drop" && mail.is_automatic() {
            return Ok(MailAnswer::Accepted);
        }
        let run_id = disk::random_name().map_err(|e| internal(&e.to_string()))?;
        let id = mail.id().unwrap_or_else(|| format!("rcv_{run_id}"));
        let now = self.setup.clock.now();
        {
            let store = lock(&self.store);
            if store.received(&id)?.is_none()
                && let Rate::Full { .. } =
                    store.rate_take(RECEIVED, MAILS_RECEIVED_A_DAY, 1, quotas::DAY, &now)?
            {
                return refuse(true, "This address received too many mails today.");
            }
        }
        let mut attachments = Vec::new();
        for (i, file) in mail.attachments.iter().enumerate() {
            let filename = file_name(&file.filename, i + 1);
            let key = format!("mail/{id}/{}/{filename}", i + 1);
            let kept = self.keep_attachment(&key, file, &now)?;
            let mut attachment = json!({
                "filename": filename,
                "contentType": file.content_type,
                "size": file.bytes.len(),
                "key": kept.then_some(key),
            });
            if let (Some(fields), Some(inline)) = (attachment.as_object_mut(), &file.inline_id) {
                fields.insert("inlineId".to_owned(), json!(inline));
            }
            attachments.push(attachment);
        }
        let input = mail.to_app(&Received {
            id: &id,
            at: &now,
            address,
            verified,
            thread,
            person: person.as_deref(),
            attachments,
        });
        lock(&self.store).add_received(
            &id,
            &now,
            &ReceivedTrace {
                mailbox: address.to_owned(),
                sender: mail.from.email.to_lowercase(),
                message_id: mail.header("message-id").map(str::to_owned),
                references: mail.header("references").map(str::to_owned),
            },
        )?;
        let run = json!({ "id": run_id, "kind": "mail", "name": name, "key": id, "input": input });
        self.work(|work, now| work.start(&run, now, crate::work::Starter::default()))?;
        Ok(MailAnswer::Accepted)
    }

    /// Keeps a file of a mail among the app's own; false when the app takes no such file.
    fn keep_attachment(&self, key: &str, file: &Attachment, now: &str) -> Result<bool, HostError> {
        let mut resources = self.setup.resources.iter();
        let Some(files) = resources.find(|r| r.kind == ResourceKind::Blob) else {
            return Ok(false);
        };
        let size = u64::try_from(file.bytes.len()).unwrap_or(u64::MAX);
        if let Some(limits) = &files.files
            && limits.check(size, Some(&file.content_type)).is_err()
        {
            return Ok(false);
        }
        match self.room_for_files(size) {
            Ok(()) => {}
            Err(full) if full.kind == ErrorKind::Internal => return Err(full),
            Err(_) => return Ok(false),
        }
        let args = json!({
            "key": key,
            "body": STANDARD.encode(&file.bytes),
            "content_type": file.content_type,
        });
        lock(&self.store).blob("blob.put", &files.name, &args, now, limits::BLOB_BYTES)?;
        Ok(true)
    }
}
