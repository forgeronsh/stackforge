import { z } from "zod";

import { Connection } from "./connection.ts";
import { AiSettingsPatch } from "./ai.ts";
import { GuestsSchema } from "../manifest/schema.ts";
import { HostReply } from "./envelope.ts";
import { ResourceKind } from "./ops.ts";
import { QuotaName } from "./quotas.ts";
import { GivenSetting } from "./settings.ts";
import { ResourceName, SecretName, Timestamp } from "./values.ts";

/*
 * A recording is a JSON Lines file of fixtures/host-api/: one header line that sets up the
 * host (what the app declared, which agreements are signed, which tickets are valid, the clock),
 * then one line per exchange. Any host, the Rust one or the in-memory fake, must replay it and
 * give the same replies: that is the conformance test of host-api/1.
 */

/** What an address answers: a fixed answer, the call itself (`echo`), or a failure to reach it. */
const OutsideAnswer = z.strictObject({
  status: z.int().min(100).max(599).default(200),
  headers: z.array(z.strictObject({ name: z.string(), value: z.string() })).default([]),
  body: z.string().default(""),
  /** The body is what was received, as canonical JSON: `{ body, headers, method, url }`. */
  echo: z.boolean().default(false),
  fails: z.enum(["unavailable", "timeout"]).optional(),
});
export type OutsideAnswer = z.infer<typeof OutsideAnswer>;

/**
 * An operation another app publishes (`bridges.provides`), and its stand-in: it answers
 * `output`, its own refusal `error`, or with neither `{ input, person }`, what it received.
 */
const ProvidedStandIn = z.strictObject({
  version: z.string(),
  hash: z.string(),
  action: z.string().optional(),
  /** An event, not an operation: nobody calls it. */
  event: z.string().optional(),
  /** Open to an app that calls by itself: `person` is then the id of that app. */
  unattended: z.literal(true).optional(),
  output: z.json().optional(),
  error: z.strictObject({ code: z.string(), message: z.string() }).optional(),
});
export type ProvidedStandIn = z.infer<typeof ProvidedStandIn>;

/** The Enclave fields an app uses in a data domain, and what the Organization's agreement allows. */
const EnclaveUse = z.strictObject({
  domain: z.string(),
  mode: z.enum(["read", "write"]),
  fields: z.array(z.string()),
  /** When the agreement ends; absent, it does not. */
  until: Timestamp.optional(),
  /** The most rows opened in a day, by everybody; absent, no limit. */
  per_day: z.int().positive().optional(),
});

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
      /** For a database: its tables that keep a history (`tables.*.history` of the manifest). */
      history: z
        .record(z.string(), z.strictObject({ except: z.array(z.string()).optional() }))
        .optional(),
      /** For a database: how long its tables keep their rows (`tables.*.retain`). */
      retain: z
        .record(
          z.string(),
          z.strictObject({ days: z.int().positive(), after: z.string().optional() }),
        )
        .optional(),
      /**
       * For a secret: `person` when each person gives their own value (`resources.personSecrets`),
       * read with that person's ticket. Absent: the app's, set by an admin. The same for a
       * connector: `person` when each person connects an account of their own.
       */
      scope: z.enum(["app", "person"]).optional(),
      /** For a connector to a database: its statements may change something. */
      write: z.boolean().optional(),
    }),
  ),
  /** The Enclave fields of the app (`data` of the manifest): `employees.iban`, by data domain. */
  enclave: z.array(EnclaveUse).default([]),
  /** Signed agreements of the organization, by data domain (Enclave). */
  agreements: z.array(z.string()).default([]),
  tickets: z
    .record(
      z.string(),
      z.strictObject({
        kind: z.enum(["user", "job", "app"]),
        id: z.string(),
        /** How many apps led each other to this work. */
        hops: z.int().min(0).optional(),
      }),
    )
    .default({}),
  secrets: z.record(SecretName, z.string()).default({}),
  /** The values each person gave the app's person secrets, by person id then secret name. */
  person_secrets: z.record(z.string(), z.record(SecretName, z.string())).default({}),
  /** Where the app's connectors lead, by name: one that is absent is not connected. */
  connections: z.record(ResourceName, Connection).default({}),
  /** The accounts people connected (`delegated`), by person then connector. */
  person_connections: z.record(z.string(), z.record(ResourceName, Connection)).default({}),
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
  /** The hosts `network.fetch` names (`targets` of the manifest): what http.fetch may reach. */
  network: z.array(z.string()).default([]),
  /** The events that may leave as webhooks (`events.emits` marked `webhook` in the manifest). */
  leaving: z.array(z.string()).default([]),
  /** The computes of the app (`resources.computes`), by name. */
  computes: z.array(z.string()).default([]),
  /** The addresses an admin gave for them, by id. */
  webhooks_out: z
    .record(
      z.string(),
      z.strictObject({
        url: z.string(),
        events: z.array(z.string()),
        secrets: z.array(z.string()),
      }),
    )
    .default({}),
  /**
   * The world outside, as http.fetch finds it: what each address answers. Any other address is
   * unreachable. A replay never touches the network.
   */
  outside: z.record(z.string(), OutsideAnswer).default({}),
  /**
   * The Organization's AI (`admin.ai.set`), and what its providers answer to each call in turn;
   * past the last one, they cannot be reached. Absent: no AI is set up.
   */
  ai: z
    .strictObject({
      settings: AiSettingsPatch,
      answers: z
        .array(
          z.strictObject({
            status: z.int().min(100).max(599).default(200),
            /** The body as the provider sends it, server-sent events for an answer. */
            body: z.string(),
          }),
        )
        .default([]),
    })
    .optional(),
  /** The operations of other apps it consumes (`bridges.consumes` of the manifest), by name. */
  bridges: z
    .record(
      ResourceName,
      z.strictObject({
        app: z.string(),
        operation: z.string(),
        major: z.int().min(0),
        hash: z.string(),
        event: z.literal(true).optional(),
        unattended: z.literal(true).optional(),
      }),
    )
    .default({}),
  /** The events it publishes (`bridges.provides`), by name, and how many apps are told of each. */
  publishes: z.record(ResourceName, z.int().nonnegative()).default({}),
  /** The other apps of the Organization, by id, and the operations they publish. */
  providers: z.record(z.string(), z.record(z.string(), ProvidedStandIn)).default({}),
  /** Who may become a guest of the app (`guests` of its manifest); absent, it has none. */
  guests: GuestsSchema.optional(),
  /** What was given to its settings and flags; the teams of a setting in the order that counts. */
  settings: z.array(GivenSetting).default([]),
  /** What the app may use (`admin.quotas.*`): a quota not named has no limit. */
  quotas: z.partialRecord(QuotaName, z.int().nonnegative()).default({}),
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
