//! The bytes of the apps' files: one file on disk each, under a random name, so that a file of
//! any size is written and read as a stream. `host.sqlite` says which key each one holds.

use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read as _, Seek as _, SeekFrom, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime};

use md5::{Digest as _, Md5};
use serde_json::Value;

/// How old a file that nothing names must be before it goes: a write under way is younger.
const ORPHAN_AFTER: Duration = Duration::from_secs(24 * 3600);

/// The folder of the files.
pub(crate) struct Disk {
    dir: PathBuf,
    /// Made for this host alone, which keeps nothing (`Storage::Memory`).
    temporary: bool,
}

pub(crate) fn random_name() -> io::Result<String> {
    let mut bytes = [0_u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| io::Error::other(e.to_string()))?;
    Ok(crate::hex(&bytes))
}

impl Disk {
    pub(crate) fn folder(dir: PathBuf) -> Self {
        Self {
            dir,
            temporary: false,
        }
    }

    /// A folder of the system's temporary ones, gone with this host.
    pub(crate) fn temporary() -> io::Result<Self> {
        Ok(Self {
            dir: std::env::temp_dir().join(format!("stackforge-files-{}", random_name()?)),
            temporary: true,
        })
    }

    pub(crate) fn path(&self, name: &str) -> PathBuf {
        self.dir.join(name)
    }

    /// A new file, which goes away unless [`Incoming::keep`] is called.
    pub(crate) fn create(&self) -> io::Result<Incoming> {
        fs::create_dir_all(&self.dir)?;
        let name = random_name()?;
        let path = self.path(&name);
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)?;
        Ok(Incoming {
            file,
            path,
            name,
            md5: Md5::new(),
            size: 0,
            kept: false,
        })
    }

    /// Forgets a file. One that cannot go now goes at a later start.
    pub(crate) fn remove(&self, name: &str) {
        let _gone = fs::remove_file(self.path(name));
    }

    /// Removes the old files that `named` does not hold: what a crash left behind.
    pub(crate) fn sweep(&self, named: &BTreeSet<String>) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        for entry in entries.flatten() {
            let old = entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|at| SystemTime::now().duration_since(at).ok())
                .is_some_and(|age| age > ORPHAN_AFTER);
            let name = entry.file_name().to_string_lossy().into_owned();
            if old && !named.contains(&name) {
                self.remove(&name);
            }
        }
    }
}

impl Drop for Disk {
    fn drop(&mut self) {
        if self.temporary {
            let _gone = fs::remove_dir_all(&self.dir);
        }
    }
}

/// A file being received: gone when dropped before the host keeps it.
pub struct Incoming {
    file: File,
    path: PathBuf,
    name: String,
    md5: Md5,
    size: u64,
    kept: bool,
}

impl Incoming {
    /// Adds bytes at the end.
    ///
    /// # Errors
    /// When the disk refuses them.
    pub fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.file.write_all(bytes)?;
        self.md5.update(bytes);
        self.size += bytes.len() as u64;
        Ok(())
    }

    /// The bytes received so far.
    #[must_use]
    pub fn size(&self) -> u64 {
        self.size
    }

    /// Puts the bytes on the disk for good.
    pub(crate) fn sync(&self) -> io::Result<()> {
        self.file.sync_all()
    }

    /// The same, and their etag.
    pub(crate) fn seal(&self) -> io::Result<String> {
        self.sync()?;
        Ok(crate::hex(&self.md5.clone().finalize()))
    }

    pub(crate) fn name(&self) -> &str {
        &self.name
    }

    pub(crate) fn keep(mut self) {
        self.kept = true;
    }
}

impl Drop for Incoming {
    fn drop(&mut self) {
        if !self.kept {
            let _gone = fs::remove_file(&self.path);
        }
    }
}

/// The parts being received, so that two senders never write the same one at once.
#[derive(Clone, Default)]
pub(crate) struct Busy(Arc<Mutex<BTreeSet<(String, u64)>>>);

impl Busy {
    fn take(&self, part: &(String, u64)) -> bool {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(part.clone())
    }

    fn release(&self, part: &(String, u64)) {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(part);
    }
}

/// One part of an upload being received, written straight to its place in the file.
pub struct IncomingPart {
    file: File,
    md5: Md5,
    left: u64,
    size: u64,
    /// The upload and the number of the part.
    part: (String, u64),
    busy: Busy,
}

impl IncomingPart {
    /// `None` when another sender is writing this part.
    pub(crate) fn open(
        path: &Path,
        offset: u64,
        size: u64,
        part: (String, u64),
        busy: &Busy,
    ) -> io::Result<Option<Self>> {
        let mut file = OpenOptions::new().write(true).open(path)?;
        file.seek(SeekFrom::Start(offset))?;
        Ok(busy.take(&part).then(|| Self {
            file,
            md5: Md5::new(),
            left: size,
            size,
            part,
            busy: busy.clone(),
        }))
    }

    /// Adds the next bytes of the part.
    ///
    /// # Errors
    /// When there are more than announced, or the disk refuses them.
    pub fn write(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.left = self
            .left
            .checked_sub(bytes.len() as u64)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "the part is too long"))?;
        self.file.write_all(bytes)?;
        self.md5.update(bytes);
        Ok(())
    }

    /// Puts the part on the disk for good; returns its etag, or `None` when bytes are missing.
    pub(crate) fn seal(&self) -> io::Result<Option<String>> {
        if self.left > 0 {
            return Ok(None);
        }
        self.file.sync_data()?;
        Ok(Some(crate::hex(&self.md5.clone().finalize())))
    }

    pub(crate) fn part(&self) -> &(String, u64) {
        &self.part
    }

    pub(crate) fn size(&self) -> u64 {
        self.size
    }
}

impl Drop for IncomingPart {
    fn drop(&mut self) {
        self.busy.release(&self.part);
    }
}

/// Where the bytes of a kept file are.
pub(crate) enum Content {
    Disk(File),
    /// In `host.sqlite`, where files were kept before they had a folder.
    Row(Vec<u8>),
}

/// A file of the app, open: it reads the same to the end, even if it is replaced meanwhile.
pub struct StoredFile {
    /// Its description, as `blob.head` answers it.
    pub object: Value,
    pub size: u64,
    pub(crate) content: Content,
}

impl StoredFile {
    /// `length` bytes from `offset`, which must be in the file.
    ///
    /// # Errors
    /// When the disk does not have them.
    pub fn read(&mut self, offset: u64, length: usize) -> io::Result<Vec<u8>> {
        match &mut self.content {
            Content::Disk(file) => {
                let mut bytes = vec![0; length];
                file.seek(SeekFrom::Start(offset))?;
                file.read_exact(&mut bytes)?;
                Ok(bytes)
            }
            Content::Row(body) => usize::try_from(offset)
                .ok()
                .and_then(|from| body.get(from..from.checked_add(length)?))
                .map(<[u8]>::to_vec)
                .ok_or_else(|| io::ErrorKind::UnexpectedEof.into()),
        }
    }
}
