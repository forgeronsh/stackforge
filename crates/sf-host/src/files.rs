//! The limits an app declares for its files (`resources.blob` of the manifest): the largest file
//! and the accepted media types. The same rules as host-core's `files.ts`, so that the Local
//! Runtime refuses what Forgeron Cloud refuses.

use sf_core::host::{ErrorKind, HostError};

/// The size and the types of files the app accepts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileLimits {
    pub max_bytes: u64,
    /// Lowercase: `application/pdf`, `image/*`, `*/*`.
    pub types: Vec<String>,
}

impl FileLimits {
    /// `maxSize` like `25MB` (binary units) and the accepted types, or `None` when the size
    /// cannot be read.
    #[must_use]
    pub fn parse(max_size: &str, types: &[String]) -> Option<Self> {
        Some(Self {
            max_bytes: parse_size(max_size)?,
            types: types.iter().map(|t| t.to_lowercase()).collect(),
        })
    }

    /// Refuses a file over the size, or of a type the app did not declare.
    ///
    /// # Errors
    /// `too_large` or `constraint_failed`.
    pub fn check(&self, size: usize, content_type: Option<&str>) -> Result<(), HostError> {
        if u64::try_from(size).unwrap_or(u64::MAX) > self.max_bytes {
            return Err(HostError::new(
                ErrorKind::TooLarge,
                format!(
                    "This file is {size} bytes: the app accepts at most {} bytes.",
                    self.max_bytes
                ),
            ));
        }
        if !self.accepts(content_type) {
            return Err(HostError::new(
                ErrorKind::ConstraintFailed,
                format!(
                    "The file type `{}` is not accepted by this app.",
                    content_type.unwrap_or("application/octet-stream")
                ),
            ));
        }
        Ok(())
    }

    fn accepts(&self, content_type: Option<&str>) -> bool {
        let raw = content_type.unwrap_or("application/octet-stream");
        let media = raw
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_lowercase();
        if media.is_empty() {
            return false;
        }
        self.types.iter().any(|accepted| {
            if accepted == "*" || accepted == "*/*" {
                return true;
            }
            accepted
                .strip_suffix('*')
                .filter(|stem| stem.ends_with('/'))
                .map_or(*accepted == media, |stem| media.starts_with(stem))
        })
    }
}

/// The bytes a base64 text decodes to, without decoding it.
pub(crate) fn decoded_len(base64: &str) -> usize {
    let padding = base64.bytes().rev().take_while(|b| *b == b'=').count();
    (base64.len() / 4 * 3).saturating_sub(padding)
}

fn parse_size(size: &str) -> Option<u64> {
    let digits = size.trim_end_matches(|c: char| c.is_ascii_alphabetic());
    let unit = size.strip_prefix(digits)?;
    if digits.starts_with('0') {
        return None;
    }
    let factor: u64 = match unit {
        "KB" => 1024,
        "MB" => 1024 * 1024,
        "GB" => 1024 * 1024 * 1024,
        _ => return None,
    };
    digits.parse::<u64>().ok()?.checked_mul(factor)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn limits() -> FileLimits {
        FileLimits::parse(
            "10KB",
            &["image/*".to_owned(), "Application/PDF".to_owned()],
        )
        .unwrap()
    }

    #[test]
    fn counts_decoded_bytes() {
        assert_eq!(decoded_len("SGk="), 2);
        assert_eq!(decoded_len("SGVs"), 3);
        assert_eq!(decoded_len(""), 0);
    }

    #[test]
    fn reads_sizes() {
        assert_eq!(parse_size("25MB"), Some(25 * 1024 * 1024));
        assert_eq!(parse_size("2GB"), Some(2 * 1024 * 1024 * 1024));
        for bad in ["0MB", "25", "25mb", "1.5MB", "", "MB"] {
            assert_eq!(parse_size(bad), None, "{bad}");
        }
    }

    #[test]
    fn refuses_a_big_file_and_a_foreign_type() {
        let l = limits();
        assert!(l.check(10 * 1024, Some("application/pdf")).is_ok());
        assert_eq!(
            l.check(10 * 1024 + 1, Some("application/pdf"))
                .unwrap_err()
                .kind,
            ErrorKind::TooLarge
        );
        assert_eq!(
            l.check(1, Some("text/plain")).unwrap_err().kind,
            ErrorKind::ConstraintFailed
        );
        assert!(l.check(1, Some("IMAGE/PNG; charset=binary")).is_ok());
        assert!(l.check(1, None).is_err());
    }
}
