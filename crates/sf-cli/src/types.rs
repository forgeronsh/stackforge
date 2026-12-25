//! `stackforge.d.ts`: the types of the app's tables and its connectors, so that the context of an action knows the
//! rows, the filters and the relations. Written by dev and build in a project whose tsconfig.json
//! includes it, and committed with it.

use std::collections::BTreeMap;
use std::path::Path;

use serde_json::Value;

pub const TYPES_FILE: &str = "stackforge.d.ts";

/// Writes the file when what it says changed. A folder that cannot be written keeps the one it
/// has: the types change nothing in what is built.
pub fn write(root: &Path, skeleton: &Value) {
    let path = root.join(TYPES_FILE);
    let wanted = std::fs::read_to_string(root.join("tsconfig.json"))
        .is_ok_and(|config| config.contains(&format!("\"{TYPES_FILE}\"")));
    if !wanted {
        return;
    }
    let text = render(skeleton);
    if std::fs::read_to_string(&path).is_ok_and(|now| now == text) {
        return;
    }
    let _read_only = std::fs::write(&path, text).is_err();
}

fn render(skeleton: &Value) -> String {
    let text = |value: &Value, key: &str| value.get(key).and_then(Value::as_str).map(str::to_owned);
    let tables: BTreeMap<String, String> = skeleton
        .get("definitions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|d| text(d, "kind").as_deref() == Some("table"))
        .filter_map(|d| {
            let (name, file, export) = (
                text(d, "name")?,
                text(d.get("location")?, "path")?,
                text(d, "export")?,
            );
            Some((name, format!("typeof import(\"./{file}\").{export}")))
        })
        .collect();
    let fields: String = tables
        .iter()
        .map(|(name, kind)| format!("    {}: {kind};\n", key(name)))
        .collect();
    let body = if fields.is_empty() {
        "  interface AppTables {}\n".to_owned()
    } else {
        format!("  interface AppTables {{\n{fields}  }}\n")
    };
    let connectors: String = skeleton
        .pointer("/manifest/connectors")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(name, connector)| {
            let kind = match text(connector, "type").as_deref() {
                Some("postgres" | "mysql") => "SqlConnector",
                _ => "Connector",
            };
            format!("    {}: {kind};\n", key(name))
        })
        .collect();
    let body = if connectors.is_empty() {
        body
    } else {
        format!("{body}  interface AppConnectors {{\n{connectors}  }}\n")
    };
    format!(
        "// Written by Stackforge from the tables of the app: commit it, do not edit it.\n\
         export {{}};\n\ndeclare module \"@stackforge/sdk\" {{\n{body}}}\n"
    )
}

/// A table's name as a key: in quotes unless it is a plain word.
fn key(name: &str) -> String {
    let plain = name
        .chars()
        .enumerate()
        .all(|(i, c)| c == '_' || c.is_ascii_alphabetic() || (i > 0 && c.is_ascii_digit()));
    if plain {
        name.to_owned()
    } else {
        format!("\"{name}\"")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn names_each_table_by_its_file() {
        let skeleton = json!({ "definitions": [
            { "kind": "table", "name": "notes", "location": { "path": "modules/notes/data/tables/notes.table.ts" }, "export": "notes" },
            { "kind": "table", "name": "deal-labels", "location": { "path": "modules/a/data/tables/l.table.ts" }, "export": "labels" },
            { "kind": "action", "name": "notes.add", "location": { "path": "x.ts" }, "export": "add" },
        ] });
        let text = render(&skeleton);
        assert!(
            text.contains(
                "    \"deal-labels\": typeof import(\"./modules/a/data/tables/l.table.ts\").labels;\n    notes: typeof"
            ),
            "{text}"
        );
        assert!(!text.contains("add") && !text.contains("AppConnectors"));
        let text = render(
            &json!({ "manifest": { "connectors": { "erp": {}, "old": { "type": "mysql" } } } }),
        );
        assert!(
            text.contains(
                "  interface AppConnectors {\n    erp: Connector;\n    old: SqlConnector;\n  }"
            ),
            "{text}"
        );
    }

    #[test]
    fn is_written_where_the_tsconfig_includes_it() {
        let root = std::env::temp_dir().join(format!("sf-types-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("tsconfig.json"), "{ \"include\": [\"app.ts\"] }").unwrap();
        write(&root, &json!({}));
        assert!(!root.join(TYPES_FILE).exists());
        std::fs::write(
            root.join("tsconfig.json"),
            "{ \"include\": [\"app.ts\", \"stackforge.d.ts\"] }",
        )
        .unwrap();
        write(&root, &json!({}));
        assert!(root.join(TYPES_FILE).exists());
        let _cleaned = std::fs::remove_dir_all(&root).is_ok();
    }
}
