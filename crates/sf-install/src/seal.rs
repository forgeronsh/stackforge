//! Checks a bundle's seals against the server's trust root, offline (C9, « Vérifier une version
//! à l'installation »).
//!
//! A developer signs, Forgeron says who they are, as with Apple's Developer ID:
//!
//! - the developer's seal (role `publisher`), by their device's key, with the Identity
//!   certificate the root's `identity-ca` issued. They must be the app owner's, and vouched for
//!   by the organization the version is for: a Countersign, listed in their certificate or
//!   carried with the package;
//! - Forgeron's (role `build`), by a `release-ca`: it built the bundle (`signer.via` says
//!   `build-worker`), or only checked and dated it. Its `builtAt` is the time the developer's
//!   certificate had to be valid at; without it, the certificate must be valid now.
//!
//! The developer's seal is enough for everyday permissions. A version Forgeron built itself is
//! asked for by the Marketplace, by the exceptional permissions that say so
//! ([`needs_forgeron_build`]) and by an instance in isolation mode.
//!
//! The developer's seal is not asked of: an Official app (Forgeron made it), a version sealed by
//! an organization's own key in its own root (self-hosting), and a bundle a service key sent
//! (Forgeron knows the key's owner).

use std::collections::{BTreeMap, BTreeSet};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, Utc};
use ed25519_dalek::{Signature, VerifyingKey};
use serde_json::Value;
use sf_contract::clearance::{Clearance, Clearance2, ClearedPublisher};
use sf_contract::countersign::{Countersign, CountersignScopesItem};
use sf_contract::identity::{IdentityOrganizationsItem, IdentitySubject};
use sf_contract::partner_approval::PartnerApproval;
use sf_contract::permissions::{FEATURE_PREFIX, exceptional, needs_forgeron_build};
use sf_contract::release_statement::{
    ReleasePredicate, ReleasePredicateDistribution, ReleasePredicateOwnerKind,
    ReleasePredicateSignerVia, ReleaseStatement,
};
use sf_contract::revocations::{RevocationKind, RevocationReason};
use sf_contract::signature::{
    SignatureEntryRole, SignatureEntryVerificationMaterial, SignatureEnvelope,
};
use sf_contract::trust_envelope::{TrustEnvelope, TrustEnvelopePayloadType};
use sf_contract::trust_root::{ForgeronAuthorityRole, TrustAuthority, TrustRoot};

use crate::Refusal;
use crate::certificate::IdentityCertificate;
use crate::semver::compare as compare_semver;

/// What the server trusts, and where it stands.
#[derive(Debug, Clone)]
pub struct Policy {
    pub root: TrustRoot,
    /// Revoked things as `<kind>:<subject>` (`bundle:sha256:…`, `authority:moreau-root`).
    pub revoked: BTreeSet<String>,
    /// Since when a stolen key was in other hands: a version proven older is still good.
    pub stolen_since: BTreeMap<String, DateTime<Utc>>,
    /// The organization this server belongs to (its handle).
    pub organization: String,
    /// Which of its instances this server is (`inst_…`), when it knows.
    pub instance: Option<String>,
    /// Turned on by the organization's owner: development and unverified bundles may run.
    pub developer_mode: bool,
    /// Set by an admin: only Official and Partner versions install (SF6020). Off by default.
    pub only_trusted: bool,
    /// Set by an admin: only versions Forgeron Cloud's build worker made install (SF6033).
    pub official_builds_only: bool,
    /// Isolation mode, set by an admin (SF6038): only versions Forgeron built install, never a
    /// development or an unsigned one, and an exceptional permission only when it is listed
    /// here. Official apps are not concerned. `None`: off.
    pub isolation: Option<BTreeSet<String>>,
}

impl Policy {
    /// The revocation list's entries, as [`Policy::revoked`] keeps them.
    #[must_use]
    pub fn revoked_from(list: &sf_contract::revocations::Revocations) -> BTreeSet<String> {
        list.entries
            .iter()
            .map(crate::revocations::key_of)
            .collect()
    }

    /// Since when each stolen key of the list may have been in other hands, as
    /// [`Policy::stolen_since`] keeps it. Only what was revoked for a theft, and for nothing
    /// else, whose date Forgeron gave: anything else is revoked whatever the date.
    #[must_use]
    pub fn stolen_from(
        list: &sf_contract::revocations::Revocations,
    ) -> BTreeMap<String, DateTime<Utc>> {
        let mut since: BTreeMap<String, DateTime<Utc>> = BTreeMap::new();
        let mut always = BTreeSet::new();
        for entry in &list.entries {
            let key = crate::revocations::key_of(entry);
            let stolen = entry.reason == RevocationReason::KeyCompromise
                && matches!(
                    entry.kind,
                    RevocationKind::Device
                        | RevocationKind::IdentityCertificate
                        | RevocationKind::Authority
                );
            match entry.compromised_at {
                Some(at) if stolen => {
                    since
                        .entry(key)
                        .and_modify(|known| *known = at.min(*known))
                        .or_insert(at);
                }
                _ => {
                    always.insert(key);
                }
            }
        }
        since.retain(|key, _| !always.contains(key));
        since
    }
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

/// A person, as their device's Identity certificate names them.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Publisher {
    pub account: String,
    pub handle: String,
    pub device: String,
}

/// The Partner approval a release shows its level by.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartnerGrant {
    pub approval: String,
    /// The review authority that signed it.
    pub by: String,
    /// RFC 3339.
    pub expires_at: String,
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
    /// The developer whose device sealed it, when their Identity certificate proves it.
    pub publisher: Option<Publisher>,
    /// Whose app it is, so that another one that takes its identifier is told apart: `official`,
    /// `organization:<handle>` or `person:<account>`. `None` when no seal proves it.
    pub developer: Option<String>,
    /// What the release stands on, as revocations name it (`<kind>:<subject>`): the bundle, the
    /// authorities, the certificate, the device, the Clearances. One of them revoked, and it no
    /// longer installs, nor comes back (SF6005).
    pub relies: Vec<String>,
    /// The Partner approval behind the level: it ends, or is revoked, without the release.
    pub partner: Option<PartnerGrant>,
    /// RFC 3339, for a development release.
    pub expires_at: Option<String>,
    /// When Forgeron built or dated it, from its own seal (RFC 3339).
    pub built_at: Option<String>,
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
            authority.role == "official"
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

/// What makes a seal good: the key, who it is, and what revoking takes it down.
struct SealKey<'a> {
    spki: String,
    authority: Option<&'a Authority<'a>>,
    publisher: Option<Publisher>,
    /// The organizations that vouch for the publisher, as their certificate lists them.
    organizations: Vec<IdentityOrganizationsItem>,
    relies: Vec<String>,
}

/// A seal by a key of the root; `None` when that key may not make a seal of this role.
fn authority_seal<'a>(
    role: SignatureEntryRole,
    hint: &str,
    all: &'a [Authority<'a>],
    policy: &Policy,
) -> Option<SealKey<'a>> {
    let authority = all.iter().find(|a| a.id == hint)?;
    may_seal(role, authority, &policy.organization).then(|| SealKey {
        spki: authority.spki.to_owned(),
        authority: Some(authority),
        publisher: None,
        organizations: Vec::new(),
        relies: vec![format!("authority:{}", authority.id)],
    })
}

/// How long after Forgeron's own time a developer may still seal the bundle.
const SEAL_WITHIN: chrono::Duration = chrono::Duration::hours(1);

/// A publisher's seal by an Identity certificate: `None` when the certificate is not one the
/// root's `identity-ca` issued to a person's device, valid now or when Forgeron built the bundle
/// (`built_at`, and the hour that follows, for a certificate issued to seal it).
fn certificate_seal<'a>(
    role: SignatureEntryRole,
    raw_bytes: &str,
    all: &[Authority<'_>],
    now: DateTime<Utc>,
    built_at: Option<DateTime<Utc>>,
) -> Option<SealKey<'a>> {
    if role != SignatureEntryRole::Publisher {
        return None;
    }
    let certificate = IdentityCertificate::read(&STANDARD.decode(raw_bytes).ok()?)?;
    let issuer = all.iter().find(|a| {
        a.role == "identity-ca"
            && a.id == certificate.issuer
            && in_window(a, certificate.not_before)
    })?;
    let valid = |at| certificate.not_before <= at && at < certificate.not_after;
    let then = built_at.is_some_and(|built| {
        let at = built.max(certificate.not_before);
        at <= now && at <= built + SEAL_WITHIN && valid(at)
    });
    if !certificate.signed_by(&ed25519_key(issuer.spki)?) || !(valid(now) || then) {
        return None;
    }
    let IdentitySubject::Person {
        account,
        device,
        handle,
        ..
    } = &certificate.identity.subject
    else {
        return None;
    };
    Some(SealKey {
        spki: ed25519_spki(&certificate.key),
        authority: None,
        organizations: certificate.identity.organizations.clone(),
        relies: vec![
            format!("authority:{}", certificate.issuer),
            format!("device:{}", device.id.as_str()),
            format!("identity-certificate:{}", certificate.serial),
        ],
        publisher: Some(Publisher {
            account: account.to_string(),
            handle: handle.to_string(),
            device: device.id.to_string(),
        }),
    })
}

/// What takes down a version that stands on `relies`, if anything: the first thing revoked,
/// unless it is a stolen key and the version is proven older than the theft, by Forgeron's seal
/// (`built_at`) or by the day this server took it (`received_at`). Forgeron's date says nothing
/// about one of the root's own keys: it may be the stolen one.
#[must_use]
pub fn revoked_under<'a>(
    relies: &'a [String],
    policy: &Policy,
    built_at: Option<DateTime<Utc>>,
    received_at: Option<DateTime<Utc>>,
) -> Option<&'a String> {
    relies.iter().find(|key| {
        if !policy.revoked.contains(*key) {
            return false;
        }
        let built_at = built_at.filter(|_| !key.starts_with("authority:"));
        let older = |since: &DateTime<Utc>| {
            [built_at, received_at]
                .into_iter()
                .flatten()
                .any(|at| at < *since)
        };
        !policy.stolen_since.get(*key).is_some_and(older)
    })
}

/// The refusal of a release that stands on `revoked` (`<kind>:<subject>`).
#[must_use]
pub fn revoked_refusal(revoked: &str) -> Refusal {
    let (kind, subject) = revoked.split_once(':').unwrap_or((revoked, ""));
    let word = match kind {
        "bundle" => return Refusal::new("SF6005", "This bundle was revoked."),
        "authority" => "key",
        "clearance" => "Clearance",
        "identity-certificate" => "certificate",
        "partner-approval" => "Partner approval",
        other => other,
    };
    Refusal::new(
        "SF6005",
        format!("The {word} `{subject}` behind this bundle was revoked."),
    )
}

/// The longest a development version lasts (C9), and how far clocks may be apart.
const DEVELOPMENT_DAYS: i64 = 7;
const CLOCK_MINUTES: i64 = 5;

/// Why this version has to be one Forgeron built, in a sentence's first words.
fn build_needed_for(asks: &Asks<'_>, predicate: &ReleasePredicate) -> Option<String> {
    match predicate.distribution {
        // Never given to a development version: SF6006 says so.
        ReleasePredicateDistribution::Development => None,
        ReleasePredicateDistribution::Catalog => Some("The Marketplace asks for it".into()),
        ReleasePredicateDistribution::Internal => asks
            .permissions
            .iter()
            .find(|p| needs_forgeron_build(p))
            .map(|p| format!("`{p}` asks for it")),
    }
}

/// What a development version may be: it ends within a week, and is given nothing exceptional.
fn check_development(
    asks: &Asks<'_>,
    expires_at: Option<DateTime<Utc>>,
    policy: &Policy,
    now: DateTime<Utc>,
) -> Result<(), Refusal> {
    if !policy.developer_mode {
        return Err(Refusal::new(
            "SF7009",
            "A development version installs only once the organization's owner turned developer mode on.",
        ));
    }
    let Some(ends) = expires_at.filter(|at| *at > now) else {
        return Err(Refusal::new(
            "SF6009",
            "The development version has expired.",
        ));
    };
    let longest =
        chrono::Duration::days(DEVELOPMENT_DAYS) + chrono::Duration::minutes(CLOCK_MINUTES);
    if ends - now > longest {
        return Err(Refusal::new(
            "SF6009",
            "A development version lasts 7 days at most.",
        ));
    }
    if let Some(p) = asks.permissions.iter().find(|p| exceptional(p)) {
        return Err(Refusal::new(
            "SF6006",
            format!("A development version never gets `{p}`."),
        ));
    }
    Ok(())
}

/// What isolation mode refuses of a version that is not an Official one.
fn check_isolation(asks: &Asks<'_>, forgeron_built: bool, policy: &Policy) -> Result<(), Refusal> {
    let Some(open) = &policy.isolation else {
        return Ok(());
    };
    let refusal = |why: String| {
        Refusal::new(
            "SF6038",
            format!("This instance is in isolation mode: {why}"),
        )
    };
    if !forgeron_built {
        return Err(refusal(format!(
            "Forgeron Cloud did not build {} {}.",
            asks.app_id, asks.version
        )));
    }
    match asks
        .permissions
        .iter()
        .find(|p| exceptional(p) && !open.contains(*p))
    {
        Some(p) => Err(refusal(format!("it does not open `{p}`."))),
        None => Ok(()),
    }
}

/// Whether Forgeron's seal is enough without the developer's: Forgeron's own apps, on a root from
/// before the official key ([`reserved_prefix`] refuses them on a later one), and a bundle a
/// service key sent, since a CI job has no Identity certificate yet.
fn may_lack_developer(asks: &Asks<'_>, predicate: &ReleasePredicate) -> bool {
    asks.app_id.starts_with(SYSTEM_OWNER)
        || predicate.signer.via == ReleasePredicateSignerVia::ServiceKey
}

/// Who sealed a release as its developer, and what says who they act for.
struct Member<'a> {
    publisher: &'a Publisher,
    organizations: &'a [IdentityOrganizationsItem],
    /// The signed documents that came with the package.
    envelopes: &'a [TrustEnvelope],
}

/// Checks that this developer may publish the app, and for this organization.
fn check_developer(
    asks: &Asks<'_>,
    predicate: &ReleasePredicate,
    member: &Member<'_>,
    policy: &Policy,
    now: DateTime<Utc>,
    all: &[Authority<'_>],
) -> Result<(), Refusal> {
    let owner = predicate.owner.handle.as_str();
    let handle = &member.publisher.handle;
    if asks.app_id.split('.').next() != Some(owner) {
        return Err(Refusal::new(
            "SF6003",
            format!("The seal says {} belongs to {owner}.", asks.app_id),
        ));
    }
    let owns = match predicate.owner.kind {
        ReleasePredicateOwnerKind::Person => owner == handle,
        ReleasePredicateOwnerKind::Organization => vouched_for(owner, member, policy, now, all),
    };
    if !owns {
        return Err(Refusal::new(
            "SF6008",
            format!("Nothing says @{handle} may publish the apps of {owner}."),
        ));
    }
    if let Some(org) = &predicate.signed_for
        && !vouched_for(org, member, policy, now, all)
    {
        return Err(Refusal::new(
            "SF6008",
            format!("{} does not count @{handle} among its developers.", **org),
        ));
    }
    Ok(())
}

/// Whether `organization` vouches for the developer: a Countersign listed in their certificate
/// (Forgeron checked it), or one that came with the package, signed by Forgeron's identity-ca or
/// by the organization's own key.
fn vouched_for(
    organization: &str,
    member: &Member<'_>,
    policy: &Policy,
    now: DateTime<Utc>,
    all: &[Authority<'_>],
) -> bool {
    let revoked = |id: &str| policy.revoked.contains(&format!("countersign:{id}"));
    if member
        .organizations
        .iter()
        .any(|o| *o.handle == organization && !revoked(&o.countersign))
    {
        return true;
    }
    let may_sign = |a: &Authority<'_>| {
        a.role == "identity-ca" || (a.role == "organization" && a.owner == Some(organization))
    };
    member.envelopes.iter().any(|envelope| {
        if envelope.payload_type
            != TrustEnvelopePayloadType::ApplicationVndStackforgeCountersignJson
        {
            return false;
        }
        let Ok(payload) = STANDARD.decode(envelope.payload.as_str()) else {
            return false;
        };
        let message = pre_auth_encoding("application/vnd.stackforge.countersign+json", &payload);
        if envelope_signer(envelope, &message, &may_sign, policy, now, all).is_none() {
            return false;
        }
        let Ok(c) = serde_json::from_slice::<Countersign>(&payload) else {
            return false;
        };
        *c.organization == organization
            && *c.member.account == member.publisher.account
            && !revoked(&c.id)
            && c.expires_at.is_none_or(|at| now < at)
            && c.scopes
                .contains(&CountersignScopesItem::SealForOrganization)
    })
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
        return unverified(digest, asks, policy, "The bundle has no signature.json.");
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
    let mut publisher: Option<Publisher> = None;
    let mut organizations = Vec::new();
    let mut built_at: Option<DateTime<Utc>> = None;
    let mut relies = BTreeSet::from([format!("bundle:{digest}")]);
    // Forgeron's seal first: it says when the developer's certificate had to be valid.
    let (certified, listed): (Vec<_>, Vec<_>) = envelope.signatures.iter().partition(|e| {
        matches!(
            e.verification_material,
            SignatureEntryVerificationMaterial::Variant0 { .. }
        )
    });
    for entry in listed.into_iter().chain(certified) {
        let seal = match &entry.verification_material {
            SignatureEntryVerificationMaterial::Variant0 { certificate, .. } => {
                let seal =
                    certificate_seal(entry.role, &certificate.raw_bytes, &all, now, built_at);
                if seal.is_none() {
                    certificates += 1;
                }
                seal
            }
            SignatureEntryVerificationMaterial::Variant1 { public_key, .. } => {
                authority_seal(entry.role, &public_key.hint, &all, policy)
            }
        };
        let Some(seal) = seal else {
            continue; // a key this server does not know: not recognized
        };
        let payload_b64: &str = &entry.dsse_envelope.payload;
        let payload = STANDARD
            .decode(payload_b64)
            .map_err(|_| Refusal::new("SF6003", "A seal's payload is not base64."))?;
        let [sig] = &entry.dsse_envelope.signatures;
        let message = pre_auth_encoding(IN_TOTO_PAYLOAD_TYPE, &payload);
        if !verify_ed25519(&seal.spki, &message, &sig.sig) {
            return Err(
                Refusal::new("SF6003", "A seal does not match the bundle.").detail(format!(
                    "the {} seal of {} fails its signature",
                    entry.role,
                    seal.relies.join(", ")
                )),
            );
        }
        if let Some(gone) = revoked_under(&seal.relies, policy, built_at, None) {
            return Err(revoked_refusal(gone));
        }
        if let Some(authority) = seal.authority
            && !in_window(authority, now)
        {
            outside_window.push(authority.id.to_owned());
            continue;
        }
        if entry.role == SignatureEntryRole::Review {
            sealed_by.extend(seal.authority.map(|a| a.id.to_owned()));
            relies.extend(seal.relies);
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
        if seal.authority.is_some_and(|a| a.role == "release-ca") {
            built_at = statement.predicate.built_at;
        }
        release.get_or_insert(statement);
        sealed_by.extend(seal.authority.map(|a| a.id.to_owned()));
        relies.extend(seal.relies);
        if let Some(by) = seal.publisher {
            if publisher.as_ref().is_some_and(|p| p.account != by.account) {
                return Err(Refusal::new(
                    "SF6003",
                    "Two developers sealed this bundle as its publisher.",
                ));
            }
            publisher = Some(by);
            organizations = seal.organizations;
        }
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
            return Err(unknown_certificate());
        }
        reserved_prefix(asks, policy, false)?;
        return unverified(
            digest,
            asks,
            policy,
            "No seal of this bundle comes from this server's trust root.",
        );
    };
    let predicate = &release.predicate;
    if policy.official_builds_only && predicate.signer.via != ReleasePredicateSignerVia::BuildWorker
    {
        return Err(official_builds_refusal(asks));
    }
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
    let sealed_with = |role: &str| {
        sealed_by
            .iter()
            .any(|id| all.iter().any(|a| a.id == id && a.role == role))
    };
    let built = sealed_with("release-ca");
    let official = sealed_with("official");
    // Forgeron made it: its build worker did, or it is one of its own apps.
    let forgeron_built =
        official || (built && predicate.signer.via == ReleasePredicateSignerVia::BuildWorker);
    if !official {
        check_isolation(asks, forgeron_built, policy)?;
    }
    // An Official app and an organization's own key stand without a developer.
    let needs_developer = !official && !sealed_with("organization");
    if needs_developer && publisher.is_none() && !may_lack_developer(asks, predicate) {
        if certificates > 0 {
            return Err(unknown_certificate());
        }
        if !policy.developer_mode {
            return Err(Refusal::new(
                "SF6036",
                format!(
                    "Forgeron sealed {} {}, but its developer did not: deploy or publish it again.",
                    asks.app_id, asks.version
                ),
            ));
        }
        reserved_prefix(asks, policy, false)?;
        return unverified(digest, asks, policy, "Its developer has not sealed it.");
    }
    if let Some(by) = &publisher
        && needs_developer
        && !built
        && *predicate.signer.identity != by.account
    {
        return Err(Refusal::new(
            "SF6003",
            "The seal names another developer than its certificate.",
        ));
    }
    if !forgeron_built
        && !asks.app_id.starts_with(SYSTEM_OWNER)
        && let Some(why) = build_needed_for(asks, predicate)
    {
        return Err(Refusal::new(
            "SF6037",
            format!(
                "{why}: Forgeron Cloud has to build {} {} itself.",
                asks.app_id, asks.version
            ),
        ));
    }
    if distribution == Distribution::Development {
        check_development(asks, expires_at, policy, now)?;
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
    if let Some(by) = &publisher
        && needs_developer
    {
        let member = Member {
            publisher: by,
            organizations: &organizations,
            envelopes: clearances,
        };
        check_developer(asks, predicate, &member, policy, now, &all)?;
    }
    relies.extend(check_clearances(
        asks,
        predicate,
        publisher.as_ref(),
        clearances,
        policy,
        now,
        &all,
    )?);
    reserved_prefix(asks, policy, official)?;
    // Who published it, for a Partner approval: the account a certificate proves, the identity an
    // authority of the root vouches for, or, on a release Forgeron built or counter-signed, the
    // owner of the app's identifier.
    let is_publisher = |account: &str, handle: &str| {
        publisher.as_ref().is_some_and(|p| p.account == account)
            || *predicate.signer.identity == account
            || (built && *predicate.owner.handle == handle)
    };
    let (level, level_note, partner) = if official {
        (TrustLevel::Official, None, None)
    } else {
        partner_level(asks, &is_publisher, clearances, policy, now, &all)
    };
    if policy.only_trusted && level == TrustLevel::Developer {
        return Err(only_trusted_refusal(asks));
    }
    let developer = if official {
        Some("official".to_owned())
    } else if matches!(
        predicate.owner.kind,
        ReleasePredicateOwnerKind::Organization
    ) {
        Some(format!("organization:{}", predicate.owner.handle.as_str()))
    } else {
        publisher.as_ref().map(|p| format!("person:{}", p.account))
    };
    Ok(Verified {
        level,
        level_note,
        distribution,
        sealed_by,
        publisher,
        developer,
        relies: relies.into_iter().collect(),
        partner,
        expires_at: expires_at.map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
        built_at: built_at.map(|at| at.to_rfc3339_opts(chrono::SecondsFormat::Secs, true)),
    })
}

fn unknown_certificate() -> Refusal {
    Refusal::new(
        "SF6004",
        "The certificate behind the seal has expired, or this server's trust root does not know who issued it.",
    )
}

fn official_builds_refusal(asks: &Asks<'_>) -> Refusal {
    Refusal::new(
        "SF6033",
        format!(
            "This organization accepts only apps built by Forgeron Cloud: {} was not.",
            asks.app_id
        ),
    )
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
/// publisher and covers every permission the app asks for. An approval
/// that does not apply never blocks: the release stays Developer, with SF6017 or SF6018.
fn partner_level(
    asks: &Asks<'_>,
    is_publisher: &dyn Fn(&str, &str) -> bool,
    envelopes: &[TrustEnvelope],
    policy: &Policy,
    now: DateTime<Utc>,
    all: &[Authority<'_>],
) -> (TrustLevel, Option<&'static str>, Option<PartnerGrant>) {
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
        let by = review_signer(envelope, &message, policy, now, all);
        let Ok(approval) = serde_json::from_slice::<PartnerApproval>(&payload) else {
            continue;
        };
        if *approval.app != asks.app_id {
            continue;
        }
        let Some(by) = by else {
            note = Some("SF6017");
            continue;
        };
        let revoked = policy
            .revoked
            .contains(&format!("partner-approval:{}", *approval.id));
        let too_long = approval.expires_at - approval.issued_at > chrono::Duration::days(366);
        if revoked
            || approval.expires_at <= now
            || too_long
            || !is_publisher(&approval.publisher.account, &approval.publisher.handle)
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
        return (
            TrustLevel::Partner,
            None,
            Some(PartnerGrant {
                approval: approval.id.to_string(),
                by: by.to_owned(),
                expires_at: approval
                    .expires_at
                    .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            }),
        );
    }
    (TrustLevel::Developer, note, None)
}

/// The review authority of the root, valid now and not revoked, that signed `envelope`.
fn review_signer<'a>(
    envelope: &TrustEnvelope,
    message: &[u8],
    policy: &Policy,
    now: DateTime<Utc>,
    all: &'a [Authority<'a>],
) -> Option<&'a str> {
    envelope_signer(envelope, message, &|a| a.role == "review", policy, now, all)
}

/// The authority of the root `may_sign` accepts, valid now and not revoked, that signed `envelope`.
fn envelope_signer<'a>(
    envelope: &TrustEnvelope,
    message: &[u8],
    may_sign: &dyn Fn(&Authority<'_>) -> bool,
    policy: &Policy,
    now: DateTime<Utc>,
    all: &'a [Authority<'a>],
) -> Option<&'a str> {
    envelope.signatures.iter().find_map(|s| {
        all.iter()
            .find(|a| {
                a.id == s.keyid.as_str()
                    && may_sign(a)
                    && in_window(a, now)
                    && !policy.revoked.contains(&format!("authority:{}", a.id))
                    && verify_ed25519(a.spki, message, &s.sig)
            })
            .map(|a| a.id)
    })
}

const IN_TOTO_PAYLOAD_TYPE: &str = "application/vnd.in-toto+json";

/// The owner prefix of Forgeron's system apps (Administration, Your account).
const SYSTEM_OWNER: &str = "forgeron.";

fn unverified(
    digest: &str,
    asks: &Asks<'_>,
    policy: &Policy,
    why: &str,
) -> Result<Verified, Refusal> {
    check_isolation(asks, false, policy)?;
    if policy.official_builds_only {
        return Err(official_builds_refusal(asks));
    }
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
        publisher: None,
        developer: None,
        relies: vec![format!("bundle:{digest}")],
        partner: None,
        expires_at: None,
        built_at: None,
    })
}

/// A Clearance, or `None` when it does not parse: it then grants nothing. An empty list of apps,
/// places or publishers is refused, as the schema does: read as an absent one, it would open the
/// permission to everybody.
fn read_clearance(payload: &[u8]) -> Option<Clearance> {
    let raw: Value = serde_json::from_slice(payload).ok()?;
    let empty = ["apps", "places", "publishers"].iter().any(|list| {
        raw.get(list)
            .and_then(Value::as_array)
            .is_some_and(Vec::is_empty)
    });
    if empty {
        return None;
    }
    serde_json::from_value(raw).ok()
}

/// The longest a version 2 Clearance lasts: 12 months.
const CLEARANCE_DAYS: i64 = 366;

/// Whether a version 2 Clearance is honored in this server: every instance, or this one.
fn granted_here(c: &Clearance2, policy: &Policy) -> bool {
    c.places.is_empty()
        || c.places.iter().any(|p| {
            *p.organization == policy.organization
                && p.instance
                    .as_ref()
                    .is_none_or(|i| policy.instance.as_deref() == Some(i.as_str()))
        })
}

/// Whether a version 2 Clearance is for this app and who publishes it. One that names only
/// places covers `feature.*` alone.
fn granted_to(
    c: &Clearance2,
    asks: &Asks<'_>,
    predicate: &ReleasePredicate,
    publisher: Option<&Publisher>,
    permission: &str,
) -> bool {
    if c.expires_at - c.issued_at > chrono::Duration::days(CLEARANCE_DAYS) {
        return false;
    }
    if c.publishers.is_empty()
        && c.apps.is_empty()
        && (c.places.is_empty() || !permission.starts_with(FEATURE_PREFIX))
    {
        return false;
    }
    (c.apps.is_empty() || c.apps.iter().any(|a| **a == asks.app_id))
        && (c.publishers.is_empty()
            || c.publishers.iter().any(|p| match p {
                ClearedPublisher::Person(person) => {
                    publisher.is_some_and(|by| by.account == *person.account)
                }
                ClearedPublisher::Organization(organization) => {
                    predicate.owner.kind == ReleasePredicateOwnerKind::Organization
                        && *predicate.owner.handle == *organization.handle
                }
            }))
}

/// What both versions of a Clearance say.
struct ClearanceFacts<'a> {
    id: &'a str,
    expires_at: Option<DateTime<Utc>>,
    versions: Option<(&'a str, Option<&'a str>)>,
    permissions: Vec<&'a str>,
}

impl<'a> ClearanceFacts<'a> {
    fn of(clearance: &'a Clearance) -> Self {
        match clearance {
            Clearance::Clearance1(c) => Self {
                id: &c.id,
                expires_at: c.expires_at,
                versions: c
                    .versions
                    .as_ref()
                    .map(|v| (v.from.as_str(), v.until.as_ref().map(|u| u.as_str()))),
                permissions: c.permissions.iter().map(|p| p.as_str()).collect(),
            },
            Clearance::Clearance2(c) => Self {
                id: &c.id,
                expires_at: Some(c.expires_at),
                versions: c
                    .versions
                    .as_ref()
                    .map(|v| (v.from.as_str(), v.until.as_ref().map(|u| u.as_str()))),
                permissions: c.permissions.iter().map(|p| p.as_str()).collect(),
            },
        }
    }
}

/// Every `system.*` or `feature.*` permission needs a Clearance signed by a review authority,
/// for this app, version and organization (C9, `clearanceProblems`).
fn check_clearances(
    asks: &Asks<'_>,
    predicate: &ReleasePredicate,
    publisher: Option<&Publisher>,
    clearances: &[TrustEnvelope],
    policy: &Policy,
    now: DateTime<Utc>,
    all: &[Authority<'_>],
) -> Result<Vec<String>, Refusal> {
    let needed: Vec<&String> = asks.permissions.iter().filter(|p| exceptional(p)).collect();
    if needed.is_empty() {
        return Ok(Vec::new());
    }
    let mut relies = Vec::new();
    let mut valid: Vec<(Clearance, &str)> = Vec::new();
    for envelope in clearances {
        if envelope.payload_type != TrustEnvelopePayloadType::ApplicationVndStackforgeClearanceJson
        {
            continue;
        }
        let Ok(payload) = STANDARD.decode(envelope.payload.as_str()) else {
            continue;
        };
        let message = pre_auth_encoding("application/vnd.stackforge.clearance+json", &payload);
        let Some(by) = review_signer(envelope, &message, policy, now, all) else {
            continue;
        };
        if let Some(clearance) = read_clearance(&payload) {
            valid.push((clearance, by));
        }
    }
    for permission in needed {
        let mut other_organization = false;
        let covered = valid.iter().find(|(c, _)| {
            let common = match c {
                Clearance::Clearance1(c) => {
                    let here = c.organization.as_ref().is_none_or(|org| {
                        predicate.signed_for.as_ref().is_some_and(|f| **f == **org)
                            && policy.organization == **org
                    });
                    other_organization |= !here;
                    here && *c.app == asks.app_id
                }
                Clearance::Clearance2(c) => {
                    let here = granted_here(c, policy);
                    other_organization |= !here;
                    here && granted_to(c, asks, predicate, publisher, permission)
                }
            };
            let facts = ClearanceFacts::of(c);
            common
                && !policy.revoked.contains(&format!("clearance:{}", facts.id))
                && facts.expires_at.is_none_or(|at| now < at)
                && facts.versions.is_none_or(|(from, until)| {
                    compare_semver(asks.version, from).is_ge()
                        && until.is_none_or(|u| compare_semver(asks.version, u).is_le())
                })
                && facts.permissions.contains(&permission.as_str())
        });
        let Some((clearance, by)) = covered else {
            let code = if other_organization {
                "SF6007"
            } else {
                "SF6006"
            };
            return Err(Refusal::new(
                code,
                format!("The app uses `{permission}` without a valid Clearance."),
            ));
        };
        relies.push(format!("clearance:{}", ClearanceFacts::of(clearance).id));
        relies.push(format!("authority:{by}"));
    }
    Ok(relies)
}

/// The payload of `envelope` and the key that signed it, when that is an authority of `root` with
/// `role`, valid now.
///
/// # Errors
/// SF6003 when the payload is not base64, SF6004 when no such authority signed it.
pub(crate) fn signed_by_role(
    envelope: &TrustEnvelope,
    root: &TrustRoot,
    role: &str,
    now: DateTime<Utc>,
) -> Result<(Vec<u8>, String), Refusal> {
    let payload = STANDARD
        .decode(envelope.payload.as_str())
        .map_err(|_| Refusal::new("SF6003", "The signed document is not base64."))?;
    let message = pre_auth_encoding(&envelope.payload_type.to_string(), &payload);
    let all = authorities(root);
    let mut outside_window = false;
    for s in &envelope.signatures {
        let Some(a) = all
            .iter()
            .find(|a| a.id == s.keyid.as_str() && a.role == role)
        else {
            continue;
        };
        if !verify_ed25519(a.spki, &message, &s.sig) {
            continue;
        }
        if in_window(a, now) {
            return Ok((payload, a.spki.to_owned()));
        }
        outside_window = true;
    }
    Err(Refusal::new(
        "SF6004",
        if outside_window {
            "The key that signed the document is not valid at this date.".to_owned()
        } else {
            format!("No {role} key of this server's trust root signed the document.")
        },
    ))
}

/// `root` without the authorities `revoked` names (`authority:<id>`).
pub(crate) fn without_revoked(root: &TrustRoot, revoked: &BTreeSet<String>) -> TrustRoot {
    let mut root = root.clone();
    let gone: BTreeSet<String> = authorities(&root)
        .iter()
        .filter(|a| revoked.contains(&format!("authority:{}", a.id)))
        .map(|a| a.id.to_owned())
        .collect();
    root.authorities.retain(|a| {
        !gone.contains(match a {
            TrustAuthority::ForgeronAuthority(f) => f.id.as_str(),
            TrustAuthority::OrganizationAuthority(o) => o.id.as_str(),
        })
    });
    root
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
