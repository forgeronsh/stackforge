//! The project's JavaScript runtime. Phase 1: Bun only (Node refuses to strip the types of a .ts
//! file under node_modules; it comes with a compiled worker).

use std::path::{Path, PathBuf};

use sf_diagnostics::Finding;

use crate::codes;
use crate::failure::Failure;

/// Bun: `STACKFORGE_BUN`, then `bun` on the PATH, then the places its installers use.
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
    let usual = home
        .iter()
        .flat_map(|h| {
            [
                h.join(".bun/bin"),
                h.join(".proto/shims"),
                h.join(".proto/bin"),
            ]
        })
        .collect::<Vec<_>>();
    on_path
        .iter()
        .chain(usual.iter())
        .map(|dir| dir.join(name))
        .find(|candidate| is_executable(candidate))
        .ok_or_else(|| {
            Failure::new(
                Finding::error(codes::NO_RUNTIME, "Bun is not found on this machine")
                    .note("Stackforge runs your app's code and its build on the project's Bun")
                    .help("install it from https://bun.sh, or set STACKFORGE_BUN to its path"),
            )
        })
}

fn is_executable(path: &Path) -> bool {
    path.is_file()
}
