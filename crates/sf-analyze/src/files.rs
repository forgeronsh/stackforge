//! The only I/O of the crate: which files of a project the Static Analyser reads.

use std::fs;
use std::path::Path;

use crate::{AnalyzeError, SourceFile};

/// Folders of the project the app's code lives in.
const APP_FOLDERS: &[&str] = &["modules", "bridges", "shared"];
/// Files at the root the analysis reads.
const ROOT_FILES: &[&str] = &["app.ts", "package.json"];
/// The folder of the SQL migrations: its `.sql` files, not its subfolders.
pub const MIGRATIONS: &str = "migrations";
/// Folders never read, wherever they are.
const SKIPPED: &[&str] = &["node_modules", "dist", ".stackforge", ".git"];

/// Reads the app's files under `root`, with paths relative to it, `/`-separated, sorted.
pub fn read_project(root: &Path) -> Result<Vec<SourceFile>, AnalyzeError> {
    if !root.is_dir() {
        return Err(AnalyzeError::NotADirectory(root.to_path_buf()));
    }
    let mut files = Vec::new();
    for name in ROOT_FILES {
        let path = root.join(name);
        if path.is_file() {
            files.push(read(&path, (*name).to_owned())?);
        }
    }
    for folder in APP_FOLDERS {
        let dir = root.join(folder);
        if dir.is_dir() {
            walk(&dir, folder, &mut files)?;
        }
    }
    let migrations = root.join(MIGRATIONS);
    if migrations.is_dir() {
        read_migrations(&migrations, &mut files)?;
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(files)
}

fn walk(dir: &Path, rel: &str, files: &mut Vec<SourceFile>) -> Result<(), AnalyzeError> {
    let entries = fs::read_dir(dir).map_err(|source| AnalyzeError::Read {
        path: dir.to_path_buf(),
        source,
    })?;
    for entry in entries {
        let entry = entry.map_err(|source| AnalyzeError::Read {
            path: dir.to_path_buf(),
            source,
        })?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if SKIPPED.contains(&name.as_str()) {
            continue;
        }
        let path = entry.path();
        let child = format!("{rel}/{name}");
        let kind = entry.file_type().map_err(|source| AnalyzeError::Read {
            path: path.clone(),
            source,
        })?;
        if kind.is_dir() {
            walk(&path, &child, files)?;
        } else if kind.is_file() && (name.ends_with(".ts") || name.ends_with(".tsx")) {
            files.push(read(&path, child)?);
        }
    }
    Ok(())
}

fn read_migrations(dir: &Path, files: &mut Vec<SourceFile>) -> Result<(), AnalyzeError> {
    let entries = fs::read_dir(dir).map_err(|source| AnalyzeError::Read {
        path: dir.to_path_buf(),
        source,
    })?;
    for entry in entries {
        let entry = entry.map_err(|source| AnalyzeError::Read {
            path: dir.to_path_buf(),
            source,
        })?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".sql") && entry.path().is_file() {
            files.push(read(&entry.path(), format!("{MIGRATIONS}/{name}"))?);
        }
    }
    Ok(())
}

fn read(path: &Path, rel: String) -> Result<SourceFile, AnalyzeError> {
    let text = fs::read_to_string(path).map_err(|source| AnalyzeError::Read {
        path: path.to_path_buf(),
        source,
    })?;
    Ok(SourceFile { path: rel, text })
}
