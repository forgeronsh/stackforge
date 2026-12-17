//! The templates of `create`, embedded by build.rs from examples/, and how a template becomes a
//! project: its app id in app.ts, its name in package.json, and its Stackforge dependencies.

use std::path::{Path, PathBuf};

include!(concat!(env!("OUT_DIR"), "/templates.rs"));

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

/// What the project's package.json points its Stackforge packages at.
#[derive(Clone, Debug)]
pub enum Packages {
    /// Inside the Stackforge repository's workspaces: keep `workspace:*`.
    Workspace,
    /// A folder holding the packages (`packages/` of a Stackforge checkout): `file:` links, and
    /// overrides so that their own `workspace:*` dependencies resolve too.
    Folder(PathBuf),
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
        out.sort();
    }
    out
}

/// What a project never commits: dependencies and what Stackforge writes.
const GITIGNORE: &str = "node_modules/\n.stackforge/\n.env.local\n";

/// The build worker comes with `@stackforge/build`: a project needs it to run dev and build.
const BUILD_PACKAGE: &str = "@stackforge/build";

fn set_app_id(source: &str, app_id: &str) -> String {
    match crate::project::id_span(source) {
        Some((start, end)) => format!(
            "{}{app_id}{}",
            source.get(..start).unwrap_or_default(),
            source.get(end..).unwrap_or_default()
        ),
        None => source.to_owned(),
    }
}

/// Sets the `"name"` and rewrites the `@stackforge/*` dependencies, by text so that the file
/// keeps its order and layout.
fn package_json(text: &str, project: &str, packages: &Packages) -> String {
    let mut out = replace_string_value(text, "name", project);
    if !out.contains(BUILD_PACKAGE) {
        out = add_dev_dependency(&out, BUILD_PACKAGE, "workspace:*");
    }
    let Packages::Folder(dir) = packages else {
        return out;
    };
    let all = stackforge_packages(dir);
    let names = reachable(&out, &all);
    for (name, path) in &names {
        let from = format!("\"{name}\": \"workspace:*\"");
        let to = format!("\"{name}\": \"file:{}\"", path.display());
        out = out.replace(&from, &to);
    }
    if names.is_empty() || out.contains("\"overrides\"") {
        return out;
    }
    let overrides = names
        .iter()
        .map(|(name, path)| format!("    \"{name}\": \"file:{}\"", path.display()))
        .collect::<Vec<_>>()
        .join(",\n");
    match out.rfind('}') {
        Some(end) => {
            let head = out.get(..end).unwrap_or_default().trim_end();
            format!("{head},\n  \"overrides\": {{\n{overrides}\n  }}\n}}\n")
        }
        None => out,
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

/// The packages the project installs: those its package.json names, and what they depend on
/// in turn. Bun resolves the devDependencies of a `file:` package too, so they count.
fn reachable(package_json: &str, all: &[(String, PathBuf)]) -> Vec<(String, PathBuf)> {
    let deps_of = |text: &str| -> Vec<String> {
        let json: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
        ["dependencies", "devDependencies", "peerDependencies"]
            .iter()
            .filter_map(|k| json.get(k).and_then(|d| d.as_object()))
            .flat_map(|d| d.keys().cloned())
            .filter(|n| n.starts_with("@stackforge/"))
            .collect()
    };
    let mut todo = deps_of(package_json);
    let mut seen: Vec<(String, PathBuf)> = Vec::new();
    while let Some(name) = todo.pop() {
        if seen.iter().any(|(n, _)| *n == name) {
            continue;
        }
        let Some((_, folder)) = all.iter().find(|(n, _)| *n == name) else {
            continue;
        };
        if let Ok(text) = std::fs::read_to_string(folder.join("package.json")) {
            let json: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            for key in ["dependencies", "devDependencies", "peerDependencies"] {
                if let Some(d) = json.get(key).and_then(|d| d.as_object()) {
                    todo.extend(d.keys().filter(|n| n.starts_with("@stackforge/")).cloned());
                }
            }
        }
        seen.push((name, folder.clone()));
    }
    seen.sort();
    seen
}

/// Every package of a packages folder: (name from its package.json, its folder), sorted.
pub fn stackforge_packages(dir: &Path) -> Vec<(String, PathBuf)> {
    let mut found = Vec::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return found;
    };
    for entry in entries.flatten() {
        let folder = entry.path();
        let Ok(text) = std::fs::read_to_string(folder.join("package.json")) else {
            continue;
        };
        let name = serde_json::from_str::<serde_json::Value>(&text)
            .ok()
            .and_then(|v| v.get("name").and_then(|n| n.as_str()).map(str::to_owned));
        if let Some(name) = name.filter(|n| n.starts_with("@stackforge/")) {
            found.push((name, folder));
        }
    }
    found.sort();
    found
}

/// Where the Stackforge packages are when no flag says it: the checkout this binary was built
/// from, while it still exists (phase 1, nothing is published).
pub fn default_packages_dir() -> Option<PathBuf> {
    let dir = PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages"));
    std::fs::canonicalize(dir)
        .ok()
        .filter(|d| d.join("sdk/package.json").is_file())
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
    use super::{Packages, package_json, set_app_id};
    use std::path::PathBuf;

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
    fn links_a_packages_folder_with_overrides() {
        let dir = tempfile::tempdir().unwrap();
        for (folder, name) in [
            ("sdk", "@stackforge/sdk"),
            ("contracts", "@stackforge/contracts"),
            ("build", "@stackforge/build"),
            ("socle", "@stackforge/socle"),
        ] {
            std::fs::create_dir_all(dir.path().join(folder)).unwrap();
            std::fs::write(
                dir.path().join(folder).join("package.json"),
                if folder == "sdk" {
                    format!("{{\"name\":\"{name}\",\"dependencies\":{{\"@stackforge/contracts\":\"workspace:*\"}}}}")
                } else {
                    format!("{{\"name\":\"{name}\"}}")
                },
            )
            .unwrap();
        }
        let text = "{\n  \"name\": \"hello\",\n  \"dependencies\": {\n    \"@stackforge/sdk\": \"workspace:*\"\n  }\n}\n";
        let out = package_json(text, "crm", &Packages::Folder(PathBuf::from(dir.path())));
        let json: serde_json::Value = serde_json::from_str(&out).unwrap();
        let sdk = format!("file:{}", dir.path().join("sdk").display());
        assert_eq!(json["dependencies"]["@stackforge/sdk"], sdk.as_str());
        assert_eq!(json["overrides"]["@stackforge/sdk"], sdk.as_str());
        assert!(json["overrides"]["@stackforge/contracts"].is_string());
        assert!(json["overrides"].get("@stackforge/socle").is_none());
        let build = format!("file:{}", dir.path().join("build").display());
        assert_eq!(json["devDependencies"]["@stackforge/build"], build.as_str());
    }
}
