import { z } from "zod";

import { DigestSchema, OwnedIdSchema, SemverSchema } from "../common.ts";

// C9, Trust: what a runtime believes, and the signed documents it believes. C1 fixed where a
// bundle's seals live (signature.json); this contract fixes which authorities a runtime trusts,
// what an Identity, a Countersign and a Clearance say, what gets revoked, the host's ticket, and
// how the runtime proves it is the official one (Integrity).
//
// Every signed document of this contract travels in a TrustEnvelope (DSSE, like the seals of C1)
// and its payload is one of the documents below. The envelope says who signed; the payload says
// what is asserted. A runtime verifies the envelope against the TrustRoot, then reads the payload.

export const TRUST_ROOT_FORMAT = "stackforge.trust-root/1";
export const IDENTITY_FORMAT = "stackforge.identity/1";
export const COUNTERSIGN_FORMAT = "stackforge.countersign/1";
export const CLEARANCE_FORMAT = "stackforge.clearance/1";
export const CLEARANCE_2_FORMAT = "stackforge.clearance/2";
export const PARTNER_APPROVAL_FORMAT = "stackforge.partner-approval/1";
export const REVOCATIONS_FORMAT = "stackforge.revocations/1";
export const STOP_ORDER_FORMAT = "stackforge.stop-order/1";
export const STOP_LIFT_FORMAT = "stackforge.stop-lift/1";
export const RUNTIME_RELEASE_FORMAT = "stackforge.runtime-release/2";
export const INTEGRITY_REPORT_FORMAT = "stackforge.integrity-report/1";
export const INTEGRITY_VERDICT_FORMAT = "stackforge.integrity-verdict/1";

/** The DSSE payload type of each signed document: what the signature binds the bytes to. */
export const TRUST_PAYLOAD_TYPES = {
  countersign: "application/vnd.stackforge.countersign+json",
  clearance: "application/vnd.stackforge.clearance+json",
  "partner-approval": "application/vnd.stackforge.partner-approval+json",
  revocations: "application/vnd.stackforge.revocations+json",
  "stop-order": "application/vnd.stackforge.stop-order+json",
  "stop-lift": "application/vnd.stackforge.stop-lift+json",
  "runtime-release": "application/vnd.stackforge.runtime-release+json",
  "integrity-report": "application/vnd.stackforge.integrity-report+json",
  "integrity-verdict": "application/vnd.stackforge.integrity-verdict+json",
  "trust-root": "application/vnd.stackforge.trust-root+json",
} as const;

const Base64Schema = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);
const Base64UrlSchema = z.string().regex(/^[A-Za-z0-9_-]*$/);

/** An account handle or an organization handle: the prefix of an owned identifier. */
export const HandleSchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,38}$/)
  .meta({ id: "Handle", description: "A person's or an organization's handle, like moreau" });

/** A Forgeron Cloud id: a short prefix naming the kind, then a ULID (`acct_01J...`). */
const idOf = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[0-9A-HJKMNP-TV-Z]{26}$`));

export const AccountIdSchema = idOf("acct").meta({ id: "AccountId" });
export const DeviceIdSchema = idOf("dev").meta({ id: "DeviceId" });
export const ServiceKeyIdSchema = idOf("sk").meta({ id: "ServiceKeyId" });
export const CountersignIdSchema = idOf("cs").meta({ id: "CountersignId" });
export const ClearanceIdSchema = idOf("clr").meta({ id: "ClearanceId" });
export const PartnerApprovalIdSchema = idOf("pap").meta({ id: "PartnerApprovalId" });
export const StopOrderIdSchema = idOf("stop").meta({ id: "StopOrderId" });
export const SubmissionIdSchema = idOf("sub").meta({ id: "SubmissionId" });
export const InstanceIdSchema = idOf("inst").meta({ id: "InstanceId" });

const TimeSchema = z.iso.datetime();

/** A public key: Ed25519 by default, ECDSA P-256 where a KMS or a passkey only offers that. */
export const PublicKeySchema = z
  .strictObject({
    alg: z.enum(["ed25519", "ecdsa-p256-sha256"]),
    /** DER SubjectPublicKeyInfo, base64. */
    spki: Base64Schema.min(40).max(400),
  })
  .meta({ id: "PublicKey" });

const AuthorityIdSchema = z.string().regex(/^[a-z][a-z0-9-]{1,62}$/);

/**
 * An authority Forgeron runs. release-ca: short certificates of build workers and CI (10
 * minutes). identity-ca: Identity certificates of developers' device keys (7 days), and the
 * Forgeron signature on a Countersign. review: review statements and Clearances. revocation: the
 * revocation list. runtime: runtime releases and integrity verdicts. timestamp: RFC 3161 time,
 * since a tile-based log entry carries no signed time. official: the seal of Forgeron's own apps,
 * held in the KMS and used by the release pipeline only; it is what makes an app Official.
 */
export const ForgeronAuthoritySchema = z
  .strictObject({
    id: AuthorityIdSchema,
    role: z.enum([
      "release-ca",
      "identity-ca",
      "review",
      "revocation",
      "runtime",
      "timestamp",
      "official",
    ]),
    key: PublicKeySchema,
    validFrom: TimeSchema,
    validUntil: TimeSchema.optional(),
  })
  .meta({ id: "ForgeronAuthority" });

/**
 * An organization's own root (`stackforge trust init-root`): it certifies the Identities and
 * signs the Countersigns of that organization, and seals for internal distribution in that
 * organization only. Never Clearance, never another organization.
 */
export const OrganizationAuthoritySchema = z
  .strictObject({
    id: AuthorityIdSchema,
    role: z.literal("organization"),
    owner: HandleSchema,
    key: PublicKeySchema,
    validFrom: TimeSchema,
    validUntil: TimeSchema.optional(),
  })
  .meta({ id: "OrganizationAuthority" });

export const TrustAuthoritySchema = z
  .discriminatedUnion("role", [ForgeronAuthoritySchema, OrganizationAuthoritySchema])
  .meta({ id: "TrustAuthority" });

/** A transparency log the seals are entered in. */
export const TrustLogSchema = z
  .strictObject({
    id: AuthorityIdSchema,
    /** rekor-v2 for the public-good tile log format (C2SP tlog-tiles). */
    kind: z.literal("rekor-v2"),
    url: z.url(),
    key: PublicKeySchema,
    validFrom: TimeSchema,
    validUntil: TimeSchema.optional(),
  })
  .meta({ id: "TrustLog" });

/**
 * What a runtime trusts. Forgeron's copy is a TUF target, updated from the root embedded in the
 * runtime; a self-hosted organization adds its own authority with `trust init-root`. `version`
 * only goes up: a runtime refuses an older one, and one past `expiresAt`.
 */
export const TrustRootSchema = z
  .strictObject({
    format: z.literal(TRUST_ROOT_FORMAT),
    version: z.int().min(1),
    issuedAt: TimeSchema,
    expiresAt: TimeSchema,
    authorities: z.array(TrustAuthoritySchema).min(1).max(64),
    logs: z.array(TrustLogSchema).max(16),
  })
  .meta({ id: "TrustRoot", description: "The authorities and logs a Stackforge runtime trusts" });

/** One signature of a TrustEnvelope. */
export const TrustSignatureSchema = z
  .strictObject({
    /** The authority id, the device id, or the passkey credential id that signed. */
    keyid: z.string().min(1).max(200),
    sig: Base64Schema.min(1),
    /** The signer's certificate (DER, base64), when the key is certified rather than listed. */
    certificate: Base64Schema.optional(),
    /**
     * A passkey cannot sign bytes directly: it signs authenticatorData and the hash of
     * clientDataJSON, whose challenge is the base64url SHA-256 of the DSSE pre-authentication
     * encoding. Both are kept so that anyone can check it again.
     */
    webauthn: z
      .strictObject({ authenticatorData: Base64UrlSchema, clientDataJSON: Base64UrlSchema })
      .optional(),
  })
  .meta({ id: "TrustSignature" });

/** A DSSE envelope around one document of this contract. */
export const TrustEnvelopeSchema = z
  .strictObject({
    payloadType: z.enum(Object.values(TRUST_PAYLOAD_TYPES) as [string, ...string[]]),
    payload: Base64Schema.min(1),
    signatures: z.array(TrustSignatureSchema).min(1).max(4),
  })
  .meta({ id: "TrustEnvelope", description: "A signed Trust document (DSSE)" });

// Identity -------------------------------------------------------------------------------------

/** A developer at a workstation: one key per device, created at `stackforge login`. */
const PersonSubjectSchema = z.strictObject({
  kind: z.literal("person"),
  account: AccountIdSchema,
  handle: HandleSchema,
  name: z.string().min(1).max(120),
  device: z.strictObject({ id: DeviceIdSchema, name: z.string().min(1).max(120) }),
});

/** A CI job, known by the OIDC token its provider issued (no stored secret). */
const CiSubjectSchema = z.strictObject({
  kind: z.literal("ci"),
  provider: z.enum(["github", "gitlab"]),
  repository: z.string().min(1).max(200),
  workflow: z.string().min(1).max(300),
  ref: z.string().min(1).max(300),
});

/** A service key (`stackforge keys create`), owned by an organization and limited to apps. */
const ServiceKeySubjectSchema = z.strictObject({
  kind: z.literal("service-key"),
  id: ServiceKeyIdSchema,
  owner: HandleSchema,
  can: z.array(z.enum(["deploy", "seal", "submit"])).min(1),
  apps: z.array(OwnedIdSchema).min(1),
});

/** A Forgeron Cloud build worker: no key of its own, a 10-minute certificate per build. */
const BuildWorkerSubjectSchema = z.strictObject({
  kind: z.literal("build-worker"),
  build: z.string().regex(/^dep_[0-9A-HJKMNP-TV-Z]{26}$/),
});

/**
 * An organization's server (a cell of Forgeron Cloud, or a self-hosted runtime): a key made when
 * it starts and enrolled in Forgeron Cloud. It authenticates the server when it pulls versions
 * and signs its integrity reports. Bound to one organization.
 */
const InstanceSubjectSchema = z.strictObject({
  kind: z.literal("instance"),
  id: InstanceIdSchema,
  organization: HandleSchema,
  hosting: z.enum(["forgeron-cloud", "self-hosted"]),
});

/**
 * What an Identity certificate asserts, in its Stackforge extension, and what `stackforge whoami
 * --json` prints. `organizations` are the memberships an organization countersigned.
 */
export const IdentitySchema = z
  .strictObject({
    format: z.literal(IDENTITY_FORMAT),
    subject: z.discriminatedUnion("kind", [
      PersonSubjectSchema,
      CiSubjectSchema,
      ServiceKeySubjectSchema,
      BuildWorkerSubjectSchema,
      InstanceSubjectSchema,
    ]),
    organizations: z
      .array(z.strictObject({ handle: HandleSchema, countersign: CountersignIdSchema }))
      .max(32),
    issuedAt: TimeSchema,
    expiresAt: TimeSchema,
  })
  .meta({ id: "Identity", description: "Who holds a key, as an Identity certificate says it" });

// Countersign ----------------------------------------------------------------------------------

/**
 * An organization says a developer is one of its own. Signed by an admin's passkey, then by
 * Forgeron (identity-ca) after checking that passkey, or by the organization's own authority.
 * `seal-for-organization` lets the member seal with `signedFor` set to the organization, which is
 * what makes the organization's Clearances apply.
 */
export const CountersignSchema = z
  .strictObject({
    format: z.literal(COUNTERSIGN_FORMAT),
    id: CountersignIdSchema,
    organization: HandleSchema,
    member: z.strictObject({ account: AccountIdSchema, handle: HandleSchema }),
    scopes: z.array(z.enum(["seal-for-organization", "deploy", "submit"])).min(1),
    issuedBy: z.strictObject({ account: AccountIdSchema, credential: z.string().min(1).max(200) }),
    issuedAt: TimeSchema,
    /** Absent: valid until revoked. */
    expiresAt: TimeSchema.optional(),
  })
  .meta({ id: "Countersign", description: "An organization vouches for one of its developers" });

// Clearance ------------------------------------------------------------------------------------

/** A permission name of the C2 catalog that only Clearance unlocks (system.*, feature.*). */
const ClearedPermissionSchema = z
  .string()
  .regex(/^(system|feature)\.[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/);

/** The app versions a Clearance covers; absent `until` = every later version. */
const ClearedVersionsSchema = z.strictObject({
  from: SemverSchema,
  until: SemverSchema.optional(),
});

/**
 * Version 1: permissions one app identifier may use, optionally for one organization only (then
 * honored only when the release is signedFor it, and only in its server). Still honored: the
 * system apps carry some.
 */
const Clearance1Schema = z
  .strictObject({
    format: z.literal(CLEARANCE_FORMAT),
    id: ClearanceIdSchema,
    app: OwnedIdSchema,
    organization: HandleSchema.optional(),
    permissions: z.array(ClearedPermissionSchema).min(1).max(32),
    versions: ClearedVersionsSchema.optional(),
    submission: SubmissionIdSchema,
    outcome: z.string().regex(/^T-2[0-9]{2}$/),
    issuedAt: TimeSchema,
    expiresAt: TimeSchema.optional(),
  })
  .meta({ id: "Clearance1" });

/** Who a Clearance is granted to: a person, whatever their device, or an organization. */
const ClearedPublisherSchema = z
  .discriminatedUnion("kind", [
    z
      .strictObject({ kind: z.literal("person"), account: AccountIdSchema, handle: HandleSchema })
      .meta({ id: "ClearedPerson" }),
    z
      .strictObject({ kind: z.literal("organization"), handle: HandleSchema })
      .meta({ id: "ClearedOrganization" }),
  ])
  .meta({ id: "ClearedPublisher" });

/** Where a Clearance is honored: every instance of an organization, or one of them. */
const ClearedPlaceSchema = z
  .strictObject({ organization: HandleSchema, instance: InstanceIdSchema.optional() })
  .meta({ id: "ClearedPlace" });

/**
 * Version 2: permissions granted in advance to who publishes (`publishers`: a group is a list),
 * to app identifiers (`apps`), in some places (`places`). At least one is there, and every one
 * that is there must match. One that names only places covers `feature.*` alone, and it always
 * ends, 12 months after `issuedAt` at most (`clearanceProblems`).
 */
const Clearance2Schema = z
  .strictObject({
    format: z.literal(CLEARANCE_2_FORMAT),
    id: ClearanceIdSchema,
    publishers: z.array(ClearedPublisherSchema).min(1).max(64).optional(),
    apps: z.array(OwnedIdSchema).min(1).max(64).optional(),
    places: z.array(ClearedPlaceSchema).min(1).max(64).optional(),
    permissions: z.array(ClearedPermissionSchema).min(1).max(32),
    versions: ClearedVersionsSchema.optional(),
    /** The Submission whose review granted it, when there was one. */
    submission: SubmissionIdSchema.optional(),
    issuedAt: TimeSchema,
    expiresAt: TimeSchema,
  })
  .meta({ id: "Clearance2" });

/**
 * A Clearance, which Forgeron grants after a review and signs with its review key: exceptional
 * permissions, checked offline. The install package carries it.
 */
export const ClearanceSchema = z
  .discriminatedUnion("format", [Clearance1Schema, Clearance2Schema])
  .meta({ id: "Clearance", description: "Exceptional access granted by Forgeron" });

// Partner approval -----------------------------------------------------------------------------

/**
 * Forgeron's approval of one app of a verified partner publisher, after the deeper review of a
 * `partner-app` Submission. Signed by the review key. A release that carries it, sealed by the
 * partner's own key, shows the Partner badge as long as the approval is valid, the app is the
 * one named and every permission it asks for is within `permissionCeiling`. It grants no
 * permission by itself: a system.* or feature.* one still needs its Clearance.
 */
export const PartnerApprovalSchema = z
  .strictObject({
    format: z.literal(PARTNER_APPROVAL_FORMAT),
    id: PartnerApprovalIdSchema,
    app: OwnedIdSchema,
    /** The verified publisher: the account (or organization) that sealed it. */
    publisher: z.strictObject({ account: AccountIdSchema, handle: HandleSchema }),
    /** The permissions the app may ask for while it keeps the badge; more means a new review. */
    permissionCeiling: z.array(z.string().min(1).max(100)).max(128),
    submission: SubmissionIdSchema,
    issuedAt: TimeSchema,
    /** At most 12 months after `issuedAt` (`partnerApprovalProblems`). */
    expiresAt: TimeSchema,
  })
  .meta({ id: "PartnerApproval", description: "Forgeron approves an app of a verified partner" });

// Revocations ----------------------------------------------------------------------------------

export const RevocationKindSchema = z.enum([
  "identity-certificate",
  "device",
  "service-key",
  "countersign",
  "clearance",
  "partner-approval",
  "bundle",
  "runtime",
  "authority",
]);

/**
 * One revoked thing. `subject` is the id of its kind: a certificate's serial (hex), a device, key,
 * countersign or clearance id, a bundle or runtime digest, an authority id. What stands on it no
 * longer installs, nor comes back, whenever it was sealed (SF6005); `reason` says why, to people
 * and to whatever decides about the versions already in service.
 */
export const RevocationSchema = z
  .strictObject({
    kind: RevocationKindSchema,
    subject: z.string().min(1).max(200),
    reason: z.enum([
      "key-compromise",
      "superseded",
      "left-organization",
      "policy",
      "malware",
      /** A flaw in the version, not an intent of its author. */
      "vulnerability",
      /** A Clearance taken back: the permission goes, not the app. */
      "right-withdrawn",
      "account-closed",
    ]),
    revokedAt: TimeSchema,
    /**
     * For a stolen key or device: since when it may have been in other hands, when that is known.
     * Never after `revokedAt`. A version proven older than that still installs and comes back
     * ({@link stolenSince}); without it, none is.
     */
    compromisedAt: TimeSchema.optional(),
  })
  .meta({ id: "Revocation" });

/**
 * Forgeron pauses versions of one app that do harm, wherever they are in service: its pages, jobs,
 * webhooks and mails stop, its data stays. Unlike a revocation, which only keeps a version from
 * installing, it takes a running app away from its people, so it needs two signatures, by the
 * `revocation` and the `review` keys ({@link verifyStop}), and names each version by its digest:
 * never a whole app or publisher.
 */
export const StopOrderSchema = z
  .strictObject({
    format: z.literal(STOP_ORDER_FORMAT),
    id: StopOrderIdSchema,
    app: OwnedIdSchema,
    versions: z
      .array(z.strictObject({ version: SemverSchema, digest: DigestSchema }))
      .min(1)
      .max(100),
    /** `malware`, a version signed with a stolen key, or a flaw that is being exploited. */
    reason: z.enum(["malware", "key-compromise", "vulnerability"]),
    /** What happened, for the people of the app. */
    message: z.string().min(1).max(500),
    /** A version known to be safe, to go to. */
    safeVersion: SemverSchema.optional(),
    issuedAt: TimeSchema,
  })
  .meta({ id: "StopOrder", description: "Forgeron pauses dangerous versions of one app" });

/** The end of a stop order, signed by the same two keys: its versions may run again. */
export const StopLiftSchema = z
  .strictObject({
    format: z.literal(STOP_LIFT_FORMAT),
    order: StopOrderIdSchema,
    message: z.string().min(1).max(500).optional(),
    issuedAt: TimeSchema,
  })
  .meta({ id: "StopLift", description: "Forgeron ends a stop order" });

/**
 * The revocation list: a TUF target, signed by the revocation key. `sequence` only goes up. A
 * runtime that cannot get a list newer than `nextUpdate` plus 30 days shows the Integrity banner;
 * it never deletes data or blocks export.
 */
export const RevocationsSchema = z
  .strictObject({
    format: z.literal(REVOCATIONS_FORMAT),
    sequence: z.int().min(1),
    issuedAt: TimeSchema,
    nextUpdate: TimeSchema,
    entries: z.array(RevocationSchema).max(100_000),
    /**
     * The stop orders and their lifts, each in its own envelope with its own two signatures. A
     * server keeps an order until it sees its lift: one that leaves this list still holds.
     */
    stops: z
      .array(z.strictObject({ order: TrustEnvelopeSchema, lift: TrustEnvelopeSchema.optional() }))
      .max(1000)
      .optional(),
  })
  .meta({ id: "Revocations", description: "What Forgeron revoked, signed and numbered" });

// Ticket ---------------------------------------------------------------------------------------

/** `sft1.<base64url claims>.<base64url HMAC-SHA256>`: the host's proof of who a call is for. */
export const TICKET_PATTERN = /^sft1\.[A-Za-z0-9_-]{16,3000}\.[A-Za-z0-9_-]{43}$/;

/**
 * A person of the organization. People who use apps have no Forgeron Cloud account: they live in
 * the organization's server (C10, sign-in), with an id local to it.
 */
const UserActorSchema = z.strictObject({
  kind: z.literal("user"),
  person: idOf("per"),
  /** The app session, for the audit log and for revoking it. */
  session: idOf("ses"),
  /** The access levels and profiles the person holds in this app (C2 vocabulary). */
  access: z.array(z.string().min(1).max(64)).max(64),
  /** How and when the person last proved who they are: actions that ask `confirm: "passkey"`. */
  assurance: z.strictObject({
    method: z.enum(["passkey", "email_code", "company"]),
    at: z.int().min(0),
  }),
});

const JobActorSchema = z.strictObject({
  kind: z.literal("job"),
  /** The queue, schedule or job name of the manifest. */
  name: z.string().min(1).max(120),
  /** The run id of host-api/1 (timer id, or `<name>@<scheduled_at>` for a cron). */
  run: z.string().min(1).max(200),
  /** The person who started it, when one did. */
  onBehalfOf: idOf("per").optional(),
});

/** Another app of the organization that calls this one by itself: no person is behind it. */
const AppActorSchema = z.strictObject({ kind: z.literal("app"), app: OwnedIdSchema });

/** Whoever asks at the public address of an app: nobody signed in, so nobody is named. */
const AnyoneActorSchema = z.strictObject({
  kind: z.literal("anyone"),
  /** Made by the host from the network address and the day, which it does not say. */
  id: z.string().regex(/^v_[0-9a-f]{16}$/),
});

/** A guest of the app, who is no member of the Organization and exists in this app alone. */
const GuestActorSchema = z.strictObject({
  kind: z.literal("guest"),
  // Named: in Rust, the `id` of two actors would otherwise be one type, of the first pattern.
  id: idOf("gst").meta({ id: "GuestId" }),
});

/**
 * A program the Organization gave an account of its own (`sfk_` keys): what it may do is said app
 * by app, and it stays when the person who made it leaves.
 */
const MachineActorSchema = z.strictObject({
  kind: z.literal("machine"),
  machine: idOf("mch"),
  /** The key it came with, for the audit log and for revoking it. */
  key: idOf("key"),
  access: z.array(z.string().min(1).max(64)).max(64),
});

/**
 * The claims inside a ticket. The host front issues it for each request, job run or delivery;
 * the app copies it as `ctx.ticket`; the host checks the MAC, the expiry and that `app` is the
 * caller, then takes the actor from here and nowhere else.
 */
export const TicketClaimsSchema = z
  .strictObject({
    v: z.literal(1),
    /** The host instance that issued it: a ticket never crosses servers. */
    host: z.string().min(1).max(64),
    app: OwnedIdSchema,
    rid: z.string().min(1).max(128),
    actor: z.discriminatedUnion("kind", [
      UserActorSchema,
      JobActorSchema,
      AppActorSchema,
      AnyoneActorSchema,
      GuestActorSchema,
      MachineActorSchema,
    ]),
    /** How many apps led each other to this work; absent, none did. */
    hops: z.int().min(0).max(64).optional(),
    /** Seconds since the epoch. */
    iat: z.int().min(0),
    exp: z.int().min(0),
  })
  .meta({ id: "TicketClaims", description: "What a host ticket (sft1) says" });

// Integrity ------------------------------------------------------------------------------------

export const PlatformSchema = z
  .enum(["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64", "windows-x64"])
  .meta({ id: "Platform" });

/**
 * An official runtime release: a TUF target signed by the runtime key. Each artifact names the
 * archive that is downloaded and the executable inside it: the runtime checks its own binary
 * against `executable` at start and every hour, offline (version 2: version 1 only had the
 * archive's digest, which a running binary cannot compare itself with).
 */
export const RuntimeReleaseSchema = z
  .strictObject({
    format: z.literal(RUNTIME_RELEASE_FORMAT),
    version: SemverSchema,
    channel: z.enum(["stable", "beta"]),
    publishedAt: TimeSchema,
    artifacts: z
      .array(
        z.strictObject({
          platform: PlatformSchema,
          /** What is downloaded and unpacked. */
          archive: z.strictObject({
            file: z.string().regex(/^[A-Za-z0-9._-]{1,120}$/),
            size: z.int().min(1),
            digest: DigestSchema,
          }),
          /** The runtime's executable once unpacked. */
          executable: z.strictObject({
            /** Its path inside the archive; a segment starts with a letter or digit (no `..`). */
            path: z
              .string()
              .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}(\/[A-Za-z0-9][A-Za-z0-9._-]{0,119}){0,7}$/),
            size: z.int().min(1),
            digest: DigestSchema,
            /** BLAKE3 of the same bytes, for the hourly self-check (7 ms for 30 MB). */
            blake3: z.string().regex(/^blake3:[0-9a-f]{64}$/),
          }),
        }),
      )
      .min(1)
      .max(16),
    /** The contract majors this runtime serves. */
    contracts: z.strictObject({
      bundle: z.array(z.int().min(1)).min(1),
      manifest: z.array(z.int().min(1)).min(1),
      "host-api": z.array(z.int().min(1)).min(1),
    }),
    source: z.strictObject({
      repository: z.url(),
      commit: z.string().regex(/^[0-9a-f]{40}$/),
    }),
    supportedUntil: TimeSchema.optional(),
  })
  .meta({ id: "RuntimeRelease", description: "An official Forgeron Runtime release" });

/** What a seal check found for one installed app. */
export const SealStatusSchema = z
  .enum(["verified", "development", "unverified", "revoked"])
  .meta({ id: "SealStatus" });

/**
 * What a server tells Forgeron Cloud about itself, signed by its instance key, in answer to a
 * nonce. Never a value, a row or a person: versions, digests and statuses only.
 */
export const IntegrityReportSchema = z
  .strictObject({
    format: z.literal(INTEGRITY_REPORT_FORMAT),
    instance: z.strictObject({
      id: InstanceIdSchema,
      organization: HandleSchema,
      hosting: z.enum(["forgeron-cloud", "self-hosted"]),
    }),
    nonce: Base64UrlSchema.min(22).max(86),
    at: TimeSchema,
    runtime: z.strictObject({
      version: SemverSchema,
      platform: PlatformSchema,
      digest: DigestSchema,
      selfCheck: z.enum(["passed", "failed"]),
    }),
    trust: z.strictObject({
      rootVersion: z.int().min(1),
      revocationsSequence: z.int().min(0),
    }),
    apps: z
      .array(
        z.strictObject({
          id: OwnedIdSchema,
          version: SemverSchema,
          bundle: DigestSchema,
          seal: SealStatusSchema,
        }),
      )
      .max(1000),
    /** The head of the hash-chained audit log (C4): it proves the log was not cut. */
    audit: z.strictObject({ seq: z.int().min(0), hash: DigestSchema }),
  })
  .meta({ id: "IntegrityReport", description: "A server's signed report on its own integrity" });

/** What an unofficial or out-of-date runtime loses. Never data, never export. */
export const RestrictedFeatureSchema = z
  .enum(["clearance", "marketplace", "ai-gateway", "early-features", "support-access"])
  .meta({ id: "RestrictedFeature" });

/** Forgeron Cloud's answer to an IntegrityReport, signed by the runtime key. */
export const IntegrityVerdictSchema = z
  .strictObject({
    format: z.literal(INTEGRITY_VERDICT_FORMAT),
    instance: InstanceIdSchema,
    nonce: Base64UrlSchema.min(22).max(86),
    at: TimeSchema,
    validUntil: TimeSchema,
    status: z.enum(["official", "modified", "unknown"]),
    /** SF6xxx codes saying why, shown in the banner and in `stackforge host status`. */
    reasons: z.array(z.string().regex(/^SF6[0-9]{3}$/)).max(16),
    banner: z.boolean(),
    restricted: z.array(RestrictedFeatureSchema),
  })
  .meta({ id: "IntegrityVerdict", description: "Forgeron Cloud's signed verdict on a server" });

export type TrustRoot = z.infer<typeof TrustRootSchema>;
export type TrustAuthority = z.infer<typeof TrustAuthoritySchema>;
export type TrustEnvelope = z.infer<typeof TrustEnvelopeSchema>;
export type Identity = z.infer<typeof IdentitySchema>;
export type Countersign = z.infer<typeof CountersignSchema>;
export type Clearance = z.infer<typeof ClearanceSchema>;
export type PartnerApproval = z.infer<typeof PartnerApprovalSchema>;
export type Revocation = z.infer<typeof RevocationSchema>;
export type Revocations = z.infer<typeof RevocationsSchema>;
export type StopOrder = z.infer<typeof StopOrderSchema>;
export type StopLift = z.infer<typeof StopLiftSchema>;
export type TicketClaims = z.infer<typeof TicketClaimsSchema>;
export type RuntimeRelease = z.infer<typeof RuntimeReleaseSchema>;
export type IntegrityReport = z.infer<typeof IntegrityReportSchema>;
export type IntegrityVerdict = z.infer<typeof IntegrityVerdictSchema>;
