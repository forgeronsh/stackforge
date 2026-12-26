//! The apps taken off a server: set aside whole in `removed/`, where they can be put back until
//! their time is over, then erased for good. What is erased is written down in a register, which a
//! restore reads: an older backup does not bring back an app removed since.
//!
//! Neither the folder nor the register is replaced by a restore.

use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use crate::private;

/// Where the removed apps wait, in the state folder.
pub(crate) const FOLDER: &str = "removed";
/// The register, in the state folder.
pub(crate) const REGISTER: &str = "erased.json";
/// Beside the data of a removed app: how long it waits.
const NOTE: &str = "removal.json";
const DAY: i64 = 86_400;

/// An app that was removed and can still be put back.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Removed {
    /// The label it answered at.
    pub app: String,
    /// When it was removed, in Unix seconds.
    pub at: i64,
    /// When it is erased; `None`: only when asked, as those removed by an older server.
    pub until: Option<i64>,
    pub folder: PathBuf,
}

/// What was erased for good.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
enum Erased {
    /// The backups made before `removed` still hold it.
    App { app: String, removed: i64, at: i64 },
    /// The backups made before `at` still hold them.
    Person { person: String, at: i64 },
}

#[derive(Serialize, Deserialize)]
struct Note {
    until: i64,
}

/// The removed apps, the oldest removal first.
///
/// # Errors
/// When their folder cannot be read.
pub fn list(state: &Path) -> std::io::Result<Vec<Removed>> {
    let entries = match std::fs::read_dir(state.join(FOLDER)) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e),
    };
    let mut found = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some((app, at)) = name.to_str().and_then(|n| n.rsplit_once('-')) else {
            continue;
        };
        let Ok(at) = at.parse() else { continue };
        let folder = entry.path();
        let until = match std::fs::read(folder.join(NOTE)) {
            Ok(bytes) => Some(serde_json::from_slice::<Note>(&bytes)?.until),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        found.push(Removed {
            app: app.to_owned(),
            at,
            until,
            folder,
        });
    }
    found.sort_by(|a, b| (a.at, &a.app).cmp(&(b.at, &b.app)));
    Ok(found)
}

/// Sets the folder of an app aside, stopped, until `days` have passed; `None`: until asked.
pub(crate) fn set_aside(
    state: &Path,
    app: &str,
    home: &Path,
    days: Option<u16>,
) -> std::io::Result<Removed> {
    let removed = state.join(FOLDER);
    private::folder(&removed)?;
    let mut one = Removed {
        app: app.to_owned(),
        at: crate::sign_in::now(),
        until: None,
        folder: PathBuf::new(),
    };
    one.folder = removed.join(format!("{app}-{}", one.at));
    std::fs::rename(home, &one.folder)?;
    if let Some(days) = days {
        keep(&mut one, days)?;
    }
    Ok(one)
}

/// Changes how long a removed app waits, counted from its removal.
pub(crate) fn keep(one: &mut Removed, days: u16) -> std::io::Result<()> {
    let until = one.at.saturating_add(i64::from(days).saturating_mul(DAY));
    let note = serde_json::to_vec(&Note { until })?;
    private::write(&one.folder.join(NOTE), &note)?;
    one.until = Some(until);
    Ok(())
}

/// Moves a removed app to `home`, as it was.
pub(crate) fn put_back(one: &Removed, home: &Path) -> std::io::Result<()> {
    if let Some(apps) = home.parent() {
        private::folder(apps)?;
    }
    std::fs::rename(&one.folder, home)?;
    match std::fs::remove_file(home.join(NOTE)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Erases a removed app. Written down first: cut in the middle, it is erased again later.
pub(crate) fn erase(state: &Path, one: &Removed) -> std::io::Result<()> {
    let mut all = register(state)?;
    let known = |e: &Erased| matches!(e, Erased::App { app, removed, .. } if *app == one.app && *removed == one.at);
    if !all.iter().any(known) {
        all.push(Erased::App {
            app: one.app.clone(),
            removed: one.at,
            at: crate::sign_in::now(),
        });
        private::write(&state.join(REGISTER), &serde_json::to_vec(&all)?)?;
    }
    std::fs::remove_dir_all(&one.folder)
}

/// Writes down that a person is erased, before they are.
pub(crate) fn person_erased(state: &Path, person: &str) -> std::io::Result<()> {
    let mut all = register(state)?;
    all.push(Erased::Person {
        person: person.to_owned(),
        at: crate::sign_in::now(),
    });
    private::write(&state.join(REGISTER), &serde_json::to_vec(&all)?)
}

fn register(state: &Path) -> std::io::Result<Vec<Erased>> {
    match std::fs::read(state.join(REGISTER)) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    }
}

/// Takes out of `fresh`, a backup of `created` just unpacked, the apps removed from `state` since:
/// those that wait stay as they are, those erased do not come back. Their labels.
pub(crate) fn replay(state: &Path, fresh: &Path, created: i64) -> std::io::Result<Vec<String>> {
    let erased = register(state)?;
    // The register of now knows all that the one of the backup does, and what is held or
    // agreed to now stays so.
    for name in [REGISTER, crate::holds::PEOPLE, crate::agreements::FILE] {
        if state.join(name).exists() && fresh.join(name).exists() {
            std::fs::remove_file(fresh.join(name))?;
        }
    }
    let since = |at: i64| at >= created;
    let waiting: Vec<String> = list(state)?
        .into_iter()
        .filter(|r| since(r.at))
        .map(|r| r.app)
        .collect();
    let mut gone = std::collections::BTreeSet::new();
    let mut people = Vec::new();
    for one in erased {
        match one {
            Erased::App { app, removed, .. } if since(removed) => {
                gone.insert(app);
            }
            Erased::Person { person, at } if since(at) => people.push(person),
            _ => {}
        }
    }
    let mut left_out = std::collections::BTreeSet::new();
    for app in waiting.iter().chain(&gone) {
        let home = fresh.join("apps").join(app);
        if home.exists() {
            std::fs::remove_dir_all(&home)?;
            left_out.insert(app.clone());
        }
        if !waiting.contains(app) {
            forget(fresh, app).map_err(std::io::Error::other)?;
        }
    }
    for person in people {
        forget_person(fresh, &person).map_err(std::io::Error::other)?;
    }
    erase_rows(state, fresh)?;
    Ok(left_out.into_iter().collect())
}

/// Erases in the apps of `fresh` the rows and the guests erased in those of `state` since.
fn erase_rows(state: &Path, fresh: &Path) -> std::io::Result<()> {
    let folder = |path: &Path| match std::fs::read_dir(path) {
        Ok(entries) => entries.map(|e| e.map(|e| e.path())).collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(e) => Err(e),
    };
    for home in folder(&fresh.join("apps"))? {
        let copy = home.join("data");
        let live = state
            .join("apps")
            .join(home.file_name().unwrap_or_default())
            .join("data");
        for database in folder(&copy.join("db"))? {
            if database.extension() == Some("sqlite".as_ref()) {
                let name = database.file_name().unwrap_or_default();
                sf_install::erased::erase_since(&live.join("db").join(name), &database)
                    .map_err(std::io::Error::other)?;
            }
        }
        let guests = [live.join("host.sqlite"), copy.join("host.sqlite")];
        if guests.iter().all(|store| store.exists()) {
            let [live, copy] = &guests;
            sf_host::erase_guests_since(live, copy).map_err(std::io::Error::other)?;
        }
    }
    Ok(())
}

/// Forgets, in a state folder that no server uses, a person and what they gave the apps.
fn forget_person(
    state: &Path,
    person: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    if let Some(members) = crate::sign_in::members_of(state)? {
        members.forget_person(person)?;
    }
    let vault = state.join(crate::vault::DB_FILE);
    if vault.exists() {
        crate::vault::forget_person(&Connection::open(vault)?, person)?;
    }
    Ok(())
}

/// Forgets, in a state folder that no server uses, who had access to an app and its secrets.
fn forget(state: &Path, app: &str) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let members = state.join(crate::sign_in::MEMBERS_FILE);
    if members.exists() {
        sf_members::Members::file(&members, sf_core::access::session::SessionPolicy::default())?
            .forget_app(app)?;
    }
    let vault = state.join(crate::vault::DB_FILE);
    if vault.exists() {
        crate::vault::forget_app(&Connection::open(vault)?, app)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(state: &Path, label: &str, text: &str) -> PathBuf {
        let home = state.join("apps").join(label);
        std::fs::create_dir_all(home.join("data")).unwrap();
        std::fs::write(home.join("data/text"), text).unwrap();
        home
    }

    #[test]
    fn an_app_waits_then_comes_back_whole() {
        let dir = tempfile::tempdir().unwrap();
        let home = app(dir.path(), "my-notes", "kept");
        let mut one = set_aside(dir.path(), "my-notes", &home, Some(30)).unwrap();
        assert!(!home.exists());
        assert_eq!(one.until, Some(one.at + 30 * DAY));
        keep(&mut one, 90).unwrap();
        assert_eq!(list(dir.path()).unwrap(), vec![one.clone()]);
        put_back(&one, &home).unwrap();
        assert_eq!(std::fs::read(home.join("data/text")).unwrap(), b"kept");
        assert!(!home.join(NOTE).exists());
        assert!(list(dir.path()).unwrap().is_empty());
        // One set aside by an older server has no date, and is never erased by itself.
        let old = set_aside(dir.path(), "my-notes", &home, None).unwrap();
        assert_eq!(list(dir.path()).unwrap(), vec![old]);
    }

    #[test]
    fn a_restore_leaves_out_what_was_removed_since() {
        let dir = tempfile::tempdir().unwrap();
        let (state, fresh) = (dir.path().join("state"), dir.path().join("fresh"));
        for label in ["erased", "waits"] {
            let home = app(&state, label, "x");
            let one = set_aside(&state, label, &home, Some(0)).unwrap();
            if label == "erased" {
                erase(&state, &one).unwrap();
                assert!(!one.folder.exists());
            }
        }
        let now = crate::sign_in::now();
        let unpacked = || ["erased", "stays", "waits"].map(|label| app(&fresh, label, "old"));
        // A backup from before the removals, then one from after: installed again since, they stay.
        let [erased, stays, waits] = unpacked();
        let out = replay(&state, &fresh, now - 60).unwrap();
        assert_eq!(out, ["erased", "waits"]);
        assert!(stays.exists() && !erased.exists() && !waits.exists());
        unpacked();
        assert!(replay(&state, &fresh, now + 60).unwrap().is_empty());
        assert!(erased.exists());
    }

    #[test]
    fn a_restore_leaves_out_the_rows_erased_since() {
        let dir = tempfile::tempdir().unwrap();
        let [state, fresh] = ["state", "fresh"].map(|name| dir.path().join(name));
        let database = |state: &Path, sql: &str| {
            let folder = app(state, "my-notes", "x").join("data/db");
            std::fs::create_dir_all(&folder).unwrap();
            let conn = Connection::open(folder.join("main.sqlite")).unwrap();
            conn.execute_batch(sql).unwrap();
            conn
        };
        let old =
            "CREATE TABLE notes (id TEXT PRIMARY KEY); INSERT INTO notes VALUES ('a'), ('b');";
        database(
            &state,
            "CREATE TABLE _sf_erased (\"table\" TEXT, row TEXT, at TEXT);
             INSERT INTO _sf_erased VALUES ('notes', 'a', '2026-12-25');",
        );
        let copy = database(&fresh, old);
        assert!(replay(&state, &fresh, 0).unwrap().is_empty());
        let left: String = copy
            .query_row("SELECT group_concat(id) FROM notes", [], |row| row.get(0))
            .unwrap();
        assert_eq!(left, "b");
    }
}
