//! Checks a bundle's seals against the server's trust root, offline (C9, « Vérifier une version
//! à l'installation »), in the order C9 gives: the bundle is whole, each recognized seal signs
//! its digest, nothing is revoked, the distribution may run here, `signedFor` is this
//! organization, and every `system.*` or `feature.*` permission has its Clearance.
//!
//! A seal is recognized when its key is an authority of the root (`publicKey.hint` names the
//! authority): the case of a self-hosted organization with its own root, and of
//! `deploy --seal-with`. Seals by short-lived certificate wait for the X.509 profile of the
//! Identity authority: until then they are reported as not checkable (SF6004), never taken as
//! good.

use std::collections::BTreeSet;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signature, VerifyingKey};
use serde_json::Value;
use sf_contract::clearance::Clearance;
use sf_contract::partner_approval::PartnerApproval;
use sf_contract::release_statement::{ReleasePredicateDistribution, ReleaseStatement};
use sf_contract::signature::{
    SignatureEntryRole, SignatureEntryVerificationMaterial, SignatureEnvelope,
};
use sf_contract::trust_envelope::{TrustEnvelope, TrustEnvelopePayloadType};
use sf_contract::trust_root::{ForgeronAuthorityRole, TrustAuthority, TrustRoot};

use crate::Refusal;
use crate::semver::compare as compare_semver;

/// What the server trusts, and where it stands.
#[derive(Debug, Clone)]
pub struct Policy {
    pub root: TrustRoot,
    /// Revoked things as `<kind>:<subject>` (`bundle:sha256:…`, `authority:moreau-root`).
    pub revoked: BTreeSet<String>,
    /// The organization this server belongs to (its handle).
    pub organization: String,
    /// Turned on by the organization's owner: development and unverified bundles may run.
    pub developer_mode: bool,
    /// Set by an admin: only Official and Partner versions install (SF6020). Off by default.
    pub only_trusted: bool,
}

impl Policy {
    /// The revocation list's entries, as [`Policy::revoked`] keeps them.
    #[must_use]
    pub fn revoked_from(list: &sf_contract::revocations::Revocations) -> BTreeSet<String> {
        list.entries
            .iter()
            .map(|e| format!("{}:{}", kind_name(&e.kind), *e.subject))
            .collect()
    }
}

fn kind_name(kind: &sf_contract::revocations::RevocationKind) -> String {
    serde_json::to_value(kind)
        .ok()
        .and_then(|v| v.as_str().map(str::to_owned))
        .unwrap_or_default()
}

/// How the release reaches this server, once checked.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Distribution {
    Internal,
    Catalog,
    Development,
    /// No seal this server recognizes; installed only in developer mode (D-014).
    Unverified,
}

impl Distribution {
    #[must_use]
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Internal => "internal",
            Self::Catalog => "catalog",
            Self::Development => "development",
            Self::Unverified => "unverified",
        }
    }
}

/// What a release is shown as (C9, « Niveaux »): Official when Forgeron's `official` authority
/// sealed it, Partner when it carries a valid Partner approval, Developer otherwise.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrustLevel {
    Official,
    Partner,
    #[default]
    Developer,
}

impl TrustLevel {
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Official => "official",
            Self::Partner => "partner",
            Self::Developer => "developer",
        }
    }
}

/// A release whose seals passed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verified {
    pub level: TrustLevel,
    /// Why a Partner approval did not apply: SF6017 (not valid) or SF6018 (above its ceiling).
    /// Never blocks the install: the release is shown as Developer.
    pub level_note: Option<&'static str>,
    pub distribution: Distribution,
    /// The authorities whose seals were recognized, by id.
    pub sealed_by: Vec<String>,
    /// RFC 3339, for a development release.
    pub expires_at: Option<String>,
}

/// What the bundle asks of the server: its id, version and permissions, from manifest.json.
pub struct Asks<'a> {
    pub app_id: &'a str,
    pub version: &'a str,
    pub permissions: &'a [String],
}

/// DSSE pre-authentication encoding: what every signature of an envelope covers.
#[must_use]
pub fn pre_auth_encoding(payload_type: &str, payload: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "DSSEv1 {} {payload_type} {} ",
        payload_type.len(),
        payload.len()
    )
    .into_bytes();
    out.extend_from_slice(payload);
    out
}

/// The DER prefix of an Ed25519 SubjectPublicKeyInfo (RFC 8410), before the 32 key bytes.
const ED25519_SPKI_PREFIX: [u8; 12] = [
    0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
];

/// Reads an Ed25519 key from base64 SPKI DER.
#[must_use]
pub fn ed25519_key(spki: &str) -> Option<VerifyingKey> {
    let der = STANDARD.decode(spki).ok()?;
    let key = der.strip_prefix(ED25519_SPKI_PREFIX.as_slice())?;
    let bytes: [u8; 32] = key.try_into().ok()?;
    VerifyingKey::from_bytes(&bytes).ok()
}

/// The base64 SPKI DER of an Ed25519 key, as a trust root lists it.
#[must_use]
pub fn ed25519_spki(key: &VerifyingKey) -> String {
    let mut der = ED25519_SPKI_PREFIX.to_vec();
    der.extend_from_slice(key.as_bytes());
    STANDARD.encode(der)
}

struct Authority<'a> {
    id: &'a str,
    role: &'a str,
    owner: Option<&'a str>,
    spki: &'a str,
    valid_from: DateTime<Utc>,
    valid_until: Option<DateTime<Utc>>,
}

fn authorities(root: &TrustRoot) -> Vec<Authority<'_>> {
    root.authorities
        .iter()
        .map(|a| match a {
            TrustAuthority::ForgeronAuthority(f) => Authority {
                id: &f.id,
                role: forgeron_role(f.role),
                owner: None,
                spki: &f.key.spki,
                valid_from: f.valid_from,
                valid_until: f.valid_until,
            },
            TrustAuthority::OrganizationAuthority(o) => Authority {
                id: &o.id,
                role: "organization",
                owner: Some(&o.owner),
                spki: &o.key.spki,
                valid_from: o.valid_from,
                valid_until: o.valid_until,
            },
        })
        .collect()
}

fn forgeron_role(role: ForgeronAuthorityRole) -> &'static str {
    match role {
        ForgeronAuthorityRole::ReleaseCa => "release-ca",
        ForgeronAuthorityRole::IdentityCa => "identity-ca",
        ForgeronAuthorityRole::Review => "review",
        ForgeronAuthorityRole::Revocation => "revocation",
        ForgeronAuthorityRole::Runtime => "runtime",
        ForgeronAuthorityRole::Timestamp => "timestamp",
        ForgeronAuthorityRole::Official => "official",
    }
}

/// The authority roles that may make a seal of each role (C9).
fn may_seal(entry: SignatureEntryRole, authority: &Authority<'_>, organization: &str) -> bool {
    match entry {
        SignatureEntryRole::Publisher => {
            authority.role == "identity-ca"
                || authority.role == "official"
                || (authority.role == "organization" && authority.owner == Some(organization))
        }
        SignatureEntryRole::Build => authority.role == "release-ca" || authority.role == "official",
        SignatureEntryRole::Review => authority.role == "review",
    }
}

fn verify_ed25519(spki: &str, message: &[u8], sig: &str) -> bool {
    let Some(key) = ed25519_key(spki) else {
        return false;
    };
    let Ok(bytes) = STANDARD.decode(sig) else {
        return false;
    };
    let Ok(signature) = Signature::from_slice(&bytes) else {
        return false;
    };
    key.verify_strict(message, &signature).is_ok()
}

fn in_window(authority: &Authority<'_>, now: DateTime<Utc>) -> bool {
    authority.valid_from <= now && authority.valid_until.is_none_or(|until| now < until)
}

/// Checks the seals of a bundle whose digest is `digest` (`sha256:…`). `signature` is the
/// content of signature.json, `None` when the bundle has none. `clearances` come with the
/// install package.
///
/// # Errors
/// The C9 refusal, with its code.
pub fn verify(
    digest: &str,
    signature: Option<&[u8]>,
    asks: &Asks<'_>,
    clearances: &[TrustEnvelope],
    policy: &Policy,
    now: DateTime<Utc>,
) -> Result<Verified, Refusal> {
    if policy.revoked.contains(&format!("bundle:{digest}")) {
        return Err(Refusal::new("SF6005", "This bundle was revoked."));
    }
    let Some(signature) = signature else {
        reserved_prefix(asks, policy, false)?;
        return unverified(asks, policy, "The bundle has no signature.json.");
    };
    let envelope: SignatureEnvelope = serde_json::from_slice(signature).map_err(|e| {
        Refusal::new(
            "SF6003",
            "signature.json does not hold a valid signature envelope.",
        )
        .detail(e.to_string())
    })?;
    if *envelope.subject != digest {
        return Err(Refusal::new(
            "SF6003",
            "signature.json signs another bundle than this one.",
        ));
    }
    let hex = digest.strip_prefix("sha256:").unwrap_or(digest);
    let all = authorities(&policy.root);
    let mut sealed_by = Vec::new();
    let mut release: Option<ReleaseStatement> = None;
    let mut certificates = 0usize;
    let mut outside_window = Vec::new();
    for entry in &envelope.signatures {
        let hint = match &entry.verification_material {
            SignatureEntryVerificationMaterial::Variant0 { .. } => {
                certificates += 1;
                continue;
            }
            SignatureEntryVerificationMaterial::Variant1 { public_key, .. } => &*public_key.hint,
        };
        let Some(authority) = all.iter().find(|a| a.id == hint) else {
            continue; // a key this server does not know: not recognized
        };
        if !may_seal(entry.role, authority, &policy.organization) {
            continue;
        }
        let payload_b64: &str = &entry.dsse_envelope.payload;
        let payload = STANDARD
            .decode(payload_b64)
            .map_err(|_| Refusal::new("SF6003", "A seal's payload is not base64."))?;
        let [sig] = &entry.dsse_envelope.signatures;
        let message = pre_auth_encoding(IN_TOTO_PAYLOAD_TYPE, &payload);
        if !verify_ed25519(authority.spki, &message, &sig.sig) {
            return Err(
                Refusal::new("SF6003", "A seal does not match the bundle.").detail(format!(
                    "the {} seal of {} fails its signature",
                    entry.role, authority.id
                )),
            );
        }
        if policy
            .revoked
            .contains(&format!("authority:{}", authority.id))
        {
            return Err(Refusal::new(
                "SF6005",
                format!(
                    "The key `{}` that sealed this bundle was revoked.",
                    authority.id
                ),
            ));
        }
        if !in_window(authority, now) {
            outside_window.push(authority.id.to_owned());
            continue;
        }
        if entry.role == SignatureEntryRole::Review {
            sealed_by.push(authority.id.to_owned());
            continue;
        }
        let statement: ReleaseStatement = serde_json::from_slice(&payload).map_err(|e| {
            Refusal::new("SF6003", "A seal does not hold a release statement.")
                .detail(e.to_string())
        })?;
        let [subject] = &statement.subject;
        if *subject.digest.sha256 != hex {
            return Err(Refusal::new(
                "SF6003",
                "A seal's statement names another bundle.",
            ));
        }
        if let Some(first) = &release
            && first.predicate != statement.predicate
        {
            return Err(Refusal::new(
                "SF6003",
                "Two seals of this bundle say different things about the release.",
            ));
        }
        release.get_or_insert(statement);
        sealed_by.push(authority.id.to_owned());
    }
    let Some(release) = release else {
        if !outside_window.is_empty() {
            return Err(Refusal::new(
                "SF6004",
                "The key behind the seal is not valid at this date.",
            )
            .detail(outside_window.join(", ")));
        }
        if certificates > 0 && !policy.developer_mode {
            return Err(Refusal::new(
                "SF6004",
                "The bundle is sealed by certificate, which this server cannot check yet: seal it with a key of its trust root (`deploy --seal-with`).",
            ));
        }
        reserved_prefix(asks, policy, false)?;
        return unverified(
            asks,
            policy,
            "No seal of this bundle comes from this server's trust root.",
        );
    };
    let predicate = &release.predicate;
    if *predicate.app.id != asks.app_id || *predicate.app.version != asks.version {
        return Err(Refusal::new(
            "SF6003",
            format!(
                "The seal is for {} {}, the bundle is {} {}.",
                *predicate.app.id, *predicate.app.version, asks.app_id, asks.version
            ),
        ));
    }
    let distribution = match predicate.distribution {
        ReleasePredicateDistribution::Internal => Distribution::Internal,
        ReleasePredicateDistribution::Catalog => Distribution::Catalog,
        ReleasePredicateDistribution::Development => Distribution::Development,
    };
    let expires_at = predicate.expires_at;
    if distribution == Distribution::Development {
        if !policy.developer_mode {
            return Err(Refusal::new(
                "SF7009",
                "A development version installs only once the organization's owner turned developer mode on.",
            ));
        }
        if expires_at.is_none_or(|at| at <= now) {
            return Err(Refusal::new(
                "SF6009",
                "The development version has expired.",
            ));
        }
    }
    if let Some(signed_for) = &predicate.signed_for
        && **signed_for != policy.organization
    {
        return Err(Refusal::new(
            "SF6008",
            format!(
                "The release was sealed for the organization `{}`, this server is `{}`.",
                **signed_for, policy.organization
            ),
        ));
    }
    check_clearances(
        asks,
        predicate.signed_for.as_deref().map(String::as_str),
        clearances,
        policy,
        now,
    )?;
    let official = sealed_by.iter().any(|id| {
        all.iter()
            .any(|a| a.id == id && a.role == "official" && in_window(a, now))
    });
    reserved_prefix(asks, policy, official)?;
    let (level, level_note) = if official {
        (TrustLevel::Official, None)
    } else {
        partner_level(
            asks,
            &predicate.signer.identity,
            clearances,
            policy,
            now,
            &all,
        )
    };
    if policy.only_trusted && level == TrustLevel::Developer {
        return Err(only_trusted_refusal(asks));
    }
    Ok(Verified {
        level,
        level_note,
        distribution,
        sealed_by,
        expires_at: expires_at.map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
    })
}

fn only_trusted_refusal(asks: &Asks<'_>) -> Refusal {
    Refusal::new(
        "SF6020",
        format!(
            "This organization accepts only Official and Partner apps: {} is a Developer app.",
            asks.app_id
        ),
    )
}

/// The `forgeron.` identifiers belong to Official apps (SF6019). The rule applies once the
/// server's root lists an `official` authority, i.e. on Forgeron's own root: a self-hosted root
/// has none, and keeps its system apps as before.
fn reserved_prefix(asks: &Asks<'_>, policy: &Policy, official: bool) -> Result<(), Refusal> {
    if official || !asks.app_id.starts_with(SYSTEM_OWNER) {
        return Ok(());
    }
    if !authorities(&policy.root)
        .iter()
        .any(|a| a.role == "official")
    {
        return Ok(());
    }
    Err(Refusal::new(
        "SF6019",
        format!(
            "`{}` is in the forgeron. namespace, which only Official apps use.",
            asks.app_id
        ),
    ))
}

/// Partner when a valid approval, signed by a review authority, names this app and its
/// publisher (the release's signer) and covers every permission the app asks for. An approval
/// that does not apply never blocks: the release stays Developer, with SF6017 or SF6018.
fn partner_level(
    asks: &Asks<'_>,
    publisher: &str,
    envelopes: &[TrustEnvelope],
    policy: &Policy,
    now: DateTime<Utc>,
    all: &[Authority<'_>],
) -> (TrustLevel, Option<&'static str>) {
    let mut note = None;
    for envelope in envelopes {
        if envelope.payload_type
            != TrustEnvelopePayloadType::ApplicationVndStackforgePartnerApprovalJson
        {
            continue;
        }
        let Ok(payload) = STANDARD.decode(envelope.payload.as_str()) else {
            continue;
        };
        let message =
            pre_auth_encoding("application/vnd.stackforge.partner-approval+json", &payload);
        let signed = envelope.signatures.iter().any(|s| {
            all.iter().any(|a| {
                a.id == s.keyid.as_str()
                    && a.role == "review"
                    && in_window(a, now)
                    && verify_ed25519(a.spki, &message, &s.sig)
            })
        });
        let Ok(approval) = serde_json::from_slice::<PartnerApproval>(&payload) else {
            continue;
        };
        if *approval.app != asks.app_id {
            continue;
        }
        if !signed {
            note = Some("SF6017");
            continue;
        }
        let revoked = policy
            .revoked
            .contains(&format!("partner-approval:{}", *approval.id));
        let too_long = approval.expires_at - approval.issued_at > chrono::Duration::days(366);
        if revoked
            || approval.expires_at <= now
            || too_long
            || *approval.publisher.account != publisher
        {
            note = Some("SF6017");
            continue;
        }
        if asks.permissions.iter().any(|p| {
            !approval
                .permission_ceiling
                .iter()
                .any(|c| **c == p.as_str())
        }) {
            note = Some("SF6018");
            continue;
        }
        return (TrustLevel::Partner, None);
    }
    (TrustLevel::Developer, note)
}

const IN_TOTO_PAYLOAD_TYPE: &str = "application/vnd.in-toto+json";

/// The owner prefix of Forgeron's system apps (Administration, Your account).
const SYSTEM_OWNER: &str = "forgeron.";

fn exceptional(permission: &str) -> bool {
    permission.starts_with("system.") || permission.starts_with("feature.")
}

fn unverified(asks: &Asks<'_>, policy: &Policy, why: &str) -> Result<Verified, Refusal> {
    if policy.only_trusted {
        return Err(only_trusted_refusal(asks));
    }
    if !policy.developer_mode {
        return Err(
            Refusal::new("SF6002", "The bundle has no seal this server trusts.").detail(why),
        );
    }
    if let Some(p) = asks.permissions.iter().find(|p| exceptional(p)) {
        return Err(Refusal::new(
            "SF6006",
            format!("An unverified bundle never gets `{p}`: no Clearance applies to it."),
        ));
    }
    Ok(Verified {
        level: TrustLevel::Developer,
        level_note: None,
        distribution: Distribution::Unverified,
        sealed_by: Vec::new(),
        expires_at: None,
    })
}

/// Every `system.*` or `feature.*` permission needs a Clearance signed by a review authority,
/// for this app, version and organization (C9, `clearanceProblems`).
fn check_clearances(
    asks: &Asks<'_>,
    signed_for: Option<&str>,
    clearances: &[TrustEnvelope],
    policy: &Policy,
    now: DateTime<Utc>,
) -> Result<(), Refusal> {
    let needed: Vec<&String> = asks.permissions.iter().filter(|p| exceptional(p)).collect();
    let Some(first) = needed.first() else {
        return Ok(());
    };
    // Phase 2 (P2-12): exceptional access is for Forgeron's own system apps only.
    if !asks.app_id.starts_with(SYSTEM_OWNER) {
        return Err(Refusal::new(
            "SF6006",
            format!(
                "`{first}` is reserved to Forgeron's system apps for now: no Clearance applies to {}.",
                asks.app_id
            ),
        ));
    }
    let all = authorities(&policy.root);
    let mut valid: Vec<Clearance> = Vec::new();
    for envelope in clearances {
        if envelope.payload_type != TrustEnvelopePayloadType::ApplicationVndStackforgeClearanceJson
        {
            continue;
        }
        let Ok(payload) = STANDARD.decode(envelope.payload.as_str()) else {
            continue;
        };
        let message = pre_auth_encoding("application/vnd.stackforge.clearance+json", &payload);
        let signed = envelope.signatures.iter().any(|s| {
            all.iter().any(|a| {
                a.id == s.keyid.as_str()
                    && a.role == "review"
                    && in_window(a, now)
                    && verify_ed25519(a.spki, &message, &s.sig)
            })
        });
        if !signed {
            continue;
        }
        if let Ok(clearance) = serde_json::from_slice::<Clearance>(&payload) {
            valid.push(clearance);
        }
    }
    for permission in needed {
        let mut other_organization = false;
        let covered = valid.iter().any(|c| {
            let org_ok = c.organization.as_ref().is_none_or(|org| {
                let ok = signed_for == Some(org.as_str()) && policy.organization == **org;
                other_organization |= !ok;
                ok
            });
            org_ok
                && !policy.revoked.contains(&format!("clearance:{}", *c.id))
                && c.expires_at.is_none_or(|at| now < at)
                && *c.app == asks.app_id
                && c.versions.as_ref().is_none_or(|v| {
                    compare_semver(asks.version, &v.from).is_ge()
                        && v.until
                            .as_ref()
                            .is_none_or(|u| compare_semver(asks.version, u).is_le())
                })
                && c.permissions.iter().any(|p| **p == **permission)
        });
        if !covered {
            let code = if other_organization {
                "SF6007"
            } else {
                "SF6006"
            };
            return Err(Refusal::new(
                code,
                format!("The app uses `{permission}` without a valid Clearance."),
            ));
        }
    }
    Ok(())
}

/// The permissions a manifest asks for, by id.
#[must_use]
pub fn permission_ids(manifest: &Value) -> Vec<String> {
    manifest
        .get("permissions")
        .and_then(Value::as_object)
        .map(|o| o.keys().cloned().collect())
        .unwrap_or_default()
}
