//! The approvals the workflows of an app ask for: the host keeps the question beside the run, and
//! checks who answers when they do. `packages/host-core/src/work.ts` gives the same answers.

use rusqlite::{OptionalExtension as _, params};
use serde_json::{Value, json};
use sf_core::host::{ErrorKind, HostError, OpResult, limits};

use crate::work::{Work, failed, iso, millis, parsed, text};

/// A person, with the teams they are in now.
pub(crate) struct Member {
    pub person: String,
    pub teams: Vec<String>,
}

/// Who started a run: their ticket said so, else the app did (a run that a job started).
const STARTER: &str = "coalesce(r.starter, r.person ->> '$.id')";
/// The same, when it is a person: a run that nobody started has the name of its job there.
const ASKER: &str =
    "coalesce(r.starter, CASE WHEN r.person ->> '$.kind' = 'user' THEN r.person ->> '$.id' END)";
const NOT_ASKED: &str = "This approval does not exist, or is not for this person.";

/// An open approval as its row reads: what decides who may answer.
struct Asked {
    who: String,
    themselves: bool,
    starter: Option<String>,
}

impl Asked {
    /// Why a person may not answer, or `None`.
    fn refusal(&self, by: &Member) -> Option<&'static str> {
        let who = parsed(&self.who);
        let asked = who
            .as_array()
            .into_iter()
            .flatten()
            .any(|one| match text(one, "person") {
                Some(person) => person == by.person,
                None => by
                    .teams
                    .iter()
                    .any(|team| text(one, "team") == Some(team.as_str())),
            });
        if !asked {
            return Some(NOT_ASKED);
        }
        (!self.themselves && self.starter.as_ref() == Some(&by.person))
            .then_some("Nobody approves what they asked for themselves.")
    }
}

fn refused(kind: ErrorKind, message: &str) -> HostError {
    HostError::new(kind, message)
}

/// Whether a wait asks for a yes signed with a passkey.
pub(crate) fn signed(wait: &Value) -> bool {
    wait.pointer("/approval/sign").and_then(Value::as_bool) == Some(true)
}

impl Work<'_> {
    /// Keeps the question of a wait.
    pub(crate) fn ask(&self, run: &str, wait: &Value, now: i64) -> Result<(), HostError> {
        let Some(approval) = wait.get("approval") else {
            return Ok(());
        };
        let show = approval.get("show").cloned().unwrap_or_else(|| json!({}));
        let show = show.to_string();
        if show.len() > limits::QUEUE_MESSAGE_BYTES {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "An approval shows at most {} bytes.",
                    limits::QUEUE_MESSAGE_BYTES
                ),
            ));
        }
        self.exec(
            "INSERT INTO _sf_approval (run, step, title, show, who, need, self, asked_at, until, state, sign, link)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'open', ?10, ?11)",
            params![
                run,
                text(wait, "step"),
                text(approval, "title"),
                show,
                approval.get("to").map(Value::to_string),
                approval.get("need").and_then(Value::as_i64).unwrap_or(1),
                approval.get("self").and_then(Value::as_bool) == Some(true),
                now,
                text(wait, "at").and_then(millis),
                signed(wait),
                text(approval, "link"),
            ],
        )?;
        Ok(())
    }

    fn answers(&self, run: &str, step: &str) -> Result<Vec<Value>, HostError> {
        self.rows(
            "SELECT person, approved, comment, at FROM _sf_answer WHERE run = ?1 AND step = ?2 ORDER BY at, rowid",
            [run, step],
            |row| {
                Ok(json!({
                    "person": row.get::<_, String>(0)?,
                    "approved": row.get::<_, bool>(1)?,
                    "comment": row.get::<_, Option<String>>(2)?,
                    "at": iso(row.get(3)?),
                }))
            },
        )
    }

    /// `approval.list`: those that wait for a person, who may answer them and did not.
    pub(crate) fn approvals(&self, by: &Member) -> OpResult {
        let open = self.rows(
            &format!(
                "SELECT a.run, a.step, r.name, a.title, a.show, a.asked_at, a.until, a.need, a.who,
                   a.self, {STARTER}, a.sign, {ASKER}, a.link FROM _sf_approval a JOIN _sf_run r ON r.id = a.run
                 WHERE a.state = 'open' AND NOT EXISTS (SELECT 1 FROM _sf_answer
                   WHERE run = a.run AND step = a.step AND person = ?1) ORDER BY a.asked_at, a.rowid"
            ),
            [&by.person],
            |row| {
                let asked = Asked {
                    who: row.get(8)?,
                    themselves: row.get(9)?,
                    starter: row.get(10)?,
                };
                let (run, step): (String, String) = (row.get(0)?, row.get(1)?);
                let mut approval = json!({
                    "run": run,
                    "step": step,
                    "name": row.get::<_, String>(2)?,
                    "title": row.get::<_, String>(3)?,
                    "show": parsed(&row.get::<_, String>(4)?),
                    "link": row.get::<_, Option<String>>(13)?,
                    "asked_by": row.get::<_, Option<String>>(12)?,
                    "asked_at": iso(row.get(5)?),
                    "until": row.get::<_, Option<i64>>(6)?.map(iso),
                    "need": row.get::<_, i64>(7)?,
                });
                if let (true, Some(approval)) = (row.get(11)?, approval.as_object_mut()) {
                    approval.insert("sign".to_owned(), json!(true));
                }
                Ok((asked, run, step, approval))
            },
        )?;
        let mut approvals = Vec::new();
        for (asked, run, step, mut approval) in open {
            if asked.refusal(by).is_some() {
                continue;
            }
            let answers = self.answers(&run, &step)?;
            if let Some(approval) = approval.as_object_mut() {
                approval.insert("answers".to_owned(), Value::Array(answers));
            }
            approvals.push(approval);
        }
        Ok(json!({ "approvals": approvals }))
    }

    /// Those of `among` who may answer an approval.
    pub(crate) fn asked(
        &self,
        run: &str,
        step: &str,
        among: Vec<Member>,
    ) -> Result<Vec<String>, HostError> {
        let found = self.rows(
            &format!(
                "SELECT a.who, a.self, {STARTER} FROM _sf_approval a JOIN _sf_run r ON r.id = a.run
                 WHERE a.run = ?1 AND a.step = ?2 AND a.state = 'open'"
            ),
            [run, step],
            |row| {
                Ok(Asked {
                    who: row.get(0)?,
                    themselves: row.get(1)?,
                    starter: row.get(2)?,
                })
            },
        )?;
        Ok(among
            .into_iter()
            .filter(|by| found.iter().any(|asked| asked.refusal(by).is_none()))
            .map(|by| by.person)
            .collect())
    }

    /// `approval.answer`: what a person says. The last answer it needs wakes the run.
    pub(crate) fn answer_approval(&self, args: &Value, by: &Member, now: i64) -> OpResult {
        let run = text(args, "run").unwrap_or_default();
        let step = text(args, "step").unwrap_or_default();
        let found = self
            .0
            .query_row(
                &format!(
                    "SELECT a.state, a.until, a.need, a.who, a.self, {STARTER}
                     FROM _sf_approval a JOIN _sf_run r ON r.id = a.run WHERE a.run = ?1 AND a.step = ?2"
                ),
                [run, step],
                |row| {
                    let asked = Asked {
                        who: row.get(3)?,
                        themselves: row.get(4)?,
                        starter: row.get(5)?,
                    };
                    let state: String = row.get(0)?;
                    let until: Option<i64> = row.get(1)?;
                    Ok((asked, state, until, row.get::<_, i64>(2)?))
                },
            )
            .optional()
            .map_err(|e| failed(&e))?;
        // Whoever is not asked does not learn whether it exists.
        let Some((asked, state, until, need)) = found else {
            return Err(refused(ErrorKind::PermissionDenied, NOT_ASKED));
        };
        if let Some(why) = asked.refusal(by) {
            return Err(refused(ErrorKind::PermissionDenied, why));
        }
        if state != "open" || until.is_some_and(|until| until <= now) {
            return Err(refused(
                ErrorKind::PreconditionFailed,
                "This approval is over.",
            ));
        }
        let approved = args.get("approved").and_then(Value::as_bool) == Some(true);
        let kept = self.exec(
            "INSERT OR IGNORE INTO _sf_answer (run, step, person, approved, comment, at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![run, step, by.person, approved, text(args, "comment"), now],
        )?;
        if kept == 0 {
            return Err(refused(
                ErrorKind::PreconditionFailed,
                "This person has already answered.",
            ));
        }
        let answers = self.answers(run, step)?;
        let yes = answers
            .iter()
            .filter(|a| a.get("approved").and_then(Value::as_bool) == Some(true))
            .count();
        let missing = (need - i64::try_from(yes).unwrap_or(need)).max(0);
        let status = match (approved, missing) {
            (false, _) => "declined",
            (true, 0) => "approved",
            _ => "open",
        };
        if status != "open" {
            self.settle(run, step, status, &answers, now)?;
            self.exec(
                "UPDATE _sf_run SET wake = ?2 WHERE id = ?1 AND state = 'waiting'",
                params![run, now],
            )?;
        }
        Ok(json!({ "status": status, "missing": missing }))
    }

    /// The approval is over: its wait has what the step gives.
    fn settle(
        &self,
        run: &str,
        step: &str,
        status: &str,
        answers: &[Value],
        due: i64,
    ) -> Result<(), HostError> {
        self.exec(
            "UPDATE _sf_approval SET state = ?3 WHERE run = ?1 AND step = ?2",
            [run, step, status],
        )?;
        self.exec(
            "UPDATE _sf_wait SET due = ?3, value = ?4 WHERE run = ?1 AND step = ?2",
            params![
                run,
                step,
                due,
                json!({ "status": status, "answers": answers }).to_string()
            ],
        )?;
        Ok(())
    }

    /// The approvals of a run whose time is over.
    pub(crate) fn expire(&self, run: &str, now: i64) -> Result<(), HostError> {
        let late: Vec<(String, i64)> = self.rows(
            "SELECT step, until FROM _sf_approval WHERE run = ?1 AND state = 'open' AND until <= ?2",
            params![run, now],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        for (step, until) in late {
            self.settle(run, &step, "expired", &self.answers(run, &step)?, until)?;
        }
        Ok(())
    }
}
