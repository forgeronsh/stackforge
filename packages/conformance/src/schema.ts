import { RecordingHeader } from "@stackforge/contracts/host-api";
import { z } from "zod";

/** `HA-<GROUP>-<nn>`: the id a guarantee keeps for life; a retired id is never reused. */
export const GuaranteeId = z.string().regex(/^HA-[A-Z]+-\d{2}$/);

const AuditEntry = z.strictObject({
  op: z.string(),
  decision: z.enum(["allow", "deny"]),
  reason: z.string().nullable(),
  data_domain: z.string().nullable(),
  actor_id: z.string().nullable(),
  /** For `audit.record` and `ai.generate`: what it is about and what is kept of it. Absent: not checked. */
  resource: z.string().optional(),
  details: z.string().optional(),
});

/**
 * One call and what its reply must hold. `expect` is matched as a subset (see `matches`); the
 * strings `<string>` and `<any>` match any string and any value, `$name` a value saved by an
 * earlier step (`save`, a JSON pointer into the reply), in the call too. In a call, `<x*1000>` is
 * a thousand times `x`.
 */
export const Step = z.strictObject({
  call: z.record(z.string(), z.unknown()),
  expect: z.union([
    z.strictObject({ ok: z.literal(true), result: z.unknown() }),
    z.strictObject({ ok: z.literal(false), error: z.record(z.string(), z.unknown()) }),
  ]),
  /** Exactly the audit events this call adds, on these fields. Absent: not checked. */
  audit: z.array(AuditEntry).optional(),
  /** A text no audit event may contain (a secret's value). */
  audit_excludes: z.string().optional(),
  /** After this call, every audit event links to the one before by hash. */
  audit_chain: z.boolean().optional(),
  save: z.record(z.string(), z.string()).optional(),
});
export type Step = z.infer<typeof Step>;

export const Guarantee = z.strictObject({
  id: GuaranteeId,
  title: z.string(),
  /** Overrides fields of the group's header for this guarantee. */
  header: z.record(z.string(), z.unknown()).optional(),
  steps: z.array(Step).min(1),
});
export type Guarantee = z.infer<typeof Guarantee>;

/** A file of `guarantees/host-api/`: one group, its host, its guarantees. */
export const GuaranteeGroup = z.strictObject({
  suite: z.literal("host-api/1"),
  group: z.string(),
  title: z.string(),
  /** A recording header without its name and description: the app, resources, clock, Trust. */
  header: z.record(z.string(), z.unknown()),
  guarantees: z.array(Guarantee).min(1),
});
export type GuaranteeGroup = z.infer<typeof GuaranteeGroup>;

/** The header a guarantee runs with: its group's, its own overrides on top. */
export function headerFor(group: GuaranteeGroup, guarantee: Guarantee): RecordingHeader {
  return RecordingHeader.parse({
    recording: "host-api/1",
    name: guarantee.id,
    description: guarantee.title,
    ...group.header,
    ...guarantee.header,
  });
}
