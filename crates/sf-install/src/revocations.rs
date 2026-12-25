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
//!   one is flagged with the reason and keeps serving.
//! - A version named by a stop order, which two keys of Forgeron sign, is revoked too, and paused
//!   where it is live ([`crate::pause`]). An order holds until its lift is seen, even when it
//!   leaves the list.

use std::collections::BTreeSet;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Utc};
use serde_json::Value;
use sf_contract::revocations::{
    Revocation, RevocationKind, RevocationReason, RevocationSubject, Revocations,
};
use sf_contract::stop_lift::StopLift;
use sf_contract::stop_order::StopOrder;
use sf_contract::trust_envelope::{TrustEnvelope, TrustEnvelopePayloadType};
use sf_contract::trust_root::TrustRoot;

use crate::seal::{self, Distribution, Policy, TrustLevel, revoked_refusal, revoked_under};
use crate::{Refusal, Release};

/// A signed `kind` (a stop order, or its lift), when a `revocation` and a `review` key of `root`
/// signed it, two different ones, both good at `issued` and not revoked; `None` otherwise.
fn doubly_signed<T: serde::de::DeserializeOwned>(
    envelope: &impl serde::Serialize,
    kind: TrustEnvelopePayloadType,
    root: &TrustRoot,
    issued: impl Fn(&T) -> DateTime<Utc>,
) -> Option<T> {
    let envelope: TrustEnvelope =
        serde_json::from_value(serde_json::to_value(envelope).ok()?).ok()?;
    if envelope.payload_type != kind {
        return None;
    }
    let read: T = serde_json::from_slice(&STANDARD.decode(envelope.payload.as_str()).ok()?).ok()?;
    let at = issued(&read);
    let (_, revocation) = seal::signed_by_role(&envelope, root, "revocation", at).ok()?;
    let (_, review) = seal::signed_by_role(&envelope, root, "review", at).ok()?;
    (revocation != review).then_some(read)
}

/// The orders in force: those `held`, and those of `list`, without the ones lifted.
fn orders_of(list: &Revocations, root: &TrustRoot, held: &[StopOrder]) -> Vec<StopOrder> {
    let root = seal::without_revoked(root, &Policy::revoked_from(list));
    let mut orders = held.to_vec();
    for stop in &list.stops {
        let order = doubly_signed(
            &stop.order,
            TrustEnvelopePayloadType::ApplicationVndStackforgeStopOrderJson,
            &root,
            |o: &StopOrder| o.issued_at,
        );
        if let Some(order) = order.filter(|new| orders.iter().all(|o| o.id != new.id)) {
            orders.push(order);
        }
    }
    for lift in list.stops.iter().filter_map(|s| s.lift.as_ref()) {
        let lift = doubly_signed(
            lift,
            TrustEnvelopePayloadType::ApplicationVndStackforgeStopLiftJson,
            &root,
            |l: &StopLift| l.issued_at,
        );
        if let Some(lift) = lift {
            orders.retain(|o| *o.id != *lift.order);
        }
    }
    orders
}

/// A list as a server keeps it.
#[derive(Debug, Clone)]
pub struct Accepted {
    /// The versions the stop orders name are among its `entries`; its `stops` are read already.
    pub list: Revocations,
    /// The stop orders not lifted, their signatures checked.
    pub orders: Vec<StopOrder>,
}

/// The list `envelope` holds, when it may take the place of the one of sequence `held` (0: none
/// yet), whose orders in force were `orders`. A stop order without its two signatures is left
/// out: it never makes the list itself refused.
///
/// # Errors
/// SF6003 when it is not a signed list, SF6004 when no valid revocation key of the root signed
/// it, SF6010 when it is not newer.
pub fn accept(
    envelope: &Value,
    root: &TrustRoot,
    held: u64,
    orders: &[StopOrder],
    now: DateTime<Utc>,
) -> Result<Accepted, Refusal> {
    let not_signed = || Refusal::new("SF6003", "This is not a signed revocation list.");
    let envelope: TrustEnvelope =
        serde_json::from_value(envelope.clone()).map_err(|e| not_signed().detail(e.to_string()))?;
    if envelope.payload_type != TrustEnvelopePayloadType::ApplicationVndStackforgeRevocationsJson {
        return Err(not_signed());
    }
    let (payload, _) = seal::signed_by_role(&envelope, root, "revocation", now)?;
    let mut list: Revocations = serde_json::from_slice(&payload).map_err(|e| {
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
    let orders = orders_of(&list, root, orders);
    list.stops.clear();
    let mut bundles: BTreeSet<String> = list
        .entries
        .iter()
        .filter(|e| e.kind == RevocationKind::Bundle)
        .map(|e| e.subject.to_string())
        .collect();
    for order in &orders {
        for version in &order.versions {
            if !bundles.insert(version.digest.to_string()) {
                continue;
            }
            // The digest and the reason are of the same shape in both contracts.
            let (Ok(subject), Ok(reason)) = (
                RevocationSubject::try_from(version.digest.as_str()),
                RevocationReason::try_from(order.reason.to_string()),
            ) else {
                continue;
            };
            list.entries.push(Revocation {
                compromised_at: None,
                kind: RevocationKind::Bundle,
                reason,
                revoked_at: order.issued_at,
                subject,
            });
        }
    }
    Ok(Accepted { list, orders })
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
