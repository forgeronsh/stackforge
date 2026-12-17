import { z } from "zod";

import { Timestamp } from "./values.ts";

/**
 * What the host writes to the audit log, without the app asking: every Trust refusal
 * (undeclared resource, missing permission or agreement, bad ticket, degraded integrity), every
 * secret read and every call on a resource tied to a data domain. Ordinary failures (a SQL
 * error, a missing blob) go to the logs, not here. Never a value, a row or a parameter. Events
 * are chained by hash, so history cannot be rewritten unseen.
 */
export const AuditEvent = z.strictObject({
  seq: z.int().nonnegative(),
  at: Timestamp,
  app_id: z.string(),
  app_version: z.string(),
  op: z.string(),
  resource: z.string().nullable(),
  decision: z.enum(["allow", "deny"]),
  /** For a deny: the error kind. */
  reason: z.string().nullable(),
  /** From the ticket: a person, a job, or nobody (a call outside any request). */
  actor: z.strictObject({ kind: z.enum(["user", "job", "none"]), id: z.string().nullable() }),
  request_id: z.string().nullable(),
  data_domain: z.string().nullable(),
  permission: z.string().nullable(),
  /** `sha256:<hex>` of the previous event's canonical form (JCS), and of this one. */
  prev_hash: z.string().nullable(),
  hash: z.string(),
});
export type AuditEvent = z.infer<typeof AuditEvent>;
