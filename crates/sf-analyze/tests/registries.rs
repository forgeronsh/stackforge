//! The Rust copies of two TypeScript registries stay equal to them: the diagnostic codes
//! (`codes.ts`) and the permission catalog (`permissions.ts`).

#![expect(clippy::unwrap_used, reason = "test helpers outside #[test] functions")]

use std::path::Path;

fn read(rel: &str) -> String {
    std::fs::read_to_string(
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .join(rel),
    )
    .unwrap()
}

/// The text of a code's entry in codes.ts, up to the closing brace.
fn entry<'a>(codes_ts: &'a str, code: &str) -> Option<&'a str> {
    let start = codes_ts.find(&format!("  {code}: {{"))?;
    let rest = codes_ts.get(start..)?;
    let end = rest.find("},")?;
    rest.get(..end)
}

#[test]
fn every_code_is_registered_with_the_same_title_and_severity() {
    let codes_ts = read("packages/contracts/src/diagnostics/codes.ts");
    for code in sf_analyze::codes::CODES {
        let entry = entry(&codes_ts, code.code)
            .unwrap_or_else(|| panic!("{} is not in codes.ts", code.code));
        assert!(
            entry.contains(&format!("title: \"{}\"", code.title)),
            "{}: title differs",
            code.code
        );
        assert!(
            entry.contains(&format!("severity: \"{}\"", code.severity.as_str())),
            "{}: severity differs",
            code.code
        );
        let fixes = code
            .fixes
            .iter()
            .map(|f| format!("\"{f}\""))
            .collect::<Vec<_>>()
            .join(", ");
        assert!(
            entry.contains(&format!("fixes: [{fixes}]")),
            "{}: fixes differ",
            code.code
        );
    }
}

#[test]
fn the_permission_catalog_matches_permissions_ts() {
    let ts = read("packages/contracts/src/manifest/permissions.ts");
    let body = ts
        .split("export const PERMISSIONS = {")
        .nth(1)
        .unwrap()
        .split("} as const")
        .next()
        .unwrap();
    // Each entry: `"id": { level: "x", ... targets: true }`, on one line or several.
    let mut found: Vec<(String, String, bool)> = Vec::new();
    for chunk in body.split("\n  \"").skip(1) {
        let id = chunk.split('"').next().unwrap().to_owned();
        let level = chunk
            .split("level: \"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .to_owned();
        found.push((id, level, chunk.contains("targets: true")));
    }
    let ours: Vec<(String, String, bool)> = sf_analyze::permission_catalog()
        .iter()
        .map(|(id, level, targets)| ((*id).to_owned(), (*level).to_owned(), *targets))
        .collect();
    assert_eq!(ours, found);
}
