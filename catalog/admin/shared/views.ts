// What Administration's queries and actions return: the Organization as host-api/1's admin ops
// write it (`admin.*`), checked on the way out like any output.
import { z } from "@stackforge/sdk";

const Person = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  kind: z.enum(["member", "guest"]),
  teams: z.array(z.string()),
  disabled: z.boolean(),
  /** Absent on a server that does not say it. */
  last_seen_at: z.string().nullable().optional(),
  linked: z.boolean().optional(),
  passkeys: z.number().optional(),
});

export const Invitation = z.object({
  id: z.string(),
  email: z.string(),
  teams: z.array(z.string()),
  invited_by: z.string().nullable(),
  expires_at: z.string(),
});

export const Members = z.object({ people: z.array(Person), invitations: z.array(Invitation) });

export const Teams = z.object({
  teams: z.array(z.object({ id: z.string(), name: z.string(), people: z.array(z.string()) })),
});

export const Grant = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("profile"), profile: z.string().min(1) }),
  z.object({ kind: z.literal("custom"), levels: z.array(z.string().min(1)) }),
  z.object({ kind: z.literal("none") }),
]);

export const App = z.object({
  id: z.string(),
  app_id: z.string(),
  name: z.string(),
  version: z.string(),
  levels: z.array(z.string()),
  profiles: z.array(
    z.object({
      name: z.string(),
      label: z.string(),
      levels: z.array(z.string()),
      default: z.boolean(),
    }),
  ),
  /** `until`: when it ends by itself. */
  access: z.array(z.object({ subject: z.string(), grant: Grant, until: z.string().optional() })),
  installed: z.boolean(),
  waiting: z.boolean(),
});

export const SignIn = z.object({
  forgeron: z.boolean().nullable(),
  company: z.object({ name: z.string(), required: z.boolean() }).nullable(),
});

export const Assistants = z.object({
  connections: z.array(
    z.object({
      id: z.string(),
      person: z.string(),
      client: z.string(),
      created_at: z.string(),
      last_used_at: z.string(),
    }),
  ),
});

const Version = z.object({
  version: z.string(),
  digest: z.string(),
  received_at: z.string(),
  live_since: z.string().nullable(),
  sealed_by: z.array(z.string()),
  distribution: z.string(),
  trust_level: z.enum(["official", "partner", "developer"]).optional(),
  trust_note: z.string().optional(),
});

export const Versions = z.object({
  live: Version.nullable(),
  kept: z.array(Version),
  waiting: z
    .object({
      version: Version,
      added: z.array(z.string()),
      permissions: z.array(
        z.object({
          permission: z.string(),
          level: z.string().nullable(),
          why: z.string().nullable(),
          change: z.enum(["new", "widened", "same"]),
        }),
      ),
    })
    .nullable(),
});

export const AuditEvent = z.object({
  seq: z.int(),
  at: z.string(),
  app_id: z.string(),
  app_version: z.string(),
  op: z.string(),
  resource: z.string().nullable(),
  decision: z.enum(["allow", "deny"]),
  reason: z.string().nullable(),
  actor: z.object({ kind: z.string(), id: z.string().nullable() }),
  request_id: z.string().nullable(),
  data_domain: z.string().nullable(),
  permission: z.string().nullable(),
  hash: z.string(),
});

export const AuditPage = z.object({
  events: z.array(AuditEvent),
  more: z.boolean(),
  /** What to pass as `before` to read further back; null at the end of the log. */
  next: z.string().nullable(),
});

/** What an installed app is at a glance, beside its access: `apps.list` does not say it. */
export const AppState = z.object({
  app: z.string(),
  trust_level: z.enum(["official", "partner", "developer"]).nullable(),
  live_since: z.string().nullable(),
  waiting: z.object({ version: z.string(), added: z.array(z.string()) }).nullable(),
});

export const LiveVersion = z.object({ version: z.string() });

export const Marketplace = z.object({
  apps: z.array(
    z.object({
      app_id: z.string(),
      name: z.string(),
      summary: z.string(),
      version: z.string(),
      publisher: z.string(),
      permissions: z.array(
        z.object({
          permission: z.string(),
          level: z.string().nullable(),
          why: z.string().nullable(),
        }),
      ),
      installed: z.boolean(),
      requested: z.boolean(),
      requests: z.number(),
    }),
  ),
  requests: z.array(
    z.object({
      app_id: z.string(),
      person: z.string(),
      note: z.string(),
      requested_at: z.string(),
    }),
  ),
});
