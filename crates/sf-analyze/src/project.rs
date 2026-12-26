//! The whole app: the files read one by one, then put together. Definitions get their module
//! and name, schema references their id, the framework rules (SF1xxx) run, and the static part
//! of the manifest and the worker/1 skeleton are written. No I/O here: this is what a WASM build
//! for the editor would run.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use serde_json::{Map, Value as Json, json};
use sha2::{Digest, Sha256};

use crate::catalog;
use crate::diagnostic::{Edit, Finding, FixSpec, LineIndex};
use crate::parse::{Imported, ParsedFile, Placement, SdkCall, parse_file};
use crate::value::{Node, Range, Value};
use crate::{ANALYZER_NAME, ANALYZER_VERSION, SourceFile};

/// The format of the manifest this crate writes the static part of.
pub const MANIFEST_FORMAT: &str = "stackforge.manifest/4";
const MAX_LINES: usize = 300;
/// The longest window of a rate limit, `rate_window_seconds` of host-api/1: a year.
const RATE_WINDOW_SECONDS: i64 = 31_536_000;
const MESSAGE_CHANNELS: &[&str] = &["in-app", "push", "email", "sms", "chat"];

/// Where a file stands in the project.
#[derive(Clone, Debug, PartialEq, Eq)]
enum Place {
    App,
    Module { name: String, rest: String },
    Bridges,
    Shared,
    Other,
}

impl Place {
    fn of(path: &str) -> Self {
        if path == "app.ts" {
            return Self::App;
        }
        if let Some(rest) = path.strip_prefix("modules/")
            && let Some((name, rest)) = rest.split_once('/')
        {
            return Self::Module {
                name: name.to_owned(),
                rest: rest.to_owned(),
            };
        }
        if path.starts_with("bridges/") {
            return Self::Bridges;
        }
        if path.starts_with("shared/") {
            return Self::Shared;
        }
        Self::Other
    }

    fn module(&self) -> &str {
        match self {
            Self::Module { name, .. } => name,
            _ => "app",
        }
    }
}

struct File<'f> {
    path: &'f str,
    text: &'f str,
    place: Place,
    parsed: ParsedFile,
}

/// A declaration of the app, once its file is known.
struct Decl<'p> {
    file: usize,
    path: &'p str,
    call: &'p SdkCall,
    function: &'p str,
    /// The module folder it sits in, or "app".
    folder: String,
    name: Option<String>,
    name_range: Range,
    export: Option<String>,
}

impl Decl<'_> {
    /// The options object (first argument) of an options-first declaration.
    fn options(&self) -> Option<&Node> {
        self.call.args.first()
    }

    fn field(&self, key: &str) -> Option<&Node> {
        let index = usize::from(POSITIONAL_NAME.contains(&self.function));
        self.call.args.get(index)?.get(key)
    }

    /// The module of the definition, as the worker compares it: the prefix of an action or
    /// query name, the folder for the rest.
    fn module(&self) -> String {
        match (self.function, &self.name) {
            ("action" | "query" | "importer" | "exporter" | "sharedText" | "route", Some(name)) => {
                name.split('.').next().unwrap_or(name).to_owned()
            }
            _ => self.folder.clone(),
        }
    }
}

/// SDK functions whose name is the first argument, and options (if any) the second.
const POSITIONAL_NAME: &[&str] = &["vo", "entity", "table", "policy", "service", "publicApi"];

/// The fields of each declaration read without running the app: they must be literals.
fn literal_fields(function: &str) -> &'static [&'static str] {
    match function {
        "action" | "query" => &[
            "name",
            "description",
            "access",
            "confirm",
            "interfaces",
            "cliArgs",
            "rateLimit",
            "emits",
            "audience",
            "asApp",
        ],
        "importer" => &["name", "description", "access", "into", "match"],
        "exporter" => &["name", "description", "access", "from", "filter", "columns"],
        "sharedText" => &["name", "description", "access", "write", "table"],
        "job" => &["name", "cron", "timezone", "description"],
        "schedule" => &["name", "description"],
        "workflow" => &["name", "description", "waitsFor"],
        "compute" => &[
            "name",
            "description",
            "tools",
            "script",
            "size",
            "timeout",
            "outputs",
        ],
        "handler" => &["name", "event", "mode", "from"],
        "webhook" => &[
            "name",
            "description",
            "provider",
            "secret",
            "events",
            "signature",
        ],
        "mail" => &["name", "description", "status", "tag"],
        "receivedMail" => &[
            "name",
            "description",
            "address",
            "from",
            "unverified",
            "autoReplies",
            "maxBytes",
        ],
        "trigger" => &["name", "description"],
        "message" => &["name", "description"],
        "page" => &["name", "path", "title", "access", "audience", "embed"],
        "route" => &[
            "name",
            "description",
            "method",
            "path",
            "access",
            "rateLimit",
            "audience",
            "asApp",
        ],
        "view" => &["name", "kind", "title", "description", "access"],
        "event" => &["name", "description"],
        "setting" => &["name", "label", "description", "scope", "required", "was"],
        "flag" => &["name", "description", "default", "until", "was"],
        "table" => &[
            "description",
            "indexes",
            "unique",
            "trash",
            "retain",
            "history",
            "customFields",
            "outside",
        ],
        "module" => &["name", "uses", "description"],
        "bridge" => &["major", "provides"],
        "consume" => &["name", "app", "operation", "major", "description"],
        _ => &[],
    }
}

/// The fields a declaration cannot go without (besides `description`, SF1010).
fn required_fields(function: &str) -> &'static [&'static str] {
    match function {
        "action" | "query" => &["name", "access", "input"],
        "importer" => &["name", "access", "into", "row"],
        "exporter" => &["name", "access", "from", "columns"],
        "sharedText" => &["name", "access", "write", "table"],
        "job" => &["name", "cron"],
        "schedule" | "workflow" => &["name", "input"],
        "compute" => &["name", "tools", "script", "input"],
        "handler" => &["name", "event"],
        "webhook" => &["name", "secret"],
        "mail" => &["name", "status"],
        "receivedMail" => &["name", "address"],
        "trigger" => &["name", "on"],
        "message" => &["name", "payload"],
        "page" => &["name", "path", "title", "access"],
        "route" => &["name", "method", "path", "access"],
        "view" => &["name", "kind", "title", "description", "access"],
        "event" => &["name", "payload"],
        "setting" => &["name", "label", "schema"],
        "flag" => &["name", "description"],
        "table" => &["row"],
        "module" => &["name"],
        "app" => &["id", "name"],
        "consume" => &["name", "app", "operation", "major", "input", "output"],
        _ => &[],
    }
}

/// The folder a declaration belongs in, inside its module (SF1003).
fn family_folder(function: &str) -> Option<&'static [&'static str]> {
    Some(match function {
        "action" => &["actions/"],
        "query" => &["queries/"],
        "job" | "schedule" => &["triggers/", "jobs/"],
        "handler" => &["triggers/", "handlers/"],
        "webhook" | "mail" | "receivedMail" | "trigger" => &["triggers/"],
        "importer" => &["imports/"],
        "exporter" => &["exports/"],
        "sharedText" => &["texts/"],
        "workflow" => &["workflows/"],
        "compute" => &["computes/"],
        "message" => &["messages/"],
        "route" => &["routes/"],
        "page" => &["ui/pages/"],
        "view" => &["ui/views/"],
        "table" => &["data/tables/"],
        "policy" => &["policies/"],
        "vo" => &["domain/value-objects/"],
        "entity" => &["domain/entities/"],
        "service" => &["services/"],
        "event" => &["events/"],
        "setting" => &["settings/"],
        "flag" => &["flags/"],
        _ => return None,
    })
}

/// The skeleton kind of a declaration (worker/1 `DefinitionKind`), when it has one.
fn skeleton_kind(function: &str) -> Option<&'static str> {
    Some(match function {
        "action" | "importer" | "exporter" | "sharedText" => "action",
        "query" => "query",
        "job" => "job",
        "page" => "page",
        "route" => "route",
        "view" => "view",
        "table" => "table",
        "entity" => "entity",
        "vo" => "value_object",
        "event" => "event",
        "schedule" => "schedule",
        "webhook" => "webhook",
        "mail" | "receivedMail" => "mail",
        "workflow" => "workflow",
        "compute" => "compute",
        "bridge" => "bridge",
        "setting" => "setting",
        "flag" => "flag",
        _ => return None,
    })
}

pub struct Output {
    pub skeleton: Json,
    pub manifest: Json,
    pub findings: Vec<Finding>,
}

/// Reads the project. `files` are the sources the file walker found (or the editor holds).
pub fn analyze(files: &[SourceFile]) -> Output {
    let paths: HashSet<&str> = files.iter().map(|f| f.path.as_str()).collect();
    let mut findings = Vec::new();

    let parsed: Vec<File<'_>> = files
        .iter()
        .filter(|f| is_source(&f.path) && !is_test(&f.path))
        .map(|f| File {
            path: &f.path,
            text: &f.text,
            place: Place::of(&f.path),
            parsed: parse_file(&f.path, &f.text),
        })
        .collect();

    for file in &parsed {
        for (message, range) in &file.parsed.syntax_errors {
            let finding = match range {
                Some(r) => Finding::new("SF1024", file.path, *r, message.clone()),
                None => Finding::whole("SF1024", Some(file.path), message.clone()),
            };
            findings.push(finding.help("fix the syntax: the Static Analyser reads what parses"));
        }
        if LineIndex::new(file.text).lines() > MAX_LINES {
            findings.push(
                Finding::whole(
                    "SF1009",
                    Some(file.path),
                    format!("{} has more than {MAX_LINES} lines", file.path),
                )
                .help("split it: one declaration per file, helpers in their own file"),
            );
        }
    }

    let decls = collect_decls(&parsed);
    let app = decls
        .iter()
        .find(|d| d.function == "app" && d.path == "app.ts");
    if !paths.contains("app.ts") {
        findings.push(
            Finding::whole("SF1022", None, "No app.ts at the root of the project")
                .help("create app.ts with `export default app({ id, name, modules })`"),
        );
    }

    check_placement(&decls, &parsed, &mut findings);
    check_fields(&decls, &mut findings);
    check_folders(&decls, &paths, &mut findings);
    check_names(&decls, &mut findings);
    check_imports(&parsed, &decls, &paths, &mut findings);
    check_code(&decls, &mut findings);
    let levels = check_app(app, &mut findings);
    check_access(&decls, &levels, &mut findings);
    check_permissions(app, &decls, &mut findings);
    check_modules(app, &decls, &parsed, &mut findings);
    check_not_ready(app, &decls, &mut findings);
    check_rate_limits(&decls, &mut findings);
    check_computes(&decls, &mut findings);

    let manifest = build_manifest(app, &decls, &parsed, files);
    let skeleton = build_skeleton(app, &decls, &parsed, &manifest);
    Output {
        skeleton,
        manifest,
        findings,
    }
}

fn is_source(path: &str) -> bool {
    (path.ends_with(".ts") || path.ends_with(".tsx")) && !path.ends_with(".d.ts")
}

fn is_test(path: &str) -> bool {
    path.ends_with(".test.ts") || path.ends_with(".test.tsx")
}

fn collect_decls<'p>(files: &'p [File<'p>]) -> Vec<Decl<'p>> {
    let mut decls = Vec::new();
    for (i, file) in files.iter().enumerate() {
        for call in &file.parsed.calls {
            if matches!(call.placement, Placement::Nested | Placement::Wrapped) {
                continue;
            }
            let function = call.function.as_str();
            let name_node = match function {
                f if POSITIONAL_NAME.contains(&f) => call.args.first(),
                "app" => call.args.first().and_then(|o| o.get("id")),
                "bridge" => None,
                _ => call.args.first().and_then(|o| o.get("name")),
            };
            let export = match &call.placement {
                Placement::ExportConst(n) => Some(n.clone()),
                Placement::NotExported(n) => n.clone(),
                _ => None,
            };
            let name = match function {
                // The SDK names every bridge "bridge" (one per app, module "app").
                "bridge" => Some("bridge".to_owned()),
                _ => name_node.and_then(Node::as_str).map(str::to_owned),
            };
            decls.push(Decl {
                file: i,
                path: file.path,
                call,
                function,
                folder: file.place.module().to_owned(),
                name,
                name_range: name_node.map_or(call.range, |n| n.range),
                export,
            });
        }
    }
    decls
}

fn check_placement(decls: &[Decl<'_>], files: &[File<'_>], findings: &mut Vec<Finding>) {
    for file in files {
        for call in &file.parsed.calls {
            match &call.placement {
                Placement::Nested => findings.push(
                    Finding::new(
                        "SF1011",
                        file.path,
                        call.range,
                        format!(
                            "{}() is called inside a function, a condition, a loop or a block",
                            call.function
                        ),
                    )
                    .label("only read at the top level of the file")
                    .help("declare it at the top of the file: `export const x = ...`"),
                ),
                Placement::Wrapped => findings.push(
                    Finding::new(
                        "SF1014",
                        file.path,
                        call.range,
                        format!("{}() is wrapped in another expression", call.function),
                    )
                    .label("the Static Analyser reads only `export const x = sdkFn(...)`")
                    .help("write the declaration out; `stackforge add` generates repeated ones"),
                ),
                _ => {}
            }
        }
        if is_declaration_file(file.path) {
            for foreign in &file.parsed.foreign_exports {
                findings.push(
                    Finding::new(
                        "SF1014",
                        file.path,
                        foreign.range,
                        format!(
                            "`{}` comes from {}(), not from an SDK function",
                            foreign.name, foreign.callee
                        ),
                    )
                    .label("a factory: what it declares cannot be read before the app runs")
                    .help(
                        "call the SDK function itself; `stackforge add crud` writes CRUD actions",
                    ),
                );
            }
        }
    }
    for d in decls {
        let ok = matches!(
            (&d.call.placement, d.function),
            (Placement::ExportConst(_), _) | (Placement::ExportDefault, "app" | "module")
        );
        if !ok {
            let form = match d.function {
                "app" | "module" => format!("`export default {}(...)`", d.function),
                f => format!("`export const name = {f}(...)`"),
            };
            findings.push(
                Finding::new(
                    "SF1012",
                    d.path,
                    d.call.range,
                    format!("{}() must be declared as {form}", d.function),
                )
                .help(format!("write it as {form}")),
            );
        }
    }
}

/// A file whose suffix says it holds SDK declarations; `.tsx` as well as `.ts`, for a document written
/// in an action.
fn is_declaration_file(path: &str) -> bool {
    [
        ".action.ts",
        ".query.ts",
        ".import.ts",
        ".export.ts",
        ".job.ts",
        ".schedule.ts",
        ".workflow.ts",
        ".compute.ts",
        ".handler.ts",
        ".route.ts",
        ".trigger.ts",
        ".table.ts",
        ".page.tsx",
        ".message.tsx",
        ".event.ts",
        ".bridge.ts",
        ".consume.ts",
        ".policy.ts",
    ]
    .iter()
    .any(|s| path.ends_with(s) || path.strip_suffix('x').is_some_and(|p| p.ends_with(s)))
}

fn check_fields(decls: &[Decl<'_>], findings: &mut Vec<Finding>) {
    for d in decls {
        let positional = POSITIONAL_NAME.contains(&d.function);
        if positional {
            match d.call.args.first() {
                Some(n) if n.as_str().is_some() => {}
                Some(n) => findings.push(not_literal(d, n, "name")),
                None => findings.push(missing(d, "name")),
            }
        }
        let options_index = usize::from(positional);
        let options = d.call.args.get(options_index);
        let wants_options = !matches!(
            d.function,
            "vo" | "entity" | "policy" | "service" | "publicApi"
        );
        match options {
            Some(o) if o.as_object().is_some() => {
                let fields: Vec<&str> = if d.function == "app" {
                    o.as_object()
                        .map(|p| p.iter().map(|(k, _)| k.as_str()).collect())
                        .unwrap_or_default()
                } else {
                    literal_fields(d.function).to_vec()
                };
                for key in fields {
                    if let Some(node) = o.get(key)
                        && let Some(bad) = node.first_unreadable()
                    {
                        findings.push(not_literal(d, bad, key));
                    }
                }
                if d.function == "trigger"
                    && let Some(on) = o.get("on")
                {
                    findings.push(
                        Finding::new(
                            "SF1013",
                            d.path,
                            on.range,
                            "trigger() must say in place what starts it".to_owned(),
                        )
                        .help("write `on: on.cron(...)`, `on.event(...)`, `on.timer(...)`, `on.webhook(...)`, `on.mail(...)` or `on.mailStatus(...)`, with plain values"),
                    );
                }
                for key in required_fields(d.function) {
                    if o.get(key).is_none() {
                        findings.push(missing(d, key));
                    }
                }
                if matches!(
                    d.function,
                    "action" | "query" | "importer" | "exporter" | "sharedText" | "route"
                ) && o.get("description").is_none()
                {
                    findings.push(
                        Finding::new(
                            "SF1010",
                            d.path,
                            d.call.range,
                            format!("{}() has no description", d.function),
                        )
                        .help("add `description: \"...\"` in English: agents read it to choose the tool"),
                    );
                }
            }
            Some(o) if wants_options && !positional => findings.push(
                Finding::new(
                    "SF1013",
                    d.path,
                    o.range,
                    format!("the options of {}() must be an object literal", d.function),
                )
                .label(format!(
                    "{}: cannot be read before the app runs",
                    o.describe()
                ))
                .help("write the options inline: `{ name: \"...\", ... }`"),
            ),
            None if wants_options && !required_fields(d.function).is_empty() => {
                findings.push(missing(d, "options"));
            }
            _ => {}
        }
    }
}

fn not_literal(d: &Decl<'_>, node: &Node, key: &str) -> Finding {
    Finding::new(
        "SF1013",
        d.path,
        node.range,
        format!("{}() field `{key}` must be a literal", d.function),
    )
    .label(format!(
        "{}: computed when the app runs, cannot be read before",
        node.describe()
    ))
    .help("write it as a plain value, or a `const` of the same file holding a plain value")
}

fn missing(d: &Decl<'_>, key: &str) -> Finding {
    Finding::new(
        "SF1025",
        d.path,
        d.call.range,
        format!("{}() lacks the required field `{key}`", d.function),
    )
}

fn check_folders(decls: &[Decl<'_>], paths: &HashSet<&str>, findings: &mut Vec<Finding>) {
    // One missing test per file, however many declarations it holds.
    let mut tested: HashSet<&str> = HashSet::new();
    for d in decls {
        let place = Place::of(d.path);
        match d.function {
            "app" => {
                if d.path != "app.ts" {
                    findings.push(Finding::new(
                        "SF1003",
                        d.path,
                        d.call.range,
                        "app() belongs in app.ts at the root of the project",
                    ));
                }
                continue;
            }
            "bridge" | "consume" => {
                if place != Place::Bridges {
                    findings.push(Finding::new(
                        "SF1003",
                        d.path,
                        d.call.range,
                        format!("{}() belongs in bridges/", d.function),
                    ));
                }
                continue;
            }
            "module" => {
                let ok = matches!(&place, Place::Module { rest, .. } if rest == "module.ts");
                if !ok {
                    findings.push(Finding::new(
                        "SF1003",
                        d.path,
                        d.call.range,
                        "module() belongs in modules/<module>/module.ts",
                    ));
                }
                continue;
            }
            "publicApi" => {
                let ok = matches!(&place, Place::Module { rest, .. } if rest == "index.ts");
                if !ok {
                    findings.push(Finding::new(
                        "SF1003",
                        d.path,
                        d.call.range,
                        "publicApi() belongs in modules/<module>/index.ts",
                    ));
                }
                continue;
            }
            _ => {}
        }
        let Some(folders) = family_folder(d.function) else {
            continue;
        };
        let ok = match &place {
            Place::Module { rest, .. } => folders.iter().any(|f| rest.starts_with(f)),
            Place::Shared => d.function == "vo",
            _ => false,
        };
        if !ok {
            let expected = folders.first().copied().unwrap_or("");
            findings.push(
                Finding::new(
                    "SF1003",
                    d.path,
                    d.call.range,
                    format!(
                        "{}() is declared outside the {expected} folder of its module",
                        d.function
                    ),
                )
                .help(format!("move the file to modules/<module>/{expected}")),
            );
        }
        // Tests sit next to the code (SF1001, SF1002).
        let needs_test = match d.function {
            "action" | "importer" => Some("SF1001"),
            "vo" | "entity" | "policy" => Some("SF1002"),
            _ => None,
        };
        if let Some(code) = needs_test
            && !has_test(d.path, paths)
            && tested.insert(d.path)
        {
            let test = test_path(d.path);
            findings.push(
                Finding::new(
                    code,
                    d.path,
                    d.name_range,
                    format!("{} has no test: {test} is missing", d.path),
                )
                .help(format!(
                    "write {test} next to it (`stackforge add` writes one with each file)"
                )),
            );
        }
    }
}

fn test_path(path: &str) -> String {
    match path.rsplit_once('.') {
        Some((stem, ext)) => format!("{stem}.test.{ext}"),
        None => format!("{path}.test.ts"),
    }
}

fn has_test(path: &str, paths: &HashSet<&str>) -> bool {
    let Some((stem, _)) = path.rsplit_once('.') else {
        return false;
    };
    paths.contains(format!("{stem}.test.ts").as_str())
        || paths.contains(format!("{stem}.test.tsx").as_str())
}

fn check_names(decls: &[Decl<'_>], findings: &mut Vec<Finding>) {
    let mut actions: HashMap<String, &Decl<'_>> = HashMap::new();
    let mut others: HashMap<(&str, String), &Decl<'_>> = HashMap::new();
    for d in decls {
        let Some(name) = &d.name else { continue };
        if matches!(
            d.function,
            "action" | "query" | "importer" | "exporter" | "sharedText" | "route"
        ) {
            let folder = &d.folder;
            if folder != "app" && !name.starts_with(&format!("{folder}.")) {
                findings.push(
                    Finding::new(
                        "SF1015",
                        d.path,
                        d.name_range,
                        format!("`{name}` must start with its module: \"{folder}.\""),
                    )
                    .help(format!(
                        "name it \"{folder}.<verb>\", or move the file to its module"
                    )),
                );
            }
            match actions.get(&name.to_lowercase()) {
                Some(first) => findings.push(
                    Finding::new(
                        "SF1015",
                        d.path,
                        d.name_range,
                        format!("`{name}` is already the name of another action, query or route"),
                    )
                    .related(
                        first.path,
                        first.name_range,
                        "first declared here",
                    ),
                ),
                None => {
                    actions.insert(name.to_lowercase(), d);
                }
            }
        } else if !matches!(d.function, "app" | "module" | "publicApi" | "bridge") {
            // A timer and a workflow are both runs of the host, known by their name and key.
            let family = match d.function {
                "workflow" => "schedule",
                // An admin names either by its name alone.
                "flag" => "setting",
                function => function,
            };
            let key = (family, name.clone());
            match others.get(&key) {
                Some(first) => findings.push(
                    Finding::new(
                        "SF1028",
                        d.path,
                        d.name_range,
                        format!("{}() `{name}` is declared twice", d.function),
                    )
                    .related(
                        first.path,
                        first.name_range,
                        "first declared here",
                    ),
                ),
                None => {
                    others.insert(key, d);
                }
            }
        }
    }
}

/// Where an import of `from` points, among the project's files.
fn resolve(from: &str, source: &str, paths: &HashSet<&str>) -> Option<String> {
    let base = if let Some(rest) = source.strip_prefix("@shared/") {
        format!("shared/{rest}")
    } else if source.starts_with("./") || source.starts_with("../") {
        let dir = from.rsplit_once('/').map_or("", |(d, _)| d);
        let mut parts: Vec<&str> = if dir.is_empty() {
            Vec::new()
        } else {
            dir.split('/').collect()
        };
        for seg in source.split('/') {
            match seg {
                "." | "" => {}
                ".." => {
                    parts.pop()?;
                }
                s => parts.push(s),
            }
        }
        parts.join("/")
    } else {
        return None;
    };
    let stripped = base.strip_suffix(".js").unwrap_or(&base);
    [
        base.clone(),
        format!("{stripped}.ts"),
        format!("{stripped}.tsx"),
        format!("{stripped}/index.ts"),
        format!("{stripped}/index.tsx"),
    ]
    .into_iter()
    .find(|c| paths.contains(c.as_str()))
}

fn module_uses(decls: &[Decl<'_>]) -> HashMap<String, (Vec<String>, String, Range)> {
    decls
        .iter()
        .filter(|d| d.function == "module")
        .map(|d| {
            let uses = d
                .options()
                .and_then(|o| o.get("uses"))
                .and_then(Node::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Node::as_str)
                        .map(str::to_owned)
                        .collect()
                })
                .unwrap_or_default();
            (d.folder.clone(), (uses, d.path.to_owned(), d.call.range))
        })
        .collect()
}

fn check_imports(
    files: &[File<'_>],
    decls: &[Decl<'_>],
    paths: &HashSet<&str>,
    findings: &mut Vec<Finding>,
) {
    let uses = module_uses(decls);
    for file in files {
        let in_app_code = matches!(file.place, Place::Module { .. } | Place::Shared);
        for import in &file.parsed.imports {
            let src = import.source.as_str();
            if in_app_code && (src.starts_with("node:") || src.starts_with("bun:")) {
                findings.push(
                    Finding::new(
                        "SF1008",
                        file.path,
                        import.range,
                        format!("`{src}` is imported in app code"),
                    )
                    .label("the app runs on the Forgeron Runtime, not on Node or Bun")
                    .help("ask the host: files, http and the other clients come from the context"),
                );
                continue;
            }
            let Place::Module {
                name: from_module,
                rest,
            } = &file.place
            else {
                continue;
            };
            let Some(target) = resolve(file.path, src, paths) else {
                continue;
            };
            match Place::of(&target) {
                Place::Module {
                    name: to_module,
                    rest: to_rest,
                } if &to_module != from_module => {
                    let is_index = to_rest == "index.ts" || to_rest == "index.tsx";
                    let declared = uses
                        .get(from_module)
                        .is_some_and(|(u, _, _)| u.contains(&to_module));
                    if !is_index || !declared {
                        let why = if is_index {
                            format!("{to_module} is not in the uses of {from_module} (module.ts)")
                        } else {
                            format!("{target} is not the index.ts of {to_module}")
                        };
                        let mut f = Finding::new(
                            "SF1005",
                            file.path,
                            import.range,
                            format!("{from_module} reaches into {to_module}"),
                        )
                        .label(why)
                        .help(format!(
                            "import from modules/{to_module}/index.ts and add \"{to_module}\" to uses in modules/{from_module}/module.ts"
                        ));
                        if let Some((_, p, r)) = uses.get(from_module) {
                            f = f.related(p, *r, "the uses of the module");
                        }
                        findings.push(f);
                    }
                }
                // A type-only import is erased: it reaches nothing when the app runs.
                Place::Module { .. } if import.type_only => {}
                Place::Module { rest: to_rest, .. } => {
                    if rest.starts_with("domain/") && !to_rest.starts_with("domain/") {
                        findings.push(
                            Finding::new(
                                "SF1004",
                                file.path,
                                import.range,
                                format!("the domain imports {target}"),
                            )
                            .label("domain/ is pure: shared/, the SDK and other domain/ files only")
                            .help("pass what the domain needs as a parameter, from the action"),
                        );
                    }
                    if rest.starts_with("ui/") && to_rest.starts_with("data/") {
                        findings.push(
                            Finding::new(
                                "SF1007",
                                file.path,
                                import.range,
                                format!("a ui/ file imports {target}"),
                            )
                            .label("pages reach data through queries and actions")
                            .help("call a query with useQuery, or an action with useAction"),
                        );
                    }
                }
                Place::App | Place::Bridges if rest.starts_with("domain/") => findings.push(
                    Finding::new(
                        "SF1004",
                        file.path,
                        import.range,
                        format!("the domain imports {target}"),
                    )
                    .label("domain/ is pure: shared/, the SDK and other domain/ files only"),
                ),
                _ => {}
            }
        }
        if matches!(file.place, Place::Module { .. }) {
            for range in &file.parsed.dynamic_imports {
                findings.push(
                    Finding::new("SF1019", file.path, *range, "a dynamic import in modules/")
                        .label("what it loads cannot be read before the app runs")
                        .help("import it statically at the top of the file"),
                );
            }
        }
    }
}

/// What the code of declarations reaches: policies, events, tables.
fn check_code(decls: &[Decl<'_>], findings: &mut Vec<Finding>) {
    let mut rights: HashSet<String> = HashSet::new();
    let mut tables: HashMap<String, HashSet<String>> = HashMap::new();
    for d in decls {
        match (d.function, &d.name) {
            ("policy", Some(policy)) => {
                if let Some(obj) = d.call.args.get(1).and_then(Node::as_object) {
                    for (right, _) in obj {
                        rights.insert(format!("{policy}.{right}"));
                    }
                }
            }
            ("table", Some(table)) => {
                tables
                    .entry(d.folder.clone())
                    .or_default()
                    .insert(table.clone());
            }
            _ => {}
        }
    }
    for d in decls {
        for u in &d.call.authorizes {
            if !rights.contains(&u.name) {
                let mut known: Vec<&String> = rights.iter().collect();
                known.sort();
                let list = known
                    .iter()
                    .map(|s| format!("\"{s}\""))
                    .collect::<Vec<_>>()
                    .join(", ");
                findings.push(
                    Finding::new("SF1016", d.path, u.range, format!("no policy right is named \"{}\"", u.name))
                        .note(if list.is_empty() { "the app declares no policy".to_owned() } else { format!("known rights: {list}") })
                        .help("declare it in a policy (`policy(\"deal\", { move: ... })` gives \"deal.move\")"),
                );
            }
        }
        if d.function == "action" {
            let declared: HashSet<&str> = d
                .field("emits")
                .and_then(Node::as_array)
                .map(|a| a.iter().filter_map(Node::as_str).collect())
                .unwrap_or_default();
            for u in &d.call.emits {
                if !declared.contains(u.name.as_str()) {
                    findings.push(
                        Finding::new(
                            "SF1017",
                            d.path,
                            u.range,
                            format!("\"{}\" is emitted but not declared in emits", u.name),
                        )
                        .help(format!("add \"{}\" to the emits of the action", u.name)),
                    );
                }
            }
        }
        if !d.call.tables.is_empty() {
            let own = tables.get(&d.folder);
            for u in &d.call.tables {
                if !own.is_some_and(|t| t.contains(&u.name)) {
                    findings.push(
                        Finding::new(
                            "SF1006",
                            d.path,
                            u.range,
                            format!("module {} uses table \"{}\", which is not one of its tables", d.folder, u.name),
                        )
                        .help("go through the public API (index.ts) of the module that owns the table"),
                    );
                }
            }
        }
    }
}

/// The access levels app.ts declares, and checks of its own fields.
fn check_app(app: Option<&Decl<'_>>, findings: &mut Vec<Finding>) -> HashSet<String> {
    let mut levels: HashSet<String> = catalog::BUILT_IN_ACCESS_LEVELS
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    let Some(app) = app else { return levels };
    if let Some(obj) = app
        .field("access")
        .and_then(|a| a.get("levels"))
        .and_then(Node::as_object)
    {
        for (name, _) in obj {
            levels.insert(name.clone());
        }
    }
    if let Some(profiles) = app
        .field("access")
        .and_then(|a| a.get("profiles"))
        .and_then(Node::as_object)
    {
        for (_, p) in profiles {
            for l in p.get("levels").and_then(Node::as_array).unwrap_or_default() {
                if let Some(s) = l.as_str()
                    && !levels.contains(s)
                {
                    findings.push(unknown_level(app.path, l.range, s));
                }
            }
        }
    }
    levels
}

fn unknown_level(path: &str, range: Range, level: &str) -> Finding {
    Finding::new(
        "SF1027",
        path,
        range,
        format!("access level \"{level}\" is neither built in nor declared in app.ts"),
    )
    .help("use read, write, delete or admin, or declare it in access.levels of app.ts")
}

fn check_access(decls: &[Decl<'_>], levels: &HashSet<String>, findings: &mut Vec<Finding>) {
    for d in decls {
        if !matches!(
            d.function,
            "action" | "query" | "importer" | "exporter" | "sharedText" | "route" | "page" | "view"
        ) {
            continue;
        }
        for key in ["access", "write"] {
            if let Some(node) = d.field(key)
                && let Some(s) = node.as_str()
                && !levels.contains(s)
            {
                findings.push(unknown_level(d.path, node.range, s));
            }
        }
    }
}

fn check_permissions(app: Option<&Decl<'_>>, decls: &[Decl<'_>], findings: &mut Vec<Finding>) {
    let Some(app) = app else { return };
    let declared = app.field("permissions");
    let asked: HashSet<String> = declared
        .and_then(Node::as_object)
        .map(|o| o.iter().map(|(k, _)| k.clone()).collect())
        .unwrap_or_default();

    // The permissions of app.ts against the catalog (SF1026).
    for (id, request) in declared.and_then(Node::as_object).unwrap_or_default() {
        let Some(expected) = catalog::level(id) else {
            findings.push(
                Finding::new(
                    "SF1026",
                    app.path,
                    request.range,
                    format!("\"{id}\" is not a permission of the catalog"),
                )
                .help("see the permission catalog in the Trust documentation"),
            );
            continue;
        };
        match request.get("level").and_then(Node::as_str) {
            Some(level) if level == expected => {}
            Some(level) => findings.push(Finding::new(
                "SF1026",
                app.path,
                request.get("level").map_or(request.range, |n| n.range),
                format!("\"{id}\" is {expected}, not {level}"),
            )),
            None => findings.push(Finding::new(
                "SF1026",
                app.path,
                request.range,
                format!("\"{id}\" needs `level: \"{expected}\"`: the sealed manifest repeats the catalog's level"),
            )),
        }
        if expected != "standard" && request.get("why").is_none() {
            findings.push(
                Finding::new(
                    "SF1026",
                    app.path,
                    request.range,
                    format!("\"{id}\" is {expected}: say why"),
                )
                .help("add `why: \"...\"`: the admin reads it before installing"),
            );
        }
        let targets = request.get("targets").and_then(Node::as_array);
        // What these two reach is what the app opens: the manifest lists it.
        let listed = matches!(id.as_str(), "public.expose" | "guests.sign-in");
        let takes_targets = catalog::needs_targets(id) && !listed;
        if takes_targets && targets.is_none_or(<[Node]>::is_empty) {
            findings.push(Finding::new(
                "SF1026",
                app.path,
                request.range,
                format!("\"{id}\" needs targets: the hosts or paths it reaches"),
            ));
        }
        if !takes_targets && request.get("targets").is_some() {
            findings.push(Finding::new(
                "SF1026",
                app.path,
                request.range,
                format!("\"{id}\" takes no targets"),
            ));
        }
    }

    // Capabilities the code uses without their permission (SF1020).
    let mut uses: Vec<(&'static str, &str, Range, String)> = Vec::new();
    for d in decls {
        match d.function {
            "message" => {
                for (channel, node) in d
                    .call
                    .args
                    .get(1)
                    .and_then(Node::as_object)
                    .unwrap_or_default()
                {
                    if let Some(p) = catalog::channel_permission(channel) {
                        uses.push((
                            p,
                            d.path,
                            node.range,
                            format!("the {channel} channel of a message"),
                        ));
                    }
                }
            }
            "job" | "schedule" | "workflow" | "importer" | "exporter" => {
                uses.push((
                    "jobs.background",
                    d.path,
                    d.name_range,
                    format!("{}()", d.function),
                ));
            }
            "compute" => {
                uses.push(("compute.run", d.path, d.name_range, "compute()".to_owned()));
            }
            "webhook" => {
                uses.push((
                    "webhooks.receive",
                    d.path,
                    d.name_range,
                    "on.webhook()".to_owned(),
                ));
            }
            "mail" => {
                uses.push((
                    "email.send",
                    d.path,
                    d.name_range,
                    "on.mailStatus()".to_owned(),
                ));
            }
            "receivedMail" => {
                uses.push((
                    "email.receive",
                    d.path,
                    d.name_range,
                    "on.mail()".to_owned(),
                ));
            }
            _ => {}
        }
        for u in &d.call.context {
            if let Some(p) = catalog::context_permission(&u.name) {
                uses.push((p, d.path, u.range, format!("`{}` in the context", u.name)));
            }
        }
    }
    if let Some(node) = app.field("interfaces")
        && node
            .as_array()
            .is_some_and(|a| a.iter().any(|i| i.as_str() == Some("mcp")))
    {
        uses.push((
            "mcp.expose",
            app.path,
            node.range,
            "the mcp interface".to_owned(),
        ));
    }
    if let Some(node) = app.field("connectors")
        && node.as_object().is_some_and(|o| !o.is_empty())
    {
        uses.push((
            "connectors.use",
            app.path,
            node.range,
            "connectors".to_owned(),
        ));
    }
    let mut seen: HashSet<(&str, &str)> = HashSet::new();
    for (permission, path, range, what) in uses {
        if asked.contains(permission) || !seen.insert((permission, path)) {
            continue;
        }
        let level = catalog::level(permission).unwrap_or("sensitive");
        let line = if level == "standard" {
            format!("\"{permission}\": {{ level: \"{level}\" }},")
        } else {
            format!("\"{permission}\": {{ level: \"{level}\", why: \"TODO: say why\" }},")
        };
        let mut finding = Finding::new(
            "SF1020",
            path,
            range,
            format!("{what} needs the permission \"{permission}\", which app.ts does not ask for"),
        )
        .help(format!("add to the permissions of app.ts: {line}"));
        if let Some(edit) = permission_edit(app, &line) {
            finding = finding.fix(FixSpec {
                name: "add-permission",
                safe: false,
                summary: format!("Ask for \"{permission}\" in app.ts; write the why yourself"),
                edits: vec![edit],
            });
        }
        findings.push(finding);
    }
}

/// Something app code may write and no host does yet (SF1039).
fn not_ready(path: &str, range: Range, what: &str, help: &str) -> Finding {
    Finding::new(
        "SF1039",
        path,
        range,
        format!("Stackforge does not support {what} yet: it would do nothing"),
    )
    .help(help)
}

/// The options that no host serves yet. A block goes when its feature comes.
fn check_not_ready(app: Option<&Decl<'_>>, decls: &[Decl<'_>], findings: &mut Vec<Finding>) {
    if let Some(app) = app {
        for (name, node) in app
            .field("connectors")
            .and_then(Node::as_object)
            .unwrap_or_default()
        {
            let kind = node.get("type").and_then(Node::as_str).unwrap_or("?");
            let served = ["http", "google", "microsoft", "oauth2", "postgres", "mysql"];
            if !served.contains(&kind) {
                findings.push(not_ready(
                    app.path,
                    node.range,
                    &format!("a connector of type `{kind}` (`{name}`)"),
                    "use the type `http`, `google`, `microsoft`, `oauth2`, `postgres` or `mysql`",
                ));
            }
        }
    }
    for d in decls {
        match d.function {
            "handler" => {
                if let Some(node) = d.field("from") {
                    findings.push(not_ready(
                        d.path,
                        node.range,
                        "a handler of another app's event (`from`)",
                        "handle an event of this app, or read the other app from a job",
                    ));
                }
            }
            "bridge" => {
                for (name, node) in d
                    .field("provides")
                    .and_then(Node::as_object)
                    .unwrap_or_default()
                {
                    if node.get("event").is_some() {
                        findings.push(not_ready(
                            d.path,
                            node.range,
                            &format!("an event in a bridge (`{name}`)"),
                            "publish an action: `{ action: \"...\" }`",
                        ));
                    }
                }
            }
            // The pages open to anyone are a module of their own, made of whole files: the code of
            // a page for the members would leave with it.
            "page" => {
                let shut = |d: &Decl<'_>| {
                    let audience = d.field("audience").and_then(Node::as_str);
                    d.function == "page" && audience.unwrap_or("members") == "members"
                };
                if let Some(node) = d.field("audience")
                    && !shut(d)
                    && decls
                        .iter()
                        .any(|other| other.path == d.path && shut(other))
                {
                    findings.push(not_ready(
                        d.path,
                        node.range,
                        "a page open to anyone in the file of one for the members",
                        "give it a file of its own",
                    ));
                }
            }
            _ => {}
        }
    }
}

/// What the app opens to anyone, or to its guests: `openTargets` and `guestTargets` of the
/// contracts, which the build compares with.
fn open_targets(
    audience: &str,
    actions: &Map<String, Json>,
    routes: &Map<String, Json>,
    pages: &Map<String, Json>,
    tables: &Map<String, Json>,
) -> BTreeSet<String> {
    let open =
        |(_, it): &(&String, &Json)| it.get("audience").and_then(Json::as_str) == Some(audience);
    let mut targets: BTreeSet<String> = actions
        .iter()
        .chain(routes)
        .filter(open)
        .map(|(name, _)| name.clone())
        .collect();
    for (_, page) in pages.iter().filter(open) {
        let Some(path) = page.get("path").and_then(Json::as_str) else {
            continue;
        };
        targets.insert(path.to_owned());
        if page.get("embed") == Some(&Json::Bool(true)) {
            targets.insert(format!("embed:{path}"));
        }
    }
    for (name, table) in tables {
        let Some(public) = table.pointer(&format!("/outside/{audience}")) else {
            continue;
        };
        if public.get("own").is_some() {
            targets.insert(format!("{name}:own"));
        }
        if public.get("insert").is_some() {
            targets.insert(format!("{name}:add"));
        }
        if let Some(filter) = public.get("read") {
            targets.insert(format!("{name}?{filter}"));
        }
        for column in public
            .get("columns")
            .and_then(Json::as_array)
            .into_iter()
            .flatten()
        {
            if let Some(column) = column.as_str() {
                targets.insert(format!("{name}.{column}"));
            }
        }
    }
    targets
}

/// Who may come in besides the members, said only when it is somebody.
fn insert_openness(out: &mut Map<String, Json>, d: &Decl<'_>) {
    let audience = d.field("audience");
    if audience.and_then(Node::as_str) != Some("members") {
        insert_opt(out, "audience", audience);
    }
    insert_opt(out, "asApp", d.field("asApp"));
}

/// The seconds of a window as `rateLimit` writes it (`30s`, `10m`, `1h`, `1d`).
fn window_seconds(window: &str) -> Option<i64> {
    let unit = match window.chars().last()? {
        's' => 1,
        'm' => 60,
        'h' => 3600,
        'd' => 86_400,
        _ => return None,
    };
    let count = window.get(..window.len() - 1)?;
    if count.starts_with('0') || !count.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    count.parse::<i64>().ok()?.checked_mul(unit)
}

/// A rate limit the host would refuse to count (SF1040).
fn check_rate_limits(decls: &[Decl<'_>], findings: &mut Vec<Finding>) {
    for d in decls {
        // Not a literal: SF1012 says it.
        let Some(limit) = d.field("rateLimit").filter(|n| n.to_json().is_some()) else {
            continue;
        };
        let json = |key: &str| limit.get(key).and_then(Node::to_json);
        let per = matches!(
            limit.get("per").and_then(Node::as_str),
            Some("person" | "caller" | "app")
        );
        let max = json("max")
            .and_then(|m| m.as_f64())
            .is_some_and(|m| (1.0..=9_007_199_254_740_991.0).contains(&m) && m.fract() == 0.0);
        let window = limit
            .get("window")
            .and_then(Node::as_str)
            .and_then(window_seconds)
            .is_some_and(|s| s <= RATE_WINDOW_SECONDS);
        let wrong = if !per {
            "`per` is \"person\" or \"app\""
        } else if !max {
            "`max` is a whole number of calls, 1 or more"
        } else if !window {
            "`window` is a number and s, m, h or d, a year at most"
        } else {
            continue;
        };
        findings.push(
            Finding::new("SF1040", d.path, limit.range, wrong)
                .help("write `rateLimit: { per: \"person\", max: 10, window: \"1h\" }`"),
        );
    }
}

/// The longest a compute may run (`timeoutSeconds` of the manifest).
const COMPUTE_SECONDS: f64 = 21_600.0;

/// The seconds a compute may run, from `"30m"` or a number of milliseconds.
fn timeout_seconds(timeout: &Json) -> Option<f64> {
    let seconds = if let Some(ms) = timeout.as_f64() {
        ms / 1000.0
    } else {
        let text = timeout.as_str()?;
        let unit = text.chars().last()?;
        let each = match unit {
            's' => 1.0,
            'm' => 60.0,
            'h' => 3600.0,
            _ => return None,
        };
        let count = text.strip_suffix(unit)?;
        if !count.chars().all(|c| c.is_ascii_digit() || c == '.') {
            return None;
        }
        count.parse::<f64>().ok()? * each
    };
    (seconds > 0.0 && seconds <= COMPUTE_SECONDS).then(|| seconds.ceil())
}

/// Whether a file of a compute has a name its box takes (`ComputeFileSchema` of the contract).
fn compute_file(name: &str) -> bool {
    name.len() <= 100
        && name.starts_with(|c: char| c.is_ascii_alphanumeric() || c == '_')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// A compute as the manifest writes it, or what is wrong with it.
fn compute_of(d: &Decl<'_>) -> Result<Json, &'static str> {
    let json = |key: &str| d.field(key).and_then(Node::to_json);
    let tools = json("tools").filter(|tools| tools == "python");
    let tools = tools.ok_or("`tools` is \"python\"")?;
    let script = json("script");
    let script = script
        .as_ref()
        .and_then(Json::as_str)
        .and_then(|path| path.strip_prefix("compute/"))
        .filter(|file| compute_file(file) && file.to_ascii_lowercase().ends_with(".py"))
        .ok_or("`script` is a Python file of the folder compute/ of the project")?;
    let size = json("size").unwrap_or(json!("small"));
    if !matches!(size.as_str(), Some("small" | "medium" | "large")) {
        return Err("`size` is \"small\", \"medium\" or \"large\"");
    }
    let timeout = json("timeout").unwrap_or(json!("10m"));
    let seconds = timeout_seconds(&timeout).ok_or("`timeout` is 6 hours at most: \"30m\"")?;
    let outputs = json("outputs").unwrap_or(json!([]));
    let named = outputs.as_array().is_some_and(|files| {
        files.len() <= 20
            && files
                .iter()
                .all(|file| file.as_str().is_some_and(compute_file))
    });
    if !named {
        return Err("`outputs` lists 20 files at most, by name, without a folder");
    }
    let mut compute = Map::new();
    insert_opt(&mut compute, "description", d.field("description"));
    compute.insert("tools".to_owned(), tools);
    compute.insert(
        "script".to_owned(),
        json!(format!("worker/compute/{script}")),
    );
    compute.insert("size".to_owned(), size);
    #[expect(clippy::cast_possible_truncation, reason = "at most 21,600")]
    compute.insert("timeoutSeconds".to_owned(), json!(seconds as i64));
    compute.insert("outputs".to_owned(), outputs);
    Ok(Json::Object(compute))
}

/// A compute the manifest would refuse (SF1042).
fn check_computes(decls: &[Decl<'_>], findings: &mut Vec<Finding>) {
    for d in decls.iter().filter(|d| d.function == "compute") {
        // A field that is missing or not a literal is told by SF1025 or SF1013.
        let given = |key: &&str| {
            let read = d.field(key).map(|node| node.to_json().is_some());
            read.unwrap_or(!matches!(*key, "tools" | "script"))
        };
        let all = ["tools", "script", "size", "timeout", "outputs"];
        if !all.iter().all(given) {
            continue;
        }
        if let Err(wrong) = compute_of(d) {
            findings.push(Finding::new("SF1042", d.path, d.name_range, wrong));
        }
    }
}

/// An insertion of a permission line in app.ts, just after the `{` of `permissions`, or of the
/// options when there is no `permissions` yet.
fn permission_edit(app: &Decl<'_>, line: &str) -> Option<Edit> {
    let (at, text) = match app.field("permissions") {
        Some(p) if p.as_object().is_some() => (p.range.start + 1, format!("\n    {line}")),
        Some(_) => return None,
        None => {
            let options = app.options().filter(|o| o.as_object().is_some())?;
            (
                options.range.start + 1,
                format!("\n  permissions: {{ {line} }},"),
            )
        }
    };
    Some(Edit {
        path: app.path.to_owned(),
        range: Range { start: at, end: at },
        text,
    })
}

fn check_modules(
    app: Option<&Decl<'_>>,
    decls: &[Decl<'_>],
    files: &[File<'_>],
    findings: &mut Vec<Finding>,
) {
    let Some(app) = app else { return };
    let folders: BTreeMap<&str, &str> = files
        .iter()
        .filter_map(|f| match &f.place {
            Place::Module { name, .. } => Some((name.as_str(), f.path)),
            _ => None,
        })
        .collect();
    let listed = app
        .field("modules")
        .and_then(Node::as_array)
        .unwrap_or_default();
    let names: HashSet<&str> = listed.iter().filter_map(Node::as_str).collect();
    for node in listed {
        if let Some(m) = node.as_str()
            && !folders.contains_key(m)
        {
            findings.push(
                Finding::new(
                    "SF1023",
                    app.path,
                    node.range,
                    format!("module \"{m}\" has no folder modules/{m}/"),
                )
                .help(format!(
                    "create it with `stackforge add module {m}`, or remove it from app.ts"
                )),
            );
        }
    }
    for (folder, first) in &folders {
        if !names.contains(folder) {
            let at = decls
                .iter()
                .find(|d| d.function == "module" && d.folder == *folder)
                .map_or((*first, None), |d| (d.path, Some(d.call.range)));
            let message = format!("modules/{folder}/ is not listed in the modules of app.ts");
            let f = match at.1 {
                Some(r) => Finding::new("SF1023", at.0, r, message),
                None => Finding::whole("SF1023", Some(at.0), message),
            };
            findings.push(f.help(format!("add \"{folder}\" to modules in app.ts")));
        }
    }
    for d in decls.iter().filter(|d| d.function == "module") {
        if let Some(name) = &d.name
            && name != &d.folder
            && d.folder != "app"
        {
            findings.push(Finding::new(
                "SF1023",
                d.path,
                d.name_range,
                format!(
                    "module() is named \"{name}\" in the folder modules/{}/",
                    d.folder
                ),
            ));
        }
    }
}

/// The id of the schema a field points at: the name of a value object or entity when the field
/// is an identifier that resolves to one, `<definition>.<field>` otherwise (agreed with the
/// build worker, which writes the same ids in `schemas`).
fn schema_ref(
    node: &Node,
    owner: &str,
    field: &str,
    decl_file: usize,
    files: &[File<'_>],
    decls: &[Decl<'_>],
    paths: &HashSet<&str>,
) -> String {
    let fallback = format!("{owner}.{field}");
    let Value::Ident(local) = &node.value else {
        return fallback;
    };
    let named = |file: usize, export: &str| {
        decls
            .iter()
            .find(|d| {
                d.file == file
                    && d.export.as_deref() == Some(export)
                    && matches!(d.function, "vo" | "entity")
            })
            .and_then(|d| d.name.clone())
    };
    if let Some(name) = named(decl_file, local) {
        return name;
    }
    let Some(file) = files.get(decl_file) else {
        return fallback;
    };
    let Some(import) = file.parsed.imports.iter().find(|i| &i.local == local) else {
        return fallback;
    };
    let Imported::Named(export) = &import.imported else {
        return fallback;
    };
    let Some(target) = resolve(file.path, &import.source, paths) else {
        return fallback;
    };
    let Some(index) = files.iter().position(|f| f.path == target) else {
        return fallback;
    };
    named(index, export).unwrap_or(fallback)
}

/// Imports and exports go through the files of the app, which then takes their types.
/// `packages/build/src/engine/manifest.ts` does the same.
fn accept_transfers(resources: &mut Map<String, Json>) {
    let blob = resources
        .entry("blob")
        .or_insert_with(|| json!({ "maxSize": "100MB", "types": [] }));
    if let Some(Json::Array(types)) = blob.get_mut("types") {
        for one in ["text/csv", "application/json", "application/x-ndjson"] {
            if !types.iter().any(|t| t == one) {
                types.push(json!(one));
            }
        }
    }
}

/// A manifest key for a name the manifest keys only in lowercase and dashes (pages, bridges):
/// `deals.board` gives `deals-board`, `openDeal` gives `open-deal`.
pub fn key_of(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_uppercase() {
            if !out.is_empty() && !out.ends_with('-') {
                out.push('-');
            }
            out.push(c.to_ascii_lowercase());
        } else if c == '.' || c == '_' {
            out.push('-');
        } else {
            out.push(c);
        }
    }
    out
}

fn insert_opt(map: &mut Map<String, Json>, key: &str, node: Option<&Node>) {
    if let Some(v) = node.and_then(Node::to_json) {
        map.insert(key.to_owned(), v);
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "one section of the manifest after the other"
)]
fn build_manifest(
    app: Option<&Decl<'_>>,
    decls: &[Decl<'_>],
    files: &[File<'_>],
    sources: &[SourceFile],
) -> Json {
    let paths: HashSet<&str> = sources.iter().map(|f| f.path.as_str()).collect();
    let field = |k: &str| app.and_then(|a| a.field(k));
    let sref = |node: &Node, owner: &str, f: &str, d: &Decl<'_>| {
        schema_ref(node, owner, f, d.file, files, decls, &paths)
    };

    // app
    let mut info = Map::new();
    insert_opt(&mut info, "id", field("id"));
    let version = field("version")
        .and_then(Node::as_str)
        .map(str::to_owned)
        .or_else(|| package_version(sources))
        .unwrap_or_else(|| "0.0.0".to_owned());
    info.insert("version".to_owned(), json!(version));
    for k in ["name", "summary", "description", "icon"] {
        insert_opt(&mut info, k, field(k));
    }

    // interfaces
    let enabled: Vec<String> = match field("interfaces").and_then(Node::as_array) {
        Some(list) => list
            .iter()
            .filter_map(Node::as_str)
            .map(str::to_owned)
            .collect(),
        None => catalog::DEFAULT_INTERFACES
            .iter()
            .map(|s| (*s).to_owned())
            .collect(),
    };
    let interfaces: Map<String, Json> = catalog::INTERFACES
        .iter()
        .map(|i| ((*i).to_owned(), json!(enabled.iter().any(|e| e == i))))
        .collect();
    let enabled_list: Vec<Json> = catalog::INTERFACES
        .iter()
        .filter(|i| enabled.iter().any(|e| e == *i))
        .map(|i| json!(i))
        .collect();

    // modules
    let mut modules = Map::new();
    for node in field("modules")
        .and_then(Node::as_array)
        .unwrap_or_default()
    {
        let Some(m) = node.as_str() else { continue };
        let mut entry = Map::new();
        let module_decl = decls
            .iter()
            .find(|d| d.function == "module" && d.folder == m);
        insert_opt(
            &mut entry,
            "description",
            module_decl.and_then(|d| d.field("description")),
        );
        modules.insert(m.to_owned(), Json::Object(entry));
    }

    // access
    let mut levels = Map::new();
    for (name, node) in field("access")
        .and_then(|a| a.get("levels"))
        .and_then(Node::as_object)
        .unwrap_or_default()
    {
        let entry = match (&node.value, node.get("label")) {
            (Value::Str(label), _) => json!({ "label": label }),
            (Value::Object(_), Some(label)) => {
                let mut e = Map::new();
                insert_opt(&mut e, "label", Some(label));
                insert_opt(&mut e, "description", node.get("description"));
                Json::Object(e)
            }
            _ => continue,
        };
        levels.insert(name.clone(), entry);
    }
    let mut profiles = Map::new();
    for (name, node) in field("access")
        .and_then(|a| a.get("profiles"))
        .and_then(Node::as_object)
        .unwrap_or_default()
    {
        let label = node
            .get("label")
            .and_then(Node::as_str)
            .map_or_else(|| capitalize(name), str::to_owned);
        let grants = node
            .get("levels")
            .or_else(|| node.get("grants"))
            .and_then(Node::to_json)
            .unwrap_or(json!([]));
        let default = node.get("default").and_then(Node::as_bool).unwrap_or(false);
        profiles.insert(
            name.clone(),
            json!({ "label": label, "grants": grants, "default": default }),
        );
    }

    let mut actions = Map::new();
    let mut pages = Map::new();
    let mut routes = Map::new();
    let mut views = Map::new();
    let mut tables = Map::new();
    let mut jobs = Map::new();
    let mut webhooks = Map::new();
    let mut mail = Map::new();
    let mut emits = Map::new();
    let mut handlers = Map::new();
    let mut messages = Map::new();
    let mut settings = Map::new();
    let mut flags = Map::new();
    let mut schedules = Map::new();
    let mut workflows = Map::new();
    let mut computes = Map::new();
    let mut provides = Map::new();
    let mut channels = Map::new();
    let mut database = false;
    for d in decls {
        let Some(name) = d.name.clone() else { continue };
        match d.function {
            "action" | "query" | "importer" | "exporter" | "sharedText" => {
                let mut a = Map::new();
                a.insert("module".to_owned(), json!(d.module()));
                insert_opt(&mut a, "description", d.field("description"));
                a.insert(
                    "effect".to_owned(),
                    json!(if d.function == "query" {
                        "read"
                    } else {
                        "write"
                    }),
                );
                insert_opt(&mut a, "access", d.field("access"));
                if d.function == "sharedText" {
                    // The SDK gives both schemas, and its changes are told on a channel. Only the
                    // pages speak its format.
                    for field in ["input", "output"] {
                        a.insert(field.to_owned(), json!(format!("{name}.{field}")));
                    }
                    a.insert("interfaces".to_owned(), json!([]));
                    let mut c = Map::new();
                    insert_opt(&mut c, "access", d.field("access"));
                    insert_opt(&mut c, "send", d.field("access"));
                    c.insert("presence".to_owned(), json!(true));
                    c.insert("authorize".to_owned(), json!(name));
                    channels.insert(name.replace('.', "-"), Json::Object(c));
                }
                insert_openness(&mut a, d);
                if matches!(d.function, "importer" | "exporter") {
                    // The SDK gives both schemas, and the work behind the action is a workflow.
                    for field in ["input", "output"] {
                        a.insert(field.to_owned(), json!(format!("{name}.{field}")));
                    }
                    let mut w = Map::new();
                    insert_opt(&mut w, "why", d.field("description"));
                    workflows.insert(name.replace('.', "-"), Json::Object(w));
                }
                if let Some(input) = d.field("input") {
                    a.insert("input".to_owned(), json!(sref(input, &name, "input", d)));
                }
                if let Some(output) = d.field("output") {
                    a.insert("output".to_owned(), json!(sref(output, &name, "output", d)));
                }
                a.insert(
                    "confirm".to_owned(),
                    d.field("confirm")
                        .and_then(Node::to_json)
                        .unwrap_or(json!(false)),
                );
                a.entry("interfaces").or_insert_with(|| {
                    d.field("interfaces")
                        .and_then(Node::to_json)
                        .unwrap_or_else(|| Json::Array(enabled_list.clone()))
                });
                a.insert(
                    "cliArgs".to_owned(),
                    d.field("cliArgs")
                        .and_then(Node::to_json)
                        .unwrap_or(json!([])),
                );
                insert_opt(&mut a, "rateLimit", d.field("rateLimit"));
                let list = d
                    .field("emits")
                    .and_then(Node::to_json)
                    .unwrap_or(json!([]));
                for e in list
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Json::as_str)
                {
                    emits
                        .entry(e.to_owned())
                        .or_insert_with(|| json!({ "payload": format!("{e}.payload") }));
                }
                a.insert("emits".to_owned(), list);
                actions.insert(name, Json::Object(a));
            }
            "page" => {
                let mut p = Map::new();
                p.insert("module".to_owned(), json!(d.folder));
                for k in ["title", "path", "access"] {
                    insert_opt(&mut p, k, d.field(k));
                }
                insert_openness(&mut p, d);
                if d.field("embed").and_then(Node::as_bool) == Some(true) {
                    p.insert("embed".to_owned(), json!(true));
                }
                if let Some(params) = d.field("params") {
                    p.insert("params".to_owned(), json!(sref(params, &name, "params", d)));
                }
                pages.insert(key_of(&name), Json::Object(p));
            }
            "route" => {
                let mut r = Map::new();
                r.insert("module".to_owned(), json!(d.module()));
                for k in ["description", "method", "path", "access", "rateLimit"] {
                    insert_opt(&mut r, k, d.field(k));
                }
                insert_openness(&mut r, d);
                if let Some(input) = d.field("input") {
                    r.insert("input".to_owned(), json!(sref(input, &name, "input", d)));
                }
                routes.insert(name, Json::Object(r));
            }
            "view" => {
                let mut v = Map::new();
                v.insert("module".to_owned(), json!(d.folder));
                for k in ["kind", "title", "description", "access"] {
                    insert_opt(&mut v, k, d.field(k));
                }
                if let Some(params) = d.field("params") {
                    v.insert("params".to_owned(), json!(sref(params, &name, "params", d)));
                }
                views.insert(key_of(&name), Json::Object(v));
            }
            "table" => {
                database = true;
                let mut t = Map::new();
                t.insert("module".to_owned(), json!(d.folder));
                insert_opt(&mut t, "description", d.field("description"));
                if let Some(row) = d.field("row") {
                    t.insert("row".to_owned(), json!(sref(row, &name, "row", d)));
                }
                insert_opt(&mut t, "trash", d.field("trash"));
                insert_opt(&mut t, "retain", d.field("retain"));
                insert_opt(&mut t, "customFields", d.field("customFields"));
                insert_opt(&mut t, "outside", d.field("outside"));
                match d.field("history").and_then(Node::to_json) {
                    // `history: true` is the history with nothing to say about it.
                    Some(Json::Bool(true)) => {
                        t.insert("history".to_owned(), json!({}));
                    }
                    Some(rules @ Json::Object(_)) => {
                        t.insert("history".to_owned(), rules);
                    }
                    _ => {}
                }
                tables.insert(name, Json::Object(t));
            }
            "job" => {
                let mut j = Map::new();
                j.insert("module".to_owned(), json!(d.folder));
                insert_opt(&mut j, "cron", d.field("cron"));
                j.insert(
                    "timezone".to_owned(),
                    d.field("timezone")
                        .and_then(Node::to_json)
                        .unwrap_or(json!("UTC")),
                );
                insert_opt(&mut j, "description", d.field("description"));
                jobs.insert(name, Json::Object(j));
            }
            "webhook" => {
                let mut w = Map::new();
                w.insert("module".to_owned(), json!(d.folder));
                let provider = match (d.field("provider"), d.field("signature")) {
                    (Some(node), _) => node.to_json().unwrap_or(Json::Null),
                    (None, Some(_)) => json!("hmac"),
                    (None, None) => json!("standard"),
                };
                w.insert("provider".to_owned(), provider);
                for k in ["description", "secret", "events", "signature"] {
                    insert_opt(&mut w, k, d.field(k));
                }
                webhooks.insert(name, Json::Object(w));
            }
            "mail" => {
                let mut m = Map::new();
                m.insert("module".to_owned(), json!(d.folder));
                m.insert("on".to_owned(), json!("status"));
                let status = match d.field("status").and_then(Node::to_json) {
                    Some(one @ Json::String(_)) => json!([one]),
                    other => other.unwrap_or(Json::Null),
                };
                m.insert("status".to_owned(), status);
                for k in ["description", "tag"] {
                    insert_opt(&mut m, k, d.field(k));
                }
                mail.insert(name, Json::Object(m));
            }
            "receivedMail" => {
                let mut m = Map::new();
                m.insert("module".to_owned(), json!(d.folder));
                m.insert("on".to_owned(), json!("received"));
                match d.field("from").and_then(Node::to_json) {
                    Some(domains @ Json::Array(_)) => {
                        m.insert("from".to_owned(), json!("domains"));
                        m.insert("domains".to_owned(), domains);
                    }
                    Some(from) => {
                        m.insert("from".to_owned(), from);
                    }
                    None => {}
                }
                for (key, option) in [
                    ("description", "description"),
                    ("address", "address"),
                    ("unverified", "unverified"),
                    ("auto_replies", "autoReplies"),
                    ("max_bytes", "maxBytes"),
                ] {
                    insert_opt(&mut m, key, d.field(option));
                }
                mail.insert(name, Json::Object(m));
            }
            "schedule" => {
                let mut s = Map::new();
                insert_opt(&mut s, "why", d.field("description"));
                schedules.insert(name, Json::Object(s));
            }
            "workflow" => {
                let mut w = Map::new();
                insert_opt(&mut w, "why", d.field("description"));
                workflows.insert(name, Json::Object(w));
            }
            "compute" => {
                // One that cannot run is told by SF1042.
                if let Ok(compute) = compute_of(d) {
                    computes.insert(name, compute);
                }
            }
            "event" => {
                let mut e = Map::new();
                e.insert("payload".to_owned(), json!(format!("{name}.payload")));
                insert_opt(&mut e, "description", d.field("description"));
                if d.field("webhook").and_then(Node::to_json) == Some(json!(true)) {
                    e.insert("webhook".to_owned(), json!(true));
                }
                emits.insert(name, Json::Object(e));
            }
            "setting" => {
                let mut s = Map::new();
                s.insert("module".to_owned(), json!(d.folder));
                for key in ["label", "description", "was"] {
                    insert_opt(&mut s, key, d.field(key));
                }
                let or = |key: &str, default: Json| {
                    d.field(key).and_then(Node::to_json).unwrap_or(default)
                };
                s.insert("scope".to_owned(), or("scope", json!("instance")));
                s.insert("required".to_owned(), or("required", json!(false)));
                s.insert("schema".to_owned(), json!(format!("{name}.schema")));
                settings.insert(name, Json::Object(s));
            }
            "flag" => {
                let mut f = Map::new();
                f.insert("module".to_owned(), json!(d.folder));
                for key in ["description", "until", "was"] {
                    insert_opt(&mut f, key, d.field(key));
                }
                let default = d.field("default").and_then(Node::to_json);
                f.insert("default".to_owned(), default.unwrap_or(json!(false)));
                flags.insert(name, Json::Object(f));
            }
            "handler" => {
                let mut h = Map::new();
                h.insert("module".to_owned(), json!(d.folder));
                insert_opt(&mut h, "event", d.field("event"));
                insert_opt(&mut h, "from", d.field("from"));
                h.insert(
                    "mode".to_owned(),
                    d.field("mode")
                        .and_then(Node::to_json)
                        .unwrap_or(json!("queue")),
                );
                handlers.insert(name, Json::Object(h));
            }
            "message" => {
                let mut m = Map::new();
                insert_opt(&mut m, "description", d.field("description"));
                let declared: Vec<&str> = d
                    .call
                    .args
                    .get(1)
                    .and_then(Node::as_object)
                    .map(|o| o.iter().map(|(k, _)| k.as_str()).collect())
                    .unwrap_or_default();
                let channels: Vec<&str> = MESSAGE_CHANNELS
                    .iter()
                    .copied()
                    .filter(|c| declared.contains(c))
                    .collect();
                m.insert("channels".to_owned(), json!(channels));
                if d.field("payload").is_some() {
                    m.insert("payload".to_owned(), json!(format!("{name}.payload")));
                }
                messages.insert(name, Json::Object(m));
            }
            "bridge" => {
                for (op, node) in d
                    .field("provides")
                    .and_then(Node::as_object)
                    .unwrap_or_default()
                {
                    let Some(action) = node.get("action").and_then(Node::as_str) else {
                        continue;
                    };
                    let mut p = Map::new();
                    p.insert("action".to_owned(), json!(action));
                    insert_opt(&mut p, "version", node.get("version"));
                    insert_opt(&mut p, "description", node.get("description"));
                    provides.insert(key_of(op), Json::Object(p));
                }
            }
            _ => {}
        }
    }

    // resources
    let app_resources = field("resources");
    let mut resources = Map::new();
    if database || app_resources.and_then(|r| r.get("database")).is_some() {
        resources.insert(
            "database".to_owned(),
            app_resources
                .and_then(|r| r.get("database"))
                .and_then(Node::to_json)
                .unwrap_or(json!({})),
        );
    }
    for k in ["kv", "blob", "queue"] {
        insert_opt(&mut resources, k, app_resources.and_then(|r| r.get(k)));
    }
    if decls
        .iter()
        .any(|d| matches!(d.function, "importer" | "exporter"))
    {
        accept_transfers(&mut resources);
    }
    if decls.iter().any(|d| d.function == "sharedText") {
        // What `saved` does waits there.
        resources.entry("queue").or_insert(json!({}));
    }
    if let Some(Json::Object(extra)) = app_resources
        .and_then(|r| r.get("schedules"))
        .and_then(Node::to_json)
    {
        for (k, v) in extra {
            schedules.entry(k).or_insert(v);
        }
    }
    resources.insert("schedules".to_owned(), Json::Object(schedules));
    if !workflows.is_empty() {
        resources.insert("workflows".to_owned(), Json::Object(workflows));
    }
    if !computes.is_empty() {
        resources.insert("computes".to_owned(), Json::Object(computes));
    }
    let secrets = match field("secrets") {
        Some(node) => match &node.value {
            Value::Array(list) => Json::Object(
                list.iter()
                    .filter_map(Node::as_str)
                    .map(|s| (s.to_owned(), json!({})))
                    .collect(),
            ),
            _ => node.to_json().unwrap_or(json!({})),
        },
        None => json!({}),
    };
    resources.insert("secrets".to_owned(), secrets);
    resources.insert(
        "personSecrets".to_owned(),
        field("personSecrets")
            .and_then(Node::to_json)
            .unwrap_or(json!({})),
    );
    let mut realtime = field("realtime")
        .and_then(Node::to_json)
        .unwrap_or(json!({}));
    if let Some(own) = realtime.as_object_mut() {
        own.append(&mut channels);
    }
    resources.insert("realtime".to_owned(), realtime);

    // Bridges consumed stay out of the static manifest in phase 1: manifest/4 requires the
    // provider's hash, which only the deployment knows (agreed with the build worker).
    let consumes = Map::new();

    let mut permissions = field("permissions")
        .and_then(Node::to_json)
        .unwrap_or(json!({}));
    // The app says why, the build lists what: the admin reads both.
    for (permission, audience) in [("public.expose", "public"), ("guests.sign-in", "guests")] {
        if let Some(asked) = permissions
            .get_mut(permission)
            .and_then(Json::as_object_mut)
        {
            let targets = open_targets(audience, &actions, &routes, &pages, &tables);
            asked.insert("targets".to_owned(), json!(targets));
        }
    }

    let mut manifest = json!({
        "format": MANIFEST_FORMAT,
        "app": info,
        "interfaces": interfaces,
        "modules": modules,
        "access": { "levels": levels, "profiles": profiles },
        "actions": actions,
        "pages": pages,
        "views": views,
        "tables": tables,
        "jobs": jobs,
        "webhooks": webhooks,
        "mail": mail,
        "events": { "emits": emits, "handlers": handlers },
        "messages": messages,
        "resources": resources,
        "permissions": permissions,
        "connectors": field("connectors").and_then(Node::to_json).unwrap_or(json!({})),
        "data": field("data").and_then(Node::to_json).unwrap_or(json!([])),
        "bridges": { "provides": provides, "consumes": consumes },
        "schemas": {},
    });
    // Said only by the apps that have some: a server of before knows nothing of them.
    if let Some(manifest) = manifest.as_object_mut() {
        if !routes.is_empty() {
            manifest.insert("routes".to_owned(), Json::Object(routes));
        }
        insert_opt(manifest, "guests", field("guests"));
        for (key, declared) in [("settings", settings), ("flags", flags)] {
            if !declared.is_empty() {
                manifest.insert(key.to_owned(), Json::Object(declared));
            }
        }
    }
    manifest
}

fn capitalize(s: &str) -> String {
    let mut chars = s.chars();
    chars
        .next()
        .map_or_else(String::new, |c| c.to_uppercase().chain(chars).collect())
}

fn package_version(sources: &[SourceFile]) -> Option<String> {
    let pkg = sources.iter().find(|f| f.path == "package.json")?;
    let json: Json = serde_json::from_str(&pkg.text).ok()?;
    json.get("version")?.as_str().map(str::to_owned)
}

fn build_skeleton(
    app: Option<&Decl<'_>>,
    decls: &[Decl<'_>],
    files: &[File<'_>],
    manifest: &Json,
) -> Json {
    let file_list: Vec<Json> = files
        .iter()
        .map(|f| {
            let digest = Sha256::digest(f.text.as_bytes());
            let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
            json!({ "path": f.path, "sha256": hex })
        })
        .collect();
    let indexes: HashMap<&str, LineIndex<'_>> = files
        .iter()
        .map(|f| (f.path, LineIndex::new(f.text)))
        .collect();
    let mut definitions: Vec<Json> = Vec::new();
    for d in decls {
        let (Some(kind), Some(name)) = (skeleton_kind(d.function), &d.name) else {
            continue;
        };
        let (line, column) = indexes
            .get(d.path)
            .map_or((1, 1), |ix| ix.position(d.call.range.start));
        let mut definition = json!({
            "kind": kind,
            "module": d.module(),
            "name": name,
            "location": { "path": d.path, "line": line, "column": column },
        });
        // What `stackforge.d.ts` imports the table by.
        if let ("table", Some(export), Some(map)) = (kind, &d.export, definition.as_object_mut()) {
            map.insert("export".to_owned(), json!(export));
        }
        definitions.push(definition);
    }
    let mut resources: BTreeSet<(String, String)> = BTreeSet::new();
    let empty = json!({});
    let res = manifest.get("resources").unwrap_or(&empty);
    for kind in ["database", "kv", "blob", "queue"] {
        if res.get(kind).is_some() {
            resources.insert((kind.to_owned(), "default".to_owned()));
        }
    }
    for (section, kind) in [
        ("schedules", "schedule"),
        ("secrets", "secret"),
        ("personSecrets", "person_secret"),
        ("realtime", "realtime"),
    ] {
        for key in res
            .get(section)
            .and_then(Json::as_object)
            .into_iter()
            .flat_map(Map::keys)
        {
            resources.insert((kind.to_owned(), key.clone()));
        }
    }
    for key in manifest
        .get("tables")
        .and_then(Json::as_object)
        .into_iter()
        .flat_map(Map::keys)
    {
        resources.insert(("table".to_owned(), key.clone()));
    }
    let permissions: Vec<String> = app
        .and_then(|a| a.field("permissions"))
        .and_then(Node::as_object)
        .map(|o| o.iter().map(|(k, _)| k.clone()).collect())
        .unwrap_or_default();
    let mut static_manifest = manifest.clone();
    if let Some(obj) = static_manifest.as_object_mut() {
        obj.remove("schemas");
    }
    json!({
        "analyzer": { "name": ANALYZER_NAME, "version": ANALYZER_VERSION },
        "files": file_list,
        "definitions": definitions,
        "resources": resources.into_iter().map(|(kind, name)| json!({ "kind": kind, "name": name })).collect::<Vec<_>>(),
        "permissions": permissions,
        "manifest": static_manifest,
    })
}
