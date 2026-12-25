//! The proof of work a visitor gives with an action open to anyone: about a second of computing in
//! their browser, that a person does not see and a robot pays for each call. The same challenges
//! as the cloud's door (`proof.ts`), where the choices are told.

use std::collections::HashMap;

use hmac::{Hmac, KeyInit as _, Mac as _};
use sha2::Sha256;

const ROUNDS: u32 = 5000;
const SECONDS: i64 = 5 * 60;
/// The number to find is under it: half as many tries, on average.
pub(crate) const MAX: u32 = 2000;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// PBKDF2-HMAC-SHA256 of `answer`, one block of 32 bytes.
fn derive(salt: &str, answer: &str) -> String {
    // HMAC pads a short key with zeros to its block: an answer has 9 digits at most.
    let mut block = [0_u8; 64];
    for (to, from) in block.iter_mut().zip(answer.bytes()) {
        *to = from;
    }
    let keyed = <Hmac<Sha256>>::new(&block.into());
    let mut mac = keyed.clone();
    mac.update(salt.as_bytes());
    mac.update(&1_u32.to_be_bytes());
    let mut round = mac.finalize().into_bytes();
    let mut derived = round;
    for _ in 1..ROUNDS {
        let mut mac = keyed.clone();
        mac.update(&round);
        round = mac.finalize().into_bytes();
        for (to, from) in derived.iter_mut().zip(round.iter()) {
            *to ^= from;
        }
    }
    hex(&derived)
}

/// The challenges already answered, with their end, until it is past.
#[derive(Debug, Default)]
pub(crate) struct Used(HashMap<String, i64>);

/// A challenge to answer before `action` runs, signed with `mac`: the number is under `max`.
pub(crate) fn challenge(
    mut mac: Hmac<Sha256>,
    action: &str,
    now: i64,
    max: u32,
) -> Result<String, getrandom::Error> {
    let mut salt = [0_u8; 16];
    getrandom::fill(&mut salt)?;
    let salt = hex(&salt);
    let answer = getrandom::u32()? % max.max(1);
    let target = derive(&salt, &answer.to_string());
    let told = format!("{}.{max}.{salt}.{target}", now + SECONDS);
    mac.update(format!("proof|{action}|{told}").as_bytes());
    Ok(format!("{told}.{}", hex(&mac.finalize().into_bytes())))
}

/// Whether `given` answers a challenge for `action`, still open and answered for the first time.
pub(crate) fn answers(
    mut mac: Hmac<Sha256>,
    action: &str,
    now: i64,
    given: &str,
    used: &mut Used,
) -> bool {
    let mut parts = given.rsplitn(3, '.');
    let (Some(answer), Some(signature), Some(told)) = (parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    if answer.is_empty() || answer.len() > 9 || !answer.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let signature: Option<Vec<u8>> = signature
        .as_bytes()
        .chunks(2)
        .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).ok()?, 16).ok())
        .collect();
    mac.update(format!("proof|{action}|{told}").as_bytes());
    if signature.is_none_or(|signature| mac.verify_slice(&signature).is_err()) {
        return false;
    }
    let mut told = told.split('.');
    let (Some(end), Some(_), Some(salt), Some(target)) =
        (told.next(), told.next(), told.next(), told.next())
    else {
        return false;
    };
    let end = end.parse::<i64>().unwrap_or_default();
    if end < now || derive(salt, answer) != target {
        return false;
    }
    used.0.retain(|_, end| *end >= now);
    used.0.insert(salt.to_owned(), end).is_none()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mac() -> Hmac<Sha256> {
        <Hmac<Sha256>>::new(&[7; 64].into())
    }

    fn solve(challenge: &str) -> String {
        let parts: Vec<&str> = challenge.split('.').collect();
        let answer = (0..20).find(|n| derive(parts[2], &n.to_string()) == parts[3]);
        format!("{challenge}.{}", answer.unwrap())
    }

    #[test]
    fn derives_what_webcrypto_does() {
        // crypto.subtle.deriveBits, PBKDF2 SHA-256, 5,000 rounds, as `proof.ts` calls it.
        assert_eq!(
            derive("salt", "42"),
            "66ffa5eebc5cfcc8e481d58ce68dab09c8c434ac73b620a23e165fe4b74ea800"
        );
    }

    #[test]
    fn an_answer_is_good_once_for_its_action_and_five_minutes() {
        let mut used = Used::default();
        let given = solve(&challenge(mac(), "site.send", 1000, 20).unwrap());
        let mut check =
            |action: &str, now: i64, given: &str| answers(mac(), action, now, given, &mut used);
        assert!(!check("site.other", 1000, &given));
        assert!(!check("site.send", 1301, &given));
        assert!(!check("site.send", 1000, &format!("{given}0")));
        assert!(!check("site.send", 1000, "1.2.3"));
        assert!(check("site.send", 1300, &given));
        assert!(!check("site.send", 1300, &given));
        // Written by hand, with an answer known in advance.
        let forged = format!(
            "9999.20.salt.{}.{}.42",
            derive("salt", "42"),
            "0".repeat(64)
        );
        assert!(!check("site.send", 1000, &forged));
    }
}
