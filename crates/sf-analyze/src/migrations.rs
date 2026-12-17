//! The migrations of `migrations/`, checked by the rules of an update that installs itself
//! (sf-migrate): each file against what the files before it built.

use sf_migrate::{FileCheck, Migration};

use crate::SourceFile;
use crate::diagnostic::Finding;
use crate::files::MIGRATIONS;
use crate::value::Range;

/// The migration files among the project's files, in the order the host applies them.
pub fn of(files: &[SourceFile]) -> Vec<&SourceFile> {
    let mut found: Vec<&SourceFile> = files
        .iter()
        .filter(|f| {
            f.path
                .strip_prefix(MIGRATIONS)
                .and_then(|rest| rest.strip_prefix('/'))
                .is_some_and(|name| name.ends_with(".sql") && !name.contains('/'))
        })
        .collect();
    found.sort_by(|a, b| a.path.cmp(&b.path));
    found
}

/// Checks the migrations; their findings, and what each file does.
pub fn check(
    files: &[&SourceFile],
) -> Result<(Vec<Finding>, Vec<FileCheck>), sf_migrate::CheckError> {
    let migrations: Vec<Migration<'_>> = files
        .iter()
        .map(|f| Migration {
            name: f.path.rsplit('/').next().unwrap_or(&f.path),
            sql: &f.text,
        })
        .collect();
    let report = sf_migrate::check(&migrations)?;
    let mut findings = Vec::new();
    for (file, checked) in files.iter().zip(&report.files) {
        for f in &checked.findings {
            let range = f.span.and_then(|s| {
                Some(Range {
                    start: u32::try_from(s.start).ok()?,
                    end: u32::try_from(s.end).ok()?,
                })
            });
            let finding = match range {
                Some(r) => Finding::new(f.code, &file.path, r, f.message.clone()),
                None => Finding::whole(f.code, Some(&file.path), f.message.clone()),
            };
            findings.push(match f.help {
                Some(help) => finding.help(help),
                None => finding,
            });
        }
    }
    Ok((findings, report.files))
}
