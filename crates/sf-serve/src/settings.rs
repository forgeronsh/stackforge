//! The settings and flags of an app in the Local Runtime: `.stackforge/settings.json`, written by
//! the developer, by whom each value is for, as `access` of `people.json`:
//!
//! ```json
//! { "everyone": { "approval.above": 1000, "new.editor": true },
//!   "team:finance": { "approval.above": 200 } }
//! ```
//!
//! It is read at each request, so that a value counts as soon as the file is saved. Somebody in
//! two of its teams gets the value of the first, in alphabetical order.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};
use sf_core::host::{ErrorKind, HostError};
use sf_host::SettingSource;

pub struct DevSettings(PathBuf);

impl DevSettings {
    #[must_use]
    pub fn of(project_root: &Path) -> Self {
        Self(project_root.join(".stackforge").join("settings.json"))
    }

    fn read(&self) -> Result<Map<String, Value>, String> {
        let text = match std::fs::read_to_string(&self.0) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Map::new()),
            Err(error) => return Err(error.to_string()),
        };
        let all: Map<String, Value> = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        for (to, values) in &all {
            let known = to == "everyone" || to.starts_with("team:") || to.starts_with("person:");
            if !known || !values.is_object() {
                return Err(format!(
                    "`{to}`: write \"everyone\", \"team:<id>\" or \"person:<id>\", then its values by name"
                ));
            }
        }
        Ok(all)
    }

    /// The names the file gives a value to and the app does not declare, or why it is unreadable.
    ///
    /// # Errors
    /// The reason, in words.
    pub fn unknown(&self, declared: &BTreeSet<String>) -> Result<BTreeSet<String>, String> {
        let given = self.read()?;
        let names = given
            .values()
            .filter_map(Value::as_object)
            .flat_map(Map::keys);
        Ok(names
            .filter(|name| !declared.contains(*name))
            .cloned()
            .collect())
    }
}

impl SettingSource for DevSettings {
    fn given(&self, _app: &str) -> Result<Vec<Value>, HostError> {
        let given = self.read().map_err(|why| {
            HostError::new(
                ErrorKind::PreconditionFailed,
                format!(".stackforge/settings.json cannot be read: {why}."),
            )
        })?;
        Ok(given
            .iter()
            .flat_map(|(to, values)| {
                values
                    .as_object()
                    .into_iter()
                    .flatten()
                    .map(move |(name, value)| json!({ "name": name, "to": to, "value": value }))
            })
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_developer_writes_the_values_in_a_file() {
        let root = std::env::temp_dir().join(format!("sf-dev-settings-{}", std::process::id()));
        std::fs::create_dir_all(root.join(".stackforge")).unwrap();
        let settings = DevSettings::of(&root);
        assert_eq!(settings.given("a").unwrap(), Vec::<Value>::new());

        let write = |text: &str| std::fs::write(&settings.0, text).unwrap();
        write(r#"{ "team:finance": { "above": 2 }, "everyone": { "above": 1, "editro": true } }"#);
        assert_eq!(
            settings.given("a").unwrap(),
            [
                json!({ "name": "above", "to": "everyone", "value": 1 }),
                json!({ "name": "editro", "to": "everyone", "value": true }),
                json!({ "name": "above", "to": "team:finance", "value": 2 }),
            ]
        );
        let declared = BTreeSet::from(["above".to_owned()]);
        assert_eq!(
            settings.unknown(&declared).unwrap(),
            BTreeSet::from(["editro".to_owned()])
        );

        write(r#"{ "above": 1 }"#);
        let refused = settings.given("a").unwrap_err();
        assert!(refused.message.contains("team:<id>"), "{}", refused.message);
        std::fs::remove_dir_all(&root).unwrap();
    }
}
