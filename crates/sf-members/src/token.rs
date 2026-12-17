//! Secrets handed out once: session tokens, invitation tokens, handshake codes.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};

/// 256 random bits, URL-safe base64 (43 characters): what a cookie or a link carries.
///
/// # Errors
/// When the system has no randomness to give.
pub fn new_token() -> Result<String, getrandom::Error> {
    let mut bytes = [0_u8; 32];
    getrandom::fill(&mut bytes)?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

/// What the store keeps of a token: its sha256, hex.
#[must_use]
pub fn fingerprint(token: &str) -> String {
    Sha256::digest(token.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// A new id: `prefix` and a ULID of `now` (seconds) and 80 random bits.
pub(crate) fn new_id(prefix: &str, now: i64) -> Result<String, getrandom::Error> {
    let mut random = [0_u8; 10];
    getrandom::fill(&mut random)?;
    let millis = u64::try_from(now).unwrap_or(0).saturating_mul(1000);
    Ok(format!(
        "{prefix}{}",
        sf_core::access::ids::ulid(millis, random)
    ))
}

/// A sign-in code for a mail: six digits, easy to type from a phone.
pub(crate) fn new_code() -> Result<String, getrandom::Error> {
    let mut bytes = [0_u8; 4];
    getrandom::fill(&mut bytes)?;
    Ok(format!("{:06}", u32::from_le_bytes(bytes) % 1_000_000))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_are_long_random_and_kept_as_fingerprints() {
        let a = new_token().unwrap();
        let b = new_token().unwrap();
        assert_eq!(a.len(), 43);
        assert_ne!(a, b);
        assert_eq!(fingerprint("abc").len(), 64);
        assert_ne!(fingerprint(&a), a);
        assert!(sf_core::access::ids::is_id(
            "per_",
            &new_id("per_", 1_797_500_000).unwrap()
        ));
        assert_eq!(new_code().unwrap().len(), 6);
    }
}
