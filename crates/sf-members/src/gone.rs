//! A person who asks for what is held of them, or that it be erased (`person.ts` of
//! provider-cloudflare in Rust): what the directory itself holds. The apps hold the rest.

use rusqlite::{Row, params};
use serde_json::{Value, json};

use crate::store::{MemberError, Members};

/// Who a person erased becomes, as in the apps (`FORMER_MEMBER` of the SDK).
pub const FORMER_MEMBER: &str = "per_former";

impl Members {
    /// The copy of what the directory holds of a person: never a secret.
    ///
    /// # Errors
    /// When the store fails.
    pub fn person_copy(&self, id: &str) -> Result<Value, MemberError> {
        let Some(person) = self.person(id)? else {
            return Ok(Value::Null);
        };
        let list = |sql: &str, read: fn(&Row<'_>) -> rusqlite::Result<Value>| {
            let mut statement = self.conn.prepare(sql)?;
            let rows = statement.query_map(params![id], read)?;
            rows.collect::<Result<Vec<Value>, _>>()
        };
        let sessions = list(
            "SELECT method, created, touched, expires FROM org_session WHERE person = ?1",
            |r| {
                Ok(json!({
                    "method": r.get::<_, String>(0)?, "created": r.get::<_, i64>(1)?,
                    "touched": r.get::<_, i64>(2)?, "expires": r.get::<_, i64>(3)?,
                }))
            },
        )?;
        let notifications = list(
            "SELECT app, title, body, link, created, read FROM notification WHERE person = ?1 ORDER BY id",
            |r| {
                Ok(json!({
                    "app": r.get::<_, String>(0)?, "title": r.get::<_, String>(1)?,
                    "body": r.get::<_, Option<String>>(2)?, "link": r.get::<_, Option<String>>(3)?,
                    "created": r.get::<_, i64>(4)?, "read": r.get::<_, Option<i64>>(5)?,
                }))
            },
        )?;
        let mails = list(
            "SELECT app, message, mail FROM message_mail WHERE person = ?1 ORDER BY app, message",
            |r| {
                Ok(json!({
                    "app": r.get::<_, String>(0)?, "message": r.get::<_, String>(1)?,
                    "mail": r.get::<_, String>(2)?,
                }))
            },
        )?;
        let pushes = list(
            "SELECT app, message, push FROM message_push WHERE person = ?1 ORDER BY app, message",
            |r| {
                Ok(json!({
                    "app": r.get::<_, String>(0)?, "message": r.get::<_, String>(1)?,
                    "push": r.get::<_, String>(2)?,
                }))
            },
        )?;
        let devices = list(
            "SELECT label, created FROM device WHERE person = ?1 ORDER BY created",
            |r| Ok(json!({ "label": r.get::<_, String>(0)?, "created": r.get::<_, i64>(1)? })),
        )?;
        let settings = list(
            "SELECT app, name, value, updated FROM app_setting WHERE subject = 'person:' || ?1 ORDER BY app, name",
            |r| {
                Ok(json!({
                    "app": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?,
                    "value": r.get::<_, String>(2)?, "updated": r.get::<_, i64>(3)?,
                }))
            },
        )?;
        let company = list(
            "SELECT issuer, subject, created FROM company_link WHERE person = ?1",
            |r| {
                Ok(json!({
                    "issuer": r.get::<_, String>(0)?, "subject": r.get::<_, String>(1)?,
                    "created": r.get::<_, i64>(2)?,
                }))
            },
        )?;
        let directory = list("SELECT kept FROM directory_person WHERE person = ?1", |r| {
            Ok(serde_json::from_str(&r.get::<_, String>(0)?).unwrap_or(Value::Null))
        })?;
        let phone: Option<String> =
            self.conn
                .query_row("SELECT phone FROM person WHERE id = ?1", params![id], |r| {
                    r.get(0)
                })?;
        Ok(json!({
            "id": person.id, "kind": person.kind, "email": person.email, "phone": phone,
            "name": person.name,
            "locale": person.locale, "time_zone": person.time_zone, "disabled": person.disabled,
            "teams": person.teams, "sessions": sessions, "notifications": notifications,
            "mails": mails, "pushes": pushes, "devices": devices,
            "settings": settings, "company": company, "directory": directory,
        }))
    }

    /// Erases a person from the directory: who they are, their phone, teams, sessions, devices,
    /// settings, notifications, mail and push choices. What they made for the others (an
    /// invitation, a machine) stays, made by a
    /// former member.
    ///
    /// # Errors
    /// When the store fails.
    pub fn forget_person(&self, id: &str) -> Result<(), MemberError> {
        self.conn.execute_batch("PRAGMA secure_delete = ON")?;
        let all = self.conn.unchecked_transaction()?;
        for table in ["invitation", "sign_in_code", "sign_in_rate"] {
            all.execute(
                &format!(
                    "DELETE FROM {table} WHERE email IN (SELECT email FROM person WHERE id = ?1)"
                ),
                params![id],
            )?;
        }
        all.execute(
            "DELETE FROM sign_in_rate WHERE email = ?1",
            params![format!("phone:{id}")],
        )?;
        for table in ["message_mail", "message_push"] {
            all.execute(
                &format!("DELETE FROM {table} WHERE person = ?1"),
                params![id],
            )?;
        }
        all.execute(
            "DELETE FROM app_setting WHERE subject = ?1",
            params![format!("person:{id}")],
        )?;
        for (table, column) in [
            ("invitation", "invited_by"),
            ("machine", "created_by"),
            ("machine_key", "created_by"),
            ("webhook_out", "created_by"),
            ("app_setting", "updated_by"),
        ] {
            all.execute(
                &format!("UPDATE {table} SET {column} = ?1 WHERE {column} = ?2"),
                params![FORMER_MEMBER, id],
            )?;
        }
        // The rest points at them, and goes with them.
        all.execute("DELETE FROM person WHERE id = ?1", params![id])?;
        Ok(all.commit()?)
    }
}

#[cfg(test)]
mod tests {
    use sf_core::access::Method;
    use sf_core::access::session::SessionPolicy;

    use super::*;
    use crate::NewDevice;

    #[test]
    fn a_person_erased_leaves_what_they_made_for_the_others() {
        let members = Members::memory(SessionPolicy::default()).unwrap();
        let ann = members.add_person("ann@x.test", None, false, 1).unwrap();
        let bob = members.add_person("bob@x.test", None, false, 1).unwrap();
        members.add_to_team("admin", &ann).unwrap();
        members.invite("zoe@x.test", &[], Some(&ann), 1).unwrap();
        members
            .sign_in_code("ann@x.test", 1)
            .unwrap()
            .expect("a code");
        let code = members
            .phone_code(&ann, "+33612345678", 1)
            .unwrap()
            .unwrap();
        assert!(members.prove_phone(&ann, &code, 2).unwrap());
        let sql = "INSERT INTO message_mail VALUES (?1, 'tasks', 'due', 'never')";
        members.conn.execute(sql, params![ann]).unwrap();
        let sql = "INSERT INTO message_push VALUES (?1, 'tasks', 'due', 'off')";
        members.conn.execute(sql, params![ann]).unwrap();
        let (session, _) = members.start_session(&ann, Method::EmailCode, 1).unwrap();
        let phone = NewDevice {
            label: "Chrome on Android",
            endpoint: "https://fcm.googleapis.com/fcm/send/a",
            p256dh: "k",
            auth: "a",
        };
        members.add_device(&ann, &session, phone, 1).unwrap();
        for (subject, by) in [(format!("person:{ann}"), &bob), ("everyone".into(), &ann)] {
            let sql = "INSERT INTO app_setting VALUES ('tasks', 'theme', ?1, '\"dark\"', 0, NULL, 0, 1, ?2)";
            members.conn.execute(sql, params![subject, by]).unwrap();
        }
        let copy = members.person_copy(&ann).unwrap();
        assert_eq!(copy["settings"].as_array().unwrap().len(), 1);
        assert_eq!(copy["email"], "ann@x.test");
        assert_eq!(copy["phone"], "+33612345678");
        assert_eq!(copy["mails"][0]["mail"], "never");
        assert_eq!(copy["pushes"][0]["push"], "off");
        assert_eq!(copy["devices"][0]["label"], "Chrome on Android");

        members.forget_person(&ann).unwrap();
        assert!(members.person_copy(&ann).unwrap().is_null());
        assert!(members.person(&bob).unwrap().is_some());
        let count = |sql: &str| -> i64 { members.conn.query_row(sql, [], |r| r.get(0)).unwrap() };
        assert_eq!(count("SELECT count(*) FROM team_member"), 0);
        assert_eq!(count("SELECT count(*) FROM sign_in_code"), 0);
        assert_eq!(count("SELECT count(*) FROM message_mail"), 0);
        assert_eq!(count("SELECT count(*) FROM message_push"), 0);
        assert_eq!(count("SELECT count(*) FROM device"), 0);
        assert_eq!(count("SELECT count(*) FROM sign_in_rate"), 0);
        let settings = "SELECT count(*) FROM app_setting";
        assert_eq!(count(settings), 1);
        assert_eq!(
            count(&format!("{settings} WHERE updated_by = 'per_former'")),
            1
        );
        assert_eq!(
            count("SELECT count(*) FROM invitation WHERE invited_by = 'per_former'"),
            1
        );
        // The address is free again.
        assert!(members.add_person("ann@x.test", None, false, 2).is_ok());
    }
}
