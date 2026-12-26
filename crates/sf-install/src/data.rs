//! Restore points of an app's databases: one SQLite file per database under `data/db/`, copied
//! page by page while the app is stopped (`VACUUM` would number the rows again, and a search
//! index names them by their number), and put back by writing beside and renaming. The host's own
//! store (`host.sqlite`: kv, blobs, audit) is never rewound: the audit chain only grows.

use std::fs;
use std::path::{Path, PathBuf};

use crate::Refusal;

/// The databases of `db_dir` (`<name>.sqlite`), by file name.
fn databases(db_dir: &Path) -> Result<Vec<String>, Refusal> {
    let mut names = Vec::new();
    let entries = match fs::read_dir(db_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(names),
        Err(e) => return Err(Refusal::io("read the app's databases", &e)),
    };
    for entry in entries {
        let entry = entry.map_err(|e| Refusal::io("read the app's databases", &e))?;
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".sqlite") {
            names.push(name);
        }
    }
    names.sort();
    Ok(names)
}

/// Copies every database of `db_dir` into `point/db/`. An empty point (no database yet) is a
/// valid point: restoring it removes the databases created since.
pub(crate) fn snapshot(db_dir: &Path, point: &Path) -> Result<(), Refusal> {
    let target = point.join("db");
    if point.exists() {
        fs::remove_dir_all(point).map_err(|e| Refusal::io("clear an old restore point", &e))?;
    }
    fs::create_dir_all(&target).map_err(|e| Refusal::io("create the restore point", &e))?;
    for name in databases(db_dir)? {
        let source = db_dir.join(&name);
        let copy = target.join(&name);
        let conn = rusqlite::Connection::open_with_flags(
            &source,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| {
            Refusal::new("SF7009", "The server could not open a database to copy it.")
                .detail(e.to_string())
        })?;
        conn.backup("main", &copy, None::<fn(rusqlite::backup::Progress)>)
            .map_err(|e| {
                Refusal::new(
                    "SF7009",
                    format!("The server could not copy the database {name}."),
                )
                .detail(e.to_string())
            })?;
    }
    sync_dir(&target);
    Ok(())
}

/// Puts the databases of `point/db/` back into `db_dir`, and removes those created since.
pub(crate) fn restore(point: &Path, db_dir: &Path) -> Result<(), Refusal> {
    let saved = point.join("db");
    if !saved.is_dir() {
        return Err(Refusal::new("SF7009", "The restore point is missing."));
    }
    fs::create_dir_all(db_dir).map_err(|e| Refusal::io("create the data folder", &e))?;
    let kept = databases(&saved)?;
    for name in databases(db_dir)? {
        if !kept.contains(&name) {
            remove_database(&db_dir.join(&name))?;
        }
    }
    for name in &kept {
        let live = db_dir.join(name);
        let beside: PathBuf = db_dir.join(format!("{name}.restoring"));
        fs::copy(saved.join(name), &beside)
            .map_err(|e| Refusal::io("copy the restore point", &e))?;
        crate::erased::erase_since(&live, &beside).map_err(|e| {
            Refusal::new(
                "SF7009",
                format!("The server could not put the database {name} back."),
            )
            .detail(e.to_string())
        })?;
        if let Ok(file) = fs::File::open(&beside) {
            let _synced = file.sync_all();
        }
        remove_sidecars(&live)?;
        fs::rename(&beside, &live).map_err(|e| Refusal::io("put the restore point back", &e))?;
    }
    sync_dir(db_dir);
    Ok(())
}

fn remove_database(path: &Path) -> Result<(), Refusal> {
    remove_sidecars(path)?;
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(Refusal::io(
            "remove a database created after the restore point",
            &e,
        )),
    }
}

/// The WAL and shared-memory files of a database: stale once the file under them changes.
fn remove_sidecars(path: &Path) -> Result<(), Refusal> {
    for suffix in ["-wal", "-shm"] {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        match fs::remove_file(PathBuf::from(name)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(Refusal::io("remove a stale WAL file", &e)),
        }
    }
    Ok(())
}

/// Syncs a folder so that a rename in it survives a power cut. Best effort: some systems do
/// not open folders.
pub(crate) fn sync_dir(dir: &Path) {
    if let Ok(file) = fs::File::open(dir) {
        let _synced = file.sync_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_restore_point_does_not_bring_back_what_was_erased_since() {
        let dir = tempfile::tempdir().unwrap();
        let (live, point) = (dir.path().join("db"), dir.path().join("point"));
        fs::create_dir_all(&live).unwrap();
        let open = || rusqlite::Connection::open(live.join("main.sqlite")).unwrap();
        let sql = "PRAGMA journal_mode = WAL; CREATE TABLE notes (id TEXT PRIMARY KEY);
             CREATE TABLE _sf_erased (\"table\" TEXT, row TEXT, at TEXT);
             CREATE TABLE _sf_retain (\"table\" TEXT PRIMARY KEY, field, declared, days, chosen);
             INSERT INTO _sf_retain VALUES ('notes', 'createdAt', 30, 30, 0);
             INSERT INTO notes VALUES ('erased'), ('deleted'), ('kept');";
        open().execute_batch(sql).unwrap();
        snapshot(&live, &point).unwrap();
        let sql = "DELETE FROM notes WHERE id <> 'kept';
             UPDATE _sf_retain SET days = NULL, chosen = 1;
             INSERT INTO _sf_erased VALUES ('notes', 'erased', '2026-12-25');";
        open().execute_batch(sql).unwrap();
        for _ in 0..2 {
            restore(&point, &live).unwrap();
            let left: String = open()
                .query_row(
                    "SELECT group_concat(id) FROM (SELECT id FROM notes ORDER BY id)",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(left, "deleted,kept");
            // Nor does it bring back how long rows were kept before an admin said otherwise.
            let chosen: (Option<i64>, i64) = open()
                .query_row("SELECT days, chosen FROM _sf_retain", [], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .unwrap();
            assert_eq!(chosen, (None, 1));
        }
        assert_eq!(databases(&live).unwrap(), ["main.sqlite"]);
    }
}
