//! Each rule on its smallest migration: what an update may do on its own, and what it may not.

#![expect(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "test helpers outside #[test] functions"
)]
use sf_migrate::{Migration, Verdict, check, check_update, codes};

const BASE: &str = r#"CREATE TABLE "deals" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "stage" TEXT NOT NULL,
  "note" TEXT
);
CREATE INDEX "deals_stage" ON "deals" ("stage");
CREATE TRIGGER "deals_touch" AFTER UPDATE ON "deals" BEGIN SELECT 1; END;
CREATE VIEW "open_deals" AS SELECT * FROM "deals" WHERE "stage" <> 'won';
"#;

/// The codes the second file gets, on top of BASE.
fn codes_of(sql: &str) -> Vec<&'static str> {
    let report = check(&[
        Migration {
            name: "20261201000000_base.sql",
            sql: BASE,
        },
        Migration {
            name: "20261217000000_next.sql",
            sql,
        },
    ])
    .unwrap();
    assert!(report.files[0].findings.is_empty(), "{:?}", report.files[0]);
    report.files[1].findings.iter().map(|f| f.code).collect()
}

#[test]
fn additions_update_on_their_own() {
    let sql = r#"
CREATE TABLE "stages" ("id" TEXT PRIMARY KEY NOT NULL, "label" TEXT NOT NULL);
CREATE UNIQUE INDEX "stages_label" ON "stages" ("label");
ALTER TABLE "deals" ADD COLUMN "owner" TEXT;
ALTER TABLE "deals" ADD COLUMN "amount" INTEGER NOT NULL DEFAULT 0;
UPDATE "deals" SET "owner" = 'nobody';
CREATE INDEX "deals_owner" ON "deals" ("owner");
INSERT INTO "deals" ("id", "stage") VALUES ('seed', 'lead');
CREATE VIEW "big_deals" AS SELECT * FROM "deals" WHERE "amount" > 1000;
"#;
    assert_eq!(codes_of(sql), Vec::<&str>::new());
}

#[test]
fn a_file_may_change_what_it_created_itself() {
    let sql = r#"
CREATE TABLE "tmp" ("id" TEXT PRIMARY KEY NOT NULL, "x" TEXT NOT NULL);
CREATE UNIQUE INDEX "tmp_x" ON "tmp" ("x");
ALTER TABLE "tmp" RENAME COLUMN "x" TO "y";
DELETE FROM "tmp";
DROP TABLE "tmp";
"#;
    assert_eq!(codes_of(sql), Vec::<&str>::new());
}

#[test]
fn dropping_data_is_refused() {
    // The view that reads it stays, broken: SQLite does not refuse it, the rule does.
    assert_eq!(codes_of(r#"DROP TABLE "deals";"#), [codes::DROPS]);
    assert_eq!(
        codes_of(r#"ALTER TABLE "deals" DROP COLUMN "note";"#),
        [codes::DROPS]
    );
}

#[test]
fn renaming_breaks_the_previous_version() {
    assert_eq!(
        codes_of(r#"ALTER TABLE "deals" RENAME COLUMN "note" TO "notes";"#),
        [codes::BREAKS_PREVIOUS]
    );
    let renamed =
        codes_of(r#"DROP VIEW "open_deals"; ALTER TABLE "deals" RENAME TO "opportunities";"#);
    assert_eq!(renamed, [codes::BREAKS_PREVIOUS, codes::BREAKS_PREVIOUS]);
}

#[test]
fn deleting_or_overwriting_rows_is_refused() {
    assert_eq!(
        codes_of(r#"DELETE FROM "deals";"#),
        [codes::OVERWRITES_ROWS]
    );
    assert_eq!(
        codes_of(r#"UPDATE "deals" SET "stage" = 'lead' WHERE "stage" = 'new';"#),
        [codes::OVERWRITES_ROWS]
    );
}

#[test]
fn a_not_null_column_needs_a_default() {
    assert_eq!(
        codes_of(r#"ALTER TABLE "deals" ADD COLUMN "owner" TEXT NOT NULL;"#),
        [codes::NOT_NULL_WITHOUT_DEFAULT]
    );
}

#[test]
fn a_unique_index_on_existing_rows_is_refused() {
    assert_eq!(
        codes_of(r#"CREATE UNIQUE INDEX "deals_note" ON "deals" ("note");"#),
        [codes::UNIQUE_ON_EXISTING]
    );
}

#[test]
fn host_statements_are_refused() {
    assert_eq!(
        codes_of("PRAGMA foreign_keys = ON;"),
        [codes::HOST_STATEMENT]
    );
    assert_eq!(
        codes_of(r#"CREATE TEMP TABLE "scratch" ("x");"#),
        [codes::HOST_STATEMENT]
    );
    assert_eq!(
        codes_of("ATTACH DATABASE ':memory:' AS other;"),
        [codes::HOST_STATEMENT]
    );
}

#[test]
fn indexes_and_triggers_warn() {
    assert_eq!(
        codes_of(r#"DROP INDEX "deals_stage";"#),
        [codes::DROPS_INDEX_OR_TRIGGER]
    );
    assert_eq!(
        codes_of(r#"DROP TRIGGER "deals_touch";"#),
        [codes::DROPS_INDEX_OR_TRIGGER]
    );
    assert_eq!(
        codes_of(
            r#"CREATE TRIGGER "deals_guard" BEFORE INSERT ON "deals" BEGIN SELECT RAISE(ABORT, 'no'); END;"#
        ),
        [codes::TRIGGER_ON_EXISTING]
    );
}

#[test]
fn a_failing_statement_is_reported_where_it_is() {
    let sql = "CREATE TABLE \"a\" (\"id\");\nALTER TABLE \"missing\" ADD COLUMN \"x\" TEXT;\n";
    let report = check(&[Migration {
        name: "20261217000000_a.sql",
        sql,
    }])
    .unwrap();
    let finding = &report.files[0].findings[0];
    assert_eq!(finding.code, codes::DOES_NOT_APPLY);
    assert_eq!(report.verdict(), Verdict::Refused);
    // Not located: SQLite refuses it while preparing, before it gives the text back.
    assert!(
        finding.message.contains("no such table"),
        "{}",
        finding.message
    );
}

#[test]
fn findings_point_at_their_statement() {
    let sql = "ALTER TABLE \"deals\" ADD COLUMN \"a\" TEXT;\nALTER TABLE \"deals\" DROP COLUMN \"note\";\n";
    let report = check(&[
        Migration {
            name: "20261201000000_base.sql",
            sql: BASE,
        },
        Migration {
            name: "20261217000000_next.sql",
            sql,
        },
    ])
    .unwrap();
    let span = report.files[1].findings[0].span.unwrap();
    assert_eq!(
        &sql[span.start..span.end],
        "ALTER TABLE \"deals\" DROP COLUMN \"note\";"
    );
}

#[test]
fn a_declared_destructive_migration_waits_for_a_confirmation() {
    let sql = "-- stackforge: destructive the legacy stage is gone since 2.0\nALTER TABLE \"deals\" DROP COLUMN \"note\";\n";
    let report = check(&[
        Migration {
            name: "20261201000000_base.sql",
            sql: BASE,
        },
        Migration {
            name: "20261217000000_next.sql",
            sql,
        },
    ])
    .unwrap();
    let file = &report.files[1];
    assert_eq!(
        file.declared.as_deref(),
        Some("the legacy stage is gone since 2.0")
    );
    assert_eq!(file.effects, ["drops column deals.note"]);
    let codes: Vec<_> = file.findings.iter().map(|f| f.code).collect();
    assert_eq!(codes, [codes::DECLARED_DESTRUCTIVE]);
    assert_eq!(report.verdict(), Verdict::NeedsConfirmation);
}

#[test]
fn the_mark_does_not_excuse_host_statements() {
    let sql = "-- stackforge: destructive\nPRAGMA journal_mode = WAL;\n";
    let report = check(&[Migration {
        name: "20261217000000_a.sql",
        sql,
    }])
    .unwrap();
    assert_eq!(report.verdict(), Verdict::Refused);
}

#[test]
fn an_update_is_checked_against_what_the_instance_holds() {
    let applied = [Migration {
        name: "20261201000000_base.sql",
        sql: BASE,
    }];
    let pending = [Migration {
        name: "20261217000000_next.sql",
        sql: r#"ALTER TABLE "deals" ADD COLUMN "owner" TEXT;"#,
    }];
    let report = check_update(&applied, &pending).unwrap();
    assert_eq!(report.files.len(), 1);
    assert_eq!(report.verdict(), Verdict::Automatic);
}

#[test]
fn the_apps_of_the_repository_update_on_their_own() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    for dir in ["catalog/notes/migrations", "examples/hello/migrations"] {
        let mut files: Vec<_> = std::fs::read_dir(root.join(dir))
            .unwrap()
            .map(|e| e.unwrap().path())
            .collect();
        files.sort();
        let texts: Vec<(String, String)> = files
            .iter()
            .map(|p| {
                (
                    p.file_name().unwrap().to_string_lossy().into_owned(),
                    std::fs::read_to_string(p).unwrap(),
                )
            })
            .collect();
        let migrations: Vec<Migration<'_>> = texts
            .iter()
            .map(|(name, sql)| Migration { name, sql })
            .collect();
        let report = check(&migrations).unwrap();
        assert_eq!(report.verdict(), Verdict::Automatic, "{dir}: {report:?}");
    }
}

#[test]
fn a_key_is_checked_at_once() {
    let key = |rest: &str| {
        codes_of(&format!(
            r#"CREATE TABLE "notes" ("id" TEXT PRIMARY KEY NOT NULL, "dealId" TEXT REFERENCES "deals" ("id") {rest});"#
        ))
    };
    assert_eq!(key("ON DELETE CASCADE"), Vec::<&str>::new());
    assert_eq!(
        key("DEFERRABLE INITIALLY IMMEDIATE /* never INITIALLY DEFERRED */"),
        Vec::<&str>::new()
    );
    assert_eq!(
        key("DEFAULT 'INITIALLY DEFERRED' -- it''s\n"),
        Vec::<&str>::new()
    );
    assert_eq!(
        key("deferrable initially -- late\n deferred"),
        [codes::DEFERRED_KEY]
    );
    assert_eq!(
        codes_of(
            r#"ALTER TABLE "deals" ADD COLUMN "é" TEXT REFERENCES "deals" ("id") DEFERRABLE INITIALLY DEFERRED;"#
        ),
        [codes::DEFERRED_KEY]
    );
}
