import { z } from "zod";

// Building blocks shared by the contracts. Everything here is representable in JSON Schema
// (no transform, no custom check), so that the Rust types generated from it refuse the same input.

/** A non-empty line of text meant for people. */
export const TextSchema = z.string().min(1).max(2000);

/** Semantic version 2.0.0, without a leading `v`. */
export const SemverSchema = z
  .string()
  .regex(
    /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/,
  )
  .meta({ id: "Semver", description: "A semantic version, 1.4.0 or 2.0.0-beta.1" });

/**
 * A digest with its algorithm, as OCI and in-toto write it: `sha256:<64 hex>`. SHA-256 only for
 * now; the prefix leaves room for another algorithm without a new field.
 */
export const DigestSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/)
  .meta({ id: "Digest", description: "sha256:<64 lowercase hex>" });

/**
 * An identifier owned by a person or an organization: `<owner>.<name>`, `moreau.crm`,
 * `lea.todo`, `forgeron.admin`. The owner prefix is reserved in Forgeron Cloud; an organization's
 * server refuses an app whose prefix belongs to someone else. Used for apps and data domains.
 */
export const OwnedIdSchema = z
  .string()
  .min(3)
  .max(80)
  .regex(/^[a-z][a-z0-9-]{0,38}(\.[a-z][a-z0-9-]{0,38}){1,2}$/)
  .meta({ id: "OwnedId", description: "<owner>.<name>, like moreau.crm" });

/** An address of an app, before its own name: `support`. `r-` starts the addresses of replies. */
export const MAIL_ADDRESS = /^(?!r-)[a-z][a-z0-9-]{0,29}$/;

/** What a setting or a flag is called: `approval.above`, `editor`. */
export const SettingNameSchema = z
  .string()
  .max(80)
  .regex(/^[a-z][a-zA-Z0-9-]*(\.[a-z][a-zA-Z0-9-]*){0,2}$/)
  .meta({ id: "SettingName" });
