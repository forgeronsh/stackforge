//! The Vault of a server: the values of the apps' secrets (set by an admin) and of each person's
//! own (set in their account), sealed at rest.
//!
//! - One SQLite file, `<state>/vault.sqlite`. A value is sealed with AES-256-GCM under the
//!   Vault key, with the app, the person and the name as associated data: a value copied to
//!   another row does not open.
//! - The key: `STACKFORGE_VAULT_KEY` (32 bytes, base64) when set, so that it can live outside the
//!   server's disk; else `<state>/vault.key`, made on first use, readable by its owner only.
//! - Write only: an admin sees whether a secret is set, when and by whom, never its value. Only
//!   the host reads values, at `secret.get`.
//! - Every change is kept in the `changes` table (who, what, when; never the value).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};

use base64::Engine as _;
use ring::aead::{AES_256_GCM, Aad, LessSafeKey, NONCE_LEN, Nonce, UnboundKey};
use rusqlite::{Connection, OptionalExtension as _, params};
use sf_host::SecretSource;

/// The environment variable that holds the Vault key, base64 of 32 bytes.
pub const KEY_ENV: &str = "STACKFORGE_VAULT_KEY";
const KEY_FILE: &str = "vault.key";
pub(crate) const DB_FILE: &str = "vault.sqlite";
/// The person of an app's secret, in the table.
const APP_SCOPE: &str = "";

/// Why the Vault failed.
#[derive(Debug, thiserror::Error)]
pub enum VaultError {
    #[error("cannot read or write the Vault key {path}: {source}")]
    KeyFile {
        path: PathBuf,
        source: std::io::Error,
    },
    #[error("the Vault key must be 32 bytes in base64 ({KEY_ENV} or vault.key)")]
    BadKey,
    #[error("cannot draw random bytes: {0}")]
    Random(#[from] getrandom::Error),
    #[error("the Vault store failed: {0}")]
    Store(#[from] rusqlite::Error),
    #[error(
        "a value of the Vault does not open under this key: the key changed or the row was altered"
    )]
    Sealed,
}

/// What the Vault knows of one secret, without its value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SecretInfo {
    pub app: String,
    /// `None` for the app's own secret.
    pub person: Option<String>,
    pub name: String,
    pub updated_at: String,
    pub updated_by: String,
}

/// The Vault of a server. Cheap to share: one connection behind a lock.
pub struct Vault {
    key: LessSafeKey,
    /// What the keys of the Enclave fields come from.
    root: ring::hkdf::Prk,
    db: Mutex<Connection>,
}

fn enclave_root(bytes: &[u8]) -> ring::hkdf::Prk {
    ring::hkdf::Salt::new(ring::hkdf::HKDF_SHA256, &[]).extract(bytes)
}

/// The key of the Enclave fields of `app`.
fn enclave_key(root: &ring::hkdf::Prk, app: &str) -> Result<[u8; 32], VaultError> {
    let mut key = [0_u8; 32];
    root.expand(
        &[b"stackforge-enclave\n", app.as_bytes()],
        ring::hkdf::HKDF_SHA256,
    )
    .and_then(|made| made.fill(&mut key))
    .map_err(|_| VaultError::BadKey)?;
    Ok(key)
}

/// The key of the Enclave fields in the Local Runtime, kept with the data it closes.
pub(crate) fn dev_enclave_key(data: &Path, app: &str) -> Result<[u8; 32], VaultError> {
    enclave_key(&enclave_root(&key_file(&data.join("enclave.key"))?), app)
}

impl std::fmt::Debug for Vault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Vault")
    }
}

/// Forgets every secret of an app that is erased.
pub(crate) fn forget_app(db: &Connection, app: &str) -> rusqlite::Result<()> {
    db.execute("DELETE FROM secrets WHERE app = ?1", [app])
        .map(|_| ())
}

/// Forgets what a person who is erased gave the apps, and that they did.
pub(crate) fn forget_person(db: &Connection, person: &str) -> rusqlite::Result<()> {
    db.execute_batch("PRAGMA secure_delete = ON")?;
    for table in ["secrets", "changes"] {
        db.execute(&format!("DELETE FROM {table} WHERE person = ?1"), [person])?;
    }
    for (table, column) in [("secrets", "updated_by"), ("changes", "by")] {
        db.execute(
            &format!("UPDATE {table} SET {column} = ?1 WHERE {column} = ?2"),
            [sf_members::FORMER_MEMBER, person],
        )?;
    }
    Ok(())
}

pub(crate) fn now() -> String {
    chrono::DateTime::<chrono::Utc>::from(std::time::SystemTime::now())
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn aad(app: &str, person: &str, name: &str) -> Vec<u8> {
    format!("stackforge-vault/1\n{app}\n{person}\n{name}").into_bytes()
}

impl Vault {
    /// Opens the Vault of a state folder, making its key and its store on first use.
    ///
    /// # Errors
    /// When the key is not 32 bytes, or the folder cannot be written.
    pub fn open(state_dir: &Path) -> Result<Self, VaultError> {
        let from_env = std::env::var(KEY_ENV).ok();
        Self::open_with(state_dir, from_env.as_deref())
    }

    /// [`Vault::open`] with the key's base64 given (`None`: the key file).
    ///
    /// # Errors
    /// See [`Vault::open`].
    pub fn open_with(state_dir: &Path, key: Option<&str>) -> Result<Self, VaultError> {
        std::fs::create_dir_all(state_dir).map_err(|source| VaultError::KeyFile {
            path: state_dir.to_path_buf(),
            source,
        })?;
        let bytes = match key {
            Some(text) => base64::engine::general_purpose::STANDARD
                .decode(text.trim())
                .map_err(|_| VaultError::BadKey)?,
            None => key_file(&state_dir.join(KEY_FILE))?,
        };
        let key = UnboundKey::new(&AES_256_GCM, &bytes).map_err(|_| VaultError::BadKey)?;
        let db = Connection::open(state_dir.join(DB_FILE))?;
        db.busy_timeout(std::time::Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             CREATE TABLE IF NOT EXISTS secrets (
               app TEXT NOT NULL, person TEXT NOT NULL, name TEXT NOT NULL,
               nonce BLOB NOT NULL, sealed BLOB NOT NULL,
               updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
               PRIMARY KEY (app, person, name));
             CREATE TABLE IF NOT EXISTS changes (
               seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, by TEXT NOT NULL,
               action TEXT NOT NULL, app TEXT NOT NULL, person TEXT NOT NULL, name TEXT NOT NULL);",
        )?;
        Ok(Self {
            key: LessSafeKey::new(key),
            root: enclave_root(&bytes),
            db: Mutex::new(db),
        })
    }

    /// The key of the Enclave fields of `app`.
    ///
    /// # Errors
    /// Never with a key of 32 bytes, which [`Vault::open`] made sure of.
    pub(crate) fn enclave_key(&self, app: &str) -> Result<[u8; 32], VaultError> {
        enclave_key(&self.root, app)
    }

    /// Forgets every secret of an app that is erased, its people's included.
    ///
    /// # Errors
    /// When the store fails.
    pub fn forget_app(&self, app: &str) -> Result<(), VaultError> {
        Ok(forget_app(&self.db(), app)?)
    }

    /// Forgets what a person who is erased gave the apps: their secrets and connections.
    ///
    /// # Errors
    /// When the store fails.
    pub fn forget_person(&self, person: &str) -> Result<(), VaultError> {
        Ok(forget_person(&self.db(), person)?)
    }

    /// The Vault of a state folder, opened once per process: the hosts, the Administration and
    /// the account of one server share it.
    ///
    /// # Errors
    /// See [`Vault::open`].
    pub fn shared(state_dir: &Path) -> Result<Arc<Self>, VaultError> {
        static OPEN: OnceLock<Mutex<BTreeMap<PathBuf, Weak<Vault>>>> = OnceLock::new();
        let mut open = OPEN
            .get_or_init(|| Mutex::new(BTreeMap::new()))
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let path = state_dir.to_path_buf();
        if let Some(vault) = open.get(&path).and_then(Weak::upgrade) {
            return Ok(vault);
        }
        let vault = Arc::new(Self::open(state_dir)?);
        open.insert(path, Arc::downgrade(&vault));
        Ok(vault)
    }

    fn db(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.db
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Sets a value: the app's (`person: None`) or a person's. Returns when it was set.
    ///
    /// # Errors
    /// When the store or the random source fails.
    pub fn set(
        &self,
        app: &str,
        person: Option<&str>,
        name: &str,
        value: &str,
        by: &str,
    ) -> Result<String, VaultError> {
        self.write((app, person, name), value, by, true)
    }

    /// Replaces a value the server itself renews, which is no change of anyone's.
    ///
    /// # Errors
    /// When the store or the random source fails.
    pub(crate) fn renew(
        &self,
        app: &str,
        person: Option<&str>,
        name: &str,
        value: &str,
        by: &str,
    ) -> Result<String, VaultError> {
        self.write((app, person, name), value, by, false)
    }

    fn write(
        &self,
        (app, person, name): (&str, Option<&str>, &str),
        value: &str,
        by: &str,
        noted: bool,
    ) -> Result<String, VaultError> {
        let scope = person.unwrap_or(APP_SCOPE);
        let mut nonce = [0_u8; NONCE_LEN];
        getrandom::fill(&mut nonce)?;
        let mut sealed = value.as_bytes().to_vec();
        self.key
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(aad(app, scope, name)),
                &mut sealed,
            )
            .map_err(|_| VaultError::Sealed)?;
        let at = now();
        let mut db = self.db();
        let tx = db.transaction()?;
        tx.execute(
            "INSERT INTO secrets (app, person, name, nonce, sealed, updated_at, updated_by)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (app, person, name) DO UPDATE SET
               nonce = excluded.nonce, sealed = excluded.sealed,
               updated_at = excluded.updated_at, updated_by = excluded.updated_by",
            params![app, scope, name, nonce.as_slice(), sealed, at, by],
        )?;
        if noted {
            tx.execute(
                "INSERT INTO changes (at, by, action, app, person, name) VALUES (?1, ?2, 'set', ?3, ?4, ?5)",
                params![at, by, app, scope, name],
            )?;
        }
        tx.commit()?;
        Ok(at)
    }

    /// Removes a value. `false` when there was none.
    ///
    /// # Errors
    /// When the store fails.
    pub fn delete(
        &self,
        app: &str,
        person: Option<&str>,
        name: &str,
        by: &str,
    ) -> Result<bool, VaultError> {
        let scope = person.unwrap_or(APP_SCOPE);
        let mut db = self.db();
        let tx = db.transaction()?;
        let gone = tx.execute(
            "DELETE FROM secrets WHERE app = ?1 AND person = ?2 AND name = ?3",
            params![app, scope, name],
        )? > 0;
        if gone {
            tx.execute(
                "INSERT INTO changes (at, by, action, app, person, name) VALUES (?1, ?2, 'delete', ?3, ?4, ?5)",
                params![now(), by, app, scope, name],
            )?;
        }
        tx.commit()?;
        Ok(gone)
    }

    /// The value of a secret, opened. `Ok(None)` when it has none.
    ///
    /// # Errors
    /// When the store fails, or the value does not open (another key, an altered row).
    pub fn get(
        &self,
        app: &str,
        person: Option<&str>,
        name: &str,
    ) -> Result<Option<String>, VaultError> {
        let scope = person.unwrap_or(APP_SCOPE);
        let row: Option<(Vec<u8>, Vec<u8>)> = self
            .db()
            .query_row(
                "SELECT nonce, sealed FROM secrets WHERE app = ?1 AND person = ?2 AND name = ?3",
                params![app, scope, name],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((nonce, mut sealed)) = row else {
            return Ok(None);
        };
        let nonce = Nonce::try_assume_unique_for_key(&nonce).map_err(|_| VaultError::Sealed)?;
        let open = self
            .key
            .open_in_place(nonce, Aad::from(aad(app, scope, name)), &mut sealed)
            .map_err(|_| VaultError::Sealed)?;
        String::from_utf8(open.to_vec())
            .map(Some)
            .map_err(|_| VaultError::Sealed)
    }

    /// What is set for an app: its own secrets and every person's, without values.
    ///
    /// # Errors
    /// When the store fails.
    pub fn list(&self, app: Option<&str>) -> Result<Vec<SecretInfo>, VaultError> {
        let db = self.db();
        let mut statement = db.prepare(
            "SELECT app, person, name, updated_at, updated_by FROM secrets
             WHERE ?1 IS NULL OR app = ?1 ORDER BY app, person, name",
        )?;
        let rows = statement.query_map(params![app], |r| {
            let person: String = r.get(1)?;
            Ok(SecretInfo {
                app: r.get(0)?,
                person: Some(person).filter(|p| p != APP_SCOPE),
                name: r.get(2)?,
                updated_at: r.get(3)?,
                updated_by: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<Result<_, _>>()?)
    }

    /// The host's view of this Vault for one app of the server (`label`).
    #[must_use]
    pub fn for_app(self: &Arc<Self>, label: &str) -> sf_host::Vault {
        sf_host::Vault(Arc::new(AppVault {
            vault: Arc::clone(self),
            label: label.to_owned(),
        }))
    }
}

/// The key of the key file: read, or made with 32 random bytes and kept for the owner alone.
fn key_file(path: &Path) -> Result<Vec<u8>, VaultError> {
    let file = |source| VaultError::KeyFile {
        path: path.to_path_buf(),
        source,
    };
    match std::fs::read_to_string(path) {
        Ok(text) => base64::engine::general_purpose::STANDARD
            .decode(text.trim())
            .map_err(|_| VaultError::BadKey),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let mut key = [0_u8; 32];
            getrandom::fill(&mut key)?;
            let text = base64::engine::general_purpose::STANDARD.encode(key);
            write_private(path, text.as_bytes()).map_err(file)?;
            Ok(key.to_vec())
        }
        Err(e) => Err(file(e)),
    }
}

#[cfg(unix)]
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    use std::os::unix::fs::OpenOptionsExt as _;
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?
        .write_all(bytes)
}

#[cfg(not(unix))]
fn write_private(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    std::fs::write(path, bytes)
}

/// The Vault as one app's host reads it: values under the app's label on this server.
struct AppVault {
    vault: Arc<Vault>,
    label: String,
}

impl SecretSource for AppVault {
    fn app_secret(&self, _app: &str, name: &str) -> Option<String> {
        self.vault.get(&self.label, None, name).ok().flatten()
    }

    fn person_secret(&self, _app: &str, person: &str, name: &str) -> Option<String> {
        self.vault
            .get(&self.label, Some(person), name)
            .ok()
            .flatten()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("sf-vault-{}-{name}", std::process::id()));
        if dir.exists() {
            std::fs::remove_dir_all(&dir).unwrap();
        }
        dir
    }

    #[test]
    fn a_value_is_sealed_and_comes_back_for_its_row_only() {
        let dir = temp("sealed");
        let vault = Vault::open_with(&dir, None).unwrap();
        vault
            .set("notes", None, "INSEE_KEY", "s3cr3t", "per_admin")
            .unwrap();
        vault
            .set("notes", Some("per_ana"), "ODOO_KEY", "ana-key", "per_ana")
            .unwrap();
        assert_eq!(
            vault.get("notes", None, "INSEE_KEY").unwrap().as_deref(),
            Some("s3cr3t")
        );
        assert_eq!(
            vault
                .get("notes", Some("per_ana"), "ODOO_KEY")
                .unwrap()
                .as_deref(),
            Some("ana-key")
        );
        assert_eq!(
            vault.get("notes", Some("per_leo"), "ODOO_KEY").unwrap(),
            None
        );
        // The file holds no clear value.
        let raw = std::fs::read(dir.join(DB_FILE)).unwrap();
        assert!(!raw.windows(6).any(|w| w == b"s3cr3t"));
        // A sealed value moved to another row does not open.
        vault
            .db()
            .execute(
                "UPDATE secrets SET app = 'tasks' WHERE name = 'INSEE_KEY'",
                [],
            )
            .unwrap();
        assert!(matches!(
            vault.get("tasks", None, "INSEE_KEY"),
            Err(VaultError::Sealed)
        ));
        if dir.exists() {
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn the_key_file_is_kept_and_another_key_opens_nothing() {
        let dir = temp("keyfile");
        Vault::open_with(&dir, None)
            .unwrap()
            .set("notes", None, "K", "v", "cli")
            .unwrap();
        let again = Vault::open_with(&dir, None).unwrap();
        assert_eq!(again.get("notes", None, "K").unwrap().as_deref(), Some("v"));
        let other = base64::engine::general_purpose::STANDARD.encode([7_u8; 32]);
        let wrong = Vault::open_with(&dir, Some(&other)).unwrap();
        assert!(matches!(
            wrong.get("notes", None, "K"),
            Err(VaultError::Sealed)
        ));
        assert!(matches!(
            Vault::open_with(&dir, Some("c2hvcnQ=")),
            Err(VaultError::BadKey)
        ));
        if dir.exists() {
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }

    #[test]
    fn list_shows_who_set_what_and_delete_is_kept_in_changes() {
        let dir = temp("list");
        let vault = Vault::open_with(&dir, None).unwrap();
        vault.set("notes", None, "A", "1", "per_admin").unwrap();
        vault
            .set("notes", Some("per_ana"), "B", "2", "per_ana")
            .unwrap();
        let listed = vault.list(Some("notes")).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].person, None);
        assert_eq!(listed[1].person.as_deref(), Some("per_ana"));
        assert!(vault.delete("notes", None, "A", "per_admin").unwrap());
        assert!(!vault.delete("notes", None, "A", "per_admin").unwrap());
        let changes: i64 = vault
            .db()
            .query_row("SELECT count(*) FROM changes", [], |r| r.get(0))
            .unwrap();
        assert_eq!(changes, 3);
        if dir.exists() {
            std::fs::remove_dir_all(&dir).unwrap();
        }
    }
}
