//! Where the device key is kept: the Keychain on macOS, the Credential Manager on Windows, and
//! elsewhere (Linux, CI) a file only the user can read, as `gh` and `cargo` do when there is no
//! key store a command line can reach without a running daemon.

use std::path::PathBuf;

use crate::IdentityError;

/// The key store of this device.
pub enum KeyStore {
    /// A file, 0600 on Unix.
    File(PathBuf),
    /// The system's store: the Keychain or the Credential Manager.
    #[cfg(any(target_os = "macos", windows))]
    System { service: String, user: String },
}

const SECRET_LEN: usize = 32;

fn secret_of(bytes: &[u8]) -> Result<[u8; SECRET_LEN], IdentityError> {
    <[u8; SECRET_LEN]>::try_from(bytes)
        .map_err(|_| IdentityError::Corrupt("the device key is not 32 bytes".to_owned()))
}

impl KeyStore {
    /// The store a command line uses here: the system's where there is one, unless
    /// `STACKFORGE_KEY_STORE=file` asks for the file.
    #[must_use]
    pub fn default_for(home: &std::path::Path) -> Self {
        let file = Self::File(home.join("identity").join("device.key"));
        #[cfg(any(target_os = "macos", windows))]
        if std::env::var("STACKFORGE_KEY_STORE").as_deref() != Ok("file") {
            return Self::System {
                service: "stackforge".to_owned(),
                user: "device-key".to_owned(),
            };
        }
        file
    }

    /// The key, or `None` when there is none.
    ///
    /// # Errors
    /// When the store cannot be read.
    pub fn load(&self) -> Result<Option<[u8; SECRET_LEN]>, IdentityError> {
        match self {
            Self::File(path) => match std::fs::read(path) {
                Ok(bytes) => secret_of(&bytes).map(Some),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
                Err(error) => Err(error.into()),
            },
            #[cfg(any(target_os = "macos", windows))]
            Self::System { service, user } => match system::entry(service, user)?.get_secret() {
                Ok(bytes) => secret_of(&bytes).map(Some),
                Err(keyring_core::Error::NoEntry) => Ok(None),
                Err(error) => Err(IdentityError::Store(error.to_string())),
            },
        }
    }

    /// Keeps the key, replacing any before.
    ///
    /// # Errors
    /// When the store cannot be written.
    pub fn save(&self, secret: &[u8; SECRET_LEN]) -> Result<(), IdentityError> {
        match self {
            Self::File(path) => {
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir)?;
                }
                let next = path.with_extension("next");
                write_private(&next, secret)?;
                std::fs::rename(&next, path)?;
                Ok(())
            }
            #[cfg(any(target_os = "macos", windows))]
            Self::System { service, user } => system::entry(service, user)?
                .set_secret(secret)
                .map_err(|e| IdentityError::Store(e.to_string())),
        }
    }

    /// Forgets the key; whether there was one.
    ///
    /// # Errors
    /// When the store cannot be written.
    pub fn delete(&self) -> Result<bool, IdentityError> {
        match self {
            Self::File(path) => match std::fs::remove_file(path) {
                Ok(()) => Ok(true),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
                Err(error) => Err(error.into()),
            },
            #[cfg(any(target_os = "macos", windows))]
            Self::System { service, user } => {
                match system::entry(service, user)?.delete_credential() {
                    Ok(()) => Ok(true),
                    Err(keyring_core::Error::NoEntry) => Ok(false),
                    Err(error) => Err(IdentityError::Store(error.to_string())),
                }
            }
        }
    }
}

/// A file created readable by its owner only (0600), never widened by the umask.
fn write_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write as _;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(path)?;
    file.write_all(bytes)?;
    file.sync_all()
}

#[cfg(any(target_os = "macos", windows))]
mod system {
    use std::sync::Arc;

    use keyring_core::{CredentialStore, Entry};

    use crate::IdentityError;

    pub fn entry(service: &str, user: &str) -> Result<Entry, IdentityError> {
        #[cfg(target_os = "macos")]
        let store: Arc<CredentialStore> = apple_native_keyring_store::keychain::Store::new()
            .map_err(|e| IdentityError::Store(e.to_string()))?;
        #[cfg(windows)]
        let store: Arc<CredentialStore> = windows_native_keyring_store::Store::new()
            .map_err(|e| IdentityError::Store(e.to_string()))?;
        Entry::new_in_store(&store, service, user).map_err(|e| IdentityError::Store(e.to_string()))
    }
}
