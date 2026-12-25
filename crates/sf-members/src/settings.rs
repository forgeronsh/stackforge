//! What an Organization gives to the settings and flags of its apps (`settings.ts` of host-core in
//! Rust): kept beside who gets which app, so that going back to an older version of an app
//! changes none of it. `fixtures/settings/changes.json` holds both to the same answers.

use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::store::{MemberError, Members};

/// `position` is the order of the teams, from 1; 0 for everyone and for a person.
/// `app_setting_declared` is what the running version of each app declares.
pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS app_setting (app TEXT NOT NULL, name TEXT NOT NULL, subject TEXT NOT NULL, value TEXT NOT NULL, position INTEGER NOT NULL, percent INTEGER, locked INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL, updated_by TEXT NOT NULL, PRIMARY KEY (app, name, subject));
CREATE TABLE IF NOT EXISTS app_setting_declared (app TEXT PRIMARY KEY, declared TEXT NOT NULL);
";

/// The most a value takes, in bytes of JSON: more is data of the app.
const VALUE_BYTES: usize = 2048;

/// One change, as the control plane of Forgeron Cloud takes it too (`SettingChange`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "kebab-case", deny_unknown_fields)]
pub enum SettingChange {
    Set {
        name: String,
        /// `everyone`, `team:<id>` or `person:<id>`.
        to: String,
        value: Value,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        percent: Option<u8>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        locked: Option<bool>,
    },
    Unset {
        name: String,
        to: String,
    },
    Order {
        name: String,
        teams: Vec<String>,
    },
}

impl SettingChange {
    fn name(&self) -> &str {
        match self {
            Self::Set { name, .. } | Self::Unset { name, .. } | Self::Order { name, .. } => name,
        }
    }
}

struct Row {
    name: String,
    /// `{ to, value, percent?, locked? }`
    given: Map<String, Value>,
    updated: i64,
    by: String,
}

fn refused<T>(message: String) -> Result<T, MemberError> {
    Err(MemberError::Refused(message))
}

fn text<'a>(of: &'a Value, key: &str) -> Option<&'a str> {
    of.get(key).and_then(Value::as_str)
}

/// What a JSON Schema says of a value: why it is refused, or `None`. What Zod checks and a JSON
/// Schema cannot say (a rule between two fields) is left to the app, which passes the value over.
struct Judge(Option<jsonschema::Validator>);

impl Judge {
    fn of(setting: &Value) -> Self {
        let read = |schema| {
            let options = jsonschema::options().should_validate_formats(true);
            options.build(schema).ok()
        };
        Self(setting.get("schema").and_then(read))
    }

    fn problem(&self, value: &Value) -> Option<String> {
        let error = self.0.as_ref()?.validate(value).err()?;
        let at = error.instance_path().to_string();
        let at = if at.is_empty() {
            at
        } else {
            format!(" (at {})", at.trim_start_matches('/').replace('/', "."))
        };
        Some(format!("{error}{at}"))
    }
}

/// `{ settings, flags }` of a manifest, each setting with its schema in place of its name; `None`
/// for an app that has none.
#[must_use]
pub fn declared_settings(manifest: &Value) -> Option<Value> {
    let section = |key: &str| manifest.get(key).and_then(Value::as_object).cloned();
    let (settings, flags) = (section("settings"), section("flags"));
    if settings.is_none() && flags.is_none() {
        return None;
    }
    let mut settings = settings.unwrap_or_default();
    for setting in settings.values_mut() {
        let schema = text(setting, "schema").and_then(|id| manifest.get("schemas")?.get(id));
        let schema = schema.cloned().unwrap_or_else(|| json!({}));
        if let Some(fields) = setting.as_object_mut() {
            fields.insert("schema".into(), schema);
        }
    }
    Some(json!({ "settings": settings, "flags": flags.unwrap_or_default() }))
}

impl Members {
    /// What the running version of an app declares, from [`declared_settings`].
    ///
    /// # Errors
    /// When the store fails.
    pub fn keep_settings(&self, app: &str, declared: Option<&Value>) -> Result<(), MemberError> {
        let declared = declared.map_or_else(
            || json!({ "settings": {}, "flags": {} }).to_string(),
            Value::to_string,
        );
        self.conn.execute(
            "INSERT INTO app_setting_declared (app, declared) VALUES (?1, ?2) ON CONFLICT (app) DO UPDATE SET declared = excluded.declared",
            params![app, declared],
        )?;
        Ok(())
    }

    /// The app was removed: what it was given waits for it to come back, or to be erased
    /// (`forget_app`).
    ///
    /// # Errors
    /// When the store fails.
    pub fn undeclare_settings(&self, app: &str) -> Result<(), MemberError> {
        let sql = "DELETE FROM app_setting_declared WHERE app = ?1";
        self.conn.execute(sql, params![app])?;
        Ok(())
    }

    fn setting_rows(&self, app: &str) -> Result<Vec<Row>, MemberError> {
        let mut rows = self.conn.prepare(
            "SELECT name, subject, value, percent, locked, updated, updated_by FROM app_setting WHERE app = ?1 ORDER BY name, position, subject",
        )?;
        let rows = rows.query_map(params![app], |row| {
            let value: String = row.get(2)?;
            let mut given = Map::new();
            given.insert("to".into(), row.get::<_, String>(1)?.into());
            let value = serde_json::from_str(&value).unwrap_or(Value::Null);
            given.insert("value".into(), value);
            if let Some(percent) = row.get::<_, Option<i64>>(3)? {
                given.insert("percent".into(), percent.into());
            }
            if row.get(4)? {
                given.insert("locked".into(), true.into());
            }
            Ok(Row {
                name: row.get(0)?,
                given,
                updated: row.get(5)?,
                by: row.get(6)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// Everything given to an app, for its host: `{ name, to, value, percent?, locked? }`.
    ///
    /// # Errors
    /// When the store fails.
    pub fn settings_given(&self, app: &str) -> Result<Vec<Value>, MemberError> {
        let named = |row: Row| {
            let mut given = row.given;
            given.insert("name".into(), row.name.into());
            Value::Object(given)
        };
        Ok(self.setting_rows(app)?.into_iter().map(named).collect())
    }

    fn declared(&self, app: &str) -> Result<Value, MemberError> {
        let declared: Option<String> = self
            .conn
            .query_row(
                "SELECT declared FROM app_setting_declared WHERE app = ?1",
                params![app],
                |row| row.get(0),
            )
            .optional()?;
        match declared {
            Some(declared) => Ok(serde_json::from_str(&declared).unwrap_or(Value::Null)),
            None => refused(format!("There is no app {app}.")),
        }
    }

    /// What the app declares, with what was given to each: `admin.settings.list`. `at` writes a
    /// time in seconds.
    ///
    /// # Errors
    /// When there is no such app, or when the store fails.
    pub fn settings(&self, app: &str, at: fn(i64) -> String) -> Result<Value, MemberError> {
        let declared = self.declared(app)?;
        let rows = self.setting_rows(app)?;
        let under = |name: &str| -> Vec<Value> {
            let own = rows.iter().filter(|row| row.name == name);
            own.map(|row| {
                let mut value = row.given.clone();
                value.insert("updated_at".into(), at(row.updated).into());
                value.insert("updated_by".into(), row.by.clone().into());
                Value::Object(value)
            })
            .collect()
        };
        let section = |key: &str, fields: &[&str]| -> Vec<Value> {
            let all = declared.get(key).and_then(Value::as_object);
            all.into_iter()
                .flatten()
                .map(|(name, of)| {
                    let mut values = under(name);
                    if values.is_empty() {
                        values = text(of, "was").map(under).unwrap_or_default();
                    }
                    let judge = Judge::of(of);
                    for value in values.iter_mut().filter_map(Value::as_object_mut) {
                        let problem = value.get("value").and_then(|v| judge.problem(v));
                        if let Some(problem) = problem {
                            value.insert("problem".into(), problem.into());
                        }
                    }
                    let mut view = Map::new();
                    view.insert("name".into(), name.clone().into());
                    for field in fields {
                        let value = of.get(*field).cloned().unwrap_or(Value::Null);
                        view.insert((*field).to_owned(), value);
                    }
                    view.insert("values".into(), values.into());
                    Value::Object(view)
                })
                .collect()
        };
        Ok(json!({
            "settings": section("settings", &["label", "description", "scope", "required", "schema"]),
            "flags": section("flags", &["description", "default", "until"]),
        }))
    }

    /// What an admin gave that counts in the running version and would not in `next`, a
    /// manifest: they decide before it installs. A flag is not here: it is meant to go.
    ///
    /// # Errors
    /// When the store fails.
    pub fn settings_lost(&self, app: &str, next: &Value) -> Result<Vec<String>, MemberError> {
        let Ok(running) = self.settings(app, |_| String::new()) else {
            return Ok(Vec::new());
        };
        let next = declared_settings(next).unwrap_or(Value::Null);
        let next = next.get("settings").and_then(Value::as_object);
        let mut lost = Vec::new();
        for setting in running
            .get("settings")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let name = text(setting, "name").unwrap_or_default();
            let values = setting.get("values").and_then(Value::as_array).into_iter();
            let mut given = values
                .flatten()
                .filter(|v| v.get("problem").is_none())
                .peekable();
            if given.peek().is_none() {
                continue;
            }
            let renamed = |all: &'_ Map<String, Value>| {
                all.values().find(|s| text(s, "was") == Some(name)).cloned()
            };
            let now = next.and_then(|all| all.get(name).cloned().or_else(|| renamed(all)));
            let Some(now) = now else {
                lost.push(format!(
                    "setting {name}: it is gone, and what was given to it no longer counts"
                ));
                continue;
            };
            let judge = Judge::of(&now);
            for row in given {
                let value = row.get("value").unwrap_or(&Value::Null);
                if judge.problem(value).is_some() {
                    let shown = value.to_string();
                    let shown = if shown.len() > 60 {
                        "the value"
                    } else {
                        &shown
                    };
                    let to = text(row, "to").unwrap_or_default();
                    lost.push(format!(
                        "setting {name}: {shown} given to {to} is no longer accepted"
                    ));
                }
            }
        }
        Ok(lost)
    }

    /// Makes one change at `now`, in seconds; gives whether something changed.
    ///
    /// # Errors
    /// `Refused`, in a sentence for whoever asked; or when the store fails.
    pub fn change_setting(
        &self,
        app: &str,
        change: &SettingChange,
        by: &str,
        now: i64,
    ) -> Result<bool, MemberError> {
        let name = change.name();
        let declared = self.declared(app)?;
        let of = |key: &str| declared.get(key).and_then(|all| all.get(name));
        let setting = of("settings");
        let Some(found) = setting.or_else(|| of("flags")) else {
            return refused(format!("{app} declares no setting or flag {name}."));
        };
        let scope = setting.map_or("flag", |s| text(s, "scope").unwrap_or("instance"));
        self.check_setting(change, scope)?;
        if let (Some(setting), SettingChange::Set { value, .. }) = (setting, change)
            && let Some(problem) = Judge::of(setting).problem(value)
        {
            return refused(format!("{name} does not take this value: {problem}"));
        }
        let was = text(found, "was");
        let tx = self.conn.unchecked_transaction()?;
        if let SettingChange::Unset { to, .. } = change {
            // Under both names: the version before must not bring back what an admin took away.
            let gone = tx.execute(
                "DELETE FROM app_setting WHERE app = ?1 AND name IN (?2, ?3) AND subject = ?4",
                params![app, name, was.unwrap_or(name), to],
            )?;
            tx.commit()?;
            return Ok(gone > 0);
        }
        if let Some(was) = was {
            // The first change under the new name takes the others along; the old ones stay for
            // the version before.
            tx.execute(
                "INSERT INTO app_setting (app, name, subject, value, position, percent, locked, updated, updated_by) SELECT app, ?1, subject, value, position, percent, locked, updated, updated_by FROM app_setting WHERE app = ?2 AND name = ?3 AND NOT EXISTS (SELECT 1 FROM app_setting WHERE app = ?2 AND name = ?1)",
                params![name, app, was],
            )?;
        }
        match change {
            SettingChange::Unset { .. } => {}
            SettingChange::Order { teams, .. } => {
                let kept: Vec<String> = {
                    let mut kept = tx.prepare(
                        "SELECT substr(subject, 6) FROM app_setting WHERE app = ?1 AND name = ?2 AND position > 0 ORDER BY position",
                    )?;
                    let kept = kept.query_map(params![app, name], |row| row.get(0))?;
                    kept.collect::<Result<_, _>>()?
                };
                if let Some(missing) = teams.iter().find(|team| !kept.contains(team)) {
                    return refused(format!(
                        "The team {missing} has no value of its own for {name}."
                    ));
                }
                let after = kept.iter().filter(|team| !teams.contains(team));
                for (position, team) in (1_i64..).zip(teams.iter().chain(after)) {
                    tx.execute(
                        "UPDATE app_setting SET position = ?1 WHERE app = ?2 AND name = ?3 AND subject = ?4",
                        params![position, app, name, format!("team:{team}")],
                    )?;
                }
            }
            SettingChange::Set {
                to,
                value,
                percent,
                locked,
                ..
            } => {
                tx.execute(
                    "INSERT INTO app_setting (app, name, subject, value, position, percent, locked, updated, updated_by) VALUES (?1, ?2, ?3, ?4, CASE WHEN ?3 LIKE 'team:%' THEN (SELECT coalesce(max(position), 0) + 1 FROM app_setting WHERE app = ?1 AND name = ?2) ELSE 0 END, ?5, ?6, ?7, ?8) ON CONFLICT (app, name, subject) DO UPDATE SET value = excluded.value, percent = excluded.percent, locked = excluded.locked, updated = excluded.updated, updated_by = excluded.updated_by",
                    params![app, name, to, value.to_string(), percent, *locked == Some(true), now, by],
                )?;
            }
        }
        tx.commit()?;
        Ok(true)
    }

    fn check_setting(&self, change: &SettingChange, scope: &str) -> Result<(), MemberError> {
        let SettingChange::Set {
            name,
            to,
            value,
            percent,
            locked,
        } = change
        else {
            return Ok(());
        };
        let everyone = to == "everyone";
        if scope == "flag" && !value.is_boolean() {
            return refused(format!("{name} is a flag: it is true or false."));
        }
        if percent.is_some() && !(scope == "flag" && everyone && *value == Value::Bool(true)) {
            return refused(
                "Only a flag that is on for everyone opens to a part of the people.".to_owned(),
            );
        }
        if percent.is_some_and(|percent| percent > 100) {
            return refused("A part of the people is 0 to 100 percent.".to_owned());
        }
        if *locked == Some(true) && !everyone {
            return refused("Only the value of everyone is locked.".to_owned());
        }
        if !everyone {
            let (kind, id) = to.split_once(':').unwrap_or_default();
            if scope == "instance" {
                return refused(format!("{name} is set for everyone only."));
            }
            if scope == "team" && kind != "team" {
                return refused(format!("{name} is set for everyone or for a team."));
            }
            let known = match kind {
                "team" => self.teams()?.iter().any(|(team, _)| team == id),
                "person" => self.person(id)?.is_some(),
                _ => false,
            };
            if !known {
                return refused(format!("There is no {kind} {id}."));
            }
        }
        if value.to_string().len() > VALUE_BYTES {
            return refused("A value holds 2 KiB at most.".to_owned());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use sf_core::access::SessionPolicy;

    use super::*;

    #[test]
    fn changes_what_was_given_as_the_shared_fixture_says() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../fixtures/settings/changes.json"
        );
        let case: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let m = Members::memory(SessionPolicy::default()).unwrap();
        for team in case["teams"].as_array().unwrap() {
            m.put_team(team.as_str().unwrap(), "A team").unwrap();
        }
        for person in case["people"].as_array().unwrap() {
            m.conn
                .execute(
                    "INSERT INTO person (id, kind, email, created) VALUES (?1, 'member', 'lea@moreau.fr', 0)",
                    params![person.as_str().unwrap()],
                )
                .unwrap();
        }
        let app = case["app"].as_str().unwrap();
        for step in case["steps"].as_array().unwrap() {
            let declared = step["declared"].as_str().unwrap_or("declared");
            m.keep_settings(app, Some(&case[declared])).unwrap();
            if let Some(change) = step.get("change") {
                let change: SettingChange = serde_json::from_value(change.clone()).unwrap();
                let by = case["by"].as_str().unwrap();
                let made = m.change_setting(app, &change, by, case["now"].as_i64().unwrap());
                match step.get("refused") {
                    Some(why) => {
                        let mut said = made.unwrap_err().to_string();
                        let cut = "does not take this value";
                        if let Some(at) = said.find(cut) {
                            said.truncate(at + cut.len());
                        }
                        assert_eq!(json!(said), *why);
                    }
                    None => {
                        assert_eq!(made.unwrap(), step["changed"].as_bool().unwrap_or(true));
                    }
                }
            }
            if let Some(given) = step.get("given") {
                assert_eq!(json!(m.settings_given(app).unwrap()), *given);
            }
        }
        let view = m.settings(app, |at| at.to_string()).unwrap();
        assert_eq!(view["settings"][0]["name"], "approval.above");
        assert_eq!(view["settings"][0]["values"][1]["to"], "team:sales");
        assert_eq!(view["settings"][0]["description"], Value::Null);
        assert_eq!(
            view["flags"][0]["values"][0],
            json!({ "to": "everyone", "value": true, "percent": 20, "updated_at": "1798189200", "updated_by": "per_ada" })
        );
        // A later version takes less: its manifest names the schemas.
        let mut next = case["after"].clone();
        let mut schemas = Map::new();
        for (name, setting) in next["settings"].as_object_mut().unwrap() {
            schemas.insert(name.clone(), setting["schema"].take());
            setting["schema"] = json!(name);
        }
        next["schemas"] = schemas.into();
        assert_eq!(json!(m.settings_lost(app, &next).unwrap()), case["lost"]);
        m.keep_settings(app, Some(&case["after"])).unwrap();
        let view = m.settings(app, |at| at.to_string()).unwrap();
        let values = &view["settings"][0]["values"];
        assert_eq!(values[0]["problem"], Value::Null);
        assert!(values[1]["problem"].as_str().unwrap().contains("300"));
        // Removed, then erased.
        m.undeclare_settings(app).unwrap();
        assert!(m.settings(app, |at| at.to_string()).is_err());
        assert!(!m.settings_given(app).unwrap().is_empty());
        m.forget_app(app).unwrap();
        assert!(m.settings_given(app).unwrap().is_empty());
    }

    #[test]
    fn a_setting_is_declared_with_its_schema() {
        assert_eq!(declared_settings(&json!({ "actions": {} })), None);
        let manifest = json!({
            "settings": { "a": { "label": "A", "schema": "a.schema" } },
            "schemas": { "a.schema": { "type": "number" } },
        });
        assert_eq!(
            declared_settings(&manifest),
            Some(
                json!({ "settings": { "a": { "label": "A", "schema": { "type": "number" } } }, "flags": {} })
            )
        );
    }
}
