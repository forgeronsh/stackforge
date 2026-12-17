//! The project's JavaScript runtime. Phase 1: Bun only (Node refuses to strip the types of a .ts
//! file under node_modules; it comes with a compiled worker).

use std::path::{Path, PathBuf};

use sf_diagnostics::Finding;

use crate::codes;
use crate::failure::Failure;

/// Bun: `STACKFORGE_BUN`, then `bun` on the PATH, then the places its installers use.
///
/// A proto shim comes last: it picks Bun's version from the `.prototools` of the folder it runs
/// in, and fails in a folder that has none (a new project, a temporary folder). The binary proto
/// installed is taken instead, the newest one.
pub fn bun() -> Result<PathBuf, Failure> {
    if let Some(path) = std::env::var_os("STACKFORGE_BUN") {
        let path = PathBuf::from(path);
        if path.is_file() {
            return Ok(path);
        }
    }
    let name = if cfg!(windows) { "bun.exe" } else { "bun" };
    let on_path = std::env::var_os("PATH")
        .map(|p| std::env::split_paths(&p).collect::<Vec<_>>())
        .unwrap_or_default();
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from);
    let proto = std::env::var_os("PROTO_HOME")
        .map(PathBuf::from)
        .or_else(|| home.as_ref().map(|h| h.join(".proto")));
    let candidates = on_path
        .iter()
        .chain(
            home.iter()
                .map(|h| h.join(".bun/bin"))
                .collect::<Vec<_>>()
                .iter(),
        )
        .map(|dir| dir.join(name))
        .collect::<Vec<_>>();
    let (shims, binaries): (Vec<_>, Vec<_>) = candidates
        .into_iter()
        .partition(|c| proto.as_deref().is_some_and(|p| c.starts_with(p)));
    let proto_installed = proto
        .as_deref()
        .and_then(|p| newest_installed(&p.join("tools/bun"), name));
    let proto_shims = proto
        .iter()
        .flat_map(|p| [p.join("shims").join(name), p.join("bin").join(name)]);
    binaries
        .into_iter()
        .chain(proto_installed)
        .chain(shims)
        .chain(proto_shims)
        .find(|candidate| is_executable(candidate))
        .ok_or_else(|| {
            Failure::new(
                Finding::error(codes::NO_RUNTIME, "Bun is not found on this machine")
                    .note("Stackforge runs your app's code and its build on the project's Bun")
                    .help("install it from https://bun.sh, or set STACKFORGE_BUN to its path"),
            )
        })
}

/// `<tools>/<version>/<name>` (or `bin/<name>`) for the highest version proto installed.
fn newest_installed(tools: &Path, name: &str) -> Option<PathBuf> {
    std::fs::read_dir(tools)
        .ok()?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let version = entry.file_name().to_string_lossy().into_owned();
            let key = version_key(&version)?;
            [entry.path().join(name), entry.path().join("bin").join(name)]
                .into_iter()
                .find(|binary| binary.is_file())
                .map(|binary| (key, binary))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(_, binary)| binary)
}

fn version_key(version: &str) -> Option<Vec<u64>> {
    version
        .split('.')
        .map(|part| part.parse().ok())
        .collect::<Option<Vec<u64>>>()
        .filter(|parts| !parts.is_empty())
}

fn is_executable(path: &Path) -> bool {
    path.is_file()
}

#[cfg(test)]
mod tests {
    use super::{newest_installed, version_key};

    #[test]
    fn takes_the_newest_binary_proto_installed() {
        let tools = tempfile::tempdir().unwrap();
        for version in ["1.4.4", "1.10.0", "1.9.9", "canary"] {
            let dir = tools.path().join(version);
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("bun"), "").unwrap();
        }
        assert_eq!(
            newest_installed(tools.path(), "bun"),
            Some(tools.path().join("1.10.0/bun"))
        );
        assert_eq!(version_key("canary"), None);
    }
}
