//! Embeds what `stackforge create` writes in the binary: the templates, each a folder of
//! examples/ or catalog/ that the repository runs and tests, so a template never drifts from
//! working code; and the Stackforge packages a project installs (packages/), since they are not
//! published: `create` copies them into the project.

use std::path::{Path, PathBuf};

include!("src/shipped.rs");

/// The templates, by name, and their folder, from examples/: the catalog's reference apps too.
const TEMPLATES: &[(&str, &str)] = &[("hello", "hello"), ("notes", "../catalog/notes")];

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../examples");
    let mut out = String::from("/// One file: its path, its bytes.\n");
    out.push_str("pub type Embedded = (&'static str, &'static [u8]);\n");
    out.push_str("/// A folder: its name, then its files.\n");
    out.push_str("pub type Folder = (&'static str, &'static [Embedded]);\n");
    out.push_str("/// The templates of `create`.\npub static TEMPLATES: &[Folder] = &[\n");
    for (name, folder) in TEMPLATES {
        embed(name, &root.join(folder), template_file, &mut out);
    }
    out.push_str("];\n/// The Stackforge packages, by their folder of packages/.\n");
    out.push_str("pub static PACKAGES: &[Folder] = &[\n");
    for name in SHIPPED_PACKAGES {
        let dir = root.join("../packages").join(name);
        embed(name, &dir, shipped_file, &mut out);
    }
    out.push_str("];\n");
    let target =
        PathBuf::from(std::env::var_os("OUT_DIR").unwrap_or_default()).join("templates.rs");
    if let Err(error) = std::fs::write(&target, out) {
        println!("cargo::error=cannot write {}: {error}", target.display());
    }
}

/// Writes one folder as a line of a `&[Folder]`.
fn embed(name: &str, dir: &Path, keep: fn(&str) -> bool, out: &mut String) {
    println!("cargo::rerun-if-changed={}", dir.display());
    let mut files = Vec::new();
    collect(dir, dir, keep, &mut files);
    files.sort();
    out.push_str(&format!("    ({name:?}, &[\n"));
    for (relative, absolute) in files {
        println!("cargo::rerun-if-changed={}", absolute.display());
        out.push_str(&format!(
            "        ({relative:?}, include_bytes!({:?})),\n",
            absolute.display().to_string()
        ));
    }
    out.push_str("    ]),\n");
}

/// What a template keeps: not what an install or a run leaves behind.
fn template_file(name: &str) -> bool {
    !(matches!(name, "node_modules" | "moon.yml" | "bun.lock" | "dist")
        || name.starts_with('.') && name != ".gitignore")
}

/// Every file under `dir` whose name, and its folders' names, `keep` takes.
fn collect(root: &Path, dir: &Path, keep: fn(&str) -> bool, files: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !keep(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            collect(root, &path, keep, files);
        } else if kind.is_file()
            && let Ok(relative) = path.strip_prefix(root)
        {
            files.push((relative.to_string_lossy().replace('\\', "/"), path.clone()));
        }
    }
}
