//! The Static Analyser on two apps: `crm`, the module of the framework doc v2 (D-040) written
//! out in full, which must read clean; `broken`, which breaks every rule once.

#![expect(
    clippy::unwrap_used,
    clippy::indexing_slicing,
    reason = "test helpers outside #[test] functions"
)]

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};
use sf_analyze::{Analysis, SourceFile, analyze, analyze_sources};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
}

fn codes(analysis: &Analysis) -> Vec<String> {
    analysis
        .diagnostics
        .iter()
        .map(|d| {
            serde_json::to_value(d).unwrap()["code"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect()
}

#[test]
fn the_crm_reads_clean() {
    let analysis = analyze(&fixture("crm")).unwrap();
    let diagnostics = serde_json::to_value(&analysis.diagnostics).unwrap();
    assert_eq!(diagnostics, json!([]), "{diagnostics:#}");
    assert!(!analysis.has_errors());
    assert_eq!(analysis.files_checked, 26);
    let names: Vec<&str> = analysis
        .migrations
        .iter()
        .map(|m| m.name.as_str())
        .collect();
    assert_eq!(
        names,
        ["20261201000000_deals.sql", "20261210000000_deals_owner.sql"]
    );
    assert!(analysis.migrations.iter().all(|m| m.effects.is_empty()));
}

#[test]
fn a_migration_is_shown_at_its_statement_and_a_declared_one_lists_what_goes() {
    let analysis = analyze(&fixture("broken")).unwrap();
    let drop = analysis
        .diagnostics
        .iter()
        .map(|d| serde_json::to_value(d).unwrap())
        .find(|d| d["code"] == "SF1030")
        .unwrap();
    assert_eq!(
        drop["location"]["path"],
        "migrations/20261202000000_drop_legacy.sql"
    );
    assert_eq!(drop["location"]["line"], 1);
    assert_eq!(drop["location"]["column"], 1);
    let declared = analysis
        .migrations
        .iter()
        .find(|m| m.name == "20261209000000_drop_imports.sql")
        .unwrap();
    assert!(declared.needs_confirmation());
    assert_eq!(declared.effects, ["drops table imports"]);
}

#[test]
fn the_skeleton_lists_definitions_as_the_worker_compares_them() {
    let analysis = analyze(&fixture("crm")).unwrap();
    let skeleton = serde_json::to_value(&analysis.skeleton).unwrap();
    assert_eq!(skeleton["analyzer"]["name"], "sf-analyze");
    let defs: BTreeSet<(String, String, String)> = skeleton["definitions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|d| {
            let s = |k: &str| d[k].as_str().unwrap().to_owned();
            (s("kind"), s("module"), s("name"))
        })
        .collect();
    let expected: BTreeSet<(String, String, String)> = [
        ("action", "deals", "deals.move"),
        ("query", "deals", "deals.list"),
        ("table", "deals", "deals"),
        ("table", "companies", "companies"),
        ("table", "invoices", "invoices"),
        ("entity", "deals", "Deal"),
        ("entity", "companies", "Company"),
        ("value_object", "deals", "Amount"),
        ("value_object", "deals", "DealStage"),
        ("value_object", "app", "CompanyId"),
        ("value_object", "app", "PersonId"),
        ("event", "deals", "deal.moved"),
        ("setting", "deals", "deals.stale-after"),
        ("flag", "deals", "deals.new-board"),
        ("job", "deals", "remind-stale"),
        ("schedule", "deals", "deal-follow-up"),
        ("page", "deals", "deals.board"),
        ("view", "deals", "deal-card"),
        ("bridge", "app", "bridge"),
    ]
    .into_iter()
    .map(|(k, m, n)| (k.to_owned(), m.to_owned(), n.to_owned()))
    .collect();
    assert_eq!(defs, expected);

    let move_deal = skeleton["definitions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["name"] == "deals.move")
        .unwrap();
    assert_eq!(
        move_deal["location"],
        json!({ "path": "modules/deals/actions/move-deal.action.ts", "line": 5, "column": 25 })
    );
    let files = skeleton["files"].as_array().unwrap();
    assert!(
        files
            .iter()
            .all(|f| f["sha256"].as_str().unwrap().len() == 64)
    );
    assert!(
        files
            .iter()
            .all(|f| !f["path"].as_str().unwrap().contains(".test."))
    );
    assert_eq!(
        skeleton["permissions"],
        json!([
            "email.send",
            "notifications.in-app",
            "jobs.background",
            "mcp.expose",
            "network.fetch"
        ])
    );
    assert!(skeleton["manifest"].get("schemas").is_none());
}

#[test]
fn the_manifest_reads_the_literals_and_resolves_the_defaults() {
    let m = analyze(&fixture("crm")).unwrap().manifest;
    assert_eq!(m["format"], "stackforge.manifest/4");
    assert_eq!(
        m["app"],
        json!({ "id": "moreau.crm", "version": "1.2.0", "name": "CRM", "summary": "Follow your deals from first call to signed contract." })
    );
    assert_eq!(
        m["interfaces"],
        json!({ "web": true, "api": true, "mcp": true, "cli": false })
    );
    assert_eq!(
        m["actions"]["deals.move"],
        json!({
            "module": "deals",
            "description": "Move a deal to another stage of the pipeline.",
            "effect": "write",
            "access": "write",
            "input": "deals.move.input",
            "output": "Deal",
            "confirm": false,
            "interfaces": ["web", "api", "mcp"],
            "cliArgs": ["dealId", "to"],
            "emits": ["deal.moved"],
        })
    );
    assert_eq!(m["actions"]["deals.list"]["effect"], "read");
    assert_eq!(m["actions"]["deals.list"]["output"], "deals.list.output");
    assert_eq!(m["tables"]["deals"]["row"], "Deal");
    assert_eq!(m["tables"]["deals"]["trash"], json!({ "days": 30 }));
    let retain = json!({ "days": 3650, "after": "updatedAt" });
    assert_eq!(m["tables"]["deals"]["retain"], retain);
    assert_eq!(m["tables"]["companies"]["row"], "Company");
    assert_eq!(m["tables"]["invoices"]["row"], "invoices.row");
    assert_eq!(
        m["pages"]["deals-board"],
        json!({ "module": "deals", "title": "Deals", "path": "/deals", "access": "read" })
    );
    assert_eq!(
        m["views"]["deal-card"],
        json!({
            "module": "deals",
            "kind": "card",
            "title": "Deal",
            "description": "One deal with its stage and amount.",
            "access": "read",
        })
    );
    assert_eq!(m["jobs"]["remind-stale"]["timezone"], "Europe/Paris");
    assert_eq!(
        m["events"]["emits"]["deal.moved"],
        json!({
            "payload": "deal.moved.payload",
            "description": "A deal changed stage.",
            "webhook": true
        })
    );
    assert_eq!(
        m["events"]["handlers"]["create-invoice-draft"],
        json!({ "module": "invoices", "event": "deal.moved", "mode": "queue" })
    );
    assert_eq!(
        m["messages"]["deal-stale"]["channels"],
        json!(["in-app", "email"])
    );
    assert_eq!(
        m["settings"],
        json!({ "deals.stale-after": {
            "module": "deals",
            "label": "Days before a deal is stale",
            "scope": "team",
            "required": false,
            "schema": "deals.stale-after.schema",
        } })
    );
    assert_eq!(
        m["flags"],
        json!({ "deals.new-board": {
            "module": "deals",
            "description": "The new board of the pipeline.",
            "default": false,
            "until": "2027-03-31",
        } })
    );
    assert_eq!(
        m["access"]["levels"],
        json!({ "approve": { "label": "Approve discounts above 15%" } })
    );
    assert_eq!(
        m["access"]["profiles"]["sales"],
        json!({ "label": "Sales", "grants": ["read", "write"], "default": true })
    );
    assert_eq!(m["resources"]["secrets"], json!({ "INSEE_API_KEY": {} }));
    assert_eq!(m["resources"]["database"], json!({}));
    assert_eq!(
        m["bridges"]["provides"]["move-deal"],
        json!({ "action": "deals.move", "version": "1.3.0" })
    );
    assert_eq!(
        m["modules"]["companies"],
        json!({ "description": "The companies deals are signed with." })
    );
}

/// Fills what the build worker adds (schemas by id, bridge hashes) and checks the manifest
/// against its JSON Schema: the static part is the manifest, short of the executed part.
#[test]
fn the_manifest_matches_its_json_schema_once_the_worker_part_is_filled() {
    let mut m = analyze(&fixture("crm")).unwrap().manifest;
    let mut refs = BTreeSet::new();
    for a in m["actions"].as_object().unwrap().values() {
        refs.insert(a["input"].as_str().unwrap().to_owned());
        if let Some(o) = a["output"].as_str() {
            refs.insert(o.to_owned());
        }
    }
    for t in m["tables"].as_object().unwrap().values() {
        refs.insert(t["row"].as_str().unwrap().to_owned());
    }
    for e in m["events"]["emits"].as_object().unwrap().values() {
        refs.insert(e["payload"].as_str().unwrap().to_owned());
    }
    for msg in m["messages"].as_object().unwrap().values() {
        refs.insert(msg["payload"].as_str().unwrap().to_owned());
    }
    m["schemas"] = refs
        .into_iter()
        .map(|r| (r, json!({ "type": "object" })))
        .collect();
    for p in m["bridges"]["provides"]
        .as_object_mut()
        .unwrap()
        .values_mut()
    {
        p["hash"] = json!(format!("sha256:{}", "0".repeat(64)));
    }
    let schema_path =
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../schemas/manifest.schema.json");
    let schema: Value =
        serde_json::from_str(&std::fs::read_to_string(schema_path).unwrap()).unwrap();
    let validator = jsonschema::validator_for(&schema).unwrap();
    let errors: Vec<String> = validator
        .iter_errors(&m)
        .map(|e| format!("{} at {}", e, e.instance_path()))
        .collect();
    assert!(errors.is_empty(), "{errors:#?}");
}

#[test]
fn the_broken_app_breaks_every_rule() {
    let analysis = analyze(&fixture("broken")).unwrap();
    assert!(analysis.has_errors());
    let found: BTreeSet<String> = codes(&analysis).into_iter().collect();
    let expected: BTreeSet<String> = [
        "SF1001", "SF1002", "SF1003", "SF1004", "SF1005", "SF1006", "SF1007", "SF1008", "SF1009",
        "SF1010", "SF1011", "SF1012", "SF1013", "SF1014", "SF1015", "SF1016", "SF1017", "SF1019",
        "SF1020", "SF1023", "SF1024", "SF1025", "SF1026", "SF1027", "SF1028", "SF1029", "SF1030",
        "SF1031", "SF1032", "SF1033", "SF1034", "SF1035", "SF1036", "SF1037", "SF1038", "SF1039",
    ]
    .into_iter()
    .map(str::to_owned)
    .collect();
    assert_eq!(found, expected);
    // A file with five actions and no test is told once.
    let misc = analysis
        .diagnostics
        .iter()
        .map(|d| serde_json::to_value(d).unwrap())
        .filter(|d| {
            d["code"] == "SF1001" && d["location"]["path"] == "modules/deals/actions/misc.action.ts"
        })
        .count();
    assert_eq!(misc, 1);
}

#[test]
fn a_computed_name_is_shown_where_it_is() {
    let analysis = analyze(&fixture("broken")).unwrap();
    let d = analysis
        .diagnostics
        .iter()
        .map(|d| serde_json::to_value(d).unwrap())
        .find(|d| d["code"] == "SF1013" && d["message"].as_str().unwrap().contains("`name`"))
        .unwrap();
    assert_eq!(d["severity"], "error");
    assert_eq!(d["provider"], "stackforge");
    assert_eq!(d["docs_url"], "https://stackforge.dev/docs/errors/sf1013");
    assert_eq!(
        d["location"],
        json!({ "path": "modules/deals/actions/archive-deal.action.ts", "line": 9, "column": 11, "end_line": 9, "end_column": 26 })
    );
    assert_eq!(
        d["label"],
        "a template with expressions: computed when the app runs, cannot be read before"
    );
}

#[test]
fn a_missing_permission_comes_with_its_line_for_app_ts() {
    let analysis = analyze(&fixture("broken")).unwrap();
    let d = analysis
        .diagnostics
        .iter()
        .map(|d| serde_json::to_value(d).unwrap())
        .find(|d| {
            d["code"] == "SF1020" && d["message"].as_str().unwrap().contains("jobs.background")
        })
        .unwrap();
    let fix = &d["fixes"][0];
    assert_eq!(fix["name"], "add-permission");
    assert_eq!(fix["safe"], false);
    assert_eq!(
        fix["edits"][0],
        json!({
            "path": "app.ts", "line": 8, "column": 17, "end_line": 8, "end_column": 17,
            "text": "\n    \"jobs.background\": { level: \"sensitive\", why: \"TODO: say why\" },",
        })
    );
}

#[test]
fn no_app_ts_is_an_error_without_a_place() {
    let files = vec![SourceFile {
        path: "modules/deals/module.ts".to_owned(),
        text: "import { module } from \"@stackforge/sdk\";\nexport default module({ name: \"deals\" });\n".to_owned(),
    }];
    let analysis = analyze_sources(&files).unwrap();
    let d = serde_json::to_value(&analysis.diagnostics).unwrap();
    assert_eq!(d[0]["code"], "SF1022");
    assert_eq!(d[0]["location"], Value::Null);
}

/// The messages of one code, for an app of these files.
fn messages(files: &[(&str, &str)], code: &str) -> Vec<String> {
    let files: Vec<SourceFile> = files
        .iter()
        .map(|(path, text)| SourceFile {
            path: (*path).to_owned(),
            text: (*text).to_owned(),
        })
        .collect();
    analyze_sources(&files)
        .unwrap()
        .diagnostics
        .iter()
        .map(|d| serde_json::to_value(d).unwrap())
        .filter(|d| d["code"] == code)
        .map(|d| d["message"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn what_no_host_serves_yet_is_refused_and_never_asked_for() {
    let files = [(
        "app.ts",
        r#"import { app } from "@stackforge/sdk";
export default app({
  id: "a.b", name: "A", modules: ["deals"],
  permissions: { "connectors.use": { level: "sensitive", why: "Reads the CRM." } },
  connectors: { crm: { type: "salesforce" } },
});
"#,
    )];
    let found = messages(&files, "SF1039");
    assert_eq!(found.len(), 1, "{found:#?}");
    assert!(found[0].contains("(`crm`)"), "{found:#?}");
    // Asking for the permission would not help.
    assert_eq!(messages(&files, "SF1020"), Vec::<String>::new());
}

#[test]
fn a_rate_limit_the_host_would_refuse_is_told_at_build() {
    let with = |limit: &str| {
        let text = format!(
            "import {{ query, z }} from \"@stackforge/sdk\";\nexport const list = query({{ name: \"deals.list\", description: \"Lists.\", access: \"read\", input: z.object({{}}), rateLimit: {limit} }}, async () => []);\n"
        );
        messages(&[("modules/deals/queries/list.query.ts", &text)], "SF1040")
    };
    for good in [
        r#"{ per: "person", max: 10, window: "1h" }"#,
        r#"{ per: "app", max: 1, window: "365d" }"#,
    ] {
        assert_eq!(with(good), Vec::<String>::new(), "{good}");
    }
    for (bad, what) in [
        (r#"{ per: "team", max: 10, window: "1h" }"#, "`per`"),
        (r#"{ per: "app", max: 0, window: "1h" }"#, "`max`"),
        (r#"{ per: "app", max: 1.5, window: "1h" }"#, "`max`"),
        (r#"{ per: "app", max: 5, window: "1 hour" }"#, "`window`"),
        (r#"{ per: "app", max: 5, window: "366d" }"#, "`window`"),
    ] {
        let found = with(bad);
        assert!(
            found.len() == 1 && found[0].contains(what),
            "{bad}: {found:?}"
        );
    }
}

#[test]
fn a_compute_is_in_the_manifest_or_told_why_it_cannot_run() {
    let file = |fields: &str| {
        let text = format!(
            "import {{ compute, z }} from \"@stackforge/sdk\";\nexport const forecast = compute({{ name: \"deals.forecast\", input: z.object({{}}), files: () => ({{}}), {fields} }});\n"
        );
        vec![
            SourceFile {
                path: "app.ts".to_owned(),
                text: "import { app } from \"@stackforge/sdk\";\nexport default app({ id: \"a.b\", name: \"A\", modules: [\"deals\"] });\n".to_owned(),
            },
            SourceFile {
                path: "modules/deals/computes/forecast.compute.ts".to_owned(),
                text,
            },
        ]
    };
    let read = |fields: &str| analyze_sources(&file(fields)).unwrap();
    let good = read(
        r#"tools: "python", script: "compute/forecast.py", size: "large", timeout: "1.5h", outputs: ["next.csv"]"#,
    );
    assert_eq!(
        good.manifest["resources"]["computes"]["deals.forecast"],
        json!({
            "tools": "python", "script": "worker/compute/forecast.py", "size": "large",
            "timeoutSeconds": 5400, "outputs": ["next.csv"],
        })
    );
    let told = serde_json::to_string(&good.diagnostics).unwrap();
    assert!(told.contains("compute.run"), "{told}");
    let plain = read(r#"tools: "python", script: "compute/forecast.py""#);
    let plain = &plain.manifest["resources"]["computes"]["deals.forecast"];
    assert_eq!(
        (&plain["size"], &plain["timeoutSeconds"]),
        (&json!("small"), &json!(600))
    );
    let script = r#"script: "compute/forecast.py""#;
    let python = r#"tools: "python""#;
    for (bad, what) in [
        (format!(r#"tools: "media", {script}"#), "`tools`"),
        (format!(r#"{python}, script: "forecast.py""#), "`script`"),
        (
            format!(r#"{python}, script: "compute/../app.py""#),
            "`script`",
        ),
        (format!(r#"{python}, {script}, size: "huge""#), "`size`"),
        (format!(r#"{python}, {script}, timeout: "7h""#), "`timeout`"),
        (
            format!(r#"{python}, {script}, outputs: ["a/b.csv"]"#),
            "`outputs`",
        ),
    ] {
        let found = read(&bad);
        let found: Vec<_> = found
            .diagnostics
            .iter()
            .map(|d| serde_json::to_value(d).unwrap())
            .filter(|d| d["code"] == "SF1042")
            .collect();
        assert_eq!(found.len(), 1, "{bad}");
        assert!(
            found[0]["message"].as_str().unwrap().contains(what),
            "{bad}"
        );
    }
}

#[test]
fn a_workflow_is_a_job_of_the_app_that_reads_its_steps() {
    let files = |permission: &str| {
        let app = format!(
            "import {{ app }} from \"@stackforge/sdk\";\nexport default app({{ id: \"a.b\", name: \"A\", modules: [\"deals\"], permissions: {{ {permission} }} }});\n"
        );
        vec![
            SourceFile {
                path: "app.ts".to_owned(),
                text: app,
            },
            SourceFile {
                path: "modules/deals/module.ts".to_owned(),
                text: "import { module } from \"@stackforge/sdk\";\nexport default module({ name: \"deals\" });\n".to_owned(),
            },
            SourceFile {
                path: "modules/deals/workflows/purchase.workflow.ts".to_owned(),
                text: "import { workflow, z } from \"@stackforge/sdk\";\nexport const purchase = workflow({ name: \"purchase\", description: \"Buys.\", input: z.object({}) }, async (_, { step }) => {\n  await step.run(\"tell\", ({ email }) => email.send({}));\n});\n".to_owned(),
            },
        ]
    };
    let analysis = analyze_sources(&files("")).unwrap();
    assert_eq!(
        analysis.manifest["resources"]["workflows"],
        json!({ "purchase": { "why": "Buys." } })
    );
    // What the step uses counts as well as the workflow itself.
    let missing = serde_json::to_string(&analysis.diagnostics).unwrap();
    assert!(missing.contains("jobs.background"), "{missing}");
    assert!(missing.contains("email.send"), "{missing}");
}

#[test]
fn an_importer_is_an_action_with_a_workflow_and_the_files_it_takes() {
    let files = |resources: &str| {
        vec![
            SourceFile {
                path: "app.ts".to_owned(),
                text: format!(
                    "import {{ app }} from \"@stackforge/sdk\";\nexport default app({{ id: \"a.b\", name: \"A\", modules: [\"deals\"], {resources} }});\n"
                ),
            },
            SourceFile {
                path: "modules/deals/module.ts".to_owned(),
                text: "import { module } from \"@stackforge/sdk\";\nexport default module({ name: \"deals\" });\n".to_owned(),
            },
            SourceFile {
                path: "modules/deals/imports/deals.import.ts".to_owned(),
                text: "import { importer, z } from \"@stackforge/sdk\";\nexport const load = importer({ name: \"deals.import\", description: \"Loads.\", access: \"write\", into: \"deals\", row: z.object({}) }, (row, { deals }) => deals.insert(row));\n".to_owned(),
            },
        ]
    };
    let analysis = analyze_sources(&files("")).unwrap();
    let action = &analysis.manifest["actions"]["deals.import"];
    assert_eq!(action["effect"], "write");
    assert_eq!(action["input"], "deals.import.input");
    let resources = &analysis.manifest["resources"];
    assert_eq!(
        resources["workflows"],
        json!({ "deals-import": { "why": "Loads." } })
    );
    assert_eq!(resources["blob"]["maxSize"], "100MB");
    let missing = serde_json::to_string(&analysis.diagnostics).unwrap();
    assert!(missing.contains("jobs.background"), "{missing}");

    let own = "resources: { blob: { maxSize: \"5MB\", types: [\"text/csv\"] } }";
    let analysis = analyze_sources(&files(own)).unwrap();
    assert_eq!(
        analysis.manifest["resources"]["blob"],
        json!({ "maxSize": "5MB", "types": ["text/csv", "application/json", "application/x-ndjson"] })
    );
}

#[test]
fn a_shared_text_is_an_action_and_the_channel_its_changes_are_told_on() {
    let source = |path: &str, text: &str| SourceFile {
        path: path.to_owned(),
        text: format!("{text}\n"),
    };
    let files = |options: &str| {
        vec![
            source(
                "app.ts",
                "import { app } from \"@stackforge/sdk\";\nexport default app({ id: \"a.b\", name: \"A\", modules: [\"pages\"] });",
            ),
            source(
                "modules/pages/module.ts",
                "import { module } from \"@stackforge/sdk\";\nexport default module({ name: \"pages\" });",
            ),
            source(
                "modules/pages/texts/body.text.ts",
                &format!(
                    "import {{ sharedText }} from \"@stackforge/sdk\";\nexport const body = sharedText({{ name: \"pages.body\", description: \"The text of a page.\", access: \"read\", {options} }}, {{ saved: async ({{ id }}, {{ pages }}) => {{}} }});"
                ),
            ),
        ]
    };
    let analysis = analyze_sources(&files("write: \"write\", table: \"pages\"")).unwrap();
    assert_eq!(
        serde_json::to_value(&analysis.diagnostics).unwrap(),
        json!([])
    );
    let action = &analysis.manifest["actions"]["pages.body"];
    assert_eq!(action["effect"], "write");
    assert_eq!(action["interfaces"], json!([]));
    assert_eq!(action["input"], "pages.body.input");
    assert_eq!(
        analysis.manifest["resources"]["realtime"],
        json!({ "pages-body": {
            "access": "read", "send": "read", "presence": true, "authorize": "pages.body"
        } })
    );
    assert_eq!(analysis.manifest["resources"]["queue"], json!({}));
    let wrong = analyze_sources(&files("write: \"edit\"")).unwrap();
    let wrong = serde_json::to_string(&wrong.diagnostics).unwrap();
    assert!(wrong.contains("`table`"), "{wrong}");
    assert!(wrong.contains("\\\"edit\\\""), "{wrong}");
}

#[test]
fn the_realtime_channels_of_the_app_are_in_the_manifest() {
    let files = [SourceFile {
        path: "app.ts".to_owned(),
        text: "import { app } from \"@stackforge/sdk\";\nexport default app({ id: \"a.b\", name: \"A\", modules: [], realtime: { deals: { access: \"read\", presence: false } } });\n".to_owned(),
    }];
    let analysis = analyze_sources(&files).unwrap();
    assert_eq!(
        analysis.manifest["resources"]["realtime"],
        json!({ "deals": { "access": "read", "presence": false } })
    );
}

#[test]
fn a_local_literal_constant_is_read_and_aliases_are_followed() {
    let files = vec![
        SourceFile {
            path: "app.ts".to_owned(),
            text: "import { app } from \"@stackforge/sdk\";\nexport default app({ id: \"a.b\", name: \"A\", modules: [\"deals\"] });\n".to_owned(),
        },
        SourceFile {
            path: "modules/deals/module.ts".to_owned(),
            text: "import { module } from \"@stackforge/sdk\";\nexport default module({ name: \"deals\" });\n".to_owned(),
        },
        SourceFile {
            path: "modules/deals/queries/list.query.ts".to_owned(),
            text: "import { query as q, z } from \"@stackforge/sdk\";\nconst NAME = \"deals.list\";\nexport const list = q({ name: NAME, description: `List deals.`, access: \"read\", input: z.object({}) } as const, async () => []);\n".to_owned(),
        },
    ];
    let analysis = analyze_sources(&files).unwrap();
    assert_eq!(
        serde_json::to_value(&analysis.diagnostics).unwrap(),
        json!([])
    );
    assert_eq!(
        analysis.manifest["actions"]["deals.list"]["description"],
        "List deals."
    );
}

#[test]
fn the_same_files_give_the_same_result() {
    let a = analyze(&fixture("broken")).unwrap();
    let b = analyze(&fixture("broken")).unwrap();
    assert_eq!(
        serde_json::to_value(&a.diagnostics).unwrap(),
        serde_json::to_value(&b.diagnostics).unwrap()
    );
    assert_eq!(a.manifest, b.manifest);
}

/// The SDK's own example, which the CLI runs end to end, reads clean too.
#[test]
fn the_hello_example_of_the_sdk_reads_clean() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../examples/hello");
    let analysis = analyze(&root).unwrap();
    assert_eq!(
        serde_json::to_value(&analysis.diagnostics).unwrap(),
        json!([])
    );
    assert!(analysis.manifest["actions"]["greetings.sayHello"].is_object());
}

#[test]
fn a_route_is_in_the_manifest_and_told_when_it_is_wrong() {
    let route = |options: &str| {
        let app = r#"import { app } from "@stackforge/sdk";
export default app({ id: "a.b", name: "A", modules: ["deals"] });
"#;
        let file = format!(
            "import {{ route, z }} from \"@stackforge/sdk\";\nexport const file = route({{ {options} }}, () => new Response());\n"
        );
        [
            ("app.ts".to_owned(), app.to_owned()),
            ("modules/deals/routes/file.route.ts".to_owned(), file),
        ]
        .map(|(path, text)| SourceFile { path, text })
    };
    let analysis = analyze_sources(&route(
        r#"name: "deals.file", description: "A file.", method: "GET", path: "/deals/:id.csv", access: "read", input: z.object({}), rateLimit: { per: "person", max: 5, window: "1h" }"#,
    ))
    .unwrap();
    assert!(!analysis.has_errors(), "{:?}", codes(&analysis));
    assert_eq!(
        analysis.manifest["routes"],
        json!({ "deals.file": {
            "module": "deals",
            "description": "A file.",
            "method": "GET",
            "path": "/deals/:id.csv",
            "access": "read",
            "input": "deals.file.input",
            "rateLimit": { "per": "person", "max": 5, "window": "1h" },
        } })
    );
    let wrong = analyze_sources(&route(
        r#"name: "file", method: "GET", path: "/deals", access: "nobody""#,
    ))
    .unwrap();
    let found = codes(&wrong);
    for code in ["SF1010", "SF1015", "SF1027"] {
        assert!(found.iter().any(|c| c == code), "{code}: {found:?}");
    }
}

#[test]
fn an_app_and_the_others_tell_each_other_of_events() {
    let files = [
        (
            "app.ts",
            r#"import { app } from "@stackforge/sdk";
export default app({ id: "a.b", name: "A", modules: ["deals"] });
"#,
        ),
        (
            "bridges/deals.bridge.ts",
            r#"import { bridge } from "@stackforge/sdk";
export const deals = bridge({ major: 1, provides: { dealMoved: { event: "deal.moved", version: "1.0.0" }, move: { action: "deals.move", version: "1.0.0", unattended: true } } });
"#,
        ),
        (
            "bridges/billing.consume.ts",
            r#"import { consume, z } from "@stackforge/sdk";
export const paid = consume({ name: "paid", app: "acme.billing", event: "invoice-paid", major: 1, payload: z.object({}) });
export const refund = consume({ name: "refund", app: "acme.billing", operation: "refund", major: 1, input: z.object({}), output: z.object({}), unattended: true });
export const broken = consume({ name: "broken", app: "acme.billing", event: "invoice-late", major: 1 });
"#,
        ),
        (
            "modules/deals/triggers/paid.trigger.ts",
            r#"import { on, trigger } from "@stackforge/sdk";
import { paid } from "../../../bridges/billing.consume.ts";
export const onPaid = trigger({ name: "on-paid", on: on.bridge(paid) }, async () => {});
"#,
        ),
    ];
    let analysis = analyze_sources(&files.map(|(path, text)| SourceFile {
        path: path.to_owned(),
        text: text.to_owned(),
    }))
    .unwrap();
    assert_eq!(
        analysis.manifest["bridges"]["provides"],
        json!({
            "deal-moved": { "event": "deal.moved", "version": "1.0.0" },
            "move": { "action": "deals.move", "version": "1.0.0", "unattended": true },
        })
    );
    assert!(messages(&files, "SF1013").is_empty());
    let missing = messages(&files, "SF1025");
    assert_eq!(missing.len(), 1, "{missing:?}");
    assert!(missing[0].contains("payload"), "{missing:?}");
    let asked = messages(&files, "SF1020");
    for permission in ["\"bridges.consume\"", "\"bridges.unattended\""] {
        assert_eq!(
            asked.iter().filter(|m| m.contains(permission)).count(),
            1,
            "{asked:?}"
        );
    }
}

#[test]
fn what_is_open_to_anyone_is_in_the_manifest() {
    let files = [
        (
            "app.ts",
            r#"import { app } from "@stackforge/sdk";
export default app({ id: "a.b", name: "A", modules: ["site"], permissions: { "public.expose": { level: "sensitive", why: "Visitors write." } } });
"#,
        ),
        (
            "modules/site/actions/send.action.ts",
            r#"import { action, z } from "@stackforge/sdk";
export const send = action({ name: "site.send", description: "Sends.", access: "read", audience: "public", asApp: "Count.", input: z.object({}), rateLimit: { per: "caller", max: 5, window: "1h" } }, () => {});
"#,
        ),
        (
            "modules/site/data/tables/posts.table.ts",
            r#"import { table, z } from "@stackforge/sdk";
export const posts = table("posts", { row: z.object({ id: z.string(), title: z.string() }), outside: { public: { insert: true, read: { title: "x", id: "y" }, columns: ["title"] } } });
"#,
        ),
    ];
    let analysis = analyze_sources(&files.map(|(path, text)| SourceFile {
        path: path.to_owned(),
        text: text.to_owned(),
    }))
    .unwrap();
    // Only that it has no test.
    assert_eq!(codes(&analysis), ["SF1001"]);
    let send = &analysis.manifest["actions"]["site.send"];
    assert_eq!(send["audience"], "public");
    assert_eq!(send["asApp"], "Count.");
    assert_eq!(
        analysis.manifest["tables"]["posts"]["outside"],
        json!({ "public": { "insert": true, "read": { "id": "y", "title": "x" }, "columns": ["title"] } })
    );
    assert_eq!(
        analysis.manifest["permissions"]["public.expose"]["targets"],
        json!([
            "posts.title",
            "posts:add",
            r#"posts?{"id":"y","title":"x"}"#,
            "site.send"
        ])
    );
}

#[test]
fn what_is_open_to_guests_is_in_the_manifest() {
    let files = [
        (
            "app.ts",
            r#"import { app } from "@stackforge/sdk";
export default app({ id: "a.b", name: "A", modules: ["site"], guests: { signUp: "invited", keep: "12 months" }, permissions: { "guests.sign-in": { level: "sensitive", why: "Customers follow their orders." } } });
"#,
        ),
        (
            "modules/site/queries/mine.query.ts",
            r#"import { query, z } from "@stackforge/sdk";
export const mine = query({ name: "site.mine", description: "Mine.", access: "read", audience: "guests", input: z.object({}) }, () => []);
"#,
        ),
        (
            "modules/site/data/tables/orders.table.ts",
            r#"import { table, z } from "@stackforge/sdk";
export const orders = table("orders", { row: z.object({ id: z.string(), who: z.string() }), outside: { guests: { own: "who" } } });
"#,
        ),
    ];
    let analysis = analyze_sources(&files.map(|(path, text)| SourceFile {
        path: path.to_owned(),
        text: text.to_owned(),
    }))
    .unwrap();
    assert_eq!(codes(&analysis), [""; 0]);
    assert_eq!(analysis.manifest["guests"]["keep"], "12 months");
    assert_eq!(
        analysis.manifest["permissions"]["guests.sign-in"]["targets"],
        json!(["orders:own", "site.mine"])
    );
}

#[test]
fn a_page_open_to_anyone_has_its_own_file() {
    let found = |more: &str| {
        let page = format!(
            "import {{ page }} from \"@stackforge/sdk\";\nexport const home = page({{ name: \"home\", title: \"Home\", path: \"/\", access: \"read\", audience: \"public\" }}, () => null);\n{more}"
        );
        let files = [
            (
                "app.ts",
                r#"import { app } from "@stackforge/sdk";
export default app({ id: "a.b", name: "A", modules: ["site"], permissions: { "public.expose": { level: "sensitive", why: "Anyone reads it." } } });
"#,
            ),
            ("modules/site/ui/pages/home.page.tsx", page.as_str()),
        ];
        let analysis = analyze_sources(&files.map(|(path, text)| SourceFile {
            path: path.to_owned(),
            text: text.to_owned(),
        }))
        .unwrap();
        codes(&analysis)
    };
    assert_eq!(found(""), Vec::<String>::new());
    let shut = r#"export const team = page({ name: "team", title: "Team", path: "/team", access: "read" }, () => null);"#;
    assert_eq!(found(shut), ["SF1039"]);
}

#[test]
fn a_page_other_sites_show_is_listed_to_the_admin() {
    let files = [
        (
            "app.ts",
            r#"import { app } from "@stackforge/sdk";
export default app({ id: "a.b", name: "A", modules: ["site"], permissions: { "public.expose": { level: "sensitive", why: "Anyone reads it." } } });
"#,
        ),
        (
            "modules/site/ui/pages/chat.page.tsx",
            r#"import { page } from "@stackforge/sdk";
export const chat = page({ name: "chat", title: "Chat", path: "/chat", access: "read", audience: "public", embed: true }, () => null);
"#,
        ),
    ];
    let analysis = analyze_sources(&files.map(|(path, text)| SourceFile {
        path: path.to_owned(),
        text: text.to_owned(),
    }))
    .unwrap();
    assert_eq!(codes(&analysis), Vec::<String>::new());
    assert_eq!(analysis.manifest["pages"]["chat"]["embed"], true);
    assert_eq!(
        analysis.manifest["permissions"]["public.expose"]["targets"],
        json!(["/chat", "embed:/chat"])
    );
}

#[test]
fn a_trigger_is_read_by_what_starts_it() {
    let on = |on: &str| {
        let text = format!(
            "import {{ on, trigger, z }} from \"@stackforge/sdk\";\nconst ZONE = \"Europe/Paris\";\nexport const paid = trigger({{ name: \"paid\", description: \"Runs.\", on: {on} }}, async () => {{}});\n"
        );
        let app = r#"import { app } from "@stackforge/sdk";
export default app({
  id: "a.b", name: "A", modules: ["deals"], secrets: ["HOOK"],
  permissions: {
    "webhooks.receive": { level: "sensitive", why: "Know what is paid." },
    "jobs.background": { level: "sensitive", why: "Tidy up." },
    "email.send": { level: "sensitive", why: "Send the invoices." },
  },
});
"#;
        analyze_sources(
            &[
                ("app.ts", app),
                ("modules/deals/triggers/paid.trigger.ts", text.as_str()),
            ]
            .map(|(path, text)| SourceFile {
                path: path.to_owned(),
                text: text.to_owned(),
            }),
        )
        .unwrap()
    };
    let read = |source: &str| {
        let analysis = on(source);
        let told: Vec<Value> = analysis
            .diagnostics
            .iter()
            .map(|d| serde_json::to_value(d).unwrap())
            .filter(|d| {
                d["file"] == "modules/deals/triggers/paid.trigger.ts" || d["code"] == "SF1013"
            })
            .collect();
        assert!(told.is_empty(), "{source}: {told:#?}");
        analysis.manifest
    };
    let weekly = read(r#"on.cron("0 8 * * 1", { timezone: ZONE })"#);
    assert_eq!(
        weekly["jobs"]["paid"],
        json!({ "module": "deals", "cron": "0 8 * * 1", "timezone": "Europe/Paris", "description": "Runs." })
    );
    assert_eq!(
        read(r#"on.event("deal.moved")"#)["events"]["handlers"]["paid"],
        json!({ "module": "deals", "event": "deal.moved", "mode": "queue" })
    );
    assert_eq!(
        read("on.timer({ input: z.object({}) })")["resources"]["schedules"]["paid"],
        json!({ "why": "Runs." })
    );
    assert_eq!(
        read(r#"on.webhook({ provider: "stripe", secret: "HOOK", events: ["invoice.paid"] })"#)["webhooks"]
            ["paid"],
        json!({ "module": "deals", "provider": "stripe", "description": "Runs.", "secret": "HOOK", "events": ["invoice.paid"] })
    );
    for (source, provider) in [
        (r#"on.webhook({ secret: "HOOK" })"#, "standard"),
        (
            r#"on.webhook({ secret: "HOOK", signature: { header: "x-sign", encoding: "hex" } })"#,
            "hmac",
        ),
    ] {
        assert_eq!(read(source)["webhooks"]["paid"]["provider"], provider);
    }
    assert_eq!(
        read(r#"on.mailStatus({ tag: "invoice", status: "bounced" })"#)["mail"]["paid"],
        json!({ "module": "deals", "description": "Runs.", "on": "status", "tag": "invoice", "status": ["bounced"] })
    );
    assert_eq!(
        read(r#"on.mail({ address: "support", from: ["client.fr"], autoReplies: "deliver" })"#)["mail"]
            ["paid"],
        json!({ "module": "deals", "description": "Runs.", "on": "received", "address": "support", "from": "domains", "domains": ["client.fr"], "auto_replies": "deliver" })
    );
    for computed in ["SOURCE", "on.fax({})", "on.cron(...ALL)"] {
        assert!(
            codes(&on(computed)).contains(&"SF1013".to_owned()),
            "{computed}"
        );
    }
}

#[test]
fn a_message_shown_on_devices_asks_for_its_permission() {
    let app = |permissions: &str| {
        format!(
            r#"import {{ app }} from "@stackforge/sdk";
export default app({{ id: "a.b", name: "A", modules: ["deals"], permissions: {{ {permissions} }} }});
"#
        )
    };
    let late = r#"import { message } from "@stackforge/sdk";
import { z } from "zod";
export const late = message({ name: "deal.late", payload: z.object({}) }, {
  "in-app": () => ({ title: "Late" }),
  push: true,
});
"#;
    let in_app = r#""notifications.in-app": { level: "standard" }"#;
    let both = format!(r#"{in_app}, "notifications.push": {{ level: "standard" }}"#);
    let asked = |permissions: &str| {
        let files = [
            ("app.ts", &*app(permissions)),
            ("modules/deals/messages/late.message.ts", late),
        ];
        messages(&files, "SF1020")
    };
    let missing = asked(in_app);
    assert_eq!(missing.len(), 1, "{missing:#?}");
    assert!(missing[0].contains("notifications.push"), "{missing:#?}");
    assert_eq!(asked(&both), Vec::<String>::new());
}
