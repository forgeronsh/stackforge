import { z } from "zod";

import { HostReply } from "./envelope.ts";
import { ResourceKind } from "./ops.ts";
import { SecretName, Timestamp } from "./values.ts";

/*
 * A recording is a JSON Lines file of fixtures/host-api/: one header line that sets up the
 * host (what the app declared, which agreements are signed, which tickets are valid, the clock),
 * then one line per exchange. Any host, the Rust one or the in-memory fake, must replay it and
 * give the same replies: that is the conformance test of host-api/1.
 */

export const RecordingHeader = z.strictObject({
  recording: z.literal("host-api/1"),
  name: z.string(),
  description: z.string(),
  /** The host's clock: every timestamp it writes derives from it, so replays are exact. */
  now: Timestamp,
  app: z.strictObject({ id: z.string(), version: z.string() }),
  resources: z.array(
    z.strictObject({
      kind: ResourceKind,
      name: z.string(),
      /** A resource that holds data of a domain needs a signed agreement (Trust). */
      data_domain: z.string().optional(),
      /** What the app's manifest asks of that domain: `read` makes every write a `permission_denied`. */
      data_mode: z.enum(["read", "write"]).optional(),
      /** For a database: the SQL of the bundle's migrations, applied before the first call. */
      migrations: z.array(z.string()).optional(),
      /**
       * For a secret: `person` when each person gives their own value (`resources.personSecrets`),
       * read with that person's ticket. Absent: the app's, set by an admin.
       */
      scope: z.enum(["app", "person"]).optional(),
    }),
  ),
  /** Signed agreements of the organization, by data domain (Enclave). */
  agreements: z.array(z.string()).default([]),
  tickets: z
    .record(z.string(), z.strictObject({ kind: z.enum(["user", "job"]), id: z.string() }))
    .default({}),
  secrets: z.record(SecretName, z.string()).default({}),
  /** The values each person gave the app's person secrets, by person id then secret name. */
  person_secrets: z.record(z.string(), z.record(SecretName, z.string())).default({}),
  /** Trust permissions the Organization granted the app (`email.send`): what guards the ops without resource. */
  grants: z.array(z.string()).default([]),
  /**
   * The directory: people of the Organization with the address the host knows (what a mail
   * naming `{ person }` goes to) and what people.get shows of them.
   */
  people: z
    .record(
      z.string(),
      z.strictObject({
        email: z.string(),
        name: z.string().optional(),
        kind: z.enum(["member", "guest"]).default("member"),
        teams: z.array(z.string()).default([]),
        locale: z.string().optional(),
        time_zone: z.string().optional(),
        /** A disabled person is not shown and receives no mail. */
        disabled: z.boolean().default(false),
      }),
    )
    .default({}),
  /** The teams of the directory, by id. */
  teams: z.record(z.string(), z.strictObject({ name: z.string() })).default({}),
  integrity: z.enum(["official", "community", "modified", "development"]).default("development"),
});
export type RecordingHeader = z.infer<typeof RecordingHeader>;

export const RecordingExchange = z.strictObject({
  /** Kept raw, not as a HostCall: a recording also holds the malformed calls a host must refuse. */
  call: z.record(z.string(), z.unknown()),
  reply: HostReply,
  /** The audit events this call must add, compared on these fields only. */
  audit: z
    .array(
      z.strictObject({
        op: z.string(),
        decision: z.enum(["allow", "deny"]),
        reason: z.string().nullable(),
        data_domain: z.string().nullable(),
        actor_id: z.string().nullable(),
      }),
    )
    .default([]),
});
export type RecordingExchange = z.infer<typeof RecordingExchange>;
