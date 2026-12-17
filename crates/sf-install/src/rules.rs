//! Which migrations destroy data. The rule of non-destructive updates is its own piece of work
//! (automatic updates): it plugs in here through [`MigrationRule`]. Until then the server uses
//! [`ObviousDestruction`], which flags the statements that delete data outright.

/// Says why a migration destroys data, one reason per statement; empty when it does not.
pub trait MigrationRule: Send + Sync {
    fn destructive(&self, name: &str, sql: &str) -> Vec<String>;
}

/// `DROP TABLE`, `ALTER TABLE … DROP COLUMN` and `DELETE FROM`: what a person reads as « this
/// deletes data » without knowing the schema.
#[derive(Debug, Clone, Copy, Default)]
pub struct ObviousDestruction;

impl MigrationRule for ObviousDestruction {
    fn destructive(&self, _name: &str, sql: &str) -> Vec<String> {
        let text = normalize(sql);
        let mut reasons = Vec::new();
        for statement in text.split(';') {
            let words: Vec<&str> = statement.split_whitespace().collect();
            let has = |a: &str, b: &str| words.windows(2).any(|w| w == [a, b]);
            let after = |a: &str, b: &str| {
                words
                    .windows(3)
                    .find(|w| w.first() == Some(&a) && w.get(1) == Some(&b))
                    .and_then(|w| w.get(2))
                    .map(|s| s.trim_matches(['"', '`', '[', ']']).to_lowercase())
                    .unwrap_or_default()
            };
            if has("DROP", "TABLE") {
                reasons.push(format!(
                    "deletes the table {} and its rows",
                    after("DROP", "TABLE")
                ));
            } else if has("DROP", "COLUMN") {
                reasons.push(format!("deletes the column {}", after("DROP", "COLUMN")));
            } else if has("DELETE", "FROM") {
                reasons.push(format!("deletes rows of {}", after("DELETE", "FROM")));
            }
        }
        reasons
    }
}

/// Upper case, comments and string literals removed, so that words are found where they are
/// statements and not in a comment or a value.
fn normalize(sql: &str) -> String {
    let mut out = String::with_capacity(sql.len());
    let mut chars = sql.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '-' if chars.peek() == Some(&'-') => {
                for n in chars.by_ref() {
                    if n == '\n' {
                        break;
                    }
                }
                out.push(' ');
            }
            '/' if chars.peek() == Some(&'*') => {
                chars.next();
                let mut star = false;
                for n in chars.by_ref() {
                    if star && n == '/' {
                        break;
                    }
                    star = n == '*';
                }
                out.push(' ');
            }
            '\'' => {
                for n in chars.by_ref() {
                    if n == '\'' {
                        break;
                    }
                }
                out.push_str(" '' ");
            }
            ';' => out.push_str(" ; "),
            '(' | ')' | ',' => out.push(' '),
            _ => out.extend(c.to_uppercase()),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{MigrationRule, ObviousDestruction};

    #[test]
    fn flags_what_deletes_data() {
        let rule = ObviousDestruction;
        assert_eq!(
            rule.destructive("x", "drop table legacy_stage;"),
            ["deletes the table legacy_stage and its rows"]
        );
        assert_eq!(
            rule.destructive("x", "ALTER TABLE deals DROP COLUMN stage"),
            ["deletes the column stage"]
        );
        assert_eq!(
            rule.destructive("x", "DELETE FROM notes WHERE 1"),
            ["deletes rows of notes"]
        );
    }

    #[test]
    fn leaves_additions_and_words_in_comments_or_values() {
        let rule = ObviousDestruction;
        let sql = "-- drop table x\nCREATE TABLE a (id TEXT); /* DELETE FROM a */\nINSERT INTO a VALUES ('drop table b');\nALTER TABLE a ADD COLUMN b TEXT;";
        assert!(rule.destructive("x", sql).is_empty());
    }
}
