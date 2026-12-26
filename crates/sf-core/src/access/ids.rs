//! The ids of the directory: a prefix and a ULID (26 characters of Crockford's base 32), as the
//! ticket (C9) carries them: `per_` a person, `ses_` a session, `inv_` an invitation,
//! `mch_` a machine, `key_` one of its keys, `trs_` a service it trusts.

pub const PERSON: &str = "per_";
pub const SESSION: &str = "ses_";
pub const INVITATION: &str = "inv_";
pub const MACHINE: &str = "mch_";
pub const MACHINE_KEY: &str = "key_";
pub const MACHINE_TRUST: &str = "trs_";
pub const WEBHOOK: &str = "whk_";

/// Whether `id` is `prefix` followed by a ULID.
#[must_use]
pub fn is_id(prefix: &str, id: &str) -> bool {
    id.strip_prefix(prefix).is_some_and(is_ulid)
}

/// 26 characters of Crockford's base 32, uppercase, the first at most `7` (128 bits).
#[must_use]
pub fn is_ulid(text: &str) -> bool {
    text.len() == 26
        && text.starts_with(|c: char| c.is_ascii_digit() && c <= '7')
        && text.chars().all(|c| {
            c.is_ascii_digit() || (c.is_ascii_uppercase() && !matches!(c, 'I' | 'L' | 'O' | 'U'))
        })
}

/// The ULID of a moment and 80 random bits, given by the caller (sf-core reads neither the clock
/// nor a random source). `millis` is truncated to 48 bits.
#[must_use]
pub fn ulid(millis: u64, random: [u8; 10]) -> String {
    const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let mut value: u128 = u128::from(millis & 0xFFFF_FFFF_FFFF) << 80;
    for (i, byte) in random.iter().enumerate() {
        value |= u128::from(*byte) << (8 * (9 - i));
    }
    (0..26)
        .rev()
        .map(|i| {
            let index = usize::try_from((value >> (5 * i)) & 31).unwrap_or(0);
            ALPHABET.get(index).map_or('0', |b| char::from(*b))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_reads_ulids() {
        let id = ulid(1_797_500_000_000, [0xAB; 10]);
        assert_eq!(id.len(), 26);
        assert!(is_ulid(&id), "{id}");
        assert_eq!(ulid(0, [0; 10]), "00000000000000000000000000");
        assert_eq!(ulid(u64::MAX, [0xFF; 10]), "7ZZZZZZZZZZZZZZZZZZZZZZZZZ");
        assert!(is_id(PERSON, &format!("per_{id}")));
        assert!(!is_id(PERSON, &format!("ses_{id}")));
        assert!(!is_ulid("8ZZZZZZZZZZZZZZZZZZZZZZZZZ"));
        assert!(!is_ulid("0000000000000000000000000I"));
    }
}
