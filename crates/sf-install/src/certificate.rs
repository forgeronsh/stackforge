//! Reads and checks the Identity certificate behind a publisher's seal (C9): an X.509 v3
//! certificate, Ed25519, issued by an `identity-ca` of the trust root to a developer's device,
//! with the canonical JSON of the Identity in one extension. The same profile as
//! `packages/contracts/src/trust/certificate.ts`, which issues it; the shared cases are in
//! `fixtures/install/seal-parity.json`.
//!
//! Only this profile is read, with definite DER lengths: anything else is not a certificate of
//! ours, and gives `None`.

use chrono::{DateTime, NaiveDateTime, Utc};
use ed25519_dalek::{Signature, VerifyingKey};
use sf_contract::identity::Identity;

const SEQUENCE: u8 = 0x30;
const BIT_STRING: u8 = 0x03;
const OCTET_STRING: u8 = 0x04;
const OID: u8 = 0x06;
const UTF8_STRING: u8 = 0x0c;
const UTC_TIME: u8 = 0x17;
const GENERALIZED_TIME: u8 = 0x18;
const VERSION: u8 = 0xa0;
const EXTENSIONS: u8 = 0xa3;

/// 1.3.101.112, Ed25519 (RFC 8410).
const ED25519: &[u8] = &[0x2b, 0x65, 0x70];
/// 2.5.4.3, the common name.
const COMMON_NAME: &[u8] = &[0x55, 0x04, 0x03];
/// 2.25.108279733116470311140892503487406615337, the Identity (`IDENTITY_EXTENSION_OID`).
const IDENTITY: &[u8] = &[
    0x69, 0x81, 0xa2, 0xf5, 0xf5, 0xc1, 0x91, 0x89, 0xc2, 0x92, 0xdd, 0xae, 0xee, 0xed, 0xe2, 0x86,
    0xa5, 0xec, 0xd6, 0x29,
];

/// One DER element: its tag, its content, and all its bytes (what a signature covers).
#[derive(Clone, Copy)]
struct Element<'a> {
    tag: u8,
    content: &'a [u8],
    raw: &'a [u8],
}

impl<'a> Element<'a> {
    /// The element at the start of `bytes`, and what follows it.
    fn first(bytes: &'a [u8]) -> Option<(Self, &'a [u8])> {
        let (&tag, rest) = bytes.split_first()?;
        if tag & 0x1f == 0x1f {
            return None;
        }
        let (&short, mut rest) = rest.split_first()?;
        let mut length = usize::from(short);
        if short & 0x80 != 0 {
            let count = usize::from(short & 0x7f);
            if count == 0 || count > 4 {
                return None;
            }
            let digits = rest.get(..count)?;
            rest = rest.get(count..)?;
            length = digits.iter().fold(0, |n, d| (n << 8) | usize::from(*d));
            // DER: the shortest form only.
            if length < 0x80 || (count > 1 && digits.first() == Some(&0)) {
                return None;
            }
        }
        let content = rest.get(..length)?;
        let after = rest.get(length..)?;
        let raw = bytes.get(..bytes.len().checked_sub(after.len())?)?;
        Some((Self { tag, content, raw }, after))
    }

    /// The one element `bytes` holds, nothing after it.
    fn only(bytes: &'a [u8], tag: u8) -> Option<Self> {
        let (element, after) = Self::first(bytes)?;
        (after.is_empty() && element.tag == tag).then_some(element)
    }

    fn children(&self) -> Option<Vec<Self>> {
        let mut out = Vec::new();
        let mut rest = self.content;
        while !rest.is_empty() {
            let (element, after) = Self::first(rest)?;
            out.push(element);
            rest = after;
        }
        Some(out)
    }

    /// The bytes of a BIT STRING with no unused bits.
    fn bits(&self) -> Option<&'a [u8]> {
        if self.tag != BIT_STRING {
            return None;
        }
        self.content.strip_prefix(&[0])
    }

    /// Whether this AlgorithmIdentifier is Ed25519.
    fn is_ed25519(&self) -> bool {
        self.children()
            .and_then(|c| c.first().copied())
            .is_some_and(|oid| oid.tag == OID && oid.content == ED25519)
    }

    fn time(&self) -> Option<DateTime<Utc>> {
        let text = std::str::from_utf8(self.content).ok()?;
        let full = match self.tag {
            UTC_TIME if text.len() == 13 => {
                let year: u8 = text.get(..2)?.parse().ok()?;
                format!("{}{text}", if year < 50 { "20" } else { "19" })
            }
            GENERALIZED_TIME if text.len() == 15 => text.to_owned(),
            _ => return None,
        };
        NaiveDateTime::parse_from_str(&full, "%Y%m%d%H%M%SZ")
            .ok()
            .map(|t| t.and_utc())
    }
}

fn common_name(name: &Element<'_>) -> Option<String> {
    for rdn in name.children()? {
        for attribute in rdn.children()? {
            if let [kind, value] = attribute.children()?.as_slice()
                && kind.content == COMMON_NAME
            {
                return std::str::from_utf8(value.content).ok().map(str::to_owned);
            }
        }
    }
    None
}

/// An Identity certificate, read: nothing is trusted yet.
pub(crate) struct IdentityCertificate {
    pub identity: Identity,
    /// Hex, as a revocation names it.
    pub serial: String,
    /// The id of the authority that says it issued it.
    pub issuer: String,
    pub not_before: DateTime<Utc>,
    pub not_after: DateTime<Utc>,
    /// The key of the device.
    pub key: VerifyingKey,
    tbs: Vec<u8>,
    signature: Signature,
}

impl IdentityCertificate {
    /// Reads a certificate of this profile; `None` when it is not one.
    pub fn read(der: &[u8]) -> Option<Self> {
        let parts = Element::only(der, SEQUENCE)?.children()?;
        let [tbs, algorithm, signature] = parts.as_slice() else {
            return None;
        };
        let fields = tbs.children()?;
        let [
            version,
            serial,
            inner_algorithm,
            issuer,
            validity,
            _subject,
            spki,
            extensions,
        ] = fields.as_slice()
        else {
            return None;
        };
        if version.tag != VERSION
            || extensions.tag != EXTENSIONS
            || !algorithm.is_ed25519()
            || !inner_algorithm.is_ed25519()
        {
            return None;
        }
        let key_parts = spki.children()?;
        let [key_algorithm, key_bits] = key_parts.as_slice() else {
            return None;
        };
        if !key_algorithm.is_ed25519() {
            return None;
        }
        let key = VerifyingKey::from_bytes(key_bits.bits()?.try_into().ok()?).ok()?;
        let dates = validity.children()?;
        let [from, until] = dates.as_slice() else {
            return None;
        };
        let (not_before, not_after) = (from.time()?, until.time()?);
        let identity = Self::identity(extensions)?;
        // The Identity says the same validity as the certificate, to the second.
        if identity.issued_at.timestamp() != not_before.timestamp()
            || identity.expires_at.timestamp() != not_after.timestamp()
        {
            return None;
        }
        Some(Self {
            identity,
            serial: serial.content.iter().map(|b| format!("{b:02x}")).collect(),
            issuer: common_name(issuer)?,
            not_before,
            not_after,
            key,
            tbs: tbs.raw.to_vec(),
            signature: Signature::from_slice(signature.bits()?).ok()?,
        })
    }

    fn identity(extensions: &Element<'_>) -> Option<Identity> {
        let mut found = None;
        for extension in extensions.children()?.first()?.children()? {
            let parts = extension.children()?;
            let (id, value) = (parts.first()?, parts.last()?);
            if value.tag != OCTET_STRING {
                return None;
            }
            if id.tag == OID && id.content == IDENTITY {
                let json = Element::only(value.content, UTF8_STRING)?;
                found = Some(serde_json::from_slice(json.content).ok()?);
            }
        }
        found
    }

    /// Whether `issuer` signed it.
    pub fn signed_by(&self, issuer: &VerifyingKey) -> bool {
        issuer.verify_strict(&self.tbs, &self.signature).is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_whole_der() {
        for bytes in [
            &[][..],
            &[0x30],
            &[0x30, 0x80],
            &[0x30, 0x81, 0x01, 0x00],
            &[0x30, 0x05, 0x00],
            &[0x30, 0x84, 0xff, 0xff, 0xff, 0xff],
        ] {
            assert!(Element::first(bytes).is_none(), "{bytes:?}");
            assert!(IdentityCertificate::read(bytes).is_none());
        }
        assert!(Element::only(&[0x30, 0x00, 0x00], SEQUENCE).is_none());
    }

    #[test]
    fn reads_the_two_time_forms() {
        let at = |tag, text: &'static str| {
            Element {
                tag,
                content: text.as_bytes(),
                raw: &[],
            }
            .time()
            .map(|t| t.to_rfc3339())
        };
        assert_eq!(
            at(UTC_TIME, "261217120000Z").as_deref(),
            Some("2026-12-17T12:00:00+00:00")
        );
        assert_eq!(
            at(GENERALIZED_TIME, "20501217120000Z").as_deref(),
            Some("2050-12-17T12:00:00+00:00")
        );
        assert_eq!(at(UTC_TIME, "2612171200Z"), None);
    }
}
