// The test helpers of the SDK: what an app's own tests import (`@stackforge/sdk/testing`).
// testApp mounts the app on HostFake, the in-memory host that answers host-api/1 on SQLite
// exactly as the Rust host must, with a fixed clock, fake outboxes and the Trust permissions
// in play: a permission taken away in a test is refused as on a real host, and the refusal is
// in the audit.
import type { Screen } from "@stackforge/blocks";
import type { Json } from "@stackforge/contracts/realtime";
import type { AppSpan, AuditEvent } from "@stackforge/contracts/host-api";
import {
  HostFake,
  World,
  type Answer,
  type FailingOp,
  type Fault,
  type FaultOptions,
  type OutsideCall,
} from "@stackforge/testing";
import type { z } from "zod";

import type { AppOptions } from "./app.ts";
import type { Person } from "./context.ts";
import type { TableDefinition } from "./data.ts";
import type {
  ConsumeEventDefinition,
  JobDefinition,
  ScheduleDefinition,
  ScreenDefinition,
} from "./declarations.ts";
import { definitionOf, type Branded } from "./definition.ts";
import { StackforgeError, isStackforgeError } from "./errors.ts";
import type { OperationDefinition } from "./operations.ts";
import type { WebhookDefinition } from "./trigger.ts";
import { shapeOf, toJson, unwrap } from "./runtime/codec.ts";
import { Writes } from "./runtime/database.ts";
import { tableRepo } from "./runtime/table-repo.ts";
import {
  Engine,
  type BusinessRecord,
  type Caller,
  type Delivery,
  type TrustRecord,
} from "./runtime/engine.ts";
import type { LogEntry } from "./runtime/telemetry.ts";
import {
  AppAccess,
  Failure,
  NIGHTLY_CRON,
  bridgeRuns,
  fileLimits,
  subjectsOf,
  type FileUrlGrant,
  type Grants,
} from "@stackforge/host-core";
import { hostError } from "@stackforge/contracts/host-api";
import type { AiScript } from "@stackforge/testing";
import { HostSession, MAIN, type HostTransport } from "./runtime/host.ts";
import { opening } from "./runtime/history.ts";
import { tableSql } from "./runtime/migrations.ts";
import { Registry, type Source } from "./runtime/registry.ts";
import { refusal } from "./runtime/routes.ts";
import { TestClock, type Span } from "./testing/clock.ts";
import { TestPages, type TestPage } from "./testing/pages.ts";

export { script, type AiScript, type Scripted } from "@stackforge/testing";

export interface TestAppOptions {
  /** The default export of app.ts. */
  app: AppOptions & Branded;
  /** Definitions, or module namespaces (`import * as greetings from "..."`), to mount. */
  definitions?: readonly Source[];
  /** Permissions in force: all that app.ts asks for, minus `except`, or only `only`. */
  grants?: { except?: string[]; only?: string[] };
  /** Values of the secrets app.ts declares. */
  secrets?: Record<string, string>;
  /** Values each person gave the person secrets app.ts declares, by person id then name. */
  personSecrets?: Record<string, Record<string, string>>;
  /** Data domains whose owner approved the app; default: every domain app.ts asks for. */
  agreements?: string[];
  /** The Organization's instance the app runs in (`ctx.instance`); default: `main`. */
  instance?: string;
  /** The start of the clock; default 2027-01-01T09:00:00Z. */
  now?: string;
  /**
   * The directory: what `ctx.directory` reads, and the address a mail naming `{ person }` goes
   * to. A person not listed still has `<id>@people.test`.
   */
  people?: Record<string, TestDirectoryPerson>;
  /** The teams of the directory, by id. */
  teams?: Record<string, { name: string }>;
  /**
   * What the Organization gives each subject (`everyone`, `team:<id>`) in this app; default: as
   * at install, the admin team every level and everyone the default profile.
   */
  access?: Grants;
  /**
   * The Organization that answers `ctx.admin` (an `OrgFake`, exported here); absent,
   * the Administration ops are unavailable, as on a server without members.
   */
  org?: { admin(op: string, args: unknown, by: string): unknown };
  /**
   * The other apps this app's bridges reach: by app id, then operation, what the provider answers
   * for a person, or for this app by its own id when it calls by itself (`unattended`). Throw a StackforgeError to refuse as the provider would.
   * An app not listed is not installed: its calls are UNAVAILABLE.
   */
  providers?: Record<
    string,
    Record<string, (input: any, by: string) => unknown | Promise<unknown>>
  >;
  /**
   * What each address answers to `ctx.http.fetch`, once the host let it through:
   * `{ "POST api.pay.example/charges": [status(503), json({ id: "ch_1" })] }`. `*` stands for
   * anything, a list answers one after the other, and the first address that fits decides. One
   * that is not listed is UNAVAILABLE: a test never reaches the network by itself.
   */
  http?: Record<string, Answer | readonly Answer[]>;
  /** What answers the addresses `http` does not list. */
  fetch?: (url: string, init: RequestInit) => Response | Promise<Response>;
  /** What the models answer (`script`); without it the Organization has no AI set up. */
  ai?: AiScript;
  /**
   * What the app may use, to see what it does at the limit (`{ http_calls: 2 }`): past it, a call
   * is refused as the platform refuses it. Absent, nothing is limited.
   */
  quotas?: Partial<
    Record<"http_calls" | "mail_recipients" | "database_bytes" | "file_bytes", number>
  >;
}

/**
 * A mail the app sent, and what may come back for it: for `to`, or for all its recipients. The
 * triggers of `on.mailStatus` have run once it is awaited.
 */
export interface MailDelivery extends Delivery {
  /** What `ctx.email.send` gave, and `ctx.email.get` takes. */
  id: string;
  deliver(what?: { to?: string }): Promise<void>;
  /** The address does not exist: the app never writes to it again (`email.get` says `blocked`). */
  bounce(what?: { to?: string; reason?: string }): Promise<void>;
  /** Its owner reported it as spam: the app never writes to them again. */
  complain(what?: { to?: string }): Promise<void>;
}

export interface TestDirectoryPerson {
  email: string;
  name?: string;
  kind?: "member" | "guest";
  teams?: string[];
  locale?: string;
  time_zone?: string;
  disabled?: boolean;
}

export interface TestPerson {
  profile?: string;
  id?: string;
  levels?: string[];
  /**
   * A member: an id of `people` (its name and teams are read there), or the teams themselves.
   * The levels come from the teams and `access`, as the front door computes them.
   */
  member?: string | { id?: string; name?: string; teams?: string[] };
  /**
   * Another app that calls by itself, by its id: it runs what `bridge()` publishes as
   * `unattended`, with the access level of that operation alone.
   */
  app?: string;
}

export type AuditEntry = AuditEvent | TrustRecord;

type Input<D> = D extends { readonly __input?: infer I } ? I : never;
type Output<D> = D extends { readonly __result?: infer R } ? R : never;

export interface TestApp {
  readonly host: HostFake;
  /**
   * The time of the host and of the app. `advance("3 days")` lets it pass: the timers, the crons
   * and the new tries that come due run in order, each at its own time. `set` and `jump`
   * go there at once: the crons in between do not fire, and a timer that is due runs after the
   * next call.
   */
  readonly clock: {
    now(): Date;
    set(at: string | Date): void;
    jump(span: Span): void;
    advance(span: Span): Promise<void>;
  };
  /**
   * Runs an action or a query as the current person, then the handlers of the events it emitted.
   * A handler that fails is in `logs`, and is tried again as the clock advances.
   */
  run<D extends OperationDefinition<any, any>>(definition: D, input: Input<D>): Promise<Output<D>>;
  /** Renders a screen as the current person: checked against blocks/1, as the phone gets it. */
  screen<P extends z.ZodType | undefined>(
    definition: ScreenDefinition<P>,
    params?: P extends z.ZodType ? z.input<P> : undefined,
  ): Promise<Screen>;
  /** The same app, as another person: `app.as({ profile: "sales" })`. */
  as(person: TestPerson): TestApp;
  /**
   * A valid row from the table's schema, with `values` on top, written straight to the database.
   * A row it must point at (`one`) is made too, unless `values` names it.
   */
  seed<Row extends { id: string }>(
    table: string | TableDefinition<z.ZodType<Row>>,
    values?: Partial<Row>,
  ): Promise<Row>;
  rows(table: string | TableDefinition): Promise<Record<string, unknown>[]>;
  /**
   * What the host does each night, now: it empties the trash and forgets the old history.
   * `clock.advance` does it too.
   */
  nightly(): Promise<void>;
  runJob(job: JobDefinition, run?: { runId?: string }): Promise<void>;
  /** Hands a webhook what its service would send, as if its signature had been checked. */
  runWebhook(
    webhook: WebhookDefinition,
    delivery: { data: unknown; event?: string; id?: string },
  ): Promise<void>;
  /**
   * Tells the app of an event of another one: `app.tell(issueClosed, { issue: "OPS-143" })`. Its
   * triggers run at once; one that fails is in `logs`, and is tried again as the clock advances.
   * An event told twice with one `id` runs them once.
   */
  tell<P extends z.ZodType>(
    event: ConsumeEventDefinition<P>,
    data: z.input<P>,
    options?: { id?: string },
  ): Promise<void>;
  runSchedule<I extends z.ZodType>(
    schedule: ScheduleDefinition<I>,
    input: z.input<I>,
    run?: { runId?: string },
  ): Promise<void>;
  /**
   * What a `route()` answers the current person: `app.fetch("/deals.csv")`. Or what a browser
   * gets at an address the app handed out (`files.url`, `files.upload`): pass `fetch`
   * to `uploadFile` as `fetch` to send a file as the page does. An address expires with `clock`.
   */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /**
   * Makes a call of the host fail as it would in production, whatever part of the app makes it:
   * `app.fail("email.send", { times: 2 })`, `app.fail("kv.*", { error: "timeout" })`. It lasts
   * until its `times` are spent, `clear()` on what it returns, or `app.recover()`.
   */
  fail(op: FailingOp, options?: FaultOptions): Fault;
  /** Ends every failure `fail` started. */
  recover(): void;
  /**
   * The app stops in the middle of the next run of a job, a schedule, a handler or a workflow, as when its
   * server does: after the step `afterStep`, or as soon as it starts. The host then runs it
   * again, from its saved steps.
   */
  crash(target: { name: string }, options?: { afterStep?: string }): void;
  /** The world outside: what the app asked it, oldest first, and what an address answers next. */
  readonly http: {
    readonly calls: readonly OutsideCall[];
    reply(address: string, answer: Answer | readonly Answer[]): void;
  };
  /**
   * Opens a page of the current person on a realtime channel: `messages` is what it receives,
   * `members` who it sees. Refused as a real page is (the channel's `access`, `authorize`).
   */
  join(channel: string, options?: { key?: string; presence?: Json }): Promise<TestPage>;
  /**
   * The Vault: changes a secret while the app runs (a rotated key), or removes it. `person` for
   * the secret of scope `person` that this person gave.
   */
  readonly secrets: {
    set(name: string, value: string, of?: { person: string }): void;
    unset(name: string, of?: { person: string }): void;
  };
  /** Replaces names of the context (a service, a table) for the next calls. */
  override(values: Record<string, unknown>): void;
  readonly events: {
    readonly all: { name: string; payload: unknown }[];
    emitted(name: string): unknown[];
    /** What the other apps were told, by the name `bridge()` publishes it under. */
    published(name: string): unknown[];
  };
  /**
   * What the app sent, by channel. `email` holds the mails the host kept (`ctx.email.send` and
   * the email of `notify`): `to` is the first address, `message` the tag, `content` the mail.
   * `t.outbox.email[0].bounce({ reason })` plays what comes back, as `deliver` and `complain` do.
   * `in-app` holds the notifications it delivered: `content` is `{ title, body, link }`.
   */
  readonly outbox: Readonly<Record<"sms" | "chat" | "in-app", Delivery[]>> & {
    readonly email: MailDelivery[];
  };
  /**
   * The realtime messages the app published (`ctx.realtime.publish`), oldest first: what the
   * pages that joined the channel would have received.
   */
  readonly published: readonly {
    channel: string;
    key: string | null;
    event: string;
    data: unknown;
  }[];
  /** Trust decisions: the host's audit and the refusals the SDK made itself. */
  readonly audit: AuditEntry[];
  /** What the code recorded with `audit.record(...)`. */
  readonly records: BusinessRecord[];
  readonly logs: LogEntry[];
  /** What the code timed (`ctx.telemetry.trace`) and counted (`ctx.telemetry.count`). */
  readonly telemetry: {
    readonly spans: readonly AppSpan[];
    readonly counts: Readonly<Record<string, number>>;
  };
}

/** The triggers of the mails as a manifest has them, without their code. */
const mailTriggers = (registry: Registry) =>
  Object.fromEntries(
    [...registry.mails].map(([name, { options }]) => [
      name,
      {
        module: "test",
        on: options.on,
        status: [...options.status],
        ...(options.tag === undefined ? {} : { tag: options.tag }),
      },
    ]),
  );

/** HostFake answers synchronously; host-api/1 clients await. */
function fakeTransport(host: HostFake): HostTransport {
  return { call: async (call) => host.call(call), stream: async (call) => host.stream(call) };
}

/**
 * A person for a unit test of a policy or a pure function, without an app: `levels` default to
 * read and write, preferences are kept in memory.
 */
export function testPerson(
  id: string,
  options: { levels?: readonly string[]; name?: string; teams?: readonly string[] } = {},
): Person {
  const levels = [...(options.levels ?? ["read", "write"])];
  let stored: unknown = null;
  return Object.freeze({
    kind: "user" as const,
    id,
    name: options.name ?? id,
    teams: [...(options.teams ?? [])],
    locale: null,
    timeZone: null,
    levels,
    has: (level: string) => levels.includes(level),
    preferences: {
      get: <T = unknown>() => Promise.resolve(stored as T | null),
      put: (value: unknown) => {
        stored = value ?? null;
        return Promise.resolve();
      },
    },
  });
}

/** The request ids of what the test itself reads and writes. */
const SEED = "seed";
const ROWS = "rows";

export function testApp(options: TestAppOptions): TestApp {
  let counter = 0;
  let idCounter = 0;
  const now = (): Date => clock.now();
  const where = options.instance === undefined ? {} : { instance: options.instance };
  let overrides: Record<string, unknown> = {};
  const outbox = { email: [], sms: [], chat: [], "in-app": [] } as Record<string, Delivery[]>;
  const trust: TrustRecord[] = [];
  const records: BusinessRecord[] = [];
  const logs: LogEntry[] = [];
  const spans: AppSpan[] = [];
  const counts: Record<string, number> = {};
  const events: { name: string; payload: unknown }[] = [];

  // The registry first, to know the tables, schedules and grants before the host exists.
  const sources = [options.app, ...(options.definitions ?? [])];
  const registry = new Registry(sources);
  const requested = registry.permissions;
  const grants =
    options.grants?.only ?? requested.filter((p) => !(options.grants?.except ?? []).includes(p));

  const fileAccess = fileLimits({ resources: registry.app.resources });
  const addresses = new Map<string, FileUrlGrant>();
  const vault = { ...options.secrets };
  const personVaults = new Map(
    Object.entries(options.personSecrets ?? {}).map(([id, given]) => [id, { ...given }]),
  );
  const vaultOf = (name: string, of?: { person: string }): Record<string, string> => {
    if (!(of === undefined ? registry.secrets : registry.personSecrets).includes(name))
      throw new TypeError(
        `app.ts declares no ${of === undefined ? "" : "person "}secret \`${name}\`.`,
      );
    if (of === undefined) return vault;
    const given = personVaults.get(of.person) ?? {};
    personVaults.set(of.person, given);
    return given;
  };
  const pages = new TestPages(registry.app.realtime ?? {}, async (person, action, where) => {
    const caller: Caller = {
      person: { kind: "user", ...person },
      requestId: requestOf("req"),
      ticket: host.ticket({ kind: "user", id: person.id }),
      ...where,
    };
    try {
      const reply = await engine.run(action, { channel: where.ch, key: where.key ?? null }, caller);
      return reply === true || (reply as { allow?: unknown } | null)?.allow === true;
    } catch (error) {
      // As on a real host: an action that refuses says no, one that breaks could not decide.
      if (isStackforgeError(error) && error.status < 500) return false;
      throw error;
    }
  });
  const world = new World(options.http, options.fetch);
  const host = new HostFake(
    {
      recording: "host-api/1",
      name: "testApp",
      description: `Tests of ${registry.app.id}`,
      now: options.now ?? "2027-01-01T09:00:00Z",
      app: { id: registry.app.id, version: "0.0.0-test" },
      resources: [
        {
          kind: "database",
          name: MAIN,
          migrations: [...registry.tables.values()].flatMap((t) => tableSql(t)),
          history: Object.fromEntries(
            [...registry.tables.values()]
              .filter((t) => t.history !== undefined)
              .map((t) => [t.name, { except: [...t.history!.except] }]),
          ),
        },
        { kind: "kv", name: MAIN },
        { kind: "blob", name: MAIN },
        { kind: "queue", name: MAIN },
        ...[...registry.schedules.keys(), ...registry.jobs.keys()].map((name) => ({
          kind: "schedule" as const,
          name,
        })),
        // Jobs, schedules, webhooks and workflows keep their durable steps under a resource of kind "job".
        ...[
          ...registry.schedules.keys(),
          ...registry.jobs.keys(),
          ...registry.webhooks.keys(),
          ...registry.mails.keys(),
          ...registry.workflows.keys(),
        ].map((name) => ({ kind: "job" as const, name })),
        ...registry.secrets.map((name) => ({ kind: "secret" as const, name })),
        ...registry.personSecrets.map((name) => ({
          kind: "secret" as const,
          name,
          scope: "person" as const,
        })),
        ...registry.channels.map((name) => ({ kind: "realtime" as const, name })),
      ],
      agreements: options.agreements ?? (registry.app.data ?? []).map((d) => d.domain),
      grants,
      people: options.people ?? {},
      teams: options.teams ?? {},
      network: registry.app.permissions?.["network.fetch"]?.targets ?? [],
      quotas: options.quotas ?? {},
    },
    {
      now: () => now().toISOString(),
      mail: mailTriggers(registry),
      person: (id) => ({
        email: `${id.toLowerCase().replace(/[^a-z0-9._-]/g, "-")}@people.test`,
        name: id,
      }),
      ...(options.org === undefined ? {} : { admin: options.org.admin }),
      ...(fileAccess === null ? {} : { files: fileAccess }),
      fileUrl: (grant) => {
        const url = `https://files.test/_sf/files/${addresses.size + 1}`;
        addresses.set(url, grant);
        return url;
      },
      ...(options.ai === undefined ? {} : { ai: options.ai.service }),
      outside: world.outside,
      realtime: pages.publish,
      secret: (name, person) =>
        person === undefined ? vault[name] : personVaults.get(person)?.[name],
      own: [SEED, ROWS],
      bridges: Object.fromEntries(
        [...registry.consumes.values()].map((c) => {
          const o = definitionOf(c)!.options;
          return [
            definitionOf(c)!.name,
            {
              app: String(o["app"]),
              operation: String(o["operation"] ?? o["event"]),
              major: Number(o["major"]),
              hash: "sha256:test",
              ...(o["event"] === undefined ? {} : { event: true as const }),
              ...(o["unattended"] === true ? { unattended: true as const } : {}),
            },
          ];
        }),
      ),
      publishes: [...registry.provides].filter(([, op]) => "event" in op).map(([name]) => name),
      bridge: async (call) => {
        const provider = options.providers?.[call.consumed.app];
        if (provider === undefined)
          throw new Failure(
            hostError(
              "unavailable",
              `The app ${call.consumed.app} is not installed in this Organization.`,
            ),
          );
        const run = provider[call.consumed.operation];
        if (run === undefined)
          throw new Failure(
            hostError(
              "precondition_failed",
              `The installed version of ${call.consumed.app} publishes no operation ${call.consumed.operation}.`,
            ),
          );
        try {
          return { output: toJson(await run(call.input, call.person ?? call.from)) ?? null };
        } catch (error) {
          if (!isStackforgeError(error)) throw error;
          return { error: { code: error.code, message: error.message } };
        }
      },
    },
  );
  // Mail and notifications go through the host: the testApp outbox reads what the host kept.
  Object.defineProperty(outbox, "email", {
    enumerable: true,
    get: (): MailDelivery[] =>
      host.outbox.map((mail) => {
        const news =
          (status: "delivered" | "bounced" | "complained") =>
          ({ to, reason }: { to?: string; reason?: string } = {}) => {
            const all = [...mail.to, ...mail.cc, ...mail.bcc].map((box) => box.email.toLowerCase());
            if (to !== undefined && !all.includes(to.toLowerCase()))
              throw new Error(`This mail was not sent to ${to}, but to ${all.join(", ")}.`);
            host.mailNews(mail.message_id, { status, email: to, reason });
            return clock.settle();
          };
        return {
          id: mail.message_id,
          channel: "email",
          to: mail.to[0]?.email ?? "",
          message: mail.tag ?? "",
          content: mail,
          at: mail.at,
          deliver: news("delivered"),
          bounce: news("bounced"),
          complain: news("complained"),
        };
      }),
  });
  Object.defineProperty(outbox, "in-app", {
    enumerable: true,
    get: (): Delivery[] =>
      host.notifications.map(({ person, tag, title, body, link, at }) => ({
        channel: "in-app",
        to: person,
        message: tag ?? "",
        content: { title, body, link },
        at,
      })),
  });
  const transport = fakeTransport(host);
  const requestOf = (kind: "req" | "job") => `${kind}_${String((counter += 1)).padStart(4, "0")}`;

  const clock: TestClock = new TestClock({
    now: new Date(options.now ?? "2027-01-01T09:00:00Z"),
    crons: [
      ...[...registry.jobs.values()].map(({ name, options: { cron, timezone } }) => ({
        name,
        cron,
        timezone,
      })),
      // As at install: the host empties the trash and forgets the old history.
      ...([...registry.tables.values()].some((t) => (t.trash ?? t.history) !== undefined)
        ? [NIGHTLY_CRON]
        : []),
    ],
    runs: () => host.runs,
    advance: (leased) =>
      clock.stoppable(leased.run.name, transport, (reached) =>
        engine.advance(leased, {
          person: { kind: "job", id: leased.run.name, levels: [] },
          requestId: requestOf("job"),
          ticket: host.ticket({ kind: "job", id: leased.run.name, hops: leased.hops }),
          transport: reached,
          ...where,
        }),
      ),
    failed: (run, error, again) =>
      logs.push({
        level: "error",
        message: `The run of \`${run.name}\` failed.`,
        at: now().toISOString(),
        requestId: run.id,
        fields: {
          error: isStackforgeError(error) ? error.toJSON() : { message: String(error) },
          tries: run.tries,
          again: again?.toISOString() ?? null,
        },
      }),
  });

  const engine = new Engine({
    sources,
    transport,
    grants,
    queued: "host",
    now,
    newId: (prefix) => `${prefix}_${String((idCounter += 1)).padStart(4, "0")}`,
    overrides: () => overrides,
    sinks: {
      log: (entry) => logs.push(entry),
      span: (span) => spans.push(span),
      count: (name, n) => {
        counts[name] = (counts[name] ?? 0) + n;
      },
      trust: (record) => trust.push(record),
      business: (record) => records.push(record),
      deliver: (delivery) => outbox[delivery.channel]?.push(delivery),
      emitted: (event) => events.push({ name: event.name, payload: event.payload }),
    },
  });

  const appAccess = new AppAccess(
    Object.keys(registry.app.access?.levels ?? {}),
    Object.entries(registry.app.access?.profiles ?? {}).map(([name, p]) => [
      name,
      { grants: p.levels, default: p.default === true },
    ]),
  );
  const accessGrants = options.access ?? appAccess.defaultGrants();

  const tableOf = (table: string | TableDefinition) => {
    const name = typeof table === "string" ? table : table.name;
    const found = registry.tables.get(name);
    if (found === undefined)
      throw new TypeError(`No table \`${name}\` is mounted in this testApp.`);
    return found;
  };

  /** What a call left due, its events mostly, is done when the test goes on. */
  const settled = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } finally {
      await clock.settle();
    }
  };
  /** A job or a schedule the test runs itself: its failure is the test's to see. */
  const direct = (
    name: string,
    { runId = `${name}@${now().toISOString()}` }: { runId?: string } = {},
    run: (at: { runId: string; scheduledAt: Date }, by: Caller) => Promise<void>,
  ): Promise<void> =>
    settled(
      clock.restarted(() =>
        clock.stoppable(name, transport, (reached) =>
          run(
            { runId, scheduledAt: now() },
            {
              person: { kind: "job", id: name, levels: [] },
              requestId: requestOf("job"),
              transport: reached,
              ...where,
            },
          ),
        ),
      ),
    );

  /** What another app runs by itself, as its host lets it: an operation open to that. */
  const unattended = async (
    definition: OperationDefinition<any, any>,
    input: unknown,
    by: Caller,
  ): Promise<unknown> => {
    const open = [...registry.provides.values()].some(
      (op) => "action" in op && op.action === definition.name && op.unattended === true,
    );
    if (!open)
      throw new StackforgeError(
        "PRECONDITION_FAILED",
        `\`${definition.name}\` is not published as \`unattended\`: no app calls it by itself.`,
      );
    const levels = [definition.options.access];
    return engine.run(definition, input, { ...by, person: { ...by.person, levels } });
  };

  const make = (person: Caller["person"]): TestApp => {
    // Each call carries a ticket for its person, as the front door gives one per request.
    const ticket =
      person.kind === "none" ? undefined : host.ticket({ kind: person.kind, id: person.id });
    const caller = (): Caller => ({
      person,
      requestId: requestOf("req"),
      ...where,
      ...(ticket === undefined ? {} : { ticket }),
    });
    const routed = async (request: Request): Promise<Response> => {
      try {
        const response = await engine.answer(request, caller());
        if (response !== null) return response;
        throw new StackforgeError("NOT_FOUND", `No route at ${new URL(request.url).pathname}.`);
      } catch (error) {
        if (isStackforgeError(error) && error.code !== "INTERNAL") return refusal(error);
        throw error;
      }
    };
    const self: TestApp = {
      host,
      clock,
      run: (definition, input) =>
        settled(
          person.kind === "app"
            ? unattended(definition, input, caller())
            : engine.run(definition, input, caller()),
        ) as never,
      screen: (definition, params) =>
        engine.renderScreen(definition.name, params, caller()) as Promise<never>,
      as: (who) => {
        if (who.app !== undefined) return make({ kind: "app", id: who.app, levels: [] });
        if (who.member !== undefined) {
          const given = typeof who.member === "string" ? { id: who.member } : who.member;
          const listed = given.id === undefined ? undefined : options.people?.[given.id];
          const teams = given.teams ?? listed?.teams ?? [];
          return make({
            kind: "user",
            id: given.id ?? `p_${teams.join("_") || "member"}`,
            name: given.name ?? listed?.name ?? null,
            teams,
            locale: listed?.locale ?? null,
            timeZone: listed?.time_zone ?? null,
            levels: who.levels ?? appAccess.levelsOf(subjectsOf(teams), accessGrants),
          });
        }
        const levels =
          who.levels ??
          (who.profile === undefined ? registry.levels : registry.profileLevels(who.profile));
        return make({ kind: "user", id: who.id ?? `p_${who.profile ?? "other"}`, levels });
      },
      seed: async (table, values = {}) => {
        const definition = tableOf(table as string | TableDefinition);
        const session = new HostSession(transport, SEED);
        const stamp = () => ({ now: now().toISOString(), by: person.id, action: "seed" });
        const writes = new Writes(session, "batch", opening(registry.tables, stamp));
        const repo = tableRepo(definition, registry.tables, writes, stamp);
        const links: Record<string, unknown> = {};
        for (const link of Object.values(definition.relations)) {
          if (link.kind !== "one" || link.by in values) continue;
          const { nullable } = unwrap(shapeOf(definition.row)![link.by]!);
          // The row it points at must exist: one is made, unless the field may stay empty.
          links[link.by] = nullable ? null : (await self.seed(link.to)).id;
        }
        const row = await repo.insert({
          ...sample(definition.row, (idCounter += 1), now(), person.id),
          ...links,
          ...values,
        });
        await writes.flush();
        return row as never;
      },
      rows: async (table) => {
        const definition = tableOf(table);
        const session = new HostSession(transport, ROWS);
        return tableRepo(definition, registry.tables, new Writes(session, "forbid"), () => ({
          now: "",
          by: "",
        })).list();
      },
      nightly: () =>
        settled(
          engine.nightly(
            { scheduledAt: now() },
            {
              person: { kind: "job", id: NIGHTLY_CRON.name, levels: [] },
              requestId: requestOf("job"),
            },
          ),
        ),
      runJob: (job, run) => direct(job.name, run, (at, by) => engine.runJob(job.name, at, by)),
      runSchedule: (schedule, input, run) =>
        direct(schedule.name, run, (at, by) => engine.runSchedule(schedule.name, input, at, by)),
      runWebhook: (webhook, { data, event = null, id = null }) =>
        direct(webhook.name, id === null ? {} : { runId: id }, (at, by) =>
          engine.runWebhook(
            webhook.name,
            { id, event, data: JSON.parse(JSON.stringify(data)) },
            at,
            by,
          ),
        ),
      tell: async (
        event,
        data,
        { id = `evt_${String((idCounter += 1)).padStart(4, "0")}` } = {},
      ) => {
        const { name, app: from, event: published, major } = event;
        const contract = { app: from, operation: published, major, hash: "sha256:test" };
        const handlers = [...registry.bridgeHandlers.values()]
          .filter(({ options: { on } }) => on === name)
          .map((h) => [h.name, { module: "test", on: name }] as const);
        const told = {
          from,
          name: published,
          id,
          at: now().toISOString(),
          data: (toJson(data) ?? null) as Json,
          hops: 0,
        };
        const runs = bridgeRuns(
          {
            consumes: { [name]: { ...contract, event: true } },
            handlers: Object.fromEntries(handlers),
          },
          told,
          { [published]: { event: "test.told", version: `${major}.0.0`, hash: contract.hash } },
        );
        host.runs.start(runs, now().getTime());
        await clock.settle();
      },
      crash: (target, how = {}) => clock.stop(target.name, how.afterStep),
      fetch: async (url, init) => {
        if (url.startsWith("/"))
          return settled(routed(new Request(`https://app.test${url}`, init)));
        const grant = addresses.get(url.split("?")[0]!);
        if (grant === undefined || Date.parse(grant.expiresAt) <= now().getTime())
          return Response.json(
            {
              error: { code: "FORBIDDEN", message: "This file address is wrong or has expired." },
            },
            { status: 403 },
          );
        // As a browser does: a body says its size, and its type when it has one.
        const sent = new Response(init?.body ?? null);
        const headers = new Headers(init?.headers);
        const body = init?.body == null ? null : new Uint8Array(await sent.arrayBuffer());
        const type = sent.headers.get("content-type");
        if (type !== null && !headers.has("content-type")) headers.set("content-type", type);
        if (body !== null) headers.set("content-length", String(body.length));
        return host.file(new Request(url, { ...init, headers, body }), grant);
      },
      fail: (op, how) => host.faults.add(op, how),
      recover: () => host.faults.clear(),
      http: { calls: world.calls, reply: (address, answer) => world.reply(address, answer) },
      join: (channel, how) => {
        if (person.kind !== "user") throw new TypeError("Only a person opens a page.");
        return pages.open(
          { id: person.id, name: person.name ?? null, levels: [...person.levels] },
          channel,
          how,
        );
      },
      secrets: {
        set: (name, value, of) => {
          vaultOf(name, of)[name] = value;
        },
        unset: (name, of) => {
          delete vaultOf(name, of)[name];
        },
      },
      override: (values) => {
        overrides = { ...overrides, ...values };
      },
      events: {
        all: events,
        emitted: (name) => events.filter((e) => e.name === name).map((e) => e.payload),
        published: (name) => host.told.filter((e) => e.name === name).map((e) => e.data),
      },
      outbox: outbox as TestApp["outbox"],
      published: host.published,
      get audit() {
        return [...host.audit, ...trust];
      },
      records,
      logs,
      telemetry: { spans, counts },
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
export type { Grant, Grants } from "@stackforge/host-core";
export {
  down,
  json,
  status,
  type Answer,
  type FailingOp,
  type Fault,
  type FaultOptions,
  type OutsideCall,
} from "@stackforge/testing";
export { OrgFake, type OrgApp, type OrgFakeOptions } from "@stackforge/testing";
export type { PageMessage, TestPage } from "./testing/pages.ts";
export type { Span } from "./testing/clock.ts";
