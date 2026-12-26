//! The SF1xxx codes the Static Analyser emits. The registry is `codes.ts` in
//! `packages/contracts/src/diagnostics/`: every code here is there with the same title and
//! severity (`tests/codes.rs` checks it).

/// Default severity of a code, as in `codes.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Error,
    Warning,
}

impl Severity {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warning => "warning",
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Code {
    pub code: &'static str,
    pub title: &'static str,
    pub severity: Severity,
    pub fixes: &'static [&'static str],
}

const fn error(code: &'static str, title: &'static str) -> Code {
    Code {
        code,
        title,
        severity: Severity::Error,
        fixes: &[],
    }
}

/// Every code this crate emits, in order.
pub const CODES: &[Code] = &[
    Code {
        fixes: &["add-test"],
        ..error("SF1001", "An action that writes has no test")
    },
    error("SF1002", "A value object, entity or policy has no test"),
    Code {
        fixes: &["move"],
        ..error(
            "SF1003",
            "An action is defined outside the actions/ folder of its module",
        )
    },
    error(
        "SF1004",
        "A domain file imports something outside the domain",
    ),
    error(
        "SF1005",
        "A module reaches another module other than through its index.ts and uses",
    ),
    error(
        "SF1006",
        "A module reads or writes a table of another module",
    ),
    error("SF1007", "A ui/ file imports from data/"),
    error("SF1008", "A node: or bun: import in modules/ or shared/"),
    Code {
        severity: Severity::Warning,
        ..error("SF1009", "A file of the app is longer than 300 lines")
    },
    error("SF1010", "An action, a query or a route has no description"),
    error(
        "SF1011",
        "A declaration is not at the top level of its file",
    ),
    error("SF1012", "A declaration is not a named export const"),
    error(
        "SF1013",
        "A field read without running the app is not a literal",
    ),
    error("SF1014", "An SDK call is wrapped in a function of the app"),
    error(
        "SF1015",
        "An action name does not start with its module, or is used twice",
    ),
    error("SF1016", "authorize() names a policy that does not exist"),
    error("SF1017", "An emitted event is not declared in emits"),
    error("SF1019", "A dynamic import in modules/"),
    Code {
        fixes: &["add-permission"],
        ..error(
            "SF1020",
            "A capability is used without its permission in app.ts",
        )
    },
    error("SF1022", "No app.ts at the root of the project"),
    error(
        "SF1023",
        "The modules of app.ts and the modules/ folder differ",
    ),
    error("SF1024", "A file of the app does not parse"),
    error("SF1025", "A declaration lacks a required field"),
    error(
        "SF1026",
        "A permission of app.ts does not match the catalog",
    ),
    error(
        "SF1027",
        "An access level is neither built in nor declared in app.ts",
    ),
    error(
        "SF1028",
        "Two declarations of the same kind have the same name",
    ),
    error(
        "SF1029",
        "A migration does not apply on the schema the earlier ones built",
    ),
    error(
        "SF1030",
        "A migration drops a table or a column the previous version has",
    ),
    error(
        "SF1031",
        "A migration renames or removes what the previous version reads",
    ),
    error(
        "SF1032",
        "A migration deletes or overwrites rows the previous version wrote",
    ),
    error(
        "SF1033",
        "A migration adds a NOT NULL column without a default to an existing table",
    ),
    error(
        "SF1034",
        "A migration adds a unique index to an existing table",
    ),
    error(
        "SF1035",
        "A migration runs a statement the host runs itself",
    ),
    Code {
        severity: Severity::Warning,
        ..error(
            "SF1036",
            "A migration drops an index or a trigger the previous version has",
        )
    },
    Code {
        severity: Severity::Warning,
        ..error("SF1037", "A migration adds a trigger to an existing table")
    },
    Code {
        severity: Severity::Warning,
        ..error(
            "SF1038",
            "A migration is declared destructive: the update waits for a confirmation",
        )
    },
    error(
        "SF1039",
        "The app declares something Stackforge does not support yet",
    ),
    error("SF1040", "A rate limit cannot be applied as written"),
    error(
        "SF1041",
        "A migration checks a foreign key only when the transaction ends",
    ),
    error("SF1042", "A compute cannot run as written"),
];

/// The registry entry of a code this crate emits.
pub fn info(code: &str) -> Option<&'static Code> {
    CODES.iter().find(|c| c.code == code)
}

/// The doc page of a code, as `docsUrl` in `codes.ts` writes it.
pub fn docs_url(code: &str) -> String {
    format!("https://stackforge.dev/docs/errors/{}", code.to_lowercase())
}
