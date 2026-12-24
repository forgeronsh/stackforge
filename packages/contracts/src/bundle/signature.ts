import { z } from "zod";

import { DigestSchema, OwnedIdSchema, SemverSchema } from "../common.ts";

// signature.json, next to bundle.json. C1 fixes where the signature lives and its shape; C9
// (Trust) will fix which roots, certificates and logs a runtime accepts.
//
// Each entry is a Sigstore bundle v0.3 (same field names, same media type), so that any Sigstore
// verifier can check it: a DSSE envelope around an in-toto Statement whose single subject is the
// digest of bundle.json. Several entries let a catalog release carry the publisher's signature
// and Forgeron's review countersignature side by side, without touching the bundle.

export const SIGNATURE_FORMAT = "stackforge.signature/1";
export const SIGSTORE_BUNDLE_MEDIA_TYPE = "application/vnd.dev.sigstore.bundle.v0.3+json";
export const IN_TOTO_PAYLOAD_TYPE = "application/vnd.in-toto+json";
export const IN_TOTO_STATEMENT_TYPE = "https://in-toto.io/Statement/v1";
export const RELEASE_PREDICATE_TYPE =
  "https://github.com/forgeronsh/stackforge/attestation/release/v1";
export const REVIEW_PREDICATE_TYPE =
  "https://github.com/forgeronsh/stackforge/attestation/review/v1";

const Base64Schema = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/);

/** An entry of a transparency log, as Sigstore's Rekor returns it. C9 will tighten it. */
const TlogEntrySchema = z
  .looseObject({
    logIndex: z.string().regex(/^[0-9]+$/),
    logId: z.looseObject({ keyId: Base64Schema }),
    integratedTime: z.string().regex(/^[0-9]+$/),
  })
  .meta({ id: "TlogEntry" });

/**
 * Keyless: a short-lived certificate (10 minutes for a build, 7 days for a developer's device).
 * No log entry is asked for: a verifier checks the certificate's own validity when it installs.
 */
const CertificateMaterialSchema = z.strictObject({
  certificate: z.strictObject({ rawBytes: Base64Schema }),
  tlogEntries: z.array(TlogEntrySchema),
});

/** A long-lived key known to the runtime by a hint: an organization's own root, self-hosting. */
const PublicKeyMaterialSchema = z.strictObject({
  publicKey: z.strictObject({ hint: z.string().min(1).max(200) }),
  tlogEntries: z.array(TlogEntrySchema),
});

export const SignatureEntrySchema = z
  .strictObject({
    /**
     * publisher: the developer, their CI or a service key. build: a Forgeron build worker that
     * built the bundle from source. review: Forgeron after a catalog or Clearance review.
     */
    role: z.enum(["publisher", "build", "review"]),
    mediaType: z.literal(SIGSTORE_BUNDLE_MEDIA_TYPE),
    verificationMaterial: z.union([CertificateMaterialSchema, PublicKeyMaterialSchema]),
    dsseEnvelope: z.strictObject({
      /** Base64 of the in-toto Statement (ReleaseStatement or ReviewStatement). */
      payload: Base64Schema,
      payloadType: z.literal(IN_TOTO_PAYLOAD_TYPE),
      signatures: z
        .array(z.strictObject({ sig: Base64Schema, keyid: z.string().optional() }))
        .length(1),
    }),
  })
  .meta({ id: "SignatureEntry" });

export const SignatureEnvelopeSchema = z
  .strictObject({
    format: z.literal(SIGNATURE_FORMAT),
    /** The digest of bundle.json (canonical JSON, RFC 8785) that every entry signs. */
    subject: DigestSchema,
    signatures: z.array(SignatureEntrySchema).min(1).max(8),
  })
  .meta({ id: "SignatureEnvelope", description: "signature.json of a stackforge.bundle/1" });

const SubjectSchema = z
  .array(
    z.strictObject({
      name: z.literal("bundle.json"),
      digest: z.strictObject({ sha256: z.string().regex(/^[0-9a-f]{64}$/) }),
    }),
  )
  .length(1);

/**
 * How the bundle reaches organizations. Unverified is not here: an unverified bundle has no
 * signature, or one from a root the runtime does not know.
 */
export const DistributionSchema = z.enum(["internal", "catalog", "development"]);

/** What the publisher (or the build worker) asserts when it signs a release. */
export const ReleasePredicateSchema = z
  .strictObject({
    app: z.strictObject({ id: OwnedIdSchema, version: SemverSchema }),
    distribution: DistributionSchema,
    /** Who owns the identifier: the prefix of the app id. */
    owner: z.strictObject({
      kind: z.enum(["person", "organization"]),
      handle: z.string().regex(/^[a-z][a-z0-9-]{0,38}$/),
    }),
    /**
     * The organization the signer acted for. A Clearance granted to an organization is honored
     * only when this matches, and only on that organization's server.
     */
    signedFor: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,38}$/)
      .optional(),
    signer: z.strictObject({
      /** The person's account, the CI identity (repository and workflow) or the service key id. */
      identity: z.string().min(1).max(300),
      via: z.enum(["workstation", "ci", "build-worker", "service-key"]),
    }),
    /** Digest of manifest.json, and of its permissions and data sections alone (shown to admins). */
    manifest: z.strictObject({ digest: DigestSchema, permissions: DigestSchema }),
    /** Clearances this release uses, each by the id of the grant Forgeron Cloud gave. */
    grants: z.array(z.strictObject({ permission: z.string().min(1), grant: z.string().min(1) })),
    /** RFC 3339. Set for development releases (7 days). */
    expiresAt: z.iso.datetime().optional(),
    /**
     * When Forgeron built or checked the bundle, written by Forgeron before it seals. It is the
     * secure timestamp of the developer's seal: their 7-day certificate must have been valid
     * then, not on the day someone installs. Trusted only under Forgeron's own seal.
     */
    builtAt: z.iso.datetime().optional(),
  })
  .meta({ id: "ReleasePredicate" });

export const ReleaseStatementSchema = z
  .strictObject({
    _type: z.literal(IN_TOTO_STATEMENT_TYPE),
    subject: SubjectSchema,
    predicateType: z.literal(RELEASE_PREDICATE_TYPE),
    predicate: ReleasePredicateSchema,
  })
  .meta({ id: "ReleaseStatement" });

/** What Forgeron asserts after a human review: a submission and its outcome code (T-2xx). */
export const ReviewStatementSchema = z
  .strictObject({
    _type: z.literal(IN_TOTO_STATEMENT_TYPE),
    subject: SubjectSchema,
    predicateType: z.literal(REVIEW_PREDICATE_TYPE),
    predicate: z.strictObject({
      /** The submission id in Forgeron Cloud. */
      submission: z.string().min(1).max(64),
      kind: z.enum(["catalog-listing", "catalog-update", "exceptional-access", "early-feature"]),
      outcome: z.string().regex(/^T-2[0-9]{2}$/),
      reviewedAt: z.iso.datetime(),
    }),
  })
  .meta({ id: "ReviewStatement" });

export type SignatureEntry = z.infer<typeof SignatureEntrySchema>;
export type SignatureEnvelope = z.infer<typeof SignatureEnvelopeSchema>;
export type ReleasePredicate = z.infer<typeof ReleasePredicateSchema>;
export type ReleaseStatement = z.infer<typeof ReleaseStatementSchema>;
export type ReviewStatement = z.infer<typeof ReviewStatementSchema>;
