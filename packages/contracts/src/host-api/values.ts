import { z } from "zod";

/** Bytes travel as standard base64 (RFC 4648, with padding) inside JSON. */
export const Base64 = z.base64();

/**
 * A value bound to or read from SQL. SQLite has five storage classes; JSON has no blob and no
 * integer wider than 2^53, so those two are tagged. A boolean is accepted as a parameter and
 * stored as 1 or 0, as D1 does; it never comes back as a boolean.
 */
export const SqlValue = z.union([
  z.null(),
  z.number(),
  z.string(),
  z.boolean(),
  z.strictObject({ $blob: Base64 }),
  z.strictObject({ $bigint: z.string().regex(/^-?\d+$/) }),
]);
export type SqlValue = z.infer<typeof SqlValue>;

/**
 * A value bound to a statement of an outside database. `$json`: a JSON column, or a list where
 * PostgreSQL expects an array. `$date`: an instant, which each database writes its own way.
 */
export const SqlParam = z.union([
  z.null(),
  z.number(),
  z.string(),
  z.boolean(),
  z.strictObject({ $json: z.json() }),
  z.strictObject({ $date: z.iso.datetime() }),
  z.strictObject({ $blob: Base64 }),
]);
export type SqlParam = z.infer<typeof SqlParam>;

/** A resource name as the manifest declares it: lowercase, digits, `_` and `-`. */
export const ResourceName = z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/);

/** A secret name as the manifest declares it, in the style of an environment variable. */
export const SecretName = z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/);

/** A time, RFC 3339 in UTC with a `Z`. */
export const Timestamp = z.iso.datetime();

/** Free metadata attached to a kv entry or a blob: short strings only, so every target can keep it. */
export const Metadata = z.record(z.string().max(128), z.string().max(1024));
