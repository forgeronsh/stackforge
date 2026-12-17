//! The domain of Stackforge: projects, phases, error codes. No I/O.

/// The version of Stackforge this build carries.
#[must_use]
pub const fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[cfg(test)]
mod tests {
    use super::version;

    #[test]
    fn carries_the_package_version() {
        assert_eq!(version(), "0.0.0");
    }
}
