//! The addresses the events of an Organization's apps are sent to (`webhooks-out.ts` of
//! provider-cloudflare in Rust). Their secrets are in the server's Vault, not here.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use sf_core::access::ids::WEBHOOK;

use crate::store::{MemberError, Members, json_list, strings};
use crate::token::new_id;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS app_webhook_event (app TEXT PRIMARY KEY, events TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS webhook_out (id TEXT PRIMARY KEY, app TEXT NOT NULL, url TEXT NOT NULL, events TEXT NOT NULL, stopped TEXT, renewed INTEGER, created INTEGER NOT NULL, created_by TEXT NOT NULL, tried_at TEXT, tried_status INTEGER);
CREATE INDEX IF NOT EXISTS webhook_out_app ON webhook_out (app);
";

/// What an app sends to at most.
const WEBHOOKS_PER_APP: usize = 20;

/// One change, as the control plane of Forgeron Cloud takes it too (`WebhookChange`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "kebab-case", deny_unknown_fields)]
pub enum WebhookChange {
    Add {
        app: String,
        url: String,
        events: Vec<String>,
    },
    Events {
        id: String,
        events: Vec<String>,
    },
    Stop {
        id: String,
    },
    Start {
        id: String,
    },
    NewSecret {
        id: String,
    },
    Remove {
        id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct WebhookView {
    pub id: String,
    pub app: String,
    pub url: String,
    pub events: Vec<String>,
    /// `admin`: an owner stopped it. `gone`: the address answered 410. `None`: it is on.
    pub stopped: Option<String>,
    pub created: i64,
    /// `None`: nothing was sent yet.
    pub last: Option<LastTry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LastTry {
    pub at: String,
    /// `None`: nobody answered.
    pub status: Option<u16>,
}

fn refused<T>(message: String) -> Result<T, MemberError> {
    Err(MemberError::Refused(message))
}

impl Members {
    /// The events an app's running version lets out, kept so that nobody waits for another.
    ///
    /// # Errors
    /// When the store fails.
    pub fn keep_webhook_events(&self, app: &str, events: &[String]) -> Result<(), MemberError> {
        self.conn.execute(
            "INSERT INTO app_webhook_event (app, events) VALUES (?1, ?2) ON CONFLICT (app) DO UPDATE SET events = excluded.events",
            params![app, json_list(events)],
        )?;
        Ok(())
    }

    /// The app left the server: another one at the same address sends nothing there. Gives the
    /// ids removed, whose secrets go too.
    ///
    /// # Errors
    /// When the store fails.
    pub fn forget_app_webhooks(&self, app: &str) -> Result<Vec<String>, MemberError> {
        self.conn
            .execute("DELETE FROM app_webhook_event WHERE app = ?1", params![app])?;
        let mut gone = self
            .conn
            .prepare("DELETE FROM webhook_out WHERE app = ?1 RETURNING id")?;
        let ids = gone.query_map(params![app], |row| row.get(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    /// Every address, by app.
    ///
    /// # Errors
    /// When the store fails.
    pub fn webhooks(&self) -> Result<Vec<WebhookView>, MemberError> {
        let mut all = self.conn.prepare(
            "SELECT id, app, url, events, stopped, created, tried_at, tried_status FROM webhook_out ORDER BY app, created, id",
        )?;
        let views = all.query_map([], |row| {
            let status = row.get(7)?;
            Ok(WebhookView {
                id: row.get(0)?,
                app: row.get(1)?,
                url: row.get(2)?,
                events: strings(&row.get::<_, String>(3)?),
                stopped: row.get(4)?,
                created: row.get(5)?,
                last: row
                    .get::<_, Option<String>>(6)?
                    .map(|at| LastTry { at, status }),
            })
        })?;
        Ok(views.collect::<Result<_, _>>()?)
    }

    /// Makes one change and gives the id it is about. The caller checked the address, and keeps
    /// the secrets.
    ///
    /// # Errors
    /// `Refused`, in a sentence for whoever asked; or when the store fails.
    pub fn change_webhook(
        &self,
        change: &WebhookChange,
        by: &str,
        now: i64,
    ) -> Result<String, MemberError> {
        match change {
            WebhookChange::Add { app, url, events } => {
                self.check_events(app, events)?;
                let held: usize = self.conn.query_row(
                    "SELECT count(*) FROM webhook_out WHERE app = ?1",
                    params![app],
                    |row| row.get(0),
                )?;
                if held >= WEBHOOKS_PER_APP {
                    return refused(format!(
                        "{app} sends to {WEBHOOKS_PER_APP} addresses at most."
                    ));
                }
                let id = new_id(WEBHOOK, now)?;
                self.conn.execute(
                    "INSERT INTO webhook_out (id, app, url, events, created, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![id, app, url, json_list(events), now, by],
                )?;
                Ok(id)
            }
            WebhookChange::Events { id, events } => {
                let app: Option<String> = self
                    .conn
                    .query_row(
                        "SELECT app FROM webhook_out WHERE id = ?1",
                        params![id],
                        |row| row.get(0),
                    )
                    .optional()?;
                if let Some(app) = app {
                    self.check_events(&app, events)?;
                }
                self.set_webhook(id, "events = ?2", json_list(events))
            }
            WebhookChange::Stop { id } => self.set_webhook(id, "stopped = ?2", "admin"),
            WebhookChange::Start { id } => self.set_webhook(id, "stopped = ?2", None::<String>),
            WebhookChange::NewSecret { id } => self.set_webhook(id, "renewed = ?2", now),
            WebhookChange::Remove { id } => {
                let gone = self
                    .conn
                    .execute("DELETE FROM webhook_out WHERE id = ?1", params![id])?;
                known(id, gone)
            }
        }
    }

    fn set_webhook(
        &self,
        id: &str,
        what: &str,
        value: impl rusqlite::ToSql,
    ) -> Result<String, MemberError> {
        let changed = self.conn.execute(
            &format!("UPDATE webhook_out SET {what} WHERE id = ?1"),
            params![id, value],
        )?;
        known(id, changed)
    }

    fn check_events(&self, app: &str, events: &[String]) -> Result<(), MemberError> {
        let leaving: Option<String> = self
            .conn
            .query_row(
                "SELECT events FROM app_webhook_event WHERE app = ?1",
                params![app],
                |row| row.get(0),
            )
            .optional()?;
        let Some(leaving) = leaving.map(|events| strings(&events)) else {
            return refused(format!("There is no app {app}."));
        };
        let Some(unknown) = events.iter().find(|event| !leaving.contains(event)) else {
            return Ok(());
        };
        let sends = if leaving.is_empty() {
            "it sends none".to_owned()
        } else {
            format!("it sends {}", leaving.join(", "))
        };
        refused(format!("{app} does not send the event {unknown}: {sends}."))
    }

    /// The ids of the addresses that listen to an event of an app.
    ///
    /// # Errors
    /// When the store fails.
    pub fn webhooks_listening(&self, app: &str, event: &str) -> Result<Vec<String>, MemberError> {
        let mut listening = self.conn.prepare(
            "SELECT id FROM webhook_out WHERE app = ?1 AND stopped IS NULL AND EXISTS (SELECT 1 FROM json_each(events) WHERE value = ?2) ORDER BY created, id",
        )?;
        let ids = listening.query_map(params![app, event], |row| row.get(0))?;
        Ok(ids.collect::<Result<_, _>>()?)
    }

    /// The address of a webhook, and when its secret was replaced.
    ///
    /// # Errors
    /// When the store fails.
    pub fn webhook_address(&self, id: &str) -> Result<Option<(String, Option<i64>)>, MemberError> {
        Ok(self
            .conn
            .query_row(
                "SELECT url, renewed FROM webhook_out WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?)
    }

    /// Keeps the last try; an address that is gone is stopped.
    ///
    /// # Errors
    /// When the store fails.
    pub fn webhook_tried(&self, id: &str, last: &LastTry) -> Result<(), MemberError> {
        self.conn.execute(
            "UPDATE webhook_out SET tried_at = ?2, tried_status = ?3, stopped = CASE WHEN ?3 = 410 THEN 'gone' ELSE stopped END WHERE id = ?1",
            params![id, last.at, last.status],
        )?;
        Ok(())
    }
}

fn known(id: &str, changed: usize) -> Result<String, MemberError> {
    if changed == 0 {
        return refused(format!("There is no webhook {id}."));
    }
    Ok(id.to_owned())
}

#[cfg(test)]
mod tests {
    use sf_core::access::SessionPolicy;

    use super::*;

    const T0: i64 = 1_797_500_000;

    fn members() -> Members {
        let m = Members::memory(SessionPolicy::default()).unwrap();
        m.keep_webhook_events("crm", &["deal.won".into(), "deal.lost".into()])
            .unwrap();
        m
    }

    fn add(m: &Members, events: &[&str]) -> Result<String, MemberError> {
        let change = WebhookChange::Add {
            app: "crm".into(),
            url: "https://hooks.example.com/a".into(),
            events: events.iter().map(|e| (*e).to_owned()).collect(),
        };
        m.change_webhook(&change, "cli", T0)
    }

    #[test]
    fn an_address_hears_its_events_until_it_is_stopped_or_gone() {
        let m = members();
        let id = add(&m, &["deal.won"]).unwrap();
        let hears = |event| m.webhooks_listening("crm", event).unwrap();
        assert_eq!(hears("deal.won"), [id.as_str()]);
        assert!(hears("deal.lost").is_empty());
        let make = |change| m.change_webhook(&change, "cli", T0);
        let both = vec!["deal.won".to_owned(), "deal.lost".to_owned()];
        make(WebhookChange::Events {
            id: id.clone(),
            events: both,
        })
        .unwrap();
        assert_eq!(hears("deal.lost"), [id.as_str()]);

        make(WebhookChange::Stop { id: id.clone() }).unwrap();
        assert!(hears("deal.won").is_empty());
        make(WebhookChange::Start { id: id.clone() }).unwrap();
        let tried = |status| LastTry {
            at: "2026-12-25T09:00:00Z".into(),
            status,
        };
        m.webhook_tried(&id, &tried(None)).unwrap();
        assert_eq!(hears("deal.won"), [id.as_str()]);
        m.webhook_tried(&id, &tried(Some(410))).unwrap();
        let view = m.webhooks().unwrap().remove(0);
        assert_eq!(view.stopped.as_deref(), Some("gone"));
        assert_eq!(view.last, Some(tried(Some(410))));

        make(WebhookChange::Remove { id: id.clone() }).unwrap();
        let again = make(WebhookChange::Remove { id: id.clone() }).unwrap_err();
        assert_eq!(again.to_string(), format!("There is no webhook {id}."));
    }

    #[test]
    fn only_the_events_an_app_lets_out_are_given() {
        let m = members();
        let why = add(&m, &["deal.opened"]).unwrap_err().to_string();
        assert_eq!(
            why,
            "crm does not send the event deal.opened: it sends deal.won, deal.lost."
        );
        let id = add(&m, &["deal.won"]).unwrap();
        assert_eq!(m.forget_app_webhooks("crm").unwrap(), [id]);
        assert_eq!(
            add(&m, &["deal.won"]).unwrap_err().to_string(),
            "There is no app crm."
        );
        for _ in 0..WEBHOOKS_PER_APP {
            m.keep_webhook_events("crm", &["deal.won".into()]).unwrap();
            add(&m, &["deal.won"]).unwrap();
        }
        assert!(add(&m, &["deal.won"]).is_err());
        // A restored server writes to nobody until an owner says so again.
        m.end_every_session().unwrap();
        assert!(m.webhooks().unwrap().is_empty());
    }
}
