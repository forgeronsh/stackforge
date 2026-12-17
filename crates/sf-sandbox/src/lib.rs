//! Confines this process, and every process it starts, before it runs code it does not trust:
//! the build worker loads an app's modules to read its definitions, so a build runs the app's
//! own code. Forgeron Cloud builds in a fresh virtual machine with no network; inside it, this
//! is the second wall, and the one a local build gets too.
//!
//! On Linux, Landlock (kernel 6.7 or later, ABI 4): the process reads only the paths it is
//! given and the system's programs and libraries, writes only where it is given, and can neither
//! connect nor listen on TCP. It cannot be undone, and it passes to every child. Where the
//! kernel cannot enforce all of it, [`confine`] refuses rather than run half-confined.

use std::path::PathBuf;

/// What the confined process may touch.
#[derive(Debug, Clone, Default)]
pub struct Policy {
    /// Read and run (the sources, the dependencies, the tools).
    pub read: Vec<PathBuf>,
    /// Read, write, create and delete (the output, a scratch folder).
    pub write: Vec<PathBuf>,
}

/// What a program needs to start at all: its binaries, libraries and a few devices. Nothing
/// that holds data of the machine (not `/etc`, `/home`, `/root` nor `/var`).
pub const SYSTEM_READ: &[&str] = &[
    "/usr",
    "/lib",
    "/lib64",
    "/bin",
    "/sbin",
    "/etc/ld.so.cache",
    "/etc/ld.so.conf",
    "/etc/ld.so.conf.d",
    "/proc",
    "/dev/zero",
    "/dev/random",
    "/dev/urandom",
];

/// Devices any program writes to.
pub const SYSTEM_WRITE: &[&str] = &["/dev/null"];

#[derive(Debug, thiserror::Error)]
pub enum SandboxError {
    #[error("this system cannot confine a process: {0}")]
    Unsupported(String),
    #[error("{0}: {1}")]
    Path(PathBuf, std::io::Error),
}

#[cfg(target_os = "linux")]
mod linux {
    use landlock::{
        ABI, Access as _, AccessFs, AccessNet, CompatLevel, Compatible as _, Ruleset,
        RulesetAttr as _, RulesetCreatedAttr as _, RulesetStatus, path_beneath_rules,
    };

    use super::{Policy, SYSTEM_READ, SYSTEM_WRITE, SandboxError};

    /// The oldest Landlock that can refuse TCP as well as files.
    const ABI_NEEDED: ABI = ABI::V4;

    pub fn confine(policy: &Policy) -> Result<(), SandboxError> {
        for path in policy.read.iter().chain(&policy.write) {
            std::fs::metadata(path).map_err(|e| SandboxError::Path(path.clone(), e))?;
        }
        let unsupported = |e: &dyn std::fmt::Display| SandboxError::Unsupported(e.to_string());
        let present = |paths: &[&'static str]| -> Vec<&'static str> {
            paths
                .iter()
                .copied()
                .filter(|p| std::path::Path::new(p).exists())
                .collect()
        };
        let system = present(SYSTEM_READ);
        let devices = present(SYSTEM_WRITE);
        let status = Ruleset::default()
            .set_compatibility(CompatLevel::HardRequirement)
            .handle_access(AccessFs::from_all(ABI_NEEDED))
            .map_err(|e| unsupported(&e))?
            // No rule allows a port: every TCP connect and bind is refused.
            .handle_access(AccessNet::from_all(ABI_NEEDED))
            .map_err(|e| unsupported(&e))?
            .create()
            .map_err(|e| unsupported(&e))?
            .add_rules(path_beneath_rules(&system, AccessFs::from_read(ABI_NEEDED)))
            .map_err(|e| unsupported(&e))?
            .add_rules(path_beneath_rules(
                &devices,
                AccessFs::ReadFile | AccessFs::WriteFile,
            ))
            .map_err(|e| unsupported(&e))?
            .add_rules(path_beneath_rules(
                &policy.read,
                AccessFs::from_read(ABI_NEEDED),
            ))
            .map_err(|e| unsupported(&e))?
            .add_rules(path_beneath_rules(
                &policy.write,
                AccessFs::from_all(ABI_NEEDED),
            ))
            .map_err(|e| unsupported(&e))?
            .restrict_self()
            .map_err(|e| unsupported(&e))?;
        match status.ruleset {
            RulesetStatus::FullyEnforced => Ok(()),
            other => Err(SandboxError::Unsupported(format!(
                "Landlock is {other:?} on this kernel"
            ))),
        }
    }
}

/// Confines the calling thread, and what it then starts, to `policy`: call it on the main
/// thread before starting any other, then run the untrusted program (`exec`).
///
/// # Errors
/// `Unsupported` where the system cannot enforce it all (not Linux, Landlock off or older than
/// ABI 4); `Path` for a path that does not exist.
pub fn confine(policy: &Policy) -> Result<(), SandboxError> {
    #[cfg(target_os = "linux")]
    {
        linux::confine(policy)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = policy;
        Err(SandboxError::Unsupported(
            "only Linux can confine a build (Landlock)".to_owned(),
        ))
    }
}
