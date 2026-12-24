//! `stackforge sandbox --read <path> --write <path> -- <program>`: confines itself (sf-sandbox),
//! then becomes the program, which inherits the confinement with every process it starts. The
//! cloud builder runs `stackforge build` this way, and a server its apps (`--app`); it is not a
//! command for people.

use sf_core::exit::Exit;
use sf_diagnostics::Finding;

use crate::cli::SandboxArgs;
use crate::codes;
use crate::failure::Failure;

pub fn run(args: &SandboxArgs) -> Result<Exit, Failure> {
    let policy = sf_sandbox::Policy {
        read: args.read.clone(),
        write: args.write.clone(),
        app: args.app,
    };
    sf_sandbox::confine(&policy).map_err(|error| {
        Failure::new(
            Finding::error(codes::NO_SANDBOX, error.to_string())
                .help("use Linux 6.7 or later with Landlock on (it is in the default kernels)"),
        )
    })?;
    let (program, rest) = args
        .command
        .split_first()
        .ok_or_else(|| Failure::new(Finding::error(codes::IO, "No program to run.")))?;
    exec(program, rest)
}

#[cfg(unix)]
fn exec(program: &str, args: &[String]) -> Result<Exit, Failure> {
    use std::os::unix::process::CommandExt as _;
    // Only returns when the program could not start.
    let error = std::process::Command::new(program).args(args).exec();
    Err(Failure::new(Finding::error(
        codes::IO,
        format!("{program} cannot start: {error}"),
    )))
}

#[cfg(not(unix))]
fn exec(program: &str, _args: &[String]) -> Result<Exit, Failure> {
    Err(Failure::new(Finding::error(
        codes::NO_SANDBOX,
        format!("{program} cannot run confined on this system"),
    )))
}
