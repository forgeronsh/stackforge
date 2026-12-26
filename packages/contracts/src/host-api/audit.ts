import { z } from "zod";

import { Timestamp } from "./values.ts";

/**
 * What the host writes to the audit log, without the app asking: every Trust refusal
 * (undeclared resource, missing permission or agreement, bad ticket, degraded integrity), every
 * secret read and every call on a resource tied to a data domain. Ordinary failures (a SQL
 * error, a missing blob) go to the logs, not here. Never a value, a row or a parameter. The app
 * adds its own business events (`audit.record`), told apart by their `op`. Events are chained by
 * hash, so history cannot be rewritten unseen. Where an admin gave the log a time, its oldest events
 * go, and an `audit.cut` event, chained too, says where it starts since.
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
  /** From the ticket: a person, a job, an app, a machine, or nobody (a call outside any request). */
  actor: z.strictObject({
    /** `app`: another app that calls by itself, by its id. */
    kind: z.enum(["user", "job", "app", "none", "anyone", "guest", "machine"]),
    id: z.string().nullable(),
  }),
  request_id: z.string().nullable(),
  data_domain: z.string().nullable(),
  permission: z.string().nullable(),
  /**
   * JSON text: for `audit.record`, what the app says of its event; for `ai.generate`, the model,
   * the tokens and the cost.
   */
  details: z.string().optional(),
  /** `sha256:<hex>` of the previous event's canonical form (JCS), and of this one. */
  prev_hash: z.string().nullable(),
  hash: z.string(),
});
export type AuditEvent = z.infer<typeof AuditEvent>;

export const AUDIT_CHECKPOINT_FORMAT = "stackforge.audit-checkpoint/1";

/**
 * The signed head of an audit log: the host says "my log held `size` events and the last one
 * hashed to `head`". It closes an export (`stackforge audit export`: one event per line, then
 * the checkpoint), so that a reader checks the chain and its end offline: an event changed,
 * removed or added breaks the chain or no longer meets the head. The instance key signs it, kept
 * outside the store; `signature` is Ed25519 over the canonical JSON (JCS) of the checkpoint
 * without `signature`. As CloudTrail's digest files, this deters a rewrite by whoever has the
 * disk only; the checkpoint sent in the integrity report makes Forgeron Cloud a witness.
 */
export const AuditCheckpoint = z.strictObject({
  format: z.literal(AUDIT_CHECKPOINT_FORMAT),
  /** The host instance whose log it is (the `host` of its tickets). */
  host: z.string().min(1).max(64),
  app_id: z.string(),
  /** Events in the log: the last one has `seq` = `size - 1`, more in a log that was cut. */
  size: z.int().nonnegative(),
  /** The `hash` of the last event, `null` for an empty log. */
  head: z
    .string()
    .regex(/^sha256:[0-9a-f]{64}$/)
    .nullable(),
  at: Timestamp,
  key: z.strictObject({
    alg: z.literal("ed25519"),
    /** The public key, 32 bytes in base64url without padding. */
    public: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }),
  /** 64 bytes in base64url without padding. */
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/),
});
export type AuditCheckpoint = z.infer<typeof AuditCheckpoint>;
