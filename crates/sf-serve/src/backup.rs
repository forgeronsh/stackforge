//! Backups of a server: one encrypted file with everything it needs to live again elsewhere, and
//! the way back.
//!
//! - **One moment.** The databases of the apps, the members, the Vault and the jobs are cut at
//!   the same instant: every writer waits (a few milliseconds) while a snapshot of each file is
//!   opened, then the copies are made from the snapshots while the server works. The files the
//!   apps keep beside their databases never change once written: they are listed after the cut,
//!   and held by a second name, so that one deleted meanwhile is still copied.
//! - **What is in it**: the state folder, and the files `host.toml` names outside of it. Left
//!   out: what the server makes again, the removed apps, the mails that wait (sent again,
//!   they would arrive twice), and the logs of the apps, which say what happened on this server.
//! - **Encrypted** with the recovery key ([`crate::archive`]): it holds the Vault's key, the
//!   certificates' keys and the server's own.
//! - **Restoring** checks the whole file before it touches anything, sets the current state
//!   aside in the same folder, and ends every session: one revoked since would live again.

use std::ffi::OsStr;
use std::io::{BufReader, BufWriter, Read, Write as _};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Utc};
use rusqlite::Connection;
use serde_json::{Value, json};

use crate::archive::{self, Entry};
pub use crate::archive::{About, RecoveryKey};
use crate::private;
use crate::server::StateLock;

/// The end of a backup's name.
pub const EXTENSION: &str = "sfbackup";
/// Where a restore unpacks: its presence means that a restore did not end.
const RESTORING: &str = "restoring";
/// Where a backup keeps hold of the apps' files while it copies them.
const HELD: &str = "backing-up";
/// What a backup leaves free on the disk it is written on.
const SPARE: u64 = 64 * 1024 * 1024;
/// Where a restore puts what it replaces.
const ASIDE: &str = "before-restore-";
/// What the server makes again by itself, or what a backup must not bring back.
const LEFT_OUT: [&str; 9] = [
    "admin.sock",
    HELD,
    "codemode",
    "launcher",
    "outbox",
    crate::removed::FOLDER,
    RESTORING,
    "run",
    "server.lock",
];
/// What waits to be sent: a restore would send it again.
const QUEUES: [&str; 3] = ["mail.sqlite", "chat.sqlite", crate::sms::DB_FILE];
/// How long the command after a backup may run.
const AFTER_LIMIT: Duration = Duration::from_secs(3600);

/// Why a backup or a restore failed.
#[derive(Debug, thiserror::Error)]
pub enum BackupError {
    #[error("{path}: {source}")]
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("{path}: {source}")]
    Database {
        path: PathBuf,
        source: rusqlite::Error,
    },
    #[error("the databases were too busy to be cut at one moment: it is tried again later")]
    Busy,
    #[error("the backup needs up to {} MB on the disk of {folder}, which has {} MB free", .needed / 1_048_576, .free / 1_048_576)]
    Full {
        folder: PathBuf,
        needed: u64,
        free: u64,
    },
    #[error("the backup is of another server: {found}, not {expected}")]
    OtherInstance { found: String, expected: String },
    #[error("the server runs: stop it first")]
    Running,
    #[error("the backup is written at {path}, but the command after it failed: {why}")]
    After {
        path: PathBuf,
        created: i64,
        why: String,
    },
    #[error("the backup stopped: {0}")]
    Stopped(String),
}

fn io(path: &Path) -> impl FnOnce(std::io::Error) -> BackupError {
    let path = path.to_path_buf();
    move |source| BackupError::Io { path, source }
}

fn database(path: &Path) -> impl FnOnce(rusqlite::Error) -> BackupError {
    let path = path.to_path_buf();
    move |source| BackupError::Database { path, source }
}

/// How a server is backed up.
#[derive(Debug, Clone)]
pub struct BackupConfig {
    pub instance: String,
    pub organization: String,
    /// Where the backups are written.
    pub folder: PathBuf,
    pub key: RecoveryKey,
    /// How many are kept; the oldest go first.
    pub keep: usize,
    /// For how many days each is kept, the newest aside; `None`: whatever its age.
    pub days: Option<u32>,
    /// When, each day: minutes after midnight, UTC. `None`: only when asked.
    pub at: Option<u32>,
    /// A command run after each backup, with its path as last argument: the copy to elsewhere.
    pub after: Vec<String>,
    /// The server's configuration, then the other files it needs outside the state folder: those
    /// in it are left out here.
    pub files: Vec<PathBuf>,
}

/// A backup just written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Written {
    pub path: PathBuf,
    pub bytes: u64,
    /// Unix seconds.
    pub created: i64,
    pub databases: usize,
    /// The databases SQLite finds damaged, by path in the state folder: they are in the backup as
    /// they are.
    pub damaged: Vec<String>,
}

/// What the state folder holds, for a backup.
#[derive(Debug, Default)]
struct Found {
    /// Databases in use: never opened as plain files, which would drop SQLite's locks.
    databases: Vec<PathBuf>,
    files: Vec<PathBuf>,
    links: Vec<(PathBuf, PathBuf)>,
}

/// `path` with `/` between its parts, `None` when it is not a plain relative path.
fn inside(path: &Path) -> Option<String> {
    let parts: Option<Vec<&str>> = path
        .components()
        .map(|c| match c {
            Component::Normal(part) => part.to_str(),
            _ => None,
        })
        .collect();
    parts.filter(|p| !p.is_empty()).map(|p| p.join("/"))
}

fn look(state: &Path, backups: &Path) -> Result<Found, BackupError> {
    let mut found = Found::default();
    let mut folders = vec![PathBuf::new()];
    while let Some(folder) = folders.pop() {
        let at = state.join(&folder);
        for entry in std::fs::read_dir(&at).map_err(io(&at))? {
            let entry = entry.map_err(io(&at))?;
            let name = entry.file_name();
            let relative = folder.join(&name);
            let kind = entry.file_type().map_err(io(&entry.path()))?;
            let text = name.to_string_lossy();
            let top = folder.as_os_str().is_empty();
            if entry.path() == backups
                || (top
                    && (LEFT_OUT.contains(&&*text)
                        || text.starts_with(ASIDE)
                        || QUEUES.iter().any(|queue| text.starts_with(queue))))
                || relative.ends_with("install/incoming")
                || (of_an_app(&relative) && text.starts_with(sf_host::TELEMETRY_FILE))
            {
                continue;
            }
            // Beside the restore points and the releases, which are closed files.
            let live = top
                || relative.components().nth(2).map(Component::as_os_str)
                    == Some(OsStr::new("data"));
            if kind.is_dir() {
                folders.push(relative);
            } else if kind.is_symlink() {
                let target = std::fs::read_link(entry.path()).map_err(io(&entry.path()))?;
                if let Ok(to) = target.strip_prefix(state) {
                    found.links.push((relative, to.to_path_buf()));
                }
            } else if live && text.ends_with(".sqlite") {
                found.databases.push(relative);
            } else if kind.is_file()
                && !(live && (text.ends_with(".sqlite-wal") || text.ends_with(".sqlite-shm")))
            {
                found.files.push(relative);
            }
        }
    }
    found.databases.sort();
    found.files.sort();
    found.links.sort();
    Ok(found)
}

/// Whether an app may delete this file while the server runs: `apps/<label>/data/…`.
fn of_an_app(path: &Path) -> bool {
    path.components().nth(2).map(Component::as_os_str) == Some(OsStr::new("data"))
}

/// A second name for each file of the apps, on the same disk: no byte is copied.
struct Held {
    folder: PathBuf,
}

impl Held {
    fn take(state: &Path, files: &[PathBuf]) -> Result<Self, BackupError> {
        let folder = state.join(HELD);
        if folder.exists() {
            std::fs::remove_dir_all(&folder).map_err(io(&folder))?;
        }
        private::folder(&folder).map_err(io(&folder))?;
        let held = Self { folder };
        for path in files.iter().filter(|p| of_an_app(p)) {
            let to = held.folder.join(path);
            if let Some(parent) = to.parent() {
                std::fs::create_dir_all(parent).map_err(io(parent))?;
            }
            // A disk without second names copies the file itself, if it is still there.
            let _linked = std::fs::hard_link(state.join(path), &to);
        }
        Ok(held)
    }

    fn path(&self, state: &Path, path: &Path) -> PathBuf {
        let held = self.folder.join(path);
        if held.exists() {
            held
        } else {
            state.join(path)
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let _cleared = std::fs::remove_dir_all(&self.folder);
    }
}

/// Refuses a backup that could fill the disk: the server that shares it would stop working.
fn room(state: &Path, config: &BackupConfig, found: &Found) -> Result<(), BackupError> {
    let size = |path: &PathBuf| std::fs::metadata(state.join(path)).map_or(0, |m| m.len());
    let files: u64 = found.files.iter().map(size).sum();
    let databases: Vec<u64> = found.databases.iter().map(size).collect();
    // Each database is copied in clear beside the archive, one at a time.
    let needed = files
        .saturating_add(databases.iter().sum())
        .saturating_add(databases.iter().max().copied().unwrap_or(0))
        .saturating_add(SPARE);
    let free = rustix::fs::statvfs(&config.folder)
        .map(|disk| disk.f_bavail.saturating_mul(disk.f_frsize))
        .map_err(|e| io(&config.folder)(e.into()))?;
    if free < needed {
        return Err(BackupError::Full {
            folder: config.folder.clone(),
            needed,
            free,
        });
    }
    Ok(())
}

/// Opens a snapshot of every database, all of the same instant.
fn cut(state: &Path, databases: &[PathBuf]) -> Result<Vec<Connection>, BackupError> {
    let open = |path: &PathBuf| -> Result<Connection, BackupError> {
        let path = state.join(path);
        let connection = Connection::open_with_flags(
            &path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(database(&path))?;
        connection
            .busy_timeout(Duration::from_millis(100))
            .map_err(database(&path))?;
        Ok(connection)
    };
    let holders: Vec<Connection> = databases.iter().map(open).collect::<Result<_, _>>()?;
    let readers: Vec<Connection> = databases.iter().map(open).collect::<Result<_, _>>()?;
    let run = |connection: &Connection, path: &PathBuf, sql: &str| {
        connection
            .execute_batch(sql)
            .map_err(database(&state.join(path)))
    };
    for _ in 0..100 {
        let mut held = 0;
        let mut busy = false;
        for (holder, path) in holders.iter().zip(databases) {
            match holder.execute_batch("BEGIN IMMEDIATE") {
                Ok(()) => held += 1,
                Err(e) if e.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseBusy) => {
                    // Everything is let go at once: a writer that holds one file and wants
                    // another must not wait for us while we wait for it.
                    busy = true;
                    break;
                }
                Err(source) => return Err(database(&state.join(path))(source)),
            }
        }
        if !busy {
            for (reader, path) in readers.iter().zip(databases) {
                // The first read opens the snapshot.
                run(reader, path, "BEGIN; SELECT count(*) FROM sqlite_master;")?;
            }
        }
        for (holder, path) in holders.iter().zip(databases).take(held) {
            run(holder, path, "ROLLBACK")?;
        }
        if !busy {
            return Ok(readers);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err(BackupError::Busy)
}

/// Copies a snapshot to `to`, a file of its own, and says if SQLite finds it whole.
fn copy(from: &Connection, to: &Path) -> rusqlite::Result<bool> {
    let mut into = Connection::open(to)?;
    rusqlite::backup::Backup::new(from, &mut into)?.run_to_completion(
        4096,
        Duration::ZERO,
        None,
    )?;
    // One file, with no log beside it.
    into.pragma_update(None, "journal_mode", "DELETE")?;
    let verdict = into.query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0));
    Ok(verdict.is_ok_and(|v| v == "ok"))
}

fn file_name(instance: &str, created: i64) -> String {
    let at = DateTime::from_timestamp(created, 0).unwrap_or_default();
    format!("{instance}-{}.{EXTENSION}", at.format("%Y%m%dT%H%M%SZ"))
}

/// The backups of `instance` in `folder`, the oldest first, with their time.
///
/// # Errors
/// When the folder cannot be read; one that is not there holds none.
pub fn list(folder: &Path, instance: &str) -> Result<Vec<(i64, PathBuf)>, BackupError> {
    let entries = match std::fs::read_dir(folder) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io(folder)(e)),
    };
    let mut found: Vec<(i64, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_str()?.to_owned();
            let at = name
                .strip_prefix(instance)?
                .strip_prefix('-')?
                .strip_suffix(EXTENSION)?
                .strip_suffix('.')?;
            let at = chrono::NaiveDateTime::parse_from_str(at, "%Y%m%dT%H%M%SZ").ok()?;
            Some((at.and_utc().timestamp(), e.path()))
        })
        .collect();
    found.sort();
    Ok(found)
}

/// Writes a backup of `state`, whose installs do not change meanwhile.
fn write(state: &Path, config: &BackupConfig) -> Result<Written, BackupError> {
    private::folder(&config.folder).map_err(io(&config.folder))?;
    let work = config.folder.join(".work");
    if work.exists() {
        std::fs::remove_dir_all(&work).map_err(io(&work))?;
    }
    private::folder(&work).map_err(io(&work))?;
    let written = write_in(state, config, &work);
    let _cleared = std::fs::remove_dir_all(&work);
    written
}

fn write_in(state: &Path, config: &BackupConfig, work: &Path) -> Result<Written, BackupError> {
    let mut found = look(state, &config.folder)?;
    let snapshots = cut(state, &found.databases)?;
    // Listed once the databases are cut: every file they name was written before.
    found.files = look(state, &config.folder)?.files;
    let held = Held::take(state, &found.files)?;
    room(state, config, &found)?;
    let created = crate::sign_in::now();
    let partial = work.join("backup");
    let file = std::fs::File::create_new(&partial).map_err(io(&partial))?;
    let mut writer =
        archive::Writer::new(BufWriter::new(file), &config.key).map_err(io(&partial))?;
    let mut add =
        |entry: Entry, from: &mut dyn Read| writer.add(&entry, from).map_err(io(&partial));
    add(
        Entry::About(About {
            instance: config.instance.clone(),
            organization: config.organization.clone(),
            version: env!("CARGO_PKG_VERSION").to_owned(),
            created,
            state: state.display().to_string(),
        }),
        &mut std::io::empty(),
    )?;
    let open = |path: &Path| -> Result<(std::fs::File, u64), BackupError> {
        let file = std::fs::File::open(path).map_err(io(path))?;
        let size = file.metadata().map_err(io(path))?.len();
        Ok((file, size))
    };
    // The configuration always, first: a new machine starts from it.
    let (first, others) = config.files.split_at(config.files.len().min(1));
    let others = others.iter().filter(|p| !p.starts_with(state));
    for path in first.iter().chain(others) {
        let (mut file, size) = open(path)?;
        let path = path.display().to_string();
        add(Entry::Outside { path, size }, &mut file)?;
    }
    let name = |path: &Path| {
        inside(path).ok_or_else(|| {
            io(&state.join(path))(std::io::Error::other("its name is not plain text"))
        })
    };
    for path in &found.files {
        let (mut file, size) = match open(&held.path(state, path)) {
            // Deleted by its app since the cut.
            Err(BackupError::Io { source, .. })
                if of_an_app(path) && source.kind() == std::io::ErrorKind::NotFound =>
            {
                continue;
            }
            opened => opened?,
        };
        let path = name(path)?;
        // One still being received may grow: what it has now.
        add(Entry::File { path, size }, &mut file)?;
    }
    drop(held);
    for (path, to) in &found.links {
        let (path, to) = (name(path)?, name(to)?);
        add(Entry::Link { path, to }, &mut std::io::empty())?;
    }
    let mut damaged = Vec::new();
    for (path, snapshot) in found.databases.iter().zip(snapshots) {
        let clear = work.join("database");
        let whole = copy(&snapshot, &clear).map_err(database(&state.join(path)))?;
        drop(snapshot);
        let (mut file, size) = open(&clear)?;
        let path = name(path)?;
        if !whole {
            damaged.push(path.clone());
        }
        add(Entry::File { path, size }, &mut file)?;
        std::fs::remove_file(&clear).map_err(io(&clear))?;
    }
    let file = writer
        .finish()
        .and_then(|out| {
            out.into_inner()
                .map_err(std::io::IntoInnerError::into_error)
        })
        .map_err(io(&partial))?;
    file.sync_all().map_err(io(&partial))?;
    drop(file);
    // Read back whole: a backup that does not open is not one.
    check(&partial, &config.key)?;
    let bytes = std::fs::metadata(&partial).map_err(io(&partial))?.len();
    let path = config.folder.join(file_name(&config.instance, created));
    std::fs::rename(&partial, &path).map_err(io(&path))?;
    let _synced = std::fs::File::open(&config.folder).and_then(|d| d.sync_all());
    Ok(Written {
        path,
        bytes,
        created,
        databases: found.databases.len(),
        damaged,
    })
}

/// Removes the oldest backups beyond those to keep, and those that are too old. The newest stays.
fn prune(config: &BackupConfig) -> Result<(), BackupError> {
    let all = list(&config.folder, &config.instance)?;
    let extra = all.len().saturating_sub(config.keep.max(1));
    let oldest = config.days.map_or(i64::MIN, |days| {
        crate::sign_in::now().saturating_sub(i64::from(days).saturating_mul(DAY))
    });
    let others = all.len().saturating_sub(1);
    let out = |(n, (created, _)): &(usize, &(i64, PathBuf))| *n < extra || *created < oldest;
    for (_, (_, path)) in all.iter().take(others).enumerate().filter(out) {
        std::fs::remove_file(path).map_err(io(path))?;
    }
    Ok(())
}

fn after(config: &BackupConfig, written: &Written) -> Result<(), BackupError> {
    let Some((program, args)) = config.after.split_first() else {
        return Ok(());
    };
    let failed = |why: String| BackupError::After {
        path: written.path.clone(),
        created: written.created,
        why,
    };
    // What it complains of (stderr) goes to the server's own log.
    let mut child = std::process::Command::new(program)
        .args(args)
        .arg(&written.path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .spawn()
        .map_err(|e| failed(format!("{program}: {e}")))?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return Ok(()),
            Ok(Some(status)) => return Err(failed(format!("{program}: {status}"))),
            Ok(None) if started.elapsed() > AFTER_LIMIT => {
                let _killed = child.kill();
                let _reaped = child.wait();
                return Err(failed(format!("{program}: still running after an hour")));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(e) => return Err(failed(format!("{program}: {e}"))),
        }
    }
}

fn all_of_it(state: &Path, config: &BackupConfig) -> Result<Written, BackupError> {
    let written = write(state, config)?;
    prune(config)?;
    after(config, &written)?;
    Ok(written)
}

fn alone(state: &Path) -> Result<StateLock, BackupError> {
    StateLock::take(state).map_err(|e| {
        if e.kind() == std::io::ErrorKind::ResourceBusy {
            BackupError::Running
        } else {
            io(state)(e)
        }
    })
}

/// Backs up a server that is stopped.
///
/// # Errors
/// [`BackupError::Running`] when it runs: ask it instead.
pub fn create(state: &Path, config: &BackupConfig) -> Result<Written, BackupError> {
    let _lock = alone(state)?;
    all_of_it(state, config)
}

fn read(
    path: &Path,
    key: &RecoveryKey,
    each: impl FnMut(&Entry, &mut dyn Read) -> std::io::Result<()>,
) -> Result<About, BackupError> {
    let file = std::fs::File::open(path).map_err(io(path))?;
    archive::read(BufReader::new(file), key, each).map_err(io(path))
}

/// Reads a backup to its end: whole, and opened by this key.
///
/// # Errors
/// When it is not.
pub fn check(path: &Path, key: &RecoveryKey) -> Result<About, BackupError> {
    read(path, key, |_, _| Ok(()))
}

/// The files of a backup that live outside the state folder (`host.toml` first).
///
/// # Errors
/// When the backup does not open.
pub fn outside(path: &Path, key: &RecoveryKey) -> Result<Vec<(PathBuf, Vec<u8>)>, BackupError> {
    let mut found = Vec::new();
    read(path, key, |entry, from| {
        if let Entry::Outside { path, .. } = entry {
            let mut bytes = Vec::new();
            from.read_to_end(&mut bytes)?;
            found.push((PathBuf::from(path), bytes));
        }
        Ok(())
    })?;
    Ok(found)
}

/// What a restore did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Restored {
    pub about: About,
    /// Where the state it replaced is, when there was one.
    pub aside: Option<PathBuf>,
    /// The apps of the backup that were removed since: they do not come back.
    pub left_out: Vec<String>,
}

/// Puts a backup in place of the state of a stopped server. The backup is unpacked and checked
/// whole beside the current state before anything moves, and nothing is erased. Cut in the
/// middle, the server refuses to start until the restore is run again.
///
/// # Errors
/// When the server runs, or the backup does not open or is another server's (`instance`).
pub fn restore(
    path: &Path,
    key: &RecoveryKey,
    state: &Path,
    backups: Option<&Path>,
    instance: Option<&str>,
) -> Result<Restored, BackupError> {
    private::folder(state).map_err(io(state))?;
    let _lock = alone(state)?;
    let fresh = state.join(RESTORING);
    if fresh.exists() {
        std::fs::remove_dir_all(&fresh).map_err(io(&fresh))?;
    }
    private::folder(&fresh).map_err(io(&fresh))?;
    let unpacked = unpack(path, key, state, &fresh, instance).and_then(|about| {
        let left_out = crate::removed::replay(state, &fresh, about.created).map_err(io(&fresh))?;
        Ok((about, left_out))
    });
    let (about, left_out) = unpacked.inspect_err(|_| {
        // Nothing moved yet: the server may start as before.
        let _cleared = std::fs::remove_dir_all(&fresh);
    })?;
    let aside = state.join(format!("{ASIDE}{}", crate::sign_in::now()));
    let mut replaced = false;
    for entry in std::fs::read_dir(state).map_err(io(state))? {
        let from = entry.map_err(io(state))?.path();
        let name = from.file_name().unwrap_or_default().to_owned();
        let text = name.to_string_lossy();
        if text == RESTORING
            || text == "server.lock"
            || text == crate::removed::FOLDER
            || text == crate::removed::REGISTER
            || text == crate::holds::PEOPLE
            || text == crate::agreements::FILE
            || text.starts_with(ASIDE)
            || backups.is_some_and(|b| b.starts_with(&from))
            || path.starts_with(&from)
        {
            continue;
        }
        if !replaced {
            private::folder(&aside).map_err(io(&aside))?;
            replaced = true;
        }
        std::fs::rename(&from, aside.join(name)).map_err(io(&from))?;
    }
    for entry in std::fs::read_dir(&fresh).map_err(io(&fresh))? {
        let from = entry.map_err(io(&fresh))?.path();
        let to = state.join(from.file_name().unwrap_or_default());
        std::fs::rename(&from, &to).map_err(io(&to))?;
    }
    std::fs::remove_dir(&fresh).map_err(io(&fresh))?;
    let _synced = std::fs::File::open(state).and_then(|d| d.sync_all());
    Ok(Restored {
        about,
        aside: replaced.then_some(aside),
        left_out,
    })
}

/// Unpacks into `fresh`, the links as they will be from `state`, and ends the sessions.
fn unpack(
    path: &Path,
    key: &RecoveryKey,
    state: &Path,
    fresh: &Path,
    instance: Option<&str>,
) -> Result<About, BackupError> {
    let mut other = None;
    let mut stores = Vec::new();
    let about = read(path, key, |entry, from| {
        let place = |path: &str| -> std::io::Result<PathBuf> {
            let relative = Path::new(path);
            if inside(relative).as_deref() != Some(path) {
                return Err(std::io::Error::other(format!("a wrong path: {path}")));
            }
            let to = fresh.join(relative);
            if let Some(folder) = to.parent() {
                std::fs::create_dir_all(folder)?;
            }
            Ok(to)
        };
        match entry {
            Entry::About(about) if instance.is_some_and(|i| i != about.instance) => {
                other = Some(about.instance.clone());
                Err(std::io::Error::other("another server's backup"))
            }
            Entry::File { path, .. } => {
                let mut into = private::create(&place(path)?)?;
                std::io::copy(from, &mut into)?;
                into.flush()?;
                if Path::new(path).file_name() == Some("host.sqlite".as_ref()) {
                    stores.push(fresh.join(path));
                }
                into.sync_all()
            }
            Entry::Link { path, to } => {
                if inside(Path::new(to)).as_deref() != Some(to) {
                    return Err(std::io::Error::other(format!("a wrong link: {to}")));
                }
                link(&state.join(to), &place(path)?)
            }
            Entry::About(_) | Entry::Outside { .. } | Entry::End { .. } => Ok(()),
        }
    });
    if let Some(found) = other {
        return Err(BackupError::OtherInstance {
            found,
            expected: instance.unwrap_or_default().to_owned(),
        });
    }
    let about = about?;
    let members = fresh.join(crate::sign_in::MEMBERS_FILE);
    if members.exists() {
        sf_members::Members::file(&members, sf_core::access::session::SessionPolicy::default())
            .and_then(|m| m.end_every_session())
            .map_err(|e| io(&members)(std::io::Error::other(e)))?;
    }
    for store in stores {
        sf_host::sign_guests_out(&store).map_err(|e| io(&store)(std::io::Error::other(e)))?;
    }
    Ok(about)
}

#[cfg(unix)]
fn link(to: &Path, at: &Path) -> std::io::Result<()> {
    std::os::unix::fs::symlink(to, at)
}

#[cfg(not(unix))]
fn link(_to: &Path, _at: &Path) -> std::io::Result<()> {
    Err(std::io::Error::other("a server runs on Linux or macOS"))
}

/// Refuses a state folder that a restore left half replaced.
pub(crate) fn settled(state: &Path) -> std::io::Result<()> {
    if state.join(RESTORING).exists() {
        return Err(std::io::Error::other(
            "a restore did not end: run `stackforge host restore` again",
        ));
    }
    Ok(())
}

/// What the server says of its backups.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackupEvent {
    Written { backup: Written, ms: u64 },
    Failed { error: String },
}

#[derive(Debug, Default)]
struct Last {
    /// Unix seconds.
    good: Option<i64>,
    bytes: u64,
    error: Option<String>,
}

/// Backs up a server while it runs: each day, and when asked.
pub(crate) struct Backups {
    config: BackupConfig,
    state: PathBuf,
    /// Held for reading by an install, for writing by a backup: the versions and the data they
    /// go with are of one moment.
    pub still: Arc<tokio::sync::RwLock<()>>,
    last: Mutex<Last>,
}

impl Backups {
    pub(crate) fn new(config: BackupConfig, state: PathBuf) -> Self {
        let newest = list(&config.folder, &config.instance)
            .ok()
            .and_then(|mut all| all.pop());
        let last = Last {
            good: newest.as_ref().map(|(at, _)| *at),
            bytes: newest
                .and_then(|(_, path)| std::fs::metadata(path).ok())
                .map_or(0, |m| m.len()),
            error: None,
        };
        Self {
            config,
            state,
            still: Arc::default(),
            last: Mutex::new(last),
        }
    }

    /// Makes a backup now.
    pub(crate) async fn back_up(&self) -> Result<Written, BackupError> {
        let (state, config) = (self.state.clone(), self.config.clone());
        let quiet = Arc::clone(&self.still).write_owned().await;
        let run = move || {
            let written = write(&state, &config);
            drop(quiet);
            let written = written?;
            prune(&config)?;
            after(&config, &written)?;
            Ok(written)
        };
        let done = tokio::task::spawn_blocking(run)
            .await
            .unwrap_or_else(|e| Err(BackupError::Stopped(e.to_string())));
        let mut last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        match &done {
            Ok(written) => {
                *last = Last {
                    good: Some(written.created),
                    bytes: written.bytes,
                    error: None,
                }
            }
            Err(e) => {
                last.error = Some(e.to_string());
                if let BackupError::After { created, .. } = e {
                    last.good = Some(*created);
                }
            }
        }
        done
    }

    /// Each day at its hour. A server that slept through it catches up when it starts.
    pub(crate) async fn run(self: Arc<Self>, sink: impl Fn(BackupEvent)) {
        let Some(at) = self.config.at else { return };
        let mut tries = 0_u32;
        loop {
            let good = self
                .last
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .good;
            let wait = if tries == 0 {
                next(good, at, crate::sign_in::now())
            } else {
                // Again in 5, 10, 20… minutes, 4 hours at most.
                (300_u64 << tries.saturating_sub(1).min(6)).min(4 * 3600)
            };
            tokio::time::sleep(Duration::from_secs(wait)).await;
            let started = Instant::now();
            match self.back_up().await {
                Ok(backup) => {
                    tries = 0;
                    let ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
                    sink(BackupEvent::Written { backup, ms });
                }
                Err(e) => {
                    // The backup is there when only the command after it failed: the next one is
                    // tomorrow's, for trying again and again would push the old ones out.
                    let there = matches!(e, BackupError::After { .. });
                    tries = if there { 0 } else { tries.saturating_add(1) };
                    sink(BackupEvent::Failed {
                        error: e.to_string(),
                    });
                }
            }
        }
    }

    /// For `/metrics`: when the last good one was made, its size, and whether the last try failed.
    pub(crate) fn numbers(&self) -> (i64, i64, bool) {
        let last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        (
            last.good.unwrap_or(0),
            i64::try_from(last.bytes).unwrap_or(i64::MAX),
            last.error.is_some(),
        )
    }

    pub(crate) fn report(&self) -> Value {
        let last = self.last.lock().unwrap_or_else(PoisonError::into_inner);
        json!({
            "folder": self.config.folder.display().to_string(),
            "last": last.good, "bytes": last.bytes, "error": last.error,
        })
    }
}

const DAY: i64 = 86_400;

/// Seconds until the next backup: at the day's hour, or in a minute when that of the last one was
/// missed (`good`: the last backup, in Unix seconds, as `now`).
fn next(good: Option<i64>, at: u32, now: i64) -> u64 {
    let today = now.div_euclid(DAY).saturating_mul(DAY);
    let hour = today.saturating_add(i64::from(at).saturating_mul(60));
    let due = if hour > now {
        hour.saturating_sub(DAY)
    } else {
        hour
    };
    if good.is_none_or(|good| good < due) {
        return 60;
    }
    u64::try_from(due.saturating_add(DAY).saturating_sub(now)).unwrap_or(60)
}

impl Written {
    /// For the answer of the admin socket.
    #[must_use]
    pub fn json(&self) -> Value {
        json!({
            "path": self.path.display().to_string(), "bytes": self.bytes,
            "created": self.created, "databases": self.databases, "damaged": self.damaged,
        })
    }
}

/// The time of a backup, for people.
#[must_use]
pub fn when(created: i64) -> String {
    DateTime::<Utc>::from_timestamp(created, 0)
        .unwrap_or_default()
        .format("%Y-%m-%d %H:%M UTC")
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_day_has_one_backup_and_a_missed_one_is_caught_up() {
        // 2024-01-10 12:00 UTC, the backup due at 03:00.
        let noon = 1_704_888_000;
        let three = noon - 9 * 3600;
        assert_eq!(next(None, 180, noon), 60);
        assert_eq!(next(Some(three - DAY), 180, noon), 60);
        assert_eq!(next(Some(three + 5), 180, noon), 15 * 3600);
        // Before the hour, yesterday's is the last one due.
        assert_eq!(next(Some(three - DAY + 5), 180, three - 10), 10);
    }

    fn config(state: &Path) -> BackupConfig {
        let host = state.join("host.toml");
        std::fs::write(&host, "").unwrap();
        BackupConfig {
            instance: "inst_a".into(),
            organization: "acme".into(),
            folder: state.join("backups"),
            key: RecoveryKey::draw().unwrap(),
            keep: 3,
            days: None,
            at: None,
            after: Vec::new(),
            files: vec![host],
        }
    }

    #[test]
    fn the_files_of_an_app_come_back_and_one_deleted_meanwhile_is_held() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let data = state.join("apps/notes/data");
        std::fs::create_dir_all(data.join("files")).unwrap();
        std::fs::write(data.join("files/a1"), vec![7_u8; 300_000]).unwrap();
        Connection::open(data.join("host.sqlite"))
            .unwrap()
            .execute_batch("CREATE TABLE file (name TEXT); INSERT INTO file VALUES ('a1');")
            .unwrap();

        // What the app logged stays here: a backup does not hold it.
        std::fs::write(data.join(sf_host::TELEMETRY_FILE), "").unwrap();

        let path = PathBuf::from("apps/notes/data/files/a1");
        let held = Held::take(&state, std::slice::from_ref(&path)).unwrap();
        std::fs::remove_file(state.join(&path)).unwrap();
        let kept = std::fs::read(held.path(&state, &path)).unwrap();
        assert_eq!(kept.len(), 300_000);
        std::fs::write(state.join(&path), kept).unwrap();
        drop(held);

        let config = config(&state);
        let written = create(&state, &config).unwrap();
        assert!(!state.join(HELD).exists());
        let other = dir.path().join("other");
        restore(&written.path, &config.key, &other, None, Some("inst_a")).unwrap();
        let back = std::fs::read(other.join(&path)).unwrap();
        assert_eq!(back, vec![7_u8; 300_000]);
        assert!(!other.join(HELD).exists());
        let restored = other.join("apps/notes/data");
        assert!(restored.join("host.sqlite").exists());
        assert!(!restored.join(sf_host::TELEMETRY_FILE).exists());
    }

    /// A host on real data, as `stackforge serve` opens it.
    fn host(data: &Path) -> sf_host::Host {
        let setup = sf_host::Setup {
            app_id: "lea.notes".into(),
            app_version: "1.0.0".into(),
            host_version: "test".into(),
            resources: vec![sf_host::Resource::new(
                sf_core::host::ResourceKind::Blob,
                "main",
            )],
            agreements: Vec::new(),
            secrets: std::collections::BTreeMap::new(),
            grants: Vec::new(),
            people: sf_host::People::Local,
            integrity: sf_host::Integrity::Official,
            clock: sf_host::Clock::System,
            network: Vec::new(),
            vault: None,
        };
        let book = Arc::new(sf_host::TicketBook::new());
        sf_host::Host::open(
            setup,
            &sf_host::Storage::Folder(data.to_owned()),
            book,
            None,
        )
        .unwrap()
        .0
    }

    #[test]
    fn a_file_an_app_stored_comes_back_and_an_upload_under_way_goes_on() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let data = state.join("apps/notes/data");
        std::fs::create_dir_all(&data).unwrap();
        let call = |host: &sf_host::Host, op: &str, args: Value| {
            host.call(&json!({ "op": op, "resource": "main", "args": args }), true)
                .unwrap()
        };
        let app = host(&data);
        call(
            &app,
            "blob.put",
            json!({ "key": "a", "body": "SW52b2ljZSAwMDE=" }),
        );
        let upload = call(&app, "blob.upload", json!({ "key": "b", "size": 3 }));
        let id = upload["upload"]["id"].as_str().unwrap();
        call(
            &app,
            "blob.upload_part",
            json!({ "id": id, "part": 1, "body": "AAAA" }),
        );

        let config = config(&state);
        let written = create(&state, &config).unwrap();
        let other = dir.path().join("other");
        restore(&written.path, &config.key, &other, None, Some("inst_a")).unwrap();
        let back = host(&other.join("apps/notes/data"));
        let read = |key: &str| call(&back, "blob.get", json!({ "key": key }))["body"].clone();
        assert_eq!(read("a"), "SW52b2ljZSAwMDE=");
        back.complete_upload(id).unwrap();
        assert_eq!(read("b"), "AAAA");
    }

    #[test]
    fn the_backups_too_old_go_and_the_newest_stays() {
        let dir = tempfile::tempdir().unwrap();
        let mut config = config(dir.path());
        std::fs::create_dir_all(&config.folder).unwrap();
        let ages = |config: &BackupConfig| -> Vec<i64> {
            let now = crate::sign_in::now();
            let all = list(&config.folder, "inst_a").unwrap();
            all.iter().map(|(at, _)| (now - at) / DAY).collect()
        };
        for age in [50, 40, 31, 29] {
            let created = crate::sign_in::now() - age * DAY;
            std::fs::write(config.folder.join(file_name("inst_a", created)), "").unwrap();
        }
        prune(&config).unwrap();
        assert_eq!(ages(&config), [40, 31, 29]);
        config.days = Some(30);
        prune(&config).unwrap();
        assert_eq!(ages(&config), [29]);
        config.days = Some(1);
        prune(&config).unwrap();
        assert_eq!(ages(&config), [29]);
    }

    #[test]
    fn a_disk_too_small_is_refused_before_anything_is_written() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().to_path_buf();
        // A file with a size and no bytes on the disk.
        std::fs::create_dir_all(state.join("apps/notes/data/files")).unwrap();
        std::fs::File::create(state.join("apps/notes/data/files/big"))
            .unwrap()
            .set_len(1 << 42)
            .unwrap();
        let config = config(&state);
        assert!(matches!(
            create(&state, &config),
            Err(BackupError::Full { .. })
        ));
        assert!(list(&config.folder, "inst_a").unwrap().is_empty());
    }

    #[test]
    fn the_cut_is_of_one_moment_under_writers() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().to_path_buf();
        let names = [PathBuf::from("a.sqlite"), PathBuf::from("b.sqlite")];
        for name in &names {
            let db = Connection::open(state.join(name)).unwrap();
            db.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE t (n INTEGER);")
                .unwrap();
        }
        // The same number goes to `a` then to `b`: at any instant, `a` is ahead by one at most.
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let (flag, folder) = (Arc::clone(&stop), state.clone());
        let writer = std::thread::spawn(move || {
            let open = |name: &str| {
                let db = Connection::open(folder.join(name)).unwrap();
                db.busy_timeout(Duration::from_secs(5)).unwrap();
                db
            };
            let (a, b) = (open("a.sqlite"), open("b.sqlite"));
            let mut n = 0;
            while !flag.load(std::sync::atomic::Ordering::Relaxed) {
                n += 1;
                a.execute("INSERT INTO t VALUES (?1)", [n]).unwrap();
                b.execute("INSERT INTO t VALUES (?1)", [n]).unwrap();
            }
            n
        });
        std::thread::sleep(Duration::from_millis(100));
        for _ in 0..20 {
            let cut = cut(&state, &names).unwrap();
            // Written since: the snapshots do not see it.
            std::thread::sleep(Duration::from_millis(5));
            let count: Vec<i64> = cut
                .iter()
                .map(|c| {
                    c.query_row("SELECT count(*) FROM t", [], |r| r.get(0))
                        .unwrap()
                })
                .collect();
            assert!((0..=1).contains(&(count[0] - count[1])), "{count:?}");
        }
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        assert!(writer.join().unwrap() > 0);
    }
}
