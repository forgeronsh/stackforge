//! The templates of `create`, embedded by build.rs from examples/, and how a template becomes a
//! project: its app id in app.ts, its name in package.json, and its Stackforge packages, copied
//! under `vendor/`. They are not published: in the project, they go wherever it goes, so its
//! lockfile installs as well in Forgeron Cloud's builder as on this computer.

use std::path::Path;

use crate::project::set_app_id;

include!(concat!(env!("OUT_DIR"), "/templates.rs"));
include!("shipped.rs");

/// The template `create` offers first.
pub const DEFAULT: &str = "hello";

/// A template's files, by name.
pub fn files(name: &str) -> Option<&'static [(&'static str, &'static [u8])]> {
    TEMPLATES
        .iter()
        .find(|(n, files)| *n == name && !files.is_empty())
        .map(|(_, files)| *files)
}

/// The names of the templates this binary carries.
pub fn names() -> Vec<&'static str> {
    TEMPLATES
        .iter()
        .filter(|(_, files)| !files.is_empty())
        .map(|(n, _)| *n)
        .collect()
}

/// One line on what a template holds, for the question.
pub fn hint(name: &str) -> &'static str {
    match name {
        "hello" => "one module: an action, a query, a table",
        "notes" => "the reference app: tags, trash, a policy, profiles, a nightly job",
        _ => "",
    }
}

/// A Stackforge package, as a project gets it.
#[derive(Clone, Debug)]
pub struct Package {
    /// `@stackforge/<something>`, from its package.json.
    name: String,
    /// Its folder of packages/, and of the project's `vendor/`.
    folder: String,
    files: Vec<(String, Vec<u8>)>,
}

/// Where the project's Stackforge packages come from.
#[derive(Clone, Debug)]
pub enum Packages {
    /// Inside the Stackforge repository's workspaces: keep `workspace:*`.
    Workspace,
    /// Copied into the project, under `vendor/`.
    Vendored(Vec<Package>),
}

/// The folder of a project that holds its Stackforge packages.
const VENDOR: &str = "vendor";

const VENDOR_README: &str = "\
# Stackforge packages

The Stackforge packages this project runs on, copied here by `stackforge create`: they are not
published on a registry. Commit this folder, since `bun.lock` and `stackforge deploy` need it. Do
not edit it.
";

impl Package {
    fn new(folder: &str, files: Vec<(String, Vec<u8>)>) -> Option<Self> {
        let (_, text) = files.iter().find(|(path, _)| path == "package.json")?;
        let json: serde_json::Value = serde_json::from_slice(text).ok()?;
        Some(Self {
            name: json.get("name")?.as_str()?.to_owned(),
            folder: folder.to_owned(),
            files,
        })
    }

    fn package_json(&self) -> &str {
        self.files
            .iter()
            .find(|(path, _)| path == "package.json")
            .and_then(|(_, bytes)| std::str::from_utf8(bytes).ok())
            .unwrap_or_default()
    }
}

/// The packages this binary carries: those of the sources it was built from.
pub fn embedded_packages() -> Vec<Package> {
    PACKAGES
        .iter()
        .filter_map(|(folder, files)| {
            let files = files
                .iter()
                .map(|(path, bytes)| ((*path).to_owned(), bytes.to_vec()))
                .collect();
            Package::new(folder, files)
        })
        .collect()
}

/// The packages of a `packages/` folder of a checkout (`--packages`).
pub fn packages_in(dir: &Path) -> std::io::Result<Vec<Package>> {
    let mut found = Vec::new();
    for folder in SHIPPED_PACKAGES {
        let mut files = Vec::new();
        read_shipped(&dir.join(folder), "", &mut files)?;
        found.extend(Package::new(folder, files));
    }
    Ok(found)
}

fn read_shipped(
    dir: &Path,
    prefix: &str,
    files: &mut Vec<(String, Vec<u8>)>,
) -> std::io::Result<()> {
    for entry in std::fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if !shipped_file(&name) {
            continue;
        }
        let kind = entry.file_type()?;
        if kind.is_dir() {
            read_shipped(&entry.path(), &format!("{prefix}{name}/"), files)?;
        } else if kind.is_file() {
            files.push((format!("{prefix}{name}"), std::fs::read(entry.path())?));
        }
    }
    Ok(())
}

/// The files of a new project from a template.
pub fn render(
    files: &[(&str, &[u8])],
    app_id: &str,
    project: &str,
    packages: &Packages,
) -> Vec<(String, Vec<u8>)> {
    let mut out: Vec<(String, Vec<u8>)> = files
        .iter()
        .map(|(path, bytes)| {
            let rendered = match *path {
                "app.ts" => String::from_utf8(bytes.to_vec())
                    .map(|text| set_app_id(&text, app_id).into_bytes())
                    .unwrap_or_else(|e| e.into_bytes()),
                "package.json" => String::from_utf8(bytes.to_vec())
                    .map(|text| package_json(&text, project, packages).into_bytes())
                    .unwrap_or_else(|e| e.into_bytes()),
                _ => bytes.to_vec(),
            };
            ((*path).to_owned(), rendered)
        })
        .collect();
    if !out.iter().any(|(p, _)| p == ".gitignore") {
        out.push((".gitignore".to_owned(), GITIGNORE.as_bytes().to_vec()));
    }
    if let Packages::Vendored(all) = packages {
        let named = out
            .iter()
            .find(|(p, _)| p == "package.json")
            .map(|(_, bytes)| String::from_utf8_lossy(bytes).into_owned())
            .unwrap_or_default();
        out.extend(vendored(&named, all));
    }
    out.sort();
    out
}

/// The files of `vendor/`: the packages the project's package.json names and what they depend on
/// in turn, each pointing at the others by a relative `file:` link.
fn vendored(package_json: &str, all: &[Package]) -> Vec<(String, Vec<u8>)> {
    let mut out = vec![(
        format!("{VENDOR}/README.md"),
        VENDOR_README.as_bytes().to_vec(),
    )];
    for package in reachable(package_json, all) {
        for (path, bytes) in &package.files {
            let bytes = if path == "package.json" {
                let text = without_block(package.package_json(), "devDependencies");
                link(&text, "../", all).into_bytes()
            } else {
                bytes.clone()
            };
            out.push((format!("{VENDOR}/{}/{path}", package.folder), bytes));
        }
    }
    out
}

/// `workspace:*` dependencies as `file:` ones, `prefix` before each package's folder.
fn link(package_json: &str, prefix: &str, all: &[Package]) -> String {
    all.iter().fold(package_json.to_owned(), |text, package| {
        text.replace(
            &format!("\"{}\": \"workspace:*\"", package.name),
            &format!("\"{}\": \"file:{prefix}{}\"", package.name, package.folder),
        )
    })
}

/// A package.json without one of its flat blocks (`devDependencies`), by text: the order of
/// `exports` and `imports` means something, so the file is not written again from a map.
fn without_block(text: &str, key: &str) -> String {
    let Some(start) = text.find(&format!("\"{key}\"")) else {
        return text.to_owned();
    };
    let Some(end) = text
        .get(start..)
        .and_then(|rest| rest.find('}'))
        .map(|at| start + at + 1)
    else {
        return text.to_owned();
    };
    let head = text.get(..start).unwrap_or_default();
    let tail = text.get(end..).unwrap_or_default();
    match tail.trim_start().strip_prefix(',') {
        Some(rest) => format!("{head}{}", rest.trim_start()),
        None => format!("{}{tail}", head.trim_end().trim_end_matches(',')),
    }
}

/// What a project never commits: dependencies and what Stackforge writes.
const GITIGNORE: &str = "node_modules/\n.stackforge/\n.env.local\n";

/// The build worker comes with `@stackforge/build`: a project needs it to run dev and build.
const BUILD_PACKAGE: &str = "@stackforge/build";

/// Sets the `"name"` and rewrites the `@stackforge/*` dependencies, by text so that the file
/// keeps its order and layout.
fn package_json(text: &str, project: &str, packages: &Packages) -> String {
    let mut out = replace_string_value(text, "name", project);
    if !out.contains(BUILD_PACKAGE) {
        out = add_dev_dependency(&out, BUILD_PACKAGE, "workspace:*");
    }
    match packages {
        Packages::Workspace => out,
        Packages::Vendored(all) => link(&out, &format!("./{VENDOR}/"), all),
    }
}

/// Adds `"name": "spec"` first in devDependencies, creating the block when there is none.
fn add_dev_dependency(text: &str, name: &str, spec: &str) -> String {
    let key = "\"devDependencies\"";
    if let Some(at) = text.find(key)
        && let Some(open) = text.get(at..).and_then(|r| r.find('{'))
    {
        let insert = at + open + 1;
        let empty = text
            .get(insert..)
            .is_some_and(|r| r.trim_start().starts_with('}'));
        let comma = if empty { "" } else { "," };
        return format!(
            "{}\n    \"{name}\": \"{spec}\"{comma}{}",
            text.get(..insert).unwrap_or_default(),
            text.get(insert..).unwrap_or_default()
        );
    }
    match text.rfind('}') {
        Some(end) => {
            let head = text.get(..end).unwrap_or_default().trim_end();
            format!("{head},\n  {key}: {{\n    \"{name}\": \"{spec}\"\n  }}\n}}\n")
        }
        None => text.to_owned(),
    }
}

fn replace_string_value(text: &str, key: &str, value: &str) -> String {
    let needle = format!("\"{key}\"");
    let Some(at) = text.find(&needle) else {
        return text.to_owned();
    };
    let after = at + needle.len();
    let rest = text.get(after..).unwrap_or_default();
    let Some(open) = rest.find('"') else {
        return text.to_owned();
    };
    let start = after + open + 1;
    let Some(close) = text.get(start..).and_then(|r| r.find('"')) else {
        return text.to_owned();
    };
    format!(
        "{}{value}{}",
        text.get(..start).unwrap_or_default(),
        text.get(start + close..).unwrap_or_default()
    )
}

/// The packages the project installs: those its package.json names, and what they depend on in
/// turn (not their devDependencies, which `vendor/` leaves out).
fn reachable<'a>(package_json: &str, all: &'a [Package]) -> Vec<&'a Package> {
    let mut todo = stackforge_deps(package_json, &["dependencies", "devDependencies"]);
    let mut seen: Vec<&Package> = Vec::new();
    while let Some(name) = todo.pop() {
        if seen.iter().any(|p| p.name == name) {
            continue;
        }
        let Some(package) = all.iter().find(|p| p.name == name) else {
            continue;
        };
        todo.extend(stackforge_deps(package.package_json(), &["dependencies"]));
        seen.push(package);
    }
    seen
}

fn stackforge_deps(package_json: &str, keys: &[&str]) -> Vec<String> {
    let json: serde_json::Value = serde_json::from_str(package_json).unwrap_or_default();
    keys.iter()
        .filter_map(|k| json.get(k).and_then(|d| d.as_object()))
        .flat_map(|d| d.keys().cloned())
        .filter(|n| n.starts_with("@stackforge/"))
        .collect()
}

/// True when `dir` is inside a Stackforge checkout's `examples/`, where `workspace:*` resolves.
pub fn in_stackforge_workspace(dir: &Path) -> bool {
    dir.ancestors().skip(1).any(|a| {
        a.file_name().is_some_and(|n| n == "examples")
            && a.parent().is_some_and(|root| {
                std::fs::read_to_string(root.join("package.json"))
                    .is_ok_and(|t| t.contains("\"examples/*\"") && t.contains("\"stackforge\""))
            })
    })
}

#[cfg(test)]
mod tests {
    use super::{
        Packages, embedded_packages, files, names, package_json, packages_in, render, set_app_id,
        without_block,
    };
    use std::path::Path;

    #[test]
    fn writes_the_new_app_id() {
        let source = "export default app({\n  id: \"local.hello\",\n  name: \"Hello\",\n});\n";
        assert_eq!(
            set_app_id(source, "moreau.crm"),
            "export default app({\n  id: \"moreau.crm\",\n  name: \"Hello\",\n});\n"
        );
    }

    #[test]
    fn keeps_workspace_links_inside_the_repository() {
        let text = "{\n  \"name\": \"hello\",\n  \"dependencies\": { \"@stackforge/sdk\": \"workspace:*\" }\n}\n";
        let out = package_json(text, "moreau-crm", &Packages::Workspace);
        let json: serde_json::Value = serde_json::from_str(&out).unwrap();
        assert_eq!(json["name"], "moreau-crm");
        assert_eq!(json["dependencies"]["@stackforge/sdk"], "workspace:*");
        assert_eq!(json["devDependencies"]["@stackforge/build"], "workspace:*");
    }

    #[test]
    fn the_hello_template_renders_to_valid_files() {
        let files = super::files("hello").expect("examples/hello is embedded");
        let out = super::render(files, "moreau.crm", "moreau-crm", &Packages::Workspace);
        let app = out.iter().find(|(p, _)| p == "app.ts").unwrap();
        assert!(String::from_utf8_lossy(&app.1).contains("\"moreau.crm\""));
        let package = out.iter().find(|(p, _)| p == "package.json").unwrap();
        let json: serde_json::Value = serde_json::from_slice(&package.1).unwrap();
        assert_eq!(json["name"], "moreau-crm");
        assert!(json["devDependencies"]["@stackforge/build"].is_string());
        assert!(out.iter().any(|(p, _)| p == ".gitignore"));
        assert!(
            !out.iter()
                .any(|(p, _)| p.contains("node_modules") || p == "moon.yml")
        );
    }

    #[test]
    fn a_project_carries_every_package_it_installs() {
        let packages = Packages::Vendored(embedded_packages());
        for template in names() {
            let out = render(files(template).unwrap(), "lea.crm", "crm", &packages);
            let text = |path: &str| {
                let (_, bytes) = out
                    .iter()
                    .find(|(p, _)| p == path)
                    .unwrap_or_else(|| panic!("{template}: no {path}"));
                String::from_utf8(bytes.clone()).unwrap()
            };
            let mut manifests = vec!["package.json".to_owned()];
            manifests.extend(
                out.iter()
                    .map(|(p, _)| p.clone())
                    .filter(|p| p.starts_with("vendor/") && p.ends_with("/package.json")),
            );
            assert!(manifests.len() > 5, "{manifests:?}");
            for manifest in manifests {
                let json: serde_json::Value = serde_json::from_str(&text(&manifest)).unwrap();
                let dir = manifest.trim_end_matches("package.json");
                assert!(dir.is_empty() || json.get("devDependencies").is_none());
                for key in ["dependencies", "devDependencies"] {
                    let deps = json.get(key).and_then(|d| d.as_object());
                    for (name, spec) in deps.into_iter().flatten() {
                        let spec = spec.as_str().unwrap();
                        assert!(!spec.starts_with("workspace:"), "{manifest}: {name} {spec}");
                        // A link stays in the project, and what it names is there.
                        if let Some(link) = spec.strip_prefix("file:") {
                            let folder = link
                                .strip_prefix(if dir.is_empty() { "./vendor/" } else { "../" })
                                .unwrap_or_else(|| panic!("{manifest}: {name} {spec}"));
                            let there = text(&format!("vendor/{folder}/package.json"));
                            assert!(there.contains(&format!("\"{name}\"")), "{name} {spec}");
                        }
                    }
                }
            }
            // The repository's own tests and configuration stay out.
            assert!(!out.iter().any(|(p, _)| {
                p.starts_with("vendor/")
                    && (p.ends_with(".test.ts") || p.ends_with("tsconfig.json"))
            }));
        }
    }

    #[test]
    fn a_checkout_gives_the_same_packages_as_the_binary() {
        let dir = Path::new(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages"));
        let sorted = |mut packages: Vec<super::Package>| {
            for p in &mut packages {
                p.files.sort();
            }
            packages
                .into_iter()
                .map(|p| (p.name, p.folder, p.files))
                .collect::<Vec<_>>()
        };
        assert!(sorted(packages_in(dir).unwrap()) == sorted(embedded_packages()));
    }

    #[test]
    fn removes_a_block_wherever_it_is() {
        for text in [
            r#"{ "a": 1, "devDependencies": { "x": "1" }, "b": 2 }"#,
            r#"{ "a": 1, "b": 2, "devDependencies": { "x": "1" } }"#,
            r#"{ "devDependencies": {}, "a": 1, "b": 2 }"#,
            r#"{ "a": 1, "b": 2 }"#,
        ] {
            let json: serde_json::Value =
                serde_json::from_str(&without_block(text, "devDependencies")).unwrap();
            assert_eq!(json, serde_json::json!({ "a": 1, "b": 2 }), "{text}");
        }
    }
}
