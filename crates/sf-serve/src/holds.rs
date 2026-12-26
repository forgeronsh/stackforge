//! What the admin of a server holds: nothing erases these rows, nor the rows that name these people,
//! while the hold lasts (`holds.rs` of sf-host). The rows are written in the database of their app;
//! the people here, beside the state, for the apps to come too. A restore does not replace the file.

use std::path::{Path, PathBuf};

use sf_host::Hold;

use crate::private;
use crate::removed::Removed;

/// The people held, in the state folder.
pub(crate) const PEOPLE: &str = "holds.json";

/// The people held on this server.
pub(crate) fn people(state: &Path) -> std::io::Result<Vec<Hold>> {
    match std::fs::read(state.join(PEOPLE)) {
        Ok(bytes) => {
            let rows: Vec<(String, String, String, String)> = serde_json::from_slice(&bytes)?;
            let held = rows.into_iter().map(|(row, why, at, by)| Hold {
                table: String::new(),
                row,
                why,
                at,
                by,
            });
            Ok(held.collect())
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

/// Holds a person, or no more when `hold` is none.
pub(crate) fn set_person(state: &Path, person: &str, hold: Option<Hold>) -> std::io::Result<()> {
    let mut held = people(state)?;
    held.retain(|h| h.row != person);
    held.extend(hold);
    let rows: Vec<_> = held
        .iter()
        .map(|h| (&h.row, &h.why, &h.at, &h.by))
        .collect();
    private::write(&state.join(PEOPLE), &serde_json::to_vec(&rows)?)
}

/// How many days the audit logs of this server are kept, in the state folder.
const AUDIT: &str = "audit.json";

/// The days the audit logs are kept; none without end.
pub(crate) fn audit_days(state: &Path) -> std::io::Result<Option<u32>> {
    match std::fs::read(state.join(AUDIT)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

pub(crate) fn set_audit_days(state: &Path, days: Option<u32>) -> std::io::Result<()> {
    private::write(&state.join(AUDIT), &serde_json::to_vec(&days)?)
}

/// The database of an app, in its folder.
pub(crate) fn database(home: &Path) -> PathBuf {
    let name = format!("{}.sqlite", sf_host::WORK_DATABASE);
    home.join("data").join("db").join(name)
}

/// Why a removed app cannot be erased now; `None` when nothing of it is held.
pub(crate) fn of_removed(state: &Path, one: &Removed) -> std::io::Result<Option<String>> {
    if !people(state)?.is_empty() {
        return Ok(Some(format!(
            "{} may hold data of a person who is held.",
            one.app
        )));
    }
    let rows = sf_host::holds(&database(&one.folder)).map_err(std::io::Error::other)?;
    Ok((!rows.is_empty()).then(|| format!("{} of its rows are held.", rows.len())))
}
