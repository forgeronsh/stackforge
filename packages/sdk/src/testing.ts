// The test helpers of the SDK: what an app's own tests import (`@stackforge/sdk/testing`).
// testApp mounts the app on HostFake, the in-memory host that answers host-api/1 on SQLite
// exactly as the Rust host must, with a fixed clock, fake outboxes and the Trust permissions
// in play: a permission taken away in a test is refused as on a real host, and the refusal is
// in the audit.
import type { Screen } from "@stackforge/blocks";
import type { Json } from "@stackforge/contracts/realtime";
import type { AppSpan, AuditEvent, Connection } from "@stackforge/contracts/host-api";
import { MailTriggerSchema, type MailTrigger } from "@stackforge/contracts/manifest";
import {
  HostFake,
  World,
  type Answer,
  type CapturedMail,
  type FailingOp,
  type Fault,
  type FaultOptions,
  type OutsideCall,
} from "@stackforge/testing";
import type { z } from "zod";

import type { AppOptions } from "./app.ts";
import type { MailAttachment, Person } from "./context.ts";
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
  PERSON_JOB,
  tagOf,
  type BusinessRecord,
  type Caller,
  type Delivery,
  type TrustRecord,
} from "./runtime/engine.ts";
import type { PersonCopy, PersonReport } from "./runtime/people.ts";
import type { LogEntry } from "./runtime/telemetry.ts";
import {
  isDatabase,
  isOAuthProvider,
  providerService,
  AppAccess,
  Failure,
  NIGHTLY_CRON,
  bridgeRuns,
  type MailChoice,
  fileLimits,
  readAddress,
  subjectsOf,
  utf8,
  type FileUrlGrant,
  type Grants,
  type IncomingMail,
  type MailAnswer,
  type Retention,
  recordedWebhooks,
} from "@stackforge/host-core";
import { hostError } from "@stackforge/contracts/host-api";
import type { AiScript } from "@stackforge/testing";
import { HostSession, MAIN, type HostTransport } from "./runtime/host.ts";
import { opening } from "./runtime/history.ts";
import { tableSql } from "./runtime/migrations.ts";
import { Registry, type Source } from "./runtime/registry.ts";
import { refusal } from "./runtime/routes.ts";
import { TestClock, type Span } from "./testing/clock.ts";
import { testDatabases, testDatabaseUrl, type TestDatabase } from "./testing/databases.ts";
import { TestSettings, type TestFlagsOf, type TestSettingsOf } from "./testing/settings.ts";
import { TestPages, type TestPage } from "./testing/pages.ts";

export { script, type AiScript, type Scripted } from "@stackforge/testing";

/** Where a connector leads in a test. Google and Microsoft have their own `url`. */
export interface TestConnection {
  url?: string;
  /** What proves who calls; for an account, a token of the test unless given. */
  auth?: Connection["auth"];
  /** The address of the account (`status().account`). */
  account?: string;
}

export type { TestDatabase };

/** What stands for the script of a `compute()` in a test. */
export type TestCompute = (
  input: any,
  files: Readonly<Record<string, Uint8Array>>,
) => ComputeLeft | Promise<ComputeLeft>;
export interface ComputeLeft {
  /** What it would write in `output.json`. */
  output?: unknown;
  /** The files it would leave, by name. */
  files?: Readonly<Record<string, Uint8Array | string>>;
}

export interface TestAppOptions {
  /** The default export of app.ts. */
  app: AppOptions & Branded;
  /** Definitions, or module namespaces (`import * as greetings from "..."`), to mount. */
  definitions?: readonly Source[];
  /** Permissions in force: all that app.ts asks for, minus `except`, or only `only`. */
  grants?: { except?: string[]; only?: string[] };
  /** Values of the secrets app.ts declares. */
  secrets?: Record<string, string>;
  /**
   * Where the connectors of app.ts lead, by name; one that is absent is not connected. `http`
   * and `fetch` below answer their addresses, as those of `ctx.http.fetch`.
   */
  connections?: Record<string, TestConnection>;
  /**
   * The accounts people connected (`mode: "delegated"`), by person id then connector: in the
   * place of what `connections` gives everyone.
   */
  personConnections?: Record<string, Record<string, TestConnection>>;
  /**
   * What the databases of app.ts answer (`type: "postgres"` or `"mysql"`), by connector: the
   * rows of a statement, or how many it changed. One that is absent is not connected.
   * `{ warehouse: (sql, params) => [{ id: 1 }] }`.
   */
  databases?: Record<string, TestDatabase>;
  /** Values each person gave the person secrets app.ts declares, by person id then name. */
  personSecrets?: Record<string, Record<string, string>>;
  /**
   * The values given to everyone, by the name of the setting (`{ "approval.above": 1000 }`);
   * without one, the test reads the default of the code. A value its schema refuses throws.
   */
  settings?: Record<string, unknown>;
  /** The flags turned on or off for everyone, by name. */
  flags?: Record<string, boolean>;
  /** Data domains whose owner approved the app; default: every domain app.ts asks for. */
  agreements?: string[];
  /** The Organization's instance the app runs in (`ctx.instance`); default: `main`. */
  instance?: string;
  /** Where people reach the app (`app.url`): its Organization's own domain; default `app.test`. */
  domain?: string;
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
  /**
   * The addresses an owner gave, with the events each one receives:
   * `{ "https://hooks.example.com/crm": ["deal.won"] }`. `http` says what they answer, and
   * `t.http.calls` holds what they were sent.
   */
  webhooks?: Record<string, readonly string[]>;
  /** What the models answer (`script`); without it the Organization has no AI set up. */
  ai?: AiScript;
  /**
   * What each `compute()` leaves, by its name, as no script runs in a test:
   * `{ "sales.forecast": ({ month }, files) => ({ output: { next: 5 }, files: { "next.csv": "a,b" } }) }`.
   * `files` are those it starts with, by name. Throw for a script that fails.
   */
  compute?: Record<string, TestCompute>;
  /**
   * What the app may use, to see what it does at the limit (`{ http_calls: 2 }`): past it, a call
   * is refused as the platform refuses it. Absent, nothing is limited.
   */
  quotas?: Partial<
    Record<"http_calls" | "mail_recipients" | "database_bytes" | "file_bytes", number>
  >;
}

/** A mail written to the app in a test. */
export interface TestMail {
  /** By default someone from outside; `{ person: "lea" }`, a member of the Organization. */
  from?: string | { email: string; name?: string } | { person: string };
  subject?: string;
  text?: string;
  html?: string;
  cc?: string[];
  replyTo?: string;
  attachments?: readonly MailAttachment[];
  headers?: Record<string, string>;
  /** `false`: nothing proves that `from` wrote it. */
  verified?: boolean;
}

/** The mails the app receives; what they start has run once a call is awaited. */
export interface TestInbox {
  /**
   * Someone writes to `to`: `support`, `support+paris`, or a whole address `ctx.email.address`
   * gave. Says what their server is told: `{ accepted: false, reason }` for a mail sent back.
   */
  receive(mail: TestMail & { to: string }): Promise<MailAnswer>;
  /** Whoever received a mail of the app answers it, what they answer quoted below. */
  reply(sent: MailDelivery, answer: TestMail): Promise<MailAnswer>;
}

/** A text message the app sent. */
export interface SmsDelivery extends Delivery {
  /** What `ctx.sms.send` gave, and `ctx.sms.get` takes. */
  id: string;
  /** How many messages it is billed as. */
  content: { text: string; parts: number };
  /** The phone got it: `ctx.sms.get` says so. */
  deliver(): void;
  /** It never arrives, for `reason`. */
  fail(reason?: string): void;
}

/** A message the app posted in a chat channel. */
export interface ChatDelivery {
  /** The app's own name of the channel. */
  channel: string;
  to: string;
  message: string;
  content: {
    title?: string | undefined;
    text?: string | undefined;
    fields: Record<string, string>;
    link?: { text: string; path: string } | undefined;
  };
  at: string;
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
   * The same app, as a visitor of its public address, whom nobody signed in; `link`: the address
   * `ctx.guests.link` gave them.
   */
  anyone(how?: { link?: string }): TestApp;
  /** The same app, as a guest of it, by their id (`gst_test` by default). */
  guest(id?: string): TestApp;
  /** The same app, as a program with a key: `app.machine({ levels: ["read"] })`. */
  machine(machine: { levels: string[]; name?: string }): TestApp;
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
   * What the host does each night, now: it erases what is over (`retain`), empties the trash, forgets the old history and
   * erases the guests who no longer come. `clock.advance` does it too.
   */
  nightly(): Promise<void>;
  /** How long the tables that say so (`retain`) keep their rows, as an admin sees and sets it. */
  retention: {
    list(): Retention[];
    /** Some days, null for no end, or `declared` for what the table asks. */
    set(table: string | TableDefinition, days: number | null | "declared"): void;
  };
  /**
   * Holds a row, or the rows that name a person, as an admin does for a dispute: nothing erases them
   * (`CONFLICT`) until the function it gives is called.
   */
  hold(what: { table: string | TableDefinition; id: string } | { person: string }): () => void;
  /** What the host does when a person asks for what is held of them, or leaves for good. */
  people: {
    /** What `erase` would do. Nothing changes. */
    plan(person: string): Promise<PersonReport>;
    /** Erases the rows about them, and puts a former member where others name them. */
    erase(person: string): Promise<PersonReport>;
    /** The copy of what the app holds of them. */
    export(person: string): Promise<PersonCopy>;
  };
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
  /** What an admin gives to the settings and flags of the app while it runs. */
  readonly settings: TestSettingsOf;
  readonly flags: TestFlagsOf;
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
   * the email of `notify`, which waits 5 minutes for the notification to be read): `to` is the first address, `message` the tag, `content` the mail.
   * `t.outbox.email[0].bounce({ reason })` plays what comes back, as `deliver` and `complain` do.
   * `in-app` holds the notifications it delivered: `content` is `{ title, body, link }`.
   * `push` holds what the devices of the people show, as if each person had one: `at` once
   * `clock.advance("1m")` let the notification stay unread, or at once for an urgent message.
   * `sms` holds the text messages: `to` is the number, or the id of the person; that of an urgent
   * message is there once `clock.advance("15m")` let its notification stay unread.
   * `chat` holds what it posted: `channel` is the app's name of the channel, as `to`.
   */
  readonly outbox: {
    readonly "in-app": Delivery[];
    readonly push: Delivery[];
    readonly email: MailDelivery[];
    readonly sms: SmsDelivery[];
    readonly chat: ChatDelivery[];
  };
  /** The inbox of each person in the Organization, where the notifications go. */
  readonly notifications: {
    /** The person reads all they have: the mails that say the same no longer leave. */
    read(person: string): void;
    /**
     * When those mails leave for this person: `wait` (as at first) if the notification is still
     * unread after 5 minutes, `now`, or `never`; for one `message` of the app, or for all.
     */
    mail(person: string, choice: MailChoice, message?: { name: string }): void;
    /** Whether their devices show the pushes of one `message` of the app, or of all. */
    push(person: string, choice: "on" | "off", message?: { name: string }): void;
  };
  /** The mails the app receives (`on.mail`): `app.inbox.receive({ to: "support", text })`. */
  readonly inbox: TestInbox;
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
const mailTriggers = (registry: Registry): Record<string, MailTrigger> =>
  Object.fromEntries(
    [...registry.mails].map(([name, { options }]) => [
      name,
      MailTriggerSchema.parse(
        options.on === "status"
          ? { module: "test", on: options.on, status: options.status, tag: options.tag }
          : {
              module: "test",
              on: options.on,
              address: options.address,
              from: options.from,
              domains: options.domains,
              unverified: options.unverified,
              auto_replies: options.autoReplies,
              max_bytes: options.maxBytes,
            },
      ),
    ]),
  );

const TEST_DOMAIN = "people.test";

/** A mail written in a test, as the door of a host reads one. */
function incoming(mail: TestMail, to: string, n: number): IncomingMail {
  const [local = "", domain] = to.split("@");
  const { box, tag } = readAddress(
    domain === undefined ? local.replace(/(\+|$)/, ".test$1") : local,
  );
  const files = (mail.attachments ?? []).map((file) => ({
    filename: file.filename,
    contentType: file.contentType,
    content: typeof file.content === "string" ? utf8(file.content) : file.content,
    inlineId: file.inlineId ?? null,
  }));
  const from = mail.from ?? "someone@example.com";
  const headers = Object.entries(mail.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]);
  const proof = mail.verified === false ? "fail" : "pass";
  return {
    box,
    tag,
    envelopeFrom: null,
    from:
      typeof from === "string"
        ? { email: from }
        : "person" in from
          ? { email: personAddress(from.person) }
          : from,
    to: [{ email: to }],
    cc: (mail.cc ?? []).map((email) => ({ email })),
    replyTo: mail.replyTo === undefined ? null : { email: mail.replyTo },
    subject: mail.subject ?? "",
    text: mail.text ?? null,
    html: mail.html ?? null,
    headers: { "message-id": `<${n}@mail.test>`, ...Object.fromEntries(headers) },
    auth: { spf: proof, dkim: proof, dmarc: proof },
    attachments: files,
    size: files.reduce(
      (sum, file) => sum + file.content.length,
      utf8((mail.text ?? "") + (mail.html ?? "")).length,
    ),
  };
}

/** What signs the webhooks of a test: a secret nobody keeps. */
const WEBHOOK_SECRET = `whsec_${"A".repeat(43)}=`;

/** The addresses of `webhooks`, each with an id of its own, as the host reads them. */
const addressesOf = (given: Readonly<Record<string, readonly string[]>>) =>
  Object.fromEntries(
    Object.entries(given).map(([url, events], at) => [
      `whk_${at + 1}`,
      { url, events: [...events], secrets: [WEBHOOK_SECRET] },
    ]),
  );
const personAddress = (id: string) =>
  `${id.toLowerCase().replace(/[^a-z0-9._-]/g, "-")}@${TEST_DOMAIN}`;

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
  const origin = `https://${options.domain ?? "app.test"}`;
  const where = {
    origin,
    ...(options.instance === undefined ? {} : { instance: options.instance }),
  };
  let overrides: Record<string, unknown> = {};
  const outbox = {};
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
  const given = new TestSettings(registry, options.settings, options.flags);
  const connectors = registry.app.connectors ?? {};
  const connectionsOf = (all: Record<string, TestConnection> = {}): Record<string, Connection> =>
    Object.fromEntries(
      Object.entries(all).map(([name, given]) => {
        const type = connectors[name]?.type;
        if (type === undefined) throw new TypeError(`app.ts declares no connector \`${name}\`.`);
        const known = isOAuthProvider(type)
          ? providerService(type, { client_id: "test", client_secret: "test" })
          : null;
        const url = given.url ?? known?.url;
        if (url === undefined) throw new TypeError(`The connection \`${name}\` needs a \`url\`.`);
        if (isDatabase(type))
          return [name, { url, auth: { kind: "basic", username: "test", password: "test" } }];
        if (type === "http") return [name, { url, auth: given.auth ?? { kind: "none" } }];
        return [
          name,
          {
            url,
            auth: given.auth ?? { kind: "bearer", token: "test-token" },
            account: { label: given.account ?? null, hosts: known?.hosts ?? [] },
          },
        ];
      }),
    );
  const databases = options.databases ?? {};
  const connections = connectionsOf({
    ...Object.fromEntries(
      Object.keys(databases).map((name) => [
        name,
        { url: testDatabaseUrl(connectors[name]?.type ?? "", name) },
      ]),
    ),
    ...options.connections,
  });
  const personConnections = new Map(
    Object.entries(options.personConnections ?? {}).map(([id, all]) => [id, connectionsOf(all)]),
  );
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
      // As on a real host: the action is asked with the teams of the person too.
      person: { kind: "user", ...person, teams: options.people?.[person.id]?.teams ?? [] },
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
  /** The people the test had write, by address: those the directory does not list. */
  const writers = new Map<string, string>();
  let mails = 0;
  const receive = async (mail: TestMail, to: string): Promise<MailAnswer> => {
    if (typeof mail.from === "object" && "person" in mail.from) {
      const { person } = mail.from;
      const listed = options.people?.[person]?.email;
      writers.set(personAddress(person), person);
      if (listed !== undefined) mail = { ...mail, from: listed };
    }
    const answer = await host.receiveMail(incoming(mail, to, (mails += 1)));
    await clock.settle();
    return answer;
  };
  const inbox: TestInbox = {
    receive: ({ to, ...mail }) => receive(mail, to),
    reply: (sent, { text, ...answer }) => {
      const mail = sent.content as CapturedMail;
      const from = answer.from ?? mail.to[0] ?? sent.to;
      const quoted = (mail.text ?? "").split("\n").map((line) => `> ${line}`);
      return receive(
        {
          subject: mail.subject.startsWith("Re: ") ? mail.subject : `Re: ${mail.subject}`,
          ...answer,
          from,
          ...(text === undefined
            ? {}
            : {
                text: [text, "", `On ${mail.at}, ${mail.from.email} wrote:`, ...quoted].join("\n"),
              }),
          headers: { "in-reply-to": `<${mail.message_id}@mail.test>`, ...answer.headers },
        },
        (mail.reply_to ?? mail.from).email,
      );
    },
  };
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
          retain: Object.fromEntries(
            [...registry.tables.values()]
              .filter((t) => t.retain !== undefined)
              .map((t) => [t.name, { ...t.retain! }]),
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
        ...Object.entries(connectors).map(([name, { mode, write }]) => ({
          kind: "connector" as const,
          name,
          ...(mode === "delegated" ? { scope: "person" as const } : {}),
          ...(write === true ? { write } : {}),
        })),
        ...registry.channels.map((name) => ({ kind: "realtime" as const, name })),
      ],
      agreements: options.agreements ?? (registry.app.data ?? []).map((d) => d.domain),
      enclave: (registry.app.data ?? []).map(({ domain, mode, fields }) => ({
        domain,
        mode,
        fields,
      })),
      grants,
      people: options.people ?? {},
      teams: options.teams ?? {},
      network: registry.app.permissions?.["network.fetch"]?.targets ?? [],
      quotas: options.quotas ?? {},
      ...(registry.app.guests === undefined ? {} : { guests: registry.app.guests }),
    },
    {
      now: () => now().toISOString(),
      mail: mailTriggers(registry),
      person: (id) => ({ email: personAddress(id), name: id }),
      personAt: (email) => writers.get(email),
      ...(options.org === undefined ? {} : { admin: options.org.admin }),
      ...(fileAccess === null ? {} : { files: fileAccess }),
      fileUrl: (grant) => {
        const url = `https://files.test/_sf/files/${addresses.size + 1}`;
        addresses.set(url, grant);
        return url;
      },
      ...(options.ai === undefined ? {} : { ai: options.ai.service }),
      outside: world.outside,
      leaving: [...registry.events.values()].filter((e) => e.webhook).map((e) => e.name),
      computes: [...registry.computes.keys()],
      webhooks: recordedWebhooks(addressesOf(options.webhooks ?? {})),
      database: testDatabases(databases),
      realtime: pages.publish,
      secret: (name, person) =>
        person === undefined ? vault[name] : personVaults.get(person)?.[name],
      connection: (name, person) =>
        (person === null ? undefined : personConnections.get(person)?.[name]) ?? connections[name],
      settings: () => given.values,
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
  Object.defineProperty(outbox, "push", {
    enumerable: true,
    get: (): Delivery[] =>
      host.pushes.map(({ person, message, title, body, tag, urgent, link, at }) => ({
        channel: "push",
        to: person,
        message: message ?? "",
        content: { title, body, tag, urgent, link },
        at,
      })),
  });
  Object.defineProperty(outbox, "sms", {
    enumerable: true,
    get: (): SmsDelivery[] =>
      host.texts.map(({ id, to, tag, text, parts, at }) => ({
        channel: "sms",
        id,
        to,
        message: tag ?? "",
        content: { text, parts },
        at,
        deliver: () => host.smsNews(id, "delivered"),
        fail: (reason) => host.smsNews(id, "failed", reason),
      })),
  });
  Object.defineProperty(outbox, "chat", {
    enumerable: true,
    get: (): ChatDelivery[] =>
      host.chats.map(({ channel, tag, title, text, fields, link, at }) => ({
        channel,
        to: channel,
        message: tag ?? "",
        content: {
          title,
          text,
          fields: Object.fromEntries((fields ?? []).map((f) => [f.name, f.value])),
          link,
        },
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
      // As at install: the host erases what is over, and the guests gone.
      ...(registry.app.guests !== undefined ||
      [...registry.tables.values()].some((t) => (t.trash ?? t.retain ?? t.history) !== undefined)
        ? [NIGHTLY_CRON]
        : []),
    ],
    runs: () => host.runs,
    compute: () =>
      host.compute(async ({ name, input }, files) => {
        const stands = options.compute?.[name];
        if (stands === undefined)
          throw new Error(
            `no script runs in a test: say what \`${name}\` leaves in testApp({ compute })`,
          );
        const { output, files: left = {} } = await stands(input, files);
        const missing = registry.computes.get(name)?.options.outputs?.find((f) => !(f in left));
        if (missing !== undefined) throw new Error(`it left no \`${missing}\``);
        const text = new TextEncoder();
        return {
          output: JSON.parse(JSON.stringify(output ?? null)) as never,
          files: Object.fromEntries(
            Object.entries(left).map(([file, body]) => [
              file,
              typeof body === "string" ? text.encode(body) : body,
            ]),
          ),
        };
      }),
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
  const forPerson = (): Caller => ({
    person: { kind: "job", id: PERSON_JOB, levels: [] },
    requestId: requestOf("job"),
    ...where,
  });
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
      person.kind === "none" ||
      person.kind === "anyone" ||
      person.kind === "guest" ||
      person.kind === "machine"
        ? undefined
        : host.ticket({ kind: person.kind, id: person.id });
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
      anyone: ({ link } = {}) => {
        const held = link === undefined ? null : host.guests.opened(link.split("#link=")[1] ?? "");
        const opens = held === null ? {} : { link: held };
        return make({ kind: "anyone", id: "visitor_test", levels: [], ...opens });
      },
      guest: (id = "gst_test") => make({ kind: "guest", id, levels: [] }),
      machine: ({ levels, name = "Test machine" }) =>
        make({ kind: "machine", id: "mch_00000000000000000000000000", levels, name }),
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
      retention: {
        list: () => host.retention.list(),
        set: (table, days) => {
          const { name } = tableOf(table);
          if (host.retention.set(name, days) === null)
            throw new TypeError(`\`${name}\` has no \`retain\`.`);
        },
      },
      hold: (what) =>
        host.hold(
          "person" in what ? what : { table: tableOf(what.table).name, row: what.id },
          "a test holds it",
        ),
      people: {
        plan: (person) => engine.erasePerson(person, forPerson(), { plan: true }),
        erase: (person) => settled(engine.erasePerson(person, forPerson())),
        export: (person) => engine.copyPerson(person, forPerson()),
      },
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
        if (url.startsWith("/")) return settled(routed(new Request(`${origin}${url}`, init)));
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
      settings: given,
      flags: given,
      override: (values) => {
        overrides = { ...overrides, ...values };
      },
      events: {
        all: events,
        emitted: (name) => events.filter((e) => e.name === name).map((e) => e.payload),
        published: (name) => host.told.filter((e) => e.name === name).map((e) => e.data),
      },
      inbox,
      notifications: {
        read: (person) => host.readInbox(person),
        mail: (person, choice, message) => {
          const key = message === undefined ? person : `${person} ${tagOf(message.name)}`;
          host.mailChoices.set(key, choice);
        },
        push: (person, choice, message) => {
          const key = message === undefined ? person : `${person} ${tagOf(message.name)}`;
          host.pushChoices.set(key, choice);
        },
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
