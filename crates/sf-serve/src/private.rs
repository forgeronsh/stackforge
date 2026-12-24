//! Files only the server's own account reads: keys, certificates, tokens.

use std::io::Write as _;
use std::path::Path;

/// Makes `dir` (and its parents), closed to every other account.
///
/// # Errors
/// When it cannot be made.
pub fn folder(dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    restrict(dir, 0o700)
}

/// Writes `bytes` to `path` at once (written beside, synced, renamed), readable by its owner
/// only from the first byte.
///
/// # Errors
/// When it cannot be written.
pub fn write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut beside = path.as_os_str().to_owned();
    beside.push(".next");
    let beside = std::path::PathBuf::from(beside);
    let _left_by_a_crash = std::fs::remove_file(&beside);
    let mut file = create(&beside)?;
    file.write_all(bytes)?;
    file.sync_all()?;
    std::fs::rename(&beside, path)?;
    if let Some(dir) = path.parent()
        && let Ok(dir) = std::fs::File::open(dir)
    {
        let _synced = dir.sync_all();
    }
    Ok(())
}

/// Opens a new file, readable by its owner only from the first byte.
///
/// # Errors
/// When it exists, or cannot be made.
pub fn create(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    options.open(path)
}

#[cfg(unix)]
fn restrict(path: &Path, mode: u32) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn restrict(_path: &Path, _mode: u32) -> std::io::Result<()> {
    Ok(())
}
