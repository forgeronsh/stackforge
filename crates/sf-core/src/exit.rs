//! The exit codes of the `stackforge` binary, the same for every command (page CLI v2).

/// How a command ended. The number is what a script or a CI reads.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Exit {
    /// The command did what it was asked.
    Done,
    /// It failed or was refused: a rule, a build, a bundle that does not verify.
    Failed,
    /// The command line itself was wrong: unknown option, missing argument.
    Usage,
    /// It waits on a person (a review, an approval). Not used before phase 2.
    Waiting,
}

impl Exit {
    /// The process exit code.
    #[must_use]
    pub const fn code(self) -> u8 {
        match self {
            Self::Done => 0,
            Self::Failed => 1,
            Self::Usage => 2,
            Self::Waiting => 3,
        }
    }

    /// The word `--json` writes in its `end` event.
    #[must_use]
    pub const fn status(self) -> &'static str {
        match self {
            Self::Done => "ok",
            Self::Failed => "fail",
            Self::Usage => "usage",
            Self::Waiting => "waiting",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Exit;

    #[test]
    fn numbers_follow_the_cli_page() {
        let codes: Vec<u8> = [Exit::Done, Exit::Failed, Exit::Usage, Exit::Waiting]
            .iter()
            .map(|e| e.code())
            .collect();
        assert_eq!(codes, vec![0, 1, 2, 3]);
        assert_eq!(Exit::Failed.status(), "fail");
    }
}
