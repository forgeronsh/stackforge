//! The inbox each person has in the Organization, across its apps (`notification.send`): what the
//! apps left there, newest first, until the person has read it. Forgeron Cloud keeps the same
//! table with the same bounds (`packages/provider-cloudflare/src/org.ts`).

use rusqlite::{OptionalExtension as _, params};
use serde_json::Value;

use crate::store::{MemberError, Members};

/// An inbox keeps this many notifications, the newest.
pub const INBOX_KEPT: i64 = 500;
/// Notifications per page.
pub const INBOX_PAGE: usize = 50;

/// What an app tells a person.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Notice<'a> {
    /// The app, by its label.
    pub app: &'a str,
    pub person: &'a str,
    pub title: &'a str,
    pub body: Option<&'a str>,
    /// A path of the app.
    pub link: Option<&'a str>,
    pub tag: Option<&'a str>,
    /// The message it tells: its mail leaves only if this stays unread.
    pub message: Option<&'a str>,
}

/// When the mails of the messages leave, as one person or an admin chose.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailRule {
    /// By an admin, over what the person chose.
    pub imposed: bool,
    /// The app, by its label; `None` for every app.
    pub app: Option<String>,
    /// Its message; `None` for every one.
    pub message: Option<String>,
    /// `wait`, `now` or `never`.
    pub mail: String,
}

/// A notification of an inbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoticeRow {
    pub id: i64,
    pub app: String,
    pub title: String,
    pub body: Option<String>,
    pub link: Option<String>,
    pub created: i64,
    pub read: bool,
}

/// A page of an inbox, newest first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboxPage {
    /// In the whole inbox, not in this page.
    pub unread: i64,
    pub notices: Vec<NoticeRow>,
    /// Where the older ones start; `None` at the end.
    pub next: Option<i64>,
}

impl Members {
    /// Leaves a notification in a person's inbox, and forgets the oldest past [`INBOX_KEPT`].
    ///
    /// # Errors
    /// When the person is unknown or the store fails.
    pub fn notify(&self, notice: &Notice<'_>, now: i64) -> Result<i64, MemberError> {
        self.conn.execute(
            "INSERT INTO notification (person, app, tag, title, body, link, created, message) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                notice.person,
                notice.app,
                notice.tag,
                notice.title,
                notice.body,
                notice.link,
                now,
                notice.message
            ],
        )?;
        let id = self.conn.last_insert_rowid();
        self.conn.execute(
            "DELETE FROM notification WHERE person = ?1 AND id <= (SELECT id FROM notification WHERE person = ?1 ORDER BY id DESC LIMIT 1 OFFSET ?2)",
            params![notice.person, INBOX_KEPT],
        )?;
        Ok(id)
    }

    /// A page of a person's inbox, older than `before`: only what `apps` sent (those the person
    /// may open now).
    ///
    /// # Errors
    /// When the store fails.
    pub fn inbox(
        &self,
        person: &str,
        apps: &[String],
        before: Option<i64>,
    ) -> Result<InboxPage, MemberError> {
        let apps = Value::from(apps.to_vec()).to_string();
        let unread = self.conn.query_row(
            "SELECT count(*) FROM notification WHERE person = ?1 AND app IN (SELECT value FROM json_each(?2)) AND read IS NULL",
            params![person, apps],
            |row| row.get(0),
        )?;
        let mut statement = self.conn.prepare_cached(
            "SELECT id, app, title, body, link, created, read FROM notification
             WHERE person = ?1 AND app IN (SELECT value FROM json_each(?2)) AND id < ?3
             ORDER BY id DESC LIMIT ?4",
        )?;
        let limit = i64::try_from(INBOX_PAGE + 1).unwrap_or(i64::MAX);
        let mut notices = statement
            .query_map(
                params![person, apps, before.unwrap_or(i64::MAX), limit],
                |row| {
                    Ok(NoticeRow {
                        id: row.get(0)?,
                        app: row.get(1)?,
                        title: row.get(2)?,
                        body: row.get(3)?,
                        link: row.get(4)?,
                        created: row.get(5)?,
                        read: row.get::<_, Option<i64>>(6)?.is_some(),
                    })
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        let more = notices.len() > INBOX_PAGE;
        notices.truncate(INBOX_PAGE);
        let next = notices.last().filter(|_| more).map(|n| n.id);
        Ok(InboxPage {
            unread,
            notices,
            next,
        })
    }

    /// What was chosen for the mail of the message `id` named `tag`, if anything, and whether the
    /// person saw its notification.
    ///
    /// # Errors
    /// When the store fails.
    pub fn message_mail(
        &self,
        person: &str,
        app: &str,
        id: &str,
        tag: Option<&str>,
    ) -> Result<(Option<String>, bool), MemberError> {
        // What an admin imposes comes first, then the closest choice of the person.
        let chosen = self
            .conn
            .query_row(
                "SELECT mail FROM message_mail WHERE person IN ('', ?1) AND app IN ('', ?2)
                 AND message IN ('', ?3) ORDER BY person <> '', message = '', app = '' LIMIT 1",
                params![person, app, tag.unwrap_or_default()],
                |row| row.get(0),
            )
            .optional()?;
        let read = self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM notification WHERE person = ?1 AND app = ?2
             AND message = ?3 AND read IS NOT NULL)",
            params![person, app, id],
            |row| row.get(0),
        )?;
        Ok((chosen, read))
    }

    /// What the admins chose, and what `person` did.
    ///
    /// # Errors
    /// When the store fails.
    pub fn mail_rules(&self, person: Option<&str>) -> Result<Vec<MailRule>, MemberError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT person = '', nullif(app, ''), nullif(message, ''), mail FROM message_mail
             WHERE person IN ('', ?1) ORDER BY person, app, message",
        )?;
        let rules = statement
            .query_map(params![person.unwrap_or_default()], |row| {
                Ok(MailRule {
                    imposed: row.get(0)?,
                    app: row.get(1)?,
                    message: row.get(2)?,
                    mail: row.get(3)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(rules)
    }

    /// Chooses when the mails of the messages leave, for `person` or, as an admin, for everyone
    /// (`None`). `mail` is `wait`, `now` or `never`; `None` forgets the choice.
    ///
    /// # Errors
    /// When the store fails.
    pub fn choose_mail(
        &self,
        person: Option<&str>,
        app: Option<&str>,
        message: Option<&str>,
        mail: Option<&str>,
    ) -> Result<(), MemberError> {
        let [person, app, message] = [person, app, message].map(Option::unwrap_or_default);
        if let Some(mail) = mail {
            self.conn.execute(
                "INSERT OR REPLACE INTO message_mail (person, app, message, mail) VALUES (?1, ?2, ?3, ?4)",
                params![person, app, message, mail],
            )?;
        } else {
            self.conn.execute(
                "DELETE FROM message_mail WHERE person = ?1 AND app = ?2 AND message = ?3",
                params![person, app, message],
            )?;
        }
        Ok(())
    }

    /// The messages the apps told lately (those with a mail), to `person` or to anyone: the app
    /// and the message.
    ///
    /// # Errors
    /// When the store fails.
    pub fn messages_told(
        &self,
        person: Option<&str>,
    ) -> Result<Vec<(String, String)>, MemberError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT DISTINCT app, tag FROM notification WHERE tag IS NOT NULL
             AND message IS NOT NULL AND (?1 IS NULL OR person = ?1) ORDER BY 1, 2",
        )?;
        let told = statement
            .query_map(params![person], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<Result<_, _>>()?;
        Ok(told)
    }

    /// Marks one notification of the person's read, or all of them (`None`). `false` when there
    /// is no such notification in their inbox.
    ///
    /// # Errors
    /// When the store fails.
    pub fn mark_read(&self, person: &str, id: Option<i64>, now: i64) -> Result<bool, MemberError> {
        match id {
            Some(id) => {
                let changed = self.conn.execute(
                    "UPDATE notification SET read = coalesce(read, ?3) WHERE person = ?1 AND id = ?2",
                    params![person, id, now],
                )?;
                Ok(changed > 0)
            }
            None => {
                self.conn.execute(
                    "UPDATE notification SET read = ?2 WHERE person = ?1 AND read IS NULL",
                    params![person, now],
                )?;
                Ok(true)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use sf_core::access::SessionPolicy;

    use super::*;

    fn notice<'a>(app: &'a str, person: &'a str, title: &'a str) -> Notice<'a> {
        Notice {
            app,
            person,
            title,
            body: None,
            link: Some("/x"),
            tag: None,
            message: None,
        }
    }

    #[test]
    fn what_an_admin_imposes_comes_before_what_the_person_chose() {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        let ada = members
            .add_person("ada@acme.fr", Some("Ada"), false, 1)
            .unwrap();
        let chosen = |app: &str, tag: &str| {
            let (chosen, _) = members.message_mail(&ada, app, "msg_1", Some(tag)).unwrap();
            chosen.unwrap_or_default()
        };
        assert_eq!(chosen("notes", "late"), "");
        let choose = |person: Option<&str>, app, message, mail| {
            members.choose_mail(person, app, message, mail).unwrap();
        };
        choose(Some(&ada), None, None, Some("never"));
        choose(Some(&ada), Some("notes"), Some("late"), Some("now"));
        assert_eq!(chosen("notes", "late"), "now");
        assert_eq!(chosen("notes", "paid"), "never");
        choose(None, Some("notes"), None, Some("wait"));
        assert_eq!(chosen("notes", "late"), "wait");
        assert_eq!(chosen("tasks", "late"), "never");
        assert_eq!(members.mail_rules(Some(&ada)).unwrap().len(), 3);
        choose(None, Some("notes"), None, None);
        assert_eq!(chosen("notes", "late"), "now");
        assert_eq!(members.mail_rules(None).unwrap(), []);

        let told = Notice {
            tag: Some("late"),
            message: Some("msg_1"),
            ..notice("notes", &ada, "Late")
        };
        members.notify(&told, 1).unwrap();
        let read = || {
            let (_, read) = members.message_mail(&ada, "notes", "msg_1", None).unwrap();
            read
        };
        assert!(!read());
        members.mark_read(&ada, None, 2).unwrap();
        assert!(read());
        let late = ("notes".to_owned(), "late".to_owned());
        assert_eq!(members.messages_told(Some(&ada)).unwrap(), [late]);
    }

    #[test]
    fn keeps_the_newest_and_pages_through_them() {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        let ada = members
            .add_person("ada@acme.fr", Some("Ada"), false, 1)
            .unwrap();
        let bob = members
            .add_person("bob@acme.fr", Some("Bob"), false, 1)
            .unwrap();
        members
            .notify(&notice("notes", &bob, "for Bob"), 1)
            .unwrap();
        for i in 0..INBOX_KEPT + 20 {
            members
                .notify(&notice("notes", &ada, &format!("n{i}")), i)
                .unwrap();
        }
        let apps = ["notes".to_owned()];
        let (mut seen, mut before) = (0, None);
        loop {
            let page = members.inbox(&ada, &apps, before).unwrap();
            assert_eq!(page.unread, INBOX_KEPT);
            seen += page.notices.len();
            before = page.next;
            if before.is_none() {
                assert_eq!(page.notices.last().unwrap().title, "n20");
                break;
            }
        }
        assert_eq!(i64::try_from(seen).unwrap(), INBOX_KEPT);
        assert_eq!(members.inbox(&bob, &apps, None).unwrap().unread, 1);
    }

    #[test]
    fn reads_only_what_is_theirs_and_from_apps_they_open() {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        let ada = members
            .add_person("ada@acme.fr", Some("Ada"), false, 1)
            .unwrap();
        let bob = members
            .add_person("bob@acme.fr", Some("Bob"), false, 1)
            .unwrap();
        let first = members.notify(&notice("notes", &ada, "a"), 1).unwrap();
        members.notify(&notice("crm", &ada, "b"), 2).unwrap();
        let notes = ["notes".to_owned()];
        assert_eq!(members.inbox(&ada, &notes, None).unwrap().unread, 1);
        assert!(!members.mark_read(&bob, Some(first), 3).unwrap());
        assert!(members.mark_read(&ada, Some(first), 3).unwrap());
        let page = members.inbox(&ada, &notes, None).unwrap();
        assert_eq!((page.unread, page.notices[0].read), (0, true));
        assert!(members.mark_read(&ada, None, 4).unwrap());
        let both = ["notes".to_owned(), "crm".to_owned()];
        assert_eq!(members.inbox(&ada, &both, None).unwrap().unread, 0);
    }
}
