// The test helpers of the SDK: what an app's own tests import (`@stackforge/sdk/testing`).
// testApp mounts the app on HostFake, the in-memory host that answers host-api/1 on SQLite
// exactly as the Rust host must, with a fixed clock, fake outboxes and the Trust permissions
// in play: a permission taken away in a test is refused as on a real host, and the refusal is
// in the audit.
import type { AuditEvent } from "@stackforge/contracts/host-api";
import { HostFake } from "@stackforge/testing";
import type { z } from "zod";

import type { AppOptions } from "./app.ts";
import type { TableDefinition } from "./data.ts";
import type { JobDefinition, ScheduleDefinition } from "./declarations.ts";
import type { Branded } from "./definition.ts";
import type { OperationDefinition } from "./operations.ts";
import { shapeOf, unwrap } from "./runtime/codec.ts";
import { Writes, tableRepo } from "./runtime/database.ts";
import {
  Engine,
  type BusinessRecord,
  type Caller,
  type Delivery,
  type LogEntry,
  type TrustRecord,
} from "./runtime/engine.ts";
import { HostSession, MAIN, type HostTransport } from "./runtime/host.ts";
import { tableSql } from "./runtime/migrations.ts";
import { Registry, type Source } from "./runtime/registry.ts";

export interface TestAppOptions {
  /** The default export of app.ts. */
  app: AppOptions & Branded;
  /** Definitions, or module namespaces (`import * as greetings from "..."`), to mount. */
  definitions?: readonly Source[];
  /** Permissions in force: all that app.ts asks for, minus `except`, or only `only`. */
  grants?: { except?: string[]; only?: string[] };
  /** Values of the secrets app.ts declares. */
  secrets?: Record<string, string>;
  /** Data domains whose owner approved the app; default: every domain app.ts asks for. */
  agreements?: string[];
  /** The start of the clock; default 2027-01-01T09:00:00Z. */
  now?: string;
  /** Addresses of the people a mail names; default `<id>@people.test` for anyone. */
  people?: Record<string, { email: string; name?: string }>;
}

export interface TestPerson {
  profile?: string;
  id?: string;
  levels?: string[];
}

export type AuditEntry = AuditEvent | TrustRecord;

type Input<D> = D extends { readonly __input?: infer I } ? I : never;
type Output<D> = D extends { readonly __result?: infer R } ? R : never;

export interface TestApp {
  readonly host: HostFake;
  readonly clock: { now(): Date; set(at: string | Date): void; advance(ms: number): void };
  /** Runs an action or a query as the current person. */
  run<D extends OperationDefinition<any, any>>(definition: D, input: Input<D>): Promise<Output<D>>;
  /** The same app, as another person: `app.as({ profile: "sales" })`. */
  as(person: TestPerson): TestApp;
  /** A valid row from the table's schema, with `values` on top, written straight to the database. */
  seed<Row extends { id: string }>(
    table: string | TableDefinition<z.ZodType<Row>>,
    values?: Partial<Row>,
  ): Promise<Row>;
  rows(table: string | TableDefinition): Promise<Record<string, unknown>[]>;
  runJob(job: JobDefinition, run?: { runId?: string }): Promise<void>;
  runSchedule<I extends z.ZodType>(
    schedule: ScheduleDefinition<I>,
    input: z.input<I>,
    run?: { runId?: string },
  ): Promise<void>;
  /** Replaces names of the context (a service, a table) for the next calls. */
  override(values: Record<string, unknown>): void;
  readonly events: {
    readonly all: { name: string; payload: unknown }[];
    emitted(name: string): unknown[];
  };
  /**
   * What the app sent, by channel. `email` holds the mails the host kept (`ctx.email.send` and
   * the email of `notify`): `to` is the first address, `message` the tag, `content` the mail.
   */
  readonly outbox: Readonly<Record<"email" | "sms" | "chat" | "in-app", Delivery[]>>;
  /** Trust decisions: the host's audit and the refusals the SDK made itself. */
  readonly audit: AuditEntry[];
  /** What the code recorded with `audit.record(...)`. */
  readonly records: BusinessRecord[];
  readonly logs: LogEntry[];
}

/** HostFake answers synchronously; host-api/1 clients await. */
function fakeTransport(host: HostFake): HostTransport {
  return { call: async (call) => host.call(call) };
}

export function testApp(options: TestAppOptions): TestApp {
  let now = new Date(options.now ?? "2027-01-01T09:00:00Z");
  let counter = 0;
  let idCounter = 0;
  let overrides: Record<string, unknown> = {};
  const outbox = { email: [], sms: [], chat: [], "in-app": [] } as Record<string, Delivery[]>;
  const trust: TrustRecord[] = [];
  const records: BusinessRecord[] = [];
  const logs: LogEntry[] = [];
  const events: { name: string; payload: unknown }[] = [];

  // The registry first, to know the tables, schedules and grants before the host exists.
  const sources = [options.app, ...(options.definitions ?? [])];
  const registry = new Registry(sources);
  const requested = registry.permissions;
  const grants =
    options.grants?.only ?? requested.filter((p) => !(options.grants?.except ?? []).includes(p));

  const host = new HostFake(
    {
      recording: "host-api/1",
      name: "testApp",
      description: `Tests of ${registry.app.id}`,
      now: now.toISOString(),
      app: { id: registry.app.id, version: "0.0.0-test" },
      resources: [
        {
          kind: "database",
          name: MAIN,
          migrations: [...registry.tables.values()].flatMap((t) => tableSql(t)),
        },
        { kind: "kv", name: MAIN },
        { kind: "blob", name: MAIN },
        { kind: "queue", name: MAIN },
        ...[...registry.schedules.keys(), ...registry.jobs.keys()].map((name) => ({
          kind: "schedule" as const,
          name,
        })),
        // Jobs and schedules keep their durable steps under a resource of kind "job".
        ...[...registry.schedules.keys(), ...registry.jobs.keys()].map((name) => ({
          kind: "job" as const,
          name,
        })),
        ...registry.secrets.map((name) => ({ kind: "secret" as const, name })),
      ],
      agreements: options.agreements ?? (registry.app.data ?? []).map((d) => d.domain),
      secrets: options.secrets ?? {},
      grants,
      people: options.people ?? {},
    },
    {
      person: (id) => ({
        email: `${id.toLowerCase().replace(/[^a-z0-9._-]/g, "-")}@people.test`,
        name: id,
      }),
    },
  );
  // Mail goes through the host: the testApp outbox reads what the host kept.
  Object.defineProperty(outbox, "email", {
    enumerable: true,
    get: (): Delivery[] =>
      host.outbox.map((mail) => ({
        channel: "email",
        to: mail.to[0]?.email ?? "",
        message: mail.tag ?? "",
        content: mail,
        at: mail.at,
      })),
  });
  const transport = fakeTransport(host);

  const engine = new Engine({
    sources,
    transport,
    grants,
    now: () => now,
    newId: (prefix) => `${prefix}_${String((idCounter += 1)).padStart(4, "0")}`,
    overrides: () => overrides,
    sinks: {
      log: (entry) => logs.push(entry),
      trust: (record) => trust.push(record),
      business: (record) => records.push(record),
      deliver: (delivery) => outbox[delivery.channel]?.push(delivery),
      emitted: (event) => events.push({ name: event.name, payload: event.payload }),
    },
  });

  const tableOf = (table: string | TableDefinition) => {
    const name = typeof table === "string" ? table : table.name;
    const found = registry.tables.get(name);
    if (found === undefined)
      throw new TypeError(`No table \`${name}\` is mounted in this testApp.`);
    return found;
  };

  const make = (person: Caller["person"]): TestApp => {
    const caller = (): Caller => ({
      person,
      requestId: `req_${String((counter += 1)).padStart(4, "0")}`,
    });
    const self: TestApp = {
      host,
      clock: {
        now: () => now,
        set: (at) => {
          now = new Date(at);
        },
        advance: (ms) => {
          now = new Date(now.getTime() + ms);
        },
      },
      run: (definition, input) => engine.run(definition, input, caller()) as never,
      as: (who) => {
        const levels =
          who.levels ??
          (who.profile === undefined ? registry.levels : registry.profileLevels(who.profile));
        return make({ kind: "user", id: who.id ?? `p_${who.profile ?? "other"}`, levels });
      },
      seed: async (table, values = {}) => {
        const definition = tableOf(table as string | TableDefinition);
        const session = new HostSession(transport, "seed");
        const writes = new Writes(session, "batch");
        const repo = tableRepo(definition, session, writes, () => ({
          now: now.toISOString(),
          by: person.id,
        }));
        const row = await repo.insert({
          ...sample(definition.row, (idCounter += 1), now, person.id),
          ...values,
        });
        await writes.flush();
        return row as never;
      },
      rows: async (table) => {
        const definition = tableOf(table);
        const session = new HostSession(transport, "rows");
        return tableRepo(definition, session, new Writes(session, "forbid"), () => ({
          now: "",
          by: "",
        })).list();
      },
      runJob: (job, run = {}) =>
        engine.runJob(
          job.name,
          { runId: run.runId ?? `${job.name}@${now.toISOString()}`, scheduledAt: now },
          {
            person: { kind: "job", id: job.name, levels: [] },
            requestId: `job_${String((counter += 1)).padStart(4, "0")}`,
          },
        ),
      runSchedule: (schedule, input, run = {}) =>
        engine.runSchedule(
          schedule.name,
          input,
          { runId: run.runId ?? `${schedule.name}@${now.toISOString()}`, scheduledAt: now },
          {
            person: { kind: "job", id: schedule.name, levels: [] },
            requestId: `job_${String((counter += 1)).padStart(4, "0")}`,
          },
        ),
      override: (values) => {
        overrides = { ...overrides, ...values };
      },
      events: {
        all: events,
        emitted: (name) => events.filter((e) => e.name === name).map((e) => e.payload),
      },
      outbox: outbox as TestApp["outbox"],
      get audit() {
        return [...host.audit, ...trust];
      },
      records,
      logs,
    };
    return self;
  };

  return make({ kind: "user", id: "p_test", levels: registry.levels });
}

/** A plausible value for each field the test does not give. */
function sample(
  schema: z.ZodType,
  n: number,
  now: Date,
  personId: string,
): Record<string, unknown> {
  const shape = shapeOf(schema) ?? {};
  const out: Record<string, unknown> = {};
  for (const [field, fieldSchema] of Object.entries(shape))
    out[field] = value(field, fieldSchema, n, now, personId);
  return out;
}

function value(field: string, schema: z.ZodType, n: number, now: Date, personId: string): unknown {
  const { core, nullable } = unwrap(schema);
  const def = (
    core as unknown as {
      _zod: { def: { type: string; entries?: Record<string, unknown>; values?: unknown[] } };
    }
  )._zod.def;
  if (field === "id") return `${field}_${String(n).padStart(4, "0")}`;
  if (/^(owner|person|user|created|author)(Id|By)$/.test(field)) return personId;
  switch (def.type) {
    case "string":
      return `${field}_${String(n).padStart(4, "0")}`;
    case "number":
      return 0;
    case "boolean":
      return false;
    case "date":
      return now;
    case "enum":
      return Object.values(def.entries ?? {})[0];
    case "literal":
      return def.values?.[0];
    case "array":
      return [];
    case "object":
      return sample(core, n, now, personId);
    default:
      return nullable ? null : undefined;
  }
}
