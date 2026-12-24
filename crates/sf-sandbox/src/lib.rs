//! Confines this process, and every process it starts, before it runs code it does not trust:
//! the build worker loads an app's modules to read its definitions, so a build runs the app's
//! own code. Forgeron Cloud builds in a fresh virtual machine with no network; inside it, this
//! is the second wall, and the one a local build gets too.
//!
//! On Linux, Landlock (kernel 6.7 or later, ABI 4): the process reads only the paths it is
//! given and the system's programs and libraries, writes only where it is given, and can neither
//! connect nor listen on TCP. It cannot be undone, and it passes to every child. Where the
//! kernel cannot enforce all of it, [`confine`] refuses rather than run half-confined.
//!
//! An app of a server gets more ([`Policy::app`]), for it runs for months beside others: Unix
//! sockets only (seccomp; Landlock leaves UDP, so DNS, open), nothing of the other processes in
//! `/proc`, and from kernel 6.12 no signal to them. It can still connect to a Unix socket whose
//! path it knows: each of the server's asks for a token that no app can read but its own.

use std::path::PathBuf;

/// What the confined process may touch.
#[derive(Debug, Clone, Default)]
pub struct Policy {
    /// Read and run (the sources, the dependencies, the tools).
    pub read: Vec<PathBuf>,
    /// Read, write, create and delete (the output, a scratch folder).
    pub write: Vec<PathBuf>,
    /// An app of a server: no socket but a Unix one, no signal to another process.
    pub app: bool,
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

/// What an app of a server sees of `/proc`: itself and the machine, never another process, whose
/// environment holds that one's token, nor `net`, which lists every socket's path.
const APP_PROC: &[&str] = &[
    "/proc/self/cgroup",
    "/proc/self/exe",
    "/proc/self/fd",
    "/proc/self/maps",
    "/proc/self/stat",
    "/proc/self/statm",
    "/proc/self/status",
    "/proc/cpuinfo",
    "/proc/meminfo",
    "/proc/stat",
    "/proc/sys/vm/overcommit_memory",
    "/proc/version",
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
        RulesetAttr as _, RulesetCreatedAttr as _, RulesetStatus, Scope, path_beneath_rules,
    };

    use super::{APP_PROC, Policy, SYSTEM_READ, SYSTEM_WRITE, SandboxError};

    /// The oldest Landlock that can refuse TCP as well as files.
    const ABI_NEEDED: ABI = ABI::V4;

    /// The bit that marks a system call of the x32 ABI, on `x86_64`.
    const X32: i64 = 0x4000_0000;

    pub fn confine(policy: &Policy) -> Result<(), SandboxError> {
        files_and_tcp(policy)?;
        if policy.app {
            // Before kernel 6.12 there is no such rule: the other walls stand without it.
            let _older_kernel = no_signals();
            sockets()?;
        }
        Ok(())
    }

    /// A second Landlock layer: no signal to a process outside.
    fn no_signals() -> Result<(), landlock::RulesetError> {
        Ruleset::default()
            .set_compatibility(CompatLevel::HardRequirement)
            .scope(Scope::Signal | Scope::AbstractUnixSocket)?
            .create()?
            .restrict_self()?;
        Ok(())
    }

    /// Unix sockets only. io_uring opens sockets without the `socket` call: it goes too, and
    /// programs do without it.
    fn sockets() -> Result<(), SandboxError> {
        use seccompiler::{
            BpfProgram, SeccompAction, SeccompCmpArgLen, SeccompCmpOp, SeccompCondition,
            SeccompFilter, SeccompRule, TargetArch, apply_filter_all_threads,
        };
        let unsupported = |e: &dyn std::fmt::Display| SandboxError::Unsupported(e.to_string());
        let errno = |code: i32| SeccompAction::Errno(code.unsigned_abs());
        let unix = u64::try_from(libc::AF_UNIX).unwrap_or(1);
        let other = SeccompCondition::new(0, SeccompCmpArgLen::Dword, SeccompCmpOp::Ne, unix)
            .and_then(|c| SeccompRule::new(vec![c]))
            .map_err(|e| unsupported(&e))?;
        let arch = TargetArch::try_from(std::env::consts::ARCH).map_err(|e| unsupported(&e))?;
        for (call, rules, code) in [
            (libc::SYS_socket, vec![other], libc::EACCES),
            (libc::SYS_io_uring_setup, Vec::new(), libc::ENOSYS),
        ] {
            let mut calls = std::collections::BTreeMap::from([(call, rules.clone())]);
            if cfg!(target_arch = "x86_64") {
                // The same call by its x32 number, where the kernel has that ABI.
                calls.insert(call | X32, rules);
            }
            let filter = SeccompFilter::new(calls, SeccompAction::Allow, errno(code), arch)
                .map_err(|e| unsupported(&e))?;
            let program = BpfProgram::try_from(filter).map_err(|e| unsupported(&e))?;
            apply_filter_all_threads(&program).map_err(|e| unsupported(&e))?;
        }
        Ok(())
    }

    fn files_and_tcp(policy: &Policy) -> Result<(), SandboxError> {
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
        let mut system = present(SYSTEM_READ);
        if policy.app {
            system.retain(|p| *p != "/proc");
            system.extend(present(APP_PROC));
        }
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
