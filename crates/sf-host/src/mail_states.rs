//! What becomes of a mail, recipient by recipient: the same as `mail-states.ts` of
//! `@stackforge/host-core`, so that both hosts answer the recordings alike.

use serde::Deserialize;
use serde_json::{Value, json};

/// A trigger of mails, as the manifest has it (`mail`).
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct MailTrigger {
    /// `status`, what became of a mail sent; or `received`.
    pub on: String,
    /// The ends it wants: `delivered`, `bounced`, `complained`, `blocked`, `failed`.
    pub status: Vec<String>,
    /// The mails sent with this tag alone; all of them when absent.
    pub tag: Option<String>,
    /// Where it receives: the part of the address that is its own.
    pub address: String,
    /// Who may write: `anyone`, the `members` of the Organization, or the `domains` listed.
    pub from: String,
    pub domains: Vec<String>,
    /// A mail whose sender is not proven: `flag` or `reject`.
    pub unverified: String,
    /// The mails nobody wrote: `drop` or `deliver`.
    pub auto_replies: String,
    pub max_bytes: usize,
}

impl Default for MailTrigger {
    /// As the manifest's schema fills what is not said.
    fn default() -> Self {
        Self {
            on: String::new(),
            status: Vec::new(),
            tag: None,
            address: String::new(),
            from: "anyone".to_owned(),
            domains: Vec::new(),
            unverified: "flag".to_owned(),
            auto_replies: "drop".to_owned(),
            max_bytes: 10_000_000,
        }
    }
}

impl MailTrigger {
    pub(crate) fn receives(&self) -> bool {
        self.on == "received"
    }

    pub(crate) fn wants(&self, change: &MailChange) -> bool {
        self.on == "status"
            && self.status.iter().any(|s| s == change.status)
            && self
                .tag
                .as_ref()
                .is_none_or(|tag| change.tag.as_ref() == Some(tag))
    }
}

/// What news change for one recipient of a mail, not noted yet.
#[derive(Debug)]
pub(crate) struct MailChange {
    /// The recipient in the table of the store.
    pub row: i64,
    pub mail: String,
    pub tag: Option<String>,
    pub thread: Option<String>,
    pub email: String,
    pub person: Option<String>,
    pub status: &'static str,
    pub reason: Option<String>,
    pub at: String,
}

impl MailChange {
    /// What the trigger gets. The address of a person stays unknown to the app.
    pub(crate) fn input(&self) -> Value {
        json!({
            "id": self.mail,
            "tag": self.tag,
            "thread": self.thread,
            "recipient": match &self.person {
                Some(person) => json!({ "person": person }),
                None => json!({ "email": self.email }),
            },
            "status": self.status,
            "reason": self.reason,
            "at": self.at,
        })
    }

    /// The same news again start nothing.
    pub(crate) fn key(&self) -> String {
        format!("{}:{}:{}", self.mail, self.row, self.status)
    }
}

/// What the provider says of a mail that left.
#[derive(Debug, Clone, Default)]
pub struct MailNews {
    /// `sent`, `delayed`, `delivered`, `failed`, `bounced`, `complained`.
    pub status: &'static str,
    /// The recipient concerned; all of them when absent.
    pub email: Option<String>,
    /// What the recipient's server or the provider said.
    pub reason: Option<String>,
}

/// How far along a status is.
fn stage(status: &str) -> u8 {
    match status {
        "sent" | "delayed" => 1,
        "delivered" => 2,
        "failed" | "blocked" | "bounced" => 3,
        "complained" => 4,
        _ => 0,
    }
}

/// News come late, twice and out of order: one never takes a mail back. A complaint comes after
/// a delivery; `sent` and `delayed` may follow each other.
pub(crate) fn moves(from: &str, to: &str) -> bool {
    let (a, b) = (stage(from), stage(to));
    from != to && b >= a && !(a == 3 && b == 3)
}

/// Most in need of attention first: the status shown for a mail of several recipients.
const ATTENTION: [&str; 9] = [
    "complained",
    "bounced",
    "failed",
    "blocked",
    "delayed",
    "queued",
    "captured",
    "sent",
    "delivered",
];

pub(crate) fn overall(all: &[String]) -> &'static str {
    ATTENTION
        .into_iter()
        .find(|status| all.iter().any(|s| s == status))
        .unwrap_or("queued")
}

/// `text` without `address`, whatever its case: a server quotes it in what it answers, and a
/// person's stays unknown to the app.
pub(crate) fn without_address(text: &str, address: &str) -> String {
    let (lower, address) = (text.to_ascii_lowercase(), address.to_ascii_lowercase());
    if address.is_empty() {
        return text.to_owned();
    }
    let mut out = String::new();
    let mut at = 0;
    // Lower case in ASCII keeps every byte at its place.
    for (found, _) in lower.match_indices(&address) {
        out.push_str(text.get(at..found).unwrap_or_default());
        out.push_str("their address");
        at = found.saturating_add(address.len());
    }
    out.push_str(text.get(at..).unwrap_or_default());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn news_never_take_a_mail_back() {
        assert!(moves("queued", "sent"));
        assert!(moves("sent", "delayed"));
        assert!(moves("delayed", "sent"));
        assert!(moves("delivered", "complained"));
        assert!(!moves("bounced", "delivered"));
        assert!(!moves("bounced", "failed"));
        assert!(!moves("sent", "sent"));
    }

    #[test]
    fn an_answer_is_told_without_the_address() {
        assert_eq!(
            without_address("550 <Ada@Acme.fr> unknown: ada@acme.fr é", "ada@acme.FR"),
            "550 <their address> unknown: their address é"
        );
    }
}
