//! The folder of a job, read by the server after it: the job wrote it, so nothing in it is
//! trusted. A link would have the server read one of its own files in the job's place.

use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};

use rustix::fs::{Mode, OFlags};

/// Why a file a job leaves cannot be taken.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum OutputError {
    #[error("it did not write `{0}`")]
    Absent(String),
    #[error("`{0}` is not a plain file")]
    NotAFile(String),
    #[error("`{0}` cannot be read: {1}")]
    Unreadable(String, String),
}

/// Opens a file a job left in its folder `work`, and gives its size: only a plain file, never what
/// a link points to.
///
/// # Errors
/// When there is no such file, or it is something else.
pub fn open_output(work: &Path, name: &str) -> Result<(File, u64), OutputError> {
    let unreadable = |error: io::Error| OutputError::Unreadable(name.to_owned(), error.to_string());
    if name.is_empty() || name.contains('/') || name.starts_with('.') {
        return Err(OutputError::NotAFile(name.to_owned()));
    }
    // Not blocking: a pipe would wait for a writer that is gone.
    let flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let file = match rustix::fs::open(work.join(name), flags, Mode::empty()) {
        Ok(file) => File::from(file),
        Err(rustix::io::Errno::NOENT) => return Err(OutputError::Absent(name.to_owned())),
        Err(rustix::io::Errno::LOOP | rustix::io::Errno::NXIO) => {
            return Err(OutputError::NotAFile(name.to_owned()));
        }
        Err(error) => return Err(unreadable(error.into())),
    };
    let about = file.metadata().map_err(unreadable)?;
    if !about.is_file() {
        return Err(OutputError::NotAFile(name.to_owned()));
    }
    Ok((file, about.len()))
}

/// What a folder takes on the disk, links not followed. What cannot be read counts for nothing.
pub(crate) fn size_of(folder: &Path) -> u64 {
    let mut total: u64 = 0;
    let mut left = vec![folder.to_owned()];
    while let Some(folder) = left.pop() {
        for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
            let Ok(about) = entry.metadata() else {
                continue;
            };
            if about.is_dir() {
                left.push(entry.path());
            } else {
                total = total.saturating_add(blocks_of(&about));
            }
        }
    }
    total
}

/// A file with holes takes less than its size.
fn blocks_of(about: &std::fs::Metadata) -> u64 {
    use std::os::unix::fs::MetadataExt as _;
    about.blocks().saturating_mul(512)
}

pub(crate) fn random_name() -> io::Result<String> {
    let mut bytes = [0; 12];
    io::Read::read_exact(&mut File::open("/dev/urandom")?, &mut bytes)?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

/// A folder for the time of a build.
pub(crate) struct Scratch(PathBuf);

impl Scratch {
    pub(crate) fn new() -> io::Result<Self> {
        let path = std::env::temp_dir().join(format!("stackforge-box-{}", random_name()?));
        std::fs::create_dir(&path)?;
        Ok(Self(path))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _gone = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_job_cannot_have_the_server_read_another_file() {
        let folder = tempfile::tempdir().unwrap();
        let work = folder.path().join("work");
        std::fs::create_dir(&work).unwrap();
        std::fs::write(folder.path().join("secret"), "key").unwrap();
        std::fs::write(work.join("out.csv"), "a,b").unwrap();
        std::os::unix::fs::symlink("../secret", work.join("link")).unwrap();
        std::fs::create_dir(work.join("folder")).unwrap();
        rustix::fs::mkfifoat(rustix::fs::CWD, work.join("pipe"), Mode::RUSR).unwrap();

        assert_eq!(open_output(&work, "out.csv").unwrap().1, 3);
        for other in ["link", "folder", "pipe", "../secret", ".hidden", ""] {
            let refused = open_output(&work, other).err();
            assert_eq!(refused, Some(OutputError::NotAFile(other.to_owned())));
        }
        let absent = open_output(&work, "none").err();
        assert_eq!(absent, Some(OutputError::Absent("none".to_owned())));
    }
}
