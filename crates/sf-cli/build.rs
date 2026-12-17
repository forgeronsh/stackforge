//! Embeds the templates of `stackforge create` in the binary: each is a folder of examples/,
//! the same app the repository runs and tests, so a template never drifts from working code.

use std::path::{Path, PathBuf};

/// The templates, by name, and their folder, from examples/: the catalog's reference apps too.
const TEMPLATES: &[(&str, &str)] = &[("hello", "hello"), ("notes", "../catalog/notes")];

fn main() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../examples");
    let mut out =
        String::from("/// The templates of `create`: name, then every file as (path, bytes).\n");
    out.push_str("/// A template: its name, then its files.\n");
    out.push_str("pub type Template = (&'static str, &'static [(&'static str, &'static [u8])]);\n");
    out.push_str("pub static TEMPLATES: &[Template] = &[\n");
    for (name, folder) in TEMPLATES {
        let dir = root.join(folder);
        println!("cargo::rerun-if-changed={}", dir.display());
        let mut files = Vec::new();
        collect(&dir, &dir, &mut files);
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
    out.push_str("];\n");
    let target =
        PathBuf::from(std::env::var_os("OUT_DIR").unwrap_or_default()).join("templates.rs");
    if let Err(error) = std::fs::write(&target, out) {
        println!("cargo::error=cannot write {}: {error}", target.display());
    }
}

/// Every file of a template, without what an install or a run leaves behind.
fn collect(root: &Path, dir: &Path, files: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name == "node_modules"
            || name == "moon.yml"
            || name.starts_with('.') && name != ".gitignore"
            || name == "bun.lock"
            || name == "dist"
        {
            continue;
        }
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if kind.is_dir() {
            collect(root, &path, files);
        } else if kind.is_file()
            && let Ok(relative) = path.strip_prefix(root)
        {
            files.push((relative.to_string_lossy().replace('\\', "/"), path.clone()));
        }
    }
}
