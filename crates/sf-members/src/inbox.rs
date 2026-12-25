//! The inbox each person has in the Organization, across its apps (`notification.send`): what the
//! apps left there, newest first, until the person has read it. Forgeron Cloud keeps the same
//! table with the same bounds (`packages/provider-cloudflare/src/org.ts`).

use rusqlite::params;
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
    /// Whose action it comes from.
    pub by: Option<&'a str>,
    pub tag: Option<&'a str>,
}

/// A notification of an inbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoticeRow {
    pub id: i64,
    pub app: String,
    pub title: String,
    pub body: Option<String>,
    pub link: Option<String>,
    /// Whose action it comes from, with their name when the directory has it.
    pub by: Option<(String, Option<String>)>,
    pub tag: Option<String>,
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
            "INSERT INTO notification (person, app, tag, title, body, link, created, actor) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                notice.person,
                notice.app,
                notice.tag,
                notice.title,
                notice.body,
                notice.link,
                now,
                notice.by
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
            "SELECT id, app, title, body, link, created, read, tag, actor,
               (SELECT name FROM person WHERE id = notification.actor) FROM notification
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
                        by: row
                            .get::<_, Option<String>>(8)?
                            .map(|id| Ok::<_, rusqlite::Error>((id, row.get(9)?)))
                            .transpose()?,
                        tag: row.get(7)?,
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

    /// Puts one notification of the person's back among the unread. `false` when there is no such
    /// notification in their inbox.
    ///
    /// # Errors
    /// When the store fails.
    pub fn mark_unread(&self, person: &str, id: i64) -> Result<bool, MemberError> {
        let changed = self.conn.execute(
            "UPDATE notification SET read = NULL WHERE person = ?1 AND id = ?2",
            params![person, id],
        )?;
        Ok(changed > 0)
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
            by: None,
            tag: None,
        }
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
        assert!(!members.mark_unread(&bob, first).unwrap());
        assert!(members.mark_unread(&ada, first).unwrap());
        assert_eq!(members.inbox(&ada, &notes, None).unwrap().unread, 1);
        assert!(members.mark_read(&ada, None, 4).unwrap());
        let both = ["notes".to_owned(), "crm".to_owned()];
        assert_eq!(members.inbox(&ada, &both, None).unwrap().unread, 0);
    }
}
