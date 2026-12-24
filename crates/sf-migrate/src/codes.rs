//! The codes of the migration rules, in the analysis family (SF1xxx). Their titles and severities
//! are registered in `packages/contracts/src/diagnostics/codes.ts` and in sf-analyze's list.

/// A statement fails on SQLite, on the schema the files before it built.
pub const DOES_NOT_APPLY: &str = "SF1029";
/// Drops a table or a column the previous version has.
pub const DROPS: &str = "SF1030";
/// Renames or removes what the previous version reads (table, column, view).
pub const BREAKS_PREVIOUS: &str = "SF1031";
/// Deletes rows, or overwrites values, the previous version wrote.
pub const OVERWRITES_ROWS: &str = "SF1032";
/// Adds a NOT NULL column without a default to a table the previous version writes.
pub const NOT_NULL_WITHOUT_DEFAULT: &str = "SF1033";
/// Adds a unique index to a table the previous version writes.
pub const UNIQUE_ON_EXISTING: &str = "SF1034";
/// A statement the host runs itself: pragma, transaction, attach, temp objects, the host's table.
pub const HOST_STATEMENT: &str = "SF1035";
/// Drops an index or a trigger the previous version has (warning).
pub const DROPS_INDEX_OR_TRIGGER: &str = "SF1036";
/// Adds a trigger to a table the previous version writes (warning).
pub const TRIGGER_ON_EXISTING: &str = "SF1037";
/// The file says it is destructive: the update waits for a confirmation (warning).
pub const DECLARED_DESTRUCTIVE: &str = "SF1038";
/// A foreign key checked at the end of the transaction (`DEFERRABLE INITIALLY DEFERRED`).
pub const DEFERRED_KEY: &str = "SF1041";

/// Every code, in order.
pub const ALL: &[&str] = &[
    DOES_NOT_APPLY,
    DROPS,
    BREAKS_PREVIOUS,
    OVERWRITES_ROWS,
    NOT_NULL_WITHOUT_DEFAULT,
    UNIQUE_ON_EXISTING,
    HOST_STATEMENT,
    DROPS_INDEX_OR_TRIGGER,
    TRIGGER_ON_EXISTING,
    DECLARED_DESTRUCTIVE,
    DEFERRED_KEY,
];

/// The codes a person may accept by marking the file destructive.
pub fn is_confirmable(code: &str) -> bool {
    matches!(
        code,
        DROPS | BREAKS_PREVIOUS | OVERWRITES_ROWS | NOT_NULL_WITHOUT_DEFAULT | UNIQUE_ON_EXISTING
    )
}

/// The codes that stop a build.
pub fn is_error(code: &str) -> bool {
    !matches!(
        code,
        DROPS_INDEX_OR_TRIGGER | TRIGGER_ON_EXISTING | DECLARED_DESTRUCTIVE
    )
}
