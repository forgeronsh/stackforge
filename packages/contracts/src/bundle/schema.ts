import { z } from "zod";

import { DigestSchema, OwnedIdSchema, SemverSchema, TextSchema } from "../common.ts";

// C1, `stackforge.bundle/1`: what bundle.json says. A bundle is a folder in dev and a
// deterministic ZIP archive (`.sfb`) everywhere else; bundle.json is its index. It lists every
// other file with its size and digest, so signing the digest of bundle.json signs the whole
// bundle (the Apple CodeResources idea, without its per-file exceptions).

export const BUNDLE_FORMAT = "stackforge.bundle/1";

/** The files that sit next to bundle.json and are never listed in it. */
export const BUNDLE_INDEX = "bundle.json";
export const BUNDLE_SIGNATURE = "signature.json";

/**
 * A path inside the bundle: `/`-separated, relative, no segment starting with a dot (so no
 * `..`, no hidden file), only the folders the format knows. The pattern has no lookahead so that
 * every JSON Schema validator and the Rust `regex` crate read it the same way.
 */
const SEGMENT = "[A-Za-z0-9_@-][A-Za-z0-9._@-]*";
export const BundlePathSchema = z
  .string()
  .max(512)
  .regex(
    new RegExp(`^(manifest\\.json|(worker|assets|migrations|config)/${SEGMENT}(/${SEGMENT})*)$`),
  )
  .meta({ id: "BundlePath", description: "A file of the bundle, relative to its root" });

export const BundleFileSchema = z
  .strictObject({
    path: BundlePathSchema,
    size: z.int().min(0),
    digest: DigestSchema,
  })
  .meta({ id: "BundleFile" });

/** The contracts a bundle was built against, by major version: what a runtime must speak. */
export const ContractRequirementsSchema = z
  .strictObject({
    manifest: z.literal(4),
    "host-api": z.int().min(1),
  })
  .meta({ id: "ContractRequirements" });

/**
 * What made the bundle, so that a Forgeron build worker can make it again byte for byte. Who
 * signed it and from where is not here: that is the signature's attestation.
 */
export const BuildInfoSchema = z
  .strictObject({
    /** Version of @stackforge/sdk the app was built with. */
    sdk: SemverSchema,
    /** Version of the stackforge CLI or build worker that wrote the bundle. */
    builder: SemverSchema,
    /** Every timestamp in the archive (seconds since 1970), from SOURCE_DATE_EPOCH or the commit. */
    sourceDateEpoch: z.int().min(315532800),
    /** Digest of the lockfile the dependencies were installed from. */
    lockfile: DigestSchema,
    source: z
      .strictObject({
        repository: z.string().min(1).max(300),
        commit: z.string().regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/),
        /** True when the working tree had changes not in the commit. */
        dirty: z.boolean(),
      })
      .optional(),
  })
  .meta({ id: "BuildInfo" });

const BundleCommon = {
  format: z.literal(BUNDLE_FORMAT),
  /** The app, or the configuration (a data domain), this bundle is a version of. */
  id: OwnedIdSchema,
  version: SemverSchema,
  build: BuildInfoSchema,
  requires: ContractRequirementsSchema,
  /** Every file but bundle.json and signature.json, sorted by path, each once. */
  files: z.array(BundleFileSchema).min(1).max(20000),
};

/** An app: code for the runtime, its manifest, its pages and its migrations. */
export const AppBundleSchema = z
  .strictObject({
    kind: z.literal("app"),
    ...BundleCommon,
    entry: z.strictObject({
      /** The ES module the runtime loads, under worker/. */
      worker: BundlePathSchema,
    }),
  })
  .meta({ id: "AppBundle" });

/**
 * A configuration signed by an organization, not an app: a data domain first (its owners, the
 * length of an agreement, its constraints). No code. V1 creates data domains in Administration;
 * this kind is how they will travel through git later.
 */
export const ConfigBundleSchema = z
  .strictObject({
    kind: z.literal("config"),
    ...BundleCommon,
    config: z.strictObject({
      type: z.enum(["data-domain"]),
      /** The configuration file, under config/. */
      path: BundlePathSchema,
      description: TextSchema.optional(),
    }),
  })
  .meta({ id: "ConfigBundle" });

export const BundleSchema = z
  .discriminatedUnion("kind", [AppBundleSchema, ConfigBundleSchema])
  .meta({ id: "Bundle", description: "bundle.json, the index of a stackforge.bundle/1" });

export type BundleFile = z.infer<typeof BundleFileSchema>;
export type AppBundle = z.infer<typeof AppBundleSchema>;
export type ConfigBundle = z.infer<typeof ConfigBundleSchema>;
export type Bundle = z.infer<typeof BundleSchema>;
