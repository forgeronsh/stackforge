//! The codes the CLI emits. Each is in the registry (`packages/contracts/src/diagnostics/
//! codes.ts`) with the same title: a test reads the registry and checks it.

/// No Stackforge project in this folder or above it.
pub const NO_PROJECT: &str = "SF0001";
/// Unknown command, option or argument.
pub const USAGE: &str = "SF0002";
/// The folder for the new project is not empty.
pub const FOLDER_NOT_EMPTY: &str = "SF0003";
/// The name cannot name an app.
pub const BAD_NAME: &str = "SF0004";
/// A question needs an answer and there is no terminal to ask it.
pub const NEEDS_ANSWER: &str = "SF0005";
/// Unknown template.
pub const UNKNOWN_TEMPLATE: &str = "SF0006";
/// Bun is not found.
pub const NO_RUNTIME: &str = "SF0007";
/// The project's dependencies are not installed.
pub const NOT_INSTALLED: &str = "SF0008";
/// Installing the dependencies failed.
pub const INSTALL_FAILED: &str = "SF0009";
/// The Stackforge packages to install are not found.
pub const NO_PACKAGES: &str = "SF0010";
/// A file cannot be read or written.
pub const IO: &str = "SF0011";
/// The Local Runtime could not start.
pub const RUNTIME_FAILED: &str = "SF0012";
/// This computer is not signed in to Forgeron Cloud.
pub const NOT_SIGNED_IN: &str = "SF0013";
/// Forgeron Cloud cannot be reached.
pub const CLOUD_UNREACHABLE: &str = "SF0014";
/// Forgeron Cloud refused to sign this computer in, or to renew its Identity.
pub const CLOUD_REFUSED: &str = "SF0015";
/// This system cannot confine the build: no Landlock, or too old.
pub const NO_SANDBOX: &str = "SF0017";
/// The project has no lockfile: a deploy installs exactly it.
pub const NO_LOCKFILE: &str = "SF0018";
/// No Organization to deploy to, or several and none named.
pub const NO_ORGANIZATION: &str = "SF0019";
/// `stackforge dev` does not run on the project, or refused what was asked.
pub const NO_DEV: &str = "SF0020";
/// The mail of `stackforge mail test` did not leave.
pub const MAIL_STOPPED: &str = "SF0021";
/// The message of `stackforge chat test` was not posted.
pub const CHAT_STOPPED: &str = "SF0022";
/// The message of `stackforge sms test` did not leave.
pub const SMS_STOPPED: &str = "SF0023";
/// A file listed for the deploy was never uploaded (C7): the CLI uploads it and starts again.
pub const NOT_UPLOADED: &str = "SF7003";
/// A destructive migration needs the developer's confirmation (C7).
pub const CONFIRM_MIGRATIONS: &str = "SF7006";
/// The version asks for more access: an admin must approve it (C7).
pub const NEEDS_APPROVAL: &str = "SF7007";
/// Rolling back needs restoring the data from before a migration (C7).
pub const ROLLBACK_RESTORE: &str = "SF7008";
/// The source is larger than a deploy allows (C7).
pub const SOURCE_TOO_LARGE: &str = "SF7011";
/// The written bundle does not match its bundle.json (the build worker's code too).
pub const BUNDLE_MISMATCH: &str = "SF2003";
/// A definition read in the code was not found when the app ran (D4 comparison).
pub const ONLY_STATIC: &str = "SF3002";
/// A definition found when the app ran is not readable in the code (D4 comparison).
pub const ONLY_RUNTIME: &str = "SF3003";
/// The bundle has no seal this server trusts (C9).
pub const NO_TRUSTED_SEAL: &str = "SF6002";
/// The statement to seal is not of the bundle this computer built (C9).
pub const OTHER_STATEMENT: &str = "SF6003";
/// The trust root is older than the one already known, or expired (C9).
pub const OLD_TRUST_ROOT: &str = "SF6011";
/// An audit export does not verify: its chain, head or signature (C9, Integrity).
pub const AUDIT_BROKEN: &str = "SF6014";
/// The build worker stopped or could not start.
pub const WORKER_STOPPED: &str = "SF5010";
/// Stackforge failed: a bug.
pub const BUG: &str = "SF9001";

/// Every code above, with the title it must have in the registry.
#[cfg(test)]
pub const TITLES: &[(&str, &str)] = &[
    (
        NO_PROJECT,
        "No Stackforge project (app.ts and package.json) in this folder or above it",
    ),
    (USAGE, "Unknown command, option or argument"),
    (
        FOLDER_NOT_EMPTY,
        "The folder for the new project is not empty",
    ),
    (BAD_NAME, "The name cannot name an app"),
    (
        NEEDS_ANSWER,
        "A question needs an answer and there is no terminal to ask it",
    ),
    (UNKNOWN_TEMPLATE, "Unknown template"),
    (NO_RUNTIME, "Bun is not found"),
    (
        NOT_INSTALLED,
        "The project's dependencies are not installed",
    ),
    (INSTALL_FAILED, "Installing the dependencies failed"),
    (
        NO_PACKAGES,
        "The Stackforge packages to install are not found",
    ),
    (IO, "A file cannot be read or written"),
    (RUNTIME_FAILED, "The Local Runtime could not start"),
    (
        NOT_SIGNED_IN,
        "This computer is not signed in to Forgeron Cloud",
    ),
    (CLOUD_UNREACHABLE, "Forgeron Cloud cannot be reached"),
    (
        CLOUD_REFUSED,
        "Forgeron Cloud refused to sign this computer in or to renew its Identity",
    ),
    (
        BUNDLE_MISMATCH,
        "The written bundle does not match its bundle.json",
    ),
    (
        ONLY_STATIC,
        "A definition read in the code was not found when the app ran",
    ),
    (
        ONLY_RUNTIME,
        "A definition found when the app ran is not readable in the code",
    ),
    (
        WORKER_STOPPED,
        "The build worker stopped or could not start",
    ),
    (OTHER_STATEMENT, "A seal does not match the bundle"),
    (NO_TRUSTED_SEAL, "The bundle has no seal this server trusts"),
    (
        OLD_TRUST_ROOT,
        "The trust root is older than the one already known",
    ),
    (AUDIT_BROKEN, "The audit log chain is broken"),
    (NO_LOCKFILE, "The project has no lockfile to deploy"),
    (NO_ORGANIZATION, "No Organization to deploy to"),
    (MAIL_STOPPED, "The test mail of an app did not leave"),
    (CHAT_STOPPED, "A chat channel did not take the test message"),
    (SMS_STOPPED, "The test text message did not leave"),
    (
        NOT_UPLOADED,
        "A file listed for the deploy was never uploaded",
    ),
    (
        CONFIRM_MIGRATIONS,
        "A destructive migration needs your confirmation",
    ),
    (
        NEEDS_APPROVAL,
        "The version asks for more access: an admin must approve it",
    ),
    (
        ROLLBACK_RESTORE,
        "Rolling back needs restoring the data from before a migration",
    ),
    (
        SOURCE_TOO_LARGE,
        "The source is larger than a deploy allows",
    ),
    (BUG, "Stackforge failed: this is a bug"),
];

#[cfg(test)]
mod tests {
    use super::TITLES;

    /// The registry is the TypeScript file: every code the CLI emits is there, same title.
    #[test]
    fn every_code_is_in_the_registry_with_its_title() {
        let registry = std::fs::read_to_string(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../packages/contracts/src/diagnostics/codes.ts"
        ))
        .unwrap();
        let flat: String = registry.split_whitespace().collect::<Vec<_>>().join(" ");
        for (code, title) in TITLES {
            let entry = flat
                .split(&format!("{code}: {{"))
                .nth(1)
                .unwrap_or_else(|| panic!("{code} is not in codes.ts"));
            let title_json = serde_json::to_string(title).unwrap();
            assert!(
                entry
                    .split('}')
                    .next()
                    .unwrap()
                    .contains(&format!("title: {title_json}")),
                "{code} has another title in codes.ts than {title_json}"
            );
        }
    }

    /// Every SF code written in the CLI's source is one of the constants above.
    #[test]
    fn the_source_writes_no_stray_code() {
        let known: Vec<&str> = TITLES.iter().map(|(c, _)| *c).collect();
        let dir = concat!(env!("CARGO_MANIFEST_DIR"), "/src");
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.file_name().unwrap() == "codes.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            for (i, _) in text.match_indices("\"SF") {
                let code = &text[i + 1..i + 7];
                assert!(
                    known.contains(&code),
                    "{} writes {code}: use a constant of codes.rs",
                    path.display()
                );
            }
        }
    }
}
