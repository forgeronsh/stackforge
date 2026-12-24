import { z } from "zod";

import { SignatureEntrySchema, SignatureEnvelopeSchema } from "../bundle/signature.ts";
import { DigestSchema, OwnedIdSchema, SemverSchema, TextSchema } from "../common.ts";
import { Diagnostic } from "../diagnostics/schema.ts";
import { HandleSchema, TrustEnvelopeSchema } from "../trust/schema.ts";

// C7, deploy: the HTTP API between `stackforge deploy` and Forgeron Cloud (build, Seal, install),
// and the install package Forgeron Cloud (or the CLI, for a self-hosted server) hands to the
// organization's server. One server per organization: no environment, no staging. JSON over
// HTTPS, `/v1/...`; errors are an ApiError with an SF code.

export const DEPLOY_REQUEST_FORMAT = "stackforge.deploy-request/1";
export const INSTALL_FORMAT = "stackforge.install/1";

const TimeSchema = z.iso.datetime();

export const DeployIdSchema = z
  .string()
  .regex(/^dep_[0-9A-HJKMNP-TV-Z]{26}$/)
  .meta({ id: "DeployId" });

/**
 * A file of the project, relative to its root: `/`-separated, no segment starting with a dot. So
 * `.env`, `.git` and every hidden file are never sent, whatever the ignore files say.
 */
const SEGMENT = "[A-Za-z0-9_@+-][A-Za-z0-9._@+-]*";
export const SourcePathSchema = z
  .string()
  .max(512)
  .regex(new RegExp(`^${SEGMENT}(/${SEGMENT})*$`))
  .meta({ id: "SourcePath", description: "A project file, relative to the project root" });

export const SourceFileSchema = z
  .strictObject({ path: SourcePathSchema, size: z.int().min(0), digest: DigestSchema })
  .meta({ id: "SourceFile" });

/** `stackforge deploy`: send the source, Forgeron Cloud builds and seals (D-018). */
const SourceDeploySchema = z.strictObject({
  kind: z.literal("source"),
  /** Every file to build from, sorted by path, each once. */
  files: z.array(SourceFileSchema).min(1).max(20_000),
  /** The lockfile among `files`: the build installs exactly it, never resolves again. */
  lockfile: SourcePathSchema,
  git: z
    .strictObject({
      repository: z.string().min(1).max(300).optional(),
      commit: z.string().regex(/^[0-9a-f]{40}$/),
      dirty: z.boolean(),
    })
    .optional(),
  /**
   * Builds is optional: the developer may build on their own machine and send the digest of the
   * bundle they got. Forgeron Cloud rebuilds from this same source and goes on only when its
   * bundle has the same digest (the build is reproducible): then it countersigns that bundle.
   * Otherwise the deploy fails with SF7012.
   */
  built: z.strictObject({ digest: DigestSchema }).optional(),
  /** internal goes live in the organization; catalog also opens a Submission (listing, update). */
  distribution: z.enum(["internal", "catalog"]).meta({ id: "SourceDistribution" }),
});

/**
 * `stackforge deploy --dev`: a bundle built on the workstation, which seals the statement Forgeron
 * Cloud wrote of it (development, 7 days),
 * or `deploy --seal-with` for a self-hosted server whose own root seals it.
 */
const BundleDeploySchema = z.strictObject({
  kind: z.literal("bundle"),
  bundle: z.strictObject({ digest: DigestSchema, size: z.int().min(1) }),
  distribution: z.enum(["development", "internal"]).meta({ id: "BundleDistribution" }),
});

/** `POST /v1/orgs/{org}/apps/{app}/deploys` */
export const DeployRequestSchema = z
  .strictObject({
    format: z.literal(DEPLOY_REQUEST_FORMAT),
    organization: HandleSchema,
    app: OwnedIdSchema,
    from: z.discriminatedUnion("kind", [SourceDeploySchema, BundleDeploySchema]),
    message: TextSchema.optional(),
    cli: z.strictObject({ version: SemverSchema }),
  })
  .meta({ id: "DeployRequest", description: "What `stackforge deploy` asks Forgeron Cloud" });

export const DeployStateSchema = z
  .enum([
    "uploading",
    "queued",
    "building",
    "waiting-seal",
    "waiting-confirmation",
    "waiting-approval",
    "installing",
    "live",
    "failed",
    "cancelled",
    "superseded",
  ])
  .meta({ id: "DeployState" });

/** The steps the CLI draws, in order (C7, "Les étapes"). */
export const DeployStepNameSchema = z
  .enum(["upload", "install-deps", "analyze", "build", "seal", "check", "migrate", "install"])
  .meta({ id: "DeployStepName" });

export const DeployStepSchema = z
  .strictObject({
    name: DeployStepNameSchema,
    state: z.enum(["pending", "running", "done", "failed", "skipped"]),
    startedAt: TimeSchema.optional(),
    endedAt: TimeSchema.optional(),
  })
  .meta({ id: "DeployStep" });

/** A migration the new version applies, with what it does when it cannot be undone. */
const PendingMigrationSchema = z.strictObject({
  name: z.string().regex(/^[0-9]{14}_[a-z0-9_]+\.sql$/),
  destructive: z.boolean(),
  /** For a destructive one: what goes, in words (`drops column deals.legacy_stage`). */
  effects: z.array(TextSchema).max(32),
});

/**
 * What a deploy waits for. seal: the CLI signs the release statement with the device key (the
 * developer's Seal, beside Forgeron Cloud's build seal). confirm: a destructive migration, typed
 * by the developer. approval: an admin of the organization, when the version asks for more access.
 */
export const DeployNeedsSchema = z
  .strictObject({
    seal: z
      .strictObject({
        bundle: DigestSchema,
        /** Base64 of the in-toto ReleaseStatement (C1) to sign, as the DSSE payload. */
        statement: z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/),
        expiresAt: TimeSchema,
      })
      .optional(),
    confirm: z.strictObject({ migrations: z.array(PendingMigrationSchema).min(1) }).optional(),
    approval: z
      .strictObject({
        /** Permissions, Enclaves and Bridges the version adds, as the admin will read them. */
        added: z.array(z.string().min(1).max(200)).min(1),
        url: z.url(),
      })
      .optional(),
  })
  .meta({ id: "DeployNeeds" });

/** `GET /v1/deploys/{id}`, and the answer of every call that changes a deploy. */
export const DeploySchema = z
  .strictObject({
    id: DeployIdSchema,
    organization: HandleSchema,
    app: OwnedIdSchema,
    /** Known once the analysis read app.ts. */
    version: SemverSchema.optional(),
    kind: z.enum(["deploy", "rollback"]),
    state: DeployStateSchema,
    distribution: z.enum(["internal", "catalog", "development"]),
    requestedBy: z.strictObject({
      identity: z.string().min(1).max(300),
      via: z.enum(["workstation", "ci", "service-key"]),
    }),
    createdAt: TimeSchema,
    updatedAt: TimeSchema,
    /** In state uploading: the digests Forgeron Cloud does not hold yet. */
    missing: z.array(DigestSchema),
    steps: z.array(DeployStepSchema),
    needs: DeployNeedsSchema.optional(),
    bundle: z.strictObject({ digest: DigestSchema, size: z.int().min(1) }).optional(),
    /** The Submission opened for a catalog distribution. */
    submission: z
      .string()
      .regex(/^sub_[0-9A-HJKMNP-TV-Z]{26}$/)
      .optional(),
    error: z
      .strictObject({ code: z.string().regex(/^SF[0-9]{4}$/), message: TextSchema })
      .optional(),
    /** The deploy's page in Forgeron Cloud. */
    url: z.url(),
  })
  .meta({ id: "Deploy", description: "A deploy in Forgeron Cloud" });

const EventBase = { seq: z.int().min(1), at: TimeSchema };

/** One line of `GET /v1/deploys/{id}/events` (NDJSON, resumable with `?after=<seq>`). */
export const DeployEventSchema = z
  .discriminatedUnion("type", [
    z.strictObject({ ...EventBase, type: z.literal("step"), step: DeployStepSchema }),
    z.strictObject({
      ...EventBase,
      type: z.literal("log"),
      step: DeployStepNameSchema,
      stream: z.enum(["stdout", "stderr"]),
      line: z.string().max(8192),
    }),
    /** The findings of one step at once (the analysis gives them together). */
    z.strictObject({
      ...EventBase,
      type: z.literal("diagnostics"),
      step: DeployStepNameSchema,
      diagnostics: z.array(Diagnostic).min(1).max(500),
    }),
    z.strictObject({
      ...EventBase,
      type: z.literal("state"),
      state: DeployStateSchema,
      needs: DeployNeedsSchema.optional(),
    }),
  ])
  .meta({ id: "DeployEvent", description: "One line of a deploy's event stream" });

/** `POST /v1/deploys/{id}/seal`: the developer's seal on the built bundle (role publisher). */
export const DeploySealSchema = z
  .strictObject({ entry: SignatureEntrySchema })
  .meta({ id: "DeploySeal" });

/** `POST /v1/deploys/{id}/confirm`: the destructive migrations the developer accepts, by name. */
export const DeployConfirmSchema = z
  .strictObject({ migrations: z.array(z.string().regex(/^[0-9]{14}_[a-z0-9_]+\.sql$/)).min(1) })
  .meta({ id: "DeployConfirm" });

/**
 * `POST /v1/orgs/{org}/apps/{app}/rollbacks`: install an earlier sealed bundle again, no build.
 * The server takes a SQLite restore point just before each migration. When the target version
 * has an older schema, going back means restoring that point, which loses what was written
 * since: `restore: "before-migration"` says the developer accepts it (otherwise SF7008).
 */
export const RollbackRequestSchema = z
  .strictObject({
    to: SemverSchema,
    restore: z.enum(["none", "before-migration"]),
    message: TextSchema.optional(),
  })
  .meta({ id: "RollbackRequest" });

/**
 * A version ready for an organization's server. The server pulls it: its version agent asks
 * Forgeron Cloud (`GET /v1/instances/{id}/installs?after=<seq>`, authenticated by the instance
 * Identity), checks it offline, takes a restore point, migrates and switches. A self-hosted
 * server linked to Forgeron Cloud pulls the same way; one that is not receives it from
 * `stackforge deploy --seal-with` (`POST /v1/installs` on the server). It carries everything the
 * server needs to check it offline: seals, Clearances, Countersigns.
 */
export const InstallPackageSchema = z
  .strictObject({
    format: z.literal(INSTALL_FORMAT),
    /** Position in the organization's install queue: the agent asks for what comes after. */
    seq: z.int().min(1),
    organization: HandleSchema,
    reason: z.enum(["deploy", "rollback", "update"]),
    deploy: DeployIdSchema.optional(),
    /** The .sfb, fetched by digest from the blob store or sent as the request's second part. */
    bundle: z.strictObject({ digest: DigestSchema, size: z.int().min(1), url: z.url().optional() }),
    signature: SignatureEnvelopeSchema,
    clearances: z.array(TrustEnvelopeSchema).max(32),
    countersigns: z.array(TrustEnvelopeSchema).max(8),
    /** sha256 of the migration names and digests, in order: the schema the version expects. */
    migrations: DigestSchema,
    /** For a rollback to an older schema: restore the point taken before that migration. */
    restore: z.strictObject({ before: z.string().regex(/^[0-9]{14}_[a-z0-9_]+\.sql$/) }).optional(),
    /** Set when the version asked for more access and an admin said yes. */
    approval: z
      .strictObject({ account: z.string().regex(/^acct_[0-9A-HJKMNP-TV-Z]{26}$/), at: TimeSchema })
      .optional(),
    /** The destructive migrations the developer confirmed; the server refuses any other one. */
    confirmedMigrations: z.array(z.string().regex(/^[0-9]{14}_[a-z0-9_]+\.sql$/)),
  })
  .meta({
    id: "InstallPackage",
    description: "A sealed version handed to an organization's server",
  });

/** The body of every error of the deploy and install APIs. */
export const ApiErrorSchema = z
  .strictObject({
    error: z.strictObject({
      code: z.string().regex(/^SF[0-9]{4}$/),
      status: z.int().min(400).max(599),
      message: TextSchema,
      retryable: z.boolean(),
      diagnostics: z.array(Diagnostic).optional(),
    }),
  })
  .meta({ id: "ApiError", description: "An error of the Forgeron Cloud or server API" });

export type DeployRequest = z.infer<typeof DeployRequestSchema>;
export type Deploy = z.infer<typeof DeploySchema>;
export type DeployEvent = z.infer<typeof DeployEventSchema>;
export type DeployState = z.infer<typeof DeployStateSchema>;
export type InstallPackage = z.infer<typeof InstallPackageSchema>;
export type ApiError = z.infer<typeof ApiErrorSchema>;
