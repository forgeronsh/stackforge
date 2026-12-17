//! The instance key: the Ed25519 key of one server (C9, Identity `instance`). It signs what the
//! server asserts about itself, the head of its audit log first. It is drawn at the first start
//! and kept in a file of its own, outside the stores it vouches for, readable by its owner only.

use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use ed25519_dalek::{Signer as _, SigningKey, Verifier as _, VerifyingKey};

/// Why the instance key could not be read or made.
#[derive(Debug, thiserror::Error)]
pub enum KeyError {
    #[error("cannot read or write the instance key {path}: {source}")]
    File {
        path: std::path::PathBuf,
        source: std::io::Error,
    },
    #[error("the instance key {0} is not 32 bytes")]
    Size(std::path::PathBuf),
    #[error("the system has no randomness to give: {0}")]
    Random(#[from] getrandom::Error),
}

/// A server's signing key.
pub struct InstanceKey(SigningKey);

impl std::fmt::Debug for InstanceKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("InstanceKey").field(&self.public()).finish()
    }
}

impl InstanceKey {
    /// A key from its 32 secret bytes (the tests).
    #[must_use]
    pub fn from_bytes(secret: [u8; 32]) -> Self {
        Self(SigningKey::from_bytes(&secret))
    }

    /// Reads the key at `path`, or draws one and writes it there (mode 0600) when there is none.
    ///
    /// # Errors
    /// When the file cannot be read or written, or does not hold 32 bytes.
    pub fn load_or_create(path: &Path) -> Result<Self, KeyError> {
        let file = |source| KeyError::File {
            path: path.to_path_buf(),
            source,
        };
        match std::fs::read(path) {
            Ok(bytes) => {
                let secret: [u8; 32] = bytes
                    .try_into()
                    .map_err(|_| KeyError::Size(path.to_path_buf()))?;
                Ok(Self::from_bytes(secret))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                let mut secret = [0_u8; 32];
                getrandom::fill(&mut secret)?;
                if let Some(dir) = path.parent() {
                    std::fs::create_dir_all(dir).map_err(file)?;
                }
                write_private(path, &secret).map_err(file)?;
                Ok(Self::from_bytes(secret))
            }
            Err(error) => Err(file(error)),
        }
    }

    /// The public key, base64url without padding (43 characters).
    #[must_use]
    pub fn public(&self) -> String {
        B64.encode(self.0.verifying_key().as_bytes())
    }

    /// The signature of `message`, base64url without padding (86 characters).
    #[must_use]
    pub fn sign(&self, message: &[u8]) -> String {
        B64.encode(self.0.sign(message).to_bytes())
    }
}

/// Checks a signature made by [`InstanceKey::sign`] under the public key `public`.
#[must_use]
pub fn verify_signature(public: &str, message: &[u8], signature: &str) -> bool {
    let (Ok(public), Ok(signature)) = (B64.decode(public), B64.decode(signature)) else {
        return false;
    };
    let (Ok(public), Ok(signature)) = (
        <[u8; 32]>::try_from(public.as_slice()),
        ed25519_dalek::Signature::from_slice(&signature),
    ) else {
        return false;
    };
    VerifyingKey::from_bytes(&public).is_ok_and(|key| key.verify(message, &signature).is_ok())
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signs_and_keeps_its_key() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("keys/instance.key");
        let key = InstanceKey::load_or_create(&path).unwrap();
        let again = InstanceKey::load_or_create(&path).unwrap();
        assert_eq!(key.public(), again.public());
        let signature = key.sign(b"head");
        assert!(verify_signature(&key.public(), b"head", &signature));
        assert!(!verify_signature(&key.public(), b"other", &signature));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }
}
