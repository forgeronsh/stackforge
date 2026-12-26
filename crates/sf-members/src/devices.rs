//! The browsers people added to be told outside the apps (Web Push), and what waits to be shown
//! on them. A browser is added once for every app, on the sign-in site. Forgeron Cloud keeps the
//! same tables with the same bounds (`packages/provider-cloudflare/src/push-queue.ts`).
//!
//! The times of the queue are milliseconds since the epoch; the others, seconds.

use rusqlite::{OptionalExtension as _, params};
use serde_json::Value;

use crate::store::{MemberError, Members};

/// `endpoint` is where its push service takes the messages; `kind` leaves room for the phones' apps.
pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS message_push (person TEXT NOT NULL, app TEXT NOT NULL, message TEXT NOT NULL, push TEXT NOT NULL, PRIMARY KEY (person, app, message));
CREATE TABLE IF NOT EXISTS device (id TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, session TEXT NOT NULL, kind TEXT NOT NULL, label TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT, auth TEXT, hidden INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, seen INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS device_person ON device (person);
CREATE TABLE IF NOT EXISTS push_queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL REFERENCES device(id) ON DELETE CASCADE, notification INTEGER NOT NULL, push TEXT NOT NULL, due INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE INDEX IF NOT EXISTS push_queue_due ON push_queue (due);
";

pub const DEVICE_PREFIX: &str = "dev_";
/// The browsers one person may add: past it, the one seen the longest ago goes.
const DEVICES: i64 = 20;
/// While a push is being sent, nobody else takes it.
const LEASE_MS: i64 = 60_000;
/// Pushes handed out at once.
const BATCH: i64 = 120;

/// A browser that subscribed, with the keys its messages are encrypted for.
#[derive(Debug, Clone, Copy)]
pub struct NewDevice<'a> {
    pub label: &'a str,
    pub endpoint: &'a str,
    pub p256dh: &'a str,
    pub auth: &'a str,
}

/// A browser a person added, as they read it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceRow {
    pub id: String,
    pub label: String,
    /// It shows only which app has something new, not what.
    pub hidden: bool,
    pub created: i64,
}

/// A push to send now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitingPush {
    pub seq: i64,
    pub attempts: usize,
    /// What the app wrote.
    pub push: Value,
    pub device: String,
    pub hidden: bool,
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
    pub person: String,
    pub notification: i64,
    pub app: String,
    pub message: Option<String>,
}

impl Members {
    /// Adds a browser, for the session it was added with; one that was there changes hands.
    ///
    /// # Errors
    /// When the store fails.
    pub fn add_device(
        &self,
        person: &str,
        session: &str,
        device: NewDevice<'_>,
        now: i64,
    ) -> Result<String, MemberError> {
        // Somebody else's: what waited for them never shows here.
        self.conn.execute(
            "DELETE FROM device WHERE endpoint = ?1 AND person <> ?2",
            params![device.endpoint, person],
        )?;
        let mut random = [0_u8; 16];
        getrandom::fill(&mut random)?;
        let id = format!("{DEVICE_PREFIX}{:032x}", u128::from_be_bytes(random));
        let id = self.conn.query_row(
            "INSERT INTO device (id, person, session, kind, label, endpoint, p256dh, auth, created, seen)
             VALUES (?1, ?2, ?3, 'web', ?4, ?5, ?6, ?7, ?8, ?8)
             ON CONFLICT (endpoint) DO UPDATE SET session = ?3, label = ?4, p256dh = ?6, auth = ?7,
               seen = ?8 RETURNING id",
            params![
                id,
                person,
                session,
                device.label,
                device.endpoint,
                device.p256dh,
                device.auth,
                now
            ],
            |row| row.get(0),
        )?;
        self.conn.execute(
            "DELETE FROM device WHERE person = ?1 AND id NOT IN (SELECT id FROM device
             WHERE person = ?1 ORDER BY seen DESC, rowid DESC LIMIT ?2)",
            params![person, DEVICES],
        )?;
        Ok(id)
    }

    /// The browsers of a person, the last one added first.
    ///
    /// # Errors
    /// When the store fails.
    pub fn devices_of(&self, person: &str) -> Result<Vec<DeviceRow>, MemberError> {
        let mut statement = self.conn.prepare_cached(
            "SELECT id, label, hidden, created FROM device WHERE person = ?1
             ORDER BY created DESC, rowid DESC",
        )?;
        let devices = statement
            .query_map(params![person], |row| {
                Ok(DeviceRow {
                    id: row.get(0)?,
                    label: row.get(1)?,
                    hidden: row.get(2)?,
                    created: row.get(3)?,
                })
            })?
            .collect::<Result<_, _>>()?;
        Ok(devices)
    }

    /// Removes a browser; `false` when it is not theirs.
    ///
    /// # Errors
    /// When the store fails.
    pub fn remove_device(&self, person: &str, id: &str) -> Result<bool, MemberError> {
        let gone = self.conn.execute(
            "DELETE FROM device WHERE id = ?1 AND person = ?2",
            params![id, person],
        )?;
        Ok(gone > 0)
    }

    /// Hides what the pushes say on a browser, or shows it; `false` when it is not theirs.
    ///
    /// # Errors
    /// When the store fails.
    pub fn hide_device(&self, person: &str, id: &str, hidden: bool) -> Result<bool, MemberError> {
        let changed = self.conn.execute(
            "UPDATE device SET hidden = ?3 WHERE id = ?1 AND person = ?2",
            params![id, person, hidden],
        )?;
        Ok(changed > 0)
    }

    /// Somebody signed in on this browser: it follows their session when it is the same person,
    /// else it is taken away from the other one.
    ///
    /// # Errors
    /// When the store fails.
    pub fn device_signed_in(
        &self,
        id: &str,
        person: &str,
        session: &str,
    ) -> Result<(), MemberError> {
        self.conn.execute(
            "DELETE FROM device WHERE id = ?1 AND person <> ?2",
            params![id, person],
        )?;
        self.conn.execute(
            "UPDATE device SET session = ?2 WHERE id = ?1",
            params![id, session],
        )?;
        Ok(())
    }

    /// The app and the link of a notification of the person's, read from now on; `None` when it
    /// is gone or not theirs.
    ///
    /// # Errors
    /// When the store fails.
    pub fn open_notice(
        &self,
        person: &str,
        id: i64,
        now: i64,
    ) -> Result<Option<(String, Option<String>)>, MemberError> {
        Ok(self
            .conn
            .query_row(
                "UPDATE notification SET read = coalesce(read, ?3) WHERE id = ?1 AND person = ?2
                 RETURNING app, link",
                params![id, person, now],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?)
    }

    /// Keeps a push of a notification for each browser of the person, to leave at `due`.
    ///
    /// # Errors
    /// When the store fails.
    pub fn queue_push(
        &self,
        person: &str,
        notification: i64,
        push: &Value,
        due: i64,
    ) -> Result<(), MemberError> {
        self.conn.execute(
            "INSERT INTO push_queue (device, notification, push, due)
             SELECT id, ?2, ?3, ?4 FROM device WHERE person = ?1",
            params![person, notification, push.to_string(), due],
        )?;
        Ok(())
    }

    /// When the next push is to be sent.
    ///
    /// # Errors
    /// When the store fails.
    pub fn next_push(&self) -> Result<Option<i64>, MemberError> {
        Ok(self
            .conn
            .query_row("SELECT min(due) FROM push_queue", [], |row| row.get(0))?)
    }

    /// The pushes due at `now`, which nobody else takes for a minute.
    ///
    /// # Errors
    /// When the store fails.
    pub fn pushes_due(&self, now: i64) -> Result<Vec<WaitingPush>, MemberError> {
        // What was seen in the app meanwhile, or is gone, is not told again.
        self.conn.execute(
            "DELETE FROM push_queue WHERE notification NOT IN
             (SELECT id FROM notification WHERE read IS NULL)",
            [],
        )?;
        let mut statement = self.conn.prepare_cached(
            "SELECT q.seq, q.attempts, q.push, d.id, d.hidden, d.endpoint, d.p256dh, d.auth,
               n.person, n.id, n.app, n.tag
             FROM push_queue q JOIN device d ON d.id = q.device
               JOIN notification n ON n.id = q.notification
             WHERE q.due <= ?1 ORDER BY q.due, q.seq LIMIT ?2",
        )?;
        let due = statement
            .query_map(params![now, BATCH], |row| {
                let push: String = row.get(2)?;
                Ok(WaitingPush {
                    seq: row.get(0)?,
                    attempts: row.get(1)?,
                    push: serde_json::from_str(&push).unwrap_or_default(),
                    device: row.get(3)?,
                    hidden: row.get(4)?,
                    endpoint: row.get(5)?,
                    p256dh: row.get(6)?,
                    auth: row.get(7)?,
                    person: row.get(8)?,
                    notification: row.get(9)?,
                    app: row.get(10)?,
                    message: row.get(11)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        for push in &due {
            self.conn.execute(
                "UPDATE push_queue SET due = ?2 WHERE seq = ?1",
                params![push.seq, now.saturating_add(LEASE_MS)],
            )?;
        }
        Ok(due)
    }

    /// A push was shown, or never will be.
    ///
    /// # Errors
    /// When the store fails.
    pub fn push_done(&self, seq: i64) -> Result<(), MemberError> {
        self.conn
            .execute("DELETE FROM push_queue WHERE seq = ?1", params![seq])?;
        Ok(())
    }

    /// A push is to be tried again at `due`.
    ///
    /// # Errors
    /// When the store fails.
    pub fn push_again(&self, seq: i64, due: i64) -> Result<(), MemberError> {
        self.conn.execute(
            "UPDATE push_queue SET due = ?2, attempts = attempts + 1 WHERE seq = ?1",
            params![seq, due],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use sf_core::access::{Method, SessionPolicy};

    use super::*;
    use crate::{Notice, Told};

    const PHONE: NewDevice<'_> = NewDevice {
        label: "Chrome on Android",
        endpoint: "https://fcm.googleapis.com/fcm/send/a",
        p256dh: "k",
        auth: "a",
    };

    fn members() -> (Members, [(String, String); 2]) {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        let person = |email: &str| {
            let person = members.add_person(email, None, false, 1).unwrap();
            let (session, _) = members
                .start_session(&person, Method::EmailCode, 1)
                .unwrap();
            (person, session)
        };
        let people = [person("ada@acme.fr"), person("bob@acme.fr")];
        (members, people)
    }

    fn tell(members: &Members, person: &str, due: i64) -> i64 {
        let notice = Notice {
            app: "crm",
            person,
            title: "Late",
            body: None,
            link: Some("/deals/1"),
            by: None,
            tag: Some("late"),
            message: None,
            pushed: true,
        };
        let id = members.notify(&notice, 1).unwrap();
        members
            .queue_push(person, id, &json!({ "title": "Late" }), due)
            .unwrap();
        id
    }

    #[test]
    fn a_browser_follows_who_signs_in_on_it() {
        let (members, [(ada, first), (bob, bobs)]) = members();
        let id = members.add_device(&ada, &first, PHONE, 1).unwrap();
        assert_eq!(members.add_device(&ada, &first, PHONE, 2).unwrap(), id);
        let (again, _) = members.start_session(&ada, Method::EmailCode, 9).unwrap();
        members.device_signed_in(&id, &ada, &again).unwrap();
        members.revoke_session(&first).unwrap();
        assert_eq!(members.devices_of(&ada).unwrap().len(), 1);
        assert!(!members.hide_device(&bob, &id, true).unwrap());
        assert!(members.hide_device(&ada, &id, true).unwrap());
        assert!(members.devices_of(&ada).unwrap()[0].hidden);
        // Bob takes it: what waited for Ada never shows there.
        tell(&members, &ada, 10);
        members.add_device(&bob, &bobs, PHONE, 3).unwrap();
        assert_eq!(members.pushes_due(10).unwrap(), []);
        assert_eq!(members.devices_of(&ada).unwrap(), []);
        members.revoke_session(&bobs).unwrap();
        assert_eq!(members.devices_of(&bob).unwrap(), []);
    }

    #[test]
    fn a_push_waits_its_turn_and_goes_unless_it_was_seen() {
        let (members, [(ada, session), (bob, _)]) = members();
        members.add_device(&ada, &session, PHONE, 1).unwrap();
        let seen = tell(&members, &ada, 100);
        let id = tell(&members, &ada, 200);
        tell(&members, &bob, 1);
        assert_eq!(members.next_push().unwrap(), Some(100));
        assert!(members.open_notice(&bob, seen, 5).unwrap().is_none());
        let opened = members.open_notice(&ada, seen, 5).unwrap().unwrap();
        assert_eq!(opened, ("crm".to_owned(), Some("/deals/1".to_owned())));
        assert_eq!(members.pushes_due(150).unwrap(), []);
        let due = members.pushes_due(200).unwrap();
        assert_eq!((due.len(), due[0].notification), (1, id));
        // It is taken: nobody else sends it meanwhile.
        assert_eq!(members.pushes_due(200).unwrap(), []);
        members.push_again(due[0].seq, 300).unwrap();
        assert_eq!(members.pushes_due(300).unwrap()[0].attempts, 1);
        members.push_done(due[0].seq).unwrap();
        assert_eq!(members.next_push().unwrap(), None);
        let told = members.messages_told(Told::Push, Some(&ada)).unwrap();
        assert_eq!(told, [("crm".to_owned(), "late".to_owned())]);
    }
}
