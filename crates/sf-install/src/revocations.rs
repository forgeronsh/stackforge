//! Forgeron's revocation list on a server (C9): which list replaces the one held, and what it
//! takes down among the versions the server keeps. The same rules as host-core's
//! `install/revocations.ts`, case for case (`fixtures/install/revocations-parity.json`).
//!
//! - A list counts when an authority of the root with the `revocation` role signed it, and only
//!   its `sequence` says it is newer: an older one never comes back, so nothing is un-revoked by
//!   replaying it.
//! - A version that stands on something revoked no longer installs, waits or comes back, unless
//!   that is a stolen key and Forgeron's seal, or the day this server took the version, proves it
//!   older than the theft. The live
//!   one is flagged with the reason and keeps serving: C9 never takes an app away from its
//!   people.

use std::collections::BTreeSet;

use chrono::{DateTime, Utc};
use serde_json::Value;
use sf_contract::revocations::{Revocation, RevocationKind, Revocations};
use sf_contract::trust_envelope::{TrustEnvelope, TrustEnvelopePayloadType};
use sf_contract::trust_root::TrustRoot;

use crate::seal::{self, Distribution, Policy, TrustLevel, revoked_refusal, revoked_under};
use crate::{Refusal, Release};

/// The list `envelope` holds, when it may take the place of the one of sequence `held` (0: none
/// yet).
///
/// # Errors
/// SF6003 when it is not a signed list, SF6004 when no valid revocation key of the root signed
/// it, SF6010 when it is not newer.
pub fn accept(
    envelope: &Value,
    root: &TrustRoot,
    held: u64,
    now: DateTime<Utc>,
) -> Result<Revocations, Refusal> {
    let not_signed = || Refusal::new("SF6003", "This is not a signed revocation list.");
    let envelope: TrustEnvelope =
        serde_json::from_value(envelope.clone()).map_err(|e| not_signed().detail(e.to_string()))?;
    if envelope.payload_type != TrustEnvelopePayloadType::ApplicationVndStackforgeRevocationsJson {
        return Err(not_signed());
    }
    let payload = seal::signed_by_role(&envelope, root, "revocation", now)?;
    let list: Revocations = serde_json::from_slice(&payload).map_err(|e| {
        Refusal::new("SF6003", "The revocation list is malformed.").detail(e.to_string())
    })?;
    if list.sequence.get() <= held {
        return Err(Refusal::new(
            "SF6010",
            format!(
                "The revocation list {} is not newer than the one held, {held}.",
                list.sequence
            ),
        ));
    }
    Ok(list)
}

/// How long after `nextUpdate` a list still tells enough (C9): past it, the Integrity banner says
/// that what was revoked since is not known (SF6010). Nothing stops for it.
const GRACE_DAYS: i64 = 30;

/// Whether the list is too old to say what is revoked today.
#[must_use]
pub fn stale(list: &Revocations, now: DateTime<Utc>) -> bool {
    now > list.next_update + chrono::Duration::days(GRACE_DAYS)
}

/// `<kind>:<subject>` of an entry, as [`Release::relies`] names things.
#[must_use]
pub fn key_of(entry: &Revocation) -> String {
    format!("{}:{}", entry.kind, *entry.subject)
}

/// What a release stands on. One kept from before this was recorded: its bundle and its keys.
#[must_use]
pub fn relies_of(release: &Release) -> Vec<String> {
    if !release.relies.is_empty() {
        return release.relies.clone();
    }
    std::iter::once(format!("bundle:{}", release.digest))
        .chain(release.sealed_by.iter().map(|id| format!("authority:{id}")))
        .collect()
}

/// The entry that takes `release` down, if any. The bundle's own comes first.
#[must_use]
pub fn revocation_of<'a>(release: &Release, entries: &'a [Revocation]) -> Option<&'a Revocation> {
    let relies: BTreeSet<String> = relies_of(release).into_iter().collect();
    let mut first = None;
    for entry in entries.iter().filter(|e| relies.contains(&key_of(e))) {
        if entry.kind == RevocationKind::Bundle {
            return Some(entry);
        }
        first = first.or(Some(entry));
    }
    first
}

/// Whether a version the server holds may go live now (approved, or gone back to).
///
/// # Errors
/// SF6005 when something it stands on was revoked, SF7009 or SF6002 when it needs the developer
/// mode, SF6009 when it expired.
pub fn still_good(release: &Release, policy: &Policy, now: DateTime<Utc>) -> Result<(), Refusal> {
    let date = |at: &str| {
        DateTime::parse_from_rfc3339(at)
            .ok()
            .map(|at| at.with_timezone(&Utc))
    };
    let relies = relies_of(release);
    let built_at = release.built_at.as_deref().and_then(date);
    if let Some(gone) = revoked_under(&relies, policy, built_at, date(&release.received_at)) {
        return Err(revoked_refusal(gone));
    }
    let development = release.distribution == Distribution::Development;
    if (development || release.distribution == Distribution::Unverified) && !policy.developer_mode {
        return Err(Refusal::new(
            if development { "SF7009" } else { "SF6002" },
            format!(
                "{} runs only in developer mode, which is off.",
                release.version
            ),
        ));
    }
    let ended = |at: &String| DateTime::parse_from_rfc3339(at).map_or(true, |at| at <= now);
    if development && release.expires_at.as_ref().is_none_or(ended) {
        return Err(Refusal::new(
            "SF6009",
            "The development version has expired.",
        ));
    }
    Ok(())
}

/// The level a release shows now: a Partner approval that ended, or was revoked with its key,
/// leaves a Developer app (SF6017), whose version stays.
#[must_use]
pub fn shown_level(
    release: &Release,
    revoked: &BTreeSet<String>,
    now: DateTime<Utc>,
) -> (TrustLevel, Option<String>) {
    let kept = (release.trust_level, release.trust_note.clone());
    let Some(partner) = &release.partner else {
        return kept;
    };
    if release.trust_level != TrustLevel::Partner {
        return kept;
    }
    let ended = DateTime::parse_from_rfc3339(&partner.expires_at).map_or(true, |at| at <= now)
        || revoked.contains(&format!("partner-approval:{}", partner.approval))
        || revoked.contains(&format!("authority:{}", partner.by));
    if ended {
        (TrustLevel::Developer, Some("SF6017".to_owned()))
    } else {
        kept
    }
}
