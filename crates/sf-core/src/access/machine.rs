//! The keys of machines: programs that call an app's API in their own name. A key is
//! `sfk_<43 characters><6 characters>`: 256 random bits, then a CRC-32 of them, both in base 62.
//! The prefix lets a scanner find one left in a repository; the checksum lets it, and the front
//! door, tell a key from any other text without asking anyone. The same as `machine.ts` of
//! host-core.

pub const KEY_PREFIX: &str = "sfk_";
const RANDOM: usize = 43;
const CHECKSUM: usize = 6;

/// What an Organization keeps at most.
pub const MACHINES_MAX: usize = 200;
pub const KEYS_PER_MACHINE: usize = 10;
pub const TRUSTS_PER_MACHINE: usize = 20;
/// How long a key given for the token of a trusted service works, in seconds.
pub const PASS_SECONDS: i64 = 60 * 60;
/// How long a key lives, in days: unless said otherwise, and at most (`KEY_DAYS`).
pub const KEY_DAYS: u32 = 365;
pub const KEY_DAYS_MAX: u32 = 3 * 365;

const ALPHABET: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/// A number of big-endian bytes in base 62, on `length` digits.
fn base62(mut number: Vec<u8>, length: usize) -> String {
    let mut digits: Vec<char> = (0..length)
        .map(|_| {
            let mut rest = 0_usize;
            for byte in &mut number {
                let value = rest * 256 + usize::from(*byte);
                *byte = u8::try_from(value / 62).unwrap_or(u8::MAX);
                rest = value % 62;
            }
            ALPHABET.get(rest).map_or('0', |b| char::from(*b))
        })
        .collect();
    digits.reverse();
    digits.into_iter().collect()
}

/// CRC-32 (IEEE), as zip and PNG have it.
fn crc32(text: &str) -> u32 {
    let mut crc = u32::MAX;
    for byte in text.bytes() {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            crc = (crc >> 1) ^ if crc & 1 == 1 { 0xEDB8_8320 } else { 0 };
        }
    }
    !crc
}

fn checksum(body: &str) -> String {
    base62(crc32(body).to_be_bytes().to_vec(), CHECKSUM)
}

/// The key of 32 random bytes, given by the caller.
#[must_use]
pub fn machine_key(random: [u8; 32]) -> String {
    let body = base62(random.to_vec(), RANDOM);
    let check = checksum(&body);
    format!("{KEY_PREFIX}{body}{check}")
}

/// Whether a text is written as a key is; not whether anyone holds it.
#[must_use]
pub fn is_machine_key(text: &str) -> bool {
    text.strip_prefix(KEY_PREFIX)
        .filter(|rest| {
            rest.len() == RANDOM + CHECKSUM && rest.bytes().all(|b| b.is_ascii_alphanumeric())
        })
        .and_then(|rest| rest.split_at_checked(RANDOM))
        .is_some_and(|(body, check)| checksum(body) == check)
}

/// What a list shows of a key, to tell it from another.
#[must_use]
pub fn key_hint(key: &str) -> String {
    let shown: String = key.chars().take(KEY_PREFIX.len() + 4).collect();
    format!("{shown}…")
}

/// The key of an `Authorization` header; `None` when it carries something else.
#[must_use]
pub fn bearer_key(authorization: &str) -> Option<&str> {
    let (scheme, token) = authorization.split_once(' ')?;
    let token = token.trim_start_matches(' ');
    (scheme.eq_ignore_ascii_case("bearer")
        && token.starts_with(KEY_PREFIX)
        && !token.contains(char::is_whitespace))
    .then_some(token)
}

/// The name of a machine: lower case letters, digits and dashes, 2 to 40 long.
#[must_use]
pub fn is_machine_name(name: &str) -> bool {
    (2..=40).contains(&name.len())
        && name.starts_with(|c: char| c.is_ascii_lowercase())
        && name
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_is_the_one_typescript_makes() {
        let zero = machine_key([0; 32]);
        assert_eq!(zero, format!("sfk_{}2CZclj", "0".repeat(43)));
        let full = machine_key([0xFF; 32]);
        assert!(full.ends_with("3sRzl1") && full.len() == 53, "{full}");
        assert!(is_machine_key(&zero) && is_machine_key(&full));
        assert_eq!(key_hint(&zero), "sfk_0000…");
    }

    #[test]
    fn a_mistyped_key_is_known_without_asking() {
        let key = machine_key([7; 32]);
        let mut wrong = key.clone();
        wrong.replace_range(4..5, if key.get(4..5) == Some("a") { "b" } else { "a" });
        for text in [&wrong, "", "sfk_", &key[..52], &format!("{key}0")] {
            assert!(!is_machine_key(text), "{text}");
        }
    }

    #[test]
    fn a_header_gives_its_key_only() {
        assert_eq!(bearer_key("Bearer sfk_x"), Some("sfk_x"));
        assert_eq!(bearer_key("bearer  sfk_x"), Some("sfk_x"));
        for other in ["Bearer abc", "Basic sfk_x", "sfk_x", "", "Bearer sfk_x y"] {
            assert_eq!(bearer_key(other), None, "{other}");
        }
    }

    #[test]
    fn names() {
        assert!(is_machine_name("nightly-export"));
        for wrong in ["a", "Nightly", "1st", "a b", &"a".repeat(41)] {
            assert!(!is_machine_name(wrong), "{wrong}");
        }
    }
}
