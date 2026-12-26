import { parseScreen, type Screen } from "@stackforge/blocks";
import {
  CounterName,
  RunPerson,
  SEND_RUN,
  limits,
  operations,
  permissionOps,
  type OpResult,
  type RunAdvance,
  type RunReplay,
} from "@stackforge/contracts/host-api";
import type { Json } from "@stackforge/contracts/realtime";

import { z } from "zod";

import type {
  Context,
  CallerInfo,
  DirectoryPerson,
  JobRun,
  Mail,
  SentMail,
  SentSms,
  Sms,
  MailAddress,
  MailReply,
  PendingApproval,
  ReceivedMail,
  RunState,
  TableRepo,
} from "../context.ts";

/** A person as host-api/1 writes them (people.get, people.search). */
interface WirePerson {
  id: string;
  kind: "member" | "guest";
  name: string;
  avatar: string | null;
  locale: string | null;
  time_zone: string | null;
  teams?: string[];
}
import {
  CHANNEL_PERMISSIONS,
  type ChatText,
  type HandlerDefinition,
  type MessageDefinition,
  type ScheduleDefinition,
} from "../declarations.ts";
import type { WorkflowDefinition } from "../workflow.ts";
import { definitionOf, type Branded } from "../definition.ts";
import { ERROR_CODES, StackforgeError, isStackforgeError, type ErrorCode } from "../errors.ts";
import type { Openness, OperationDefinition, RateLimit } from "../operations.ts";
import type { MailStatusDelivery, WebhookDelivery } from "../trigger.ts";
import { toBase64 } from "./base64.ts";
import { decode, toJson } from "./codec.ts";
import { aiOf } from "./ai.ts";
import { WriteConflict, Writes, kyselyFor, select, type Progress } from "./database.ts";
import { enclaveClient } from "./enclave.ts";
import { filesOf } from "./files.ts";
import { documentsOf } from "./documents.ts";
import { imagesOf } from "./images.ts";
import { HostSession, MAIN, fromHostError, type HostTransport } from "./host.ts";
import { afterDeletes } from "./shared-texts.ts";
import { connectorsOf } from "./connectors.ts";
import { hostFetch } from "./http.ts";
import { finished, inputOf, readRequest, routeFor } from "./routes.ts";
import { Registry, type Source } from "./registry.ts";
import { Rights } from "./rights.ts";
import { settingsOf, type Known } from "./settings.ts";
import { sequencesOf } from "./sequences.ts";
import { takeOnce } from "./once.ts";
import { CLOSED_OUTSIDE, outsideRepo } from "./outside.ts";
import { tableRepo } from "./table-repo.ts";
import { ownAddress } from "./address.ts";
import { dropFields } from "./fields.ts";
import { forget, opening } from "./history.ts";
import { giveInside } from "./inside.ts";
import { eraseRows, keptSince, rowsOf } from "./guests.ts";
import { linkTo, openedBy, type HeldLink } from "./links.ts";
import { copyOf, erasePerson, type PersonCopy, type PersonReport } from "./people.ts";
import { eraseOver } from "./retain.ts";
import { NIGHTLY_JOB, purge } from "./trash.ts";
import type { LogEntry, RunRecorder, RunSink } from "./telemetry.ts";
import { Course, answerOf, isFinal, type Replayed } from "./workflow.ts";

/** The name of what the host does for a person, in the log. */
export const PERSON_JOB = "_sf.person";

/*
 * The one place where definitions run: the app's server (createWorker) and testApp both go
 * through it, so an action behaves the same in dev, on the host and in a test.
 */

export interface Caller {
  person: {
    kind: CallerInfo["kind"];
    id: string;
    levels: readonly string[];
    name?: string | null;
    teams?: readonly string[];
    locale?: string | null;
    timeZone?: string | null;
    /** The page that the link they hold opens, as the host found it. */
    link?: HeldLink;
  };
  requestId: string;
  /** The Organization's instance, by name; absent, the main one. */
  instance?: string;
  /** Where people reach the app, `https://crm-moreau.forgeron.run`. */
  origin?: string;
  ticket?: string;
  /**
   * The host of this request only. On Forgeron Cloud the platform hands the app a capability per
   * request, which carries the ticket itself; elsewhere the engine's own transport serves all.
   */
  transport?: HostTransport;
  /** The log of this run; without one, what it says goes to the engine's sinks. */
  recorder?: RunRecorder;
}

/** A Trust decision taken by the SDK itself (a channel or client whose permission is missing). */
export interface TrustRecord {
  at: string;
  op: string;
  decision: "allow" | "deny";
  reason: string;
  permission: string;
  actor: { kind: string; id: string };
  request_id: string;
}

export interface BusinessRecord {
  at: string;
  event: string;
  details: Record<string, unknown>;
  actor: { kind: string; id: string };
  requestId: string;
}

export interface Delivery {
  channel: string;
  to: string;
  message: string;
  content: unknown;
  at: string;
}

/** Where the side effects without a host op of their own go (logs, audit, outbox, events). */
export interface Sinks extends RunSink {
  trust(record: TrustRecord): void;
  business(record: BusinessRecord): void;
  emitted(event: { name: string; payload: unknown; at: string }): void;
}

export interface EngineOptions {
  sources: readonly Source[];
  transport: HostTransport;
  sinks: Sinks;
  now?: () => Date;
  newId?: (prefix: string) => string;
  /** Permissions in force; default: every permission app.ts asks for. */
  grants?: readonly string[];
  /**
   * Where a handler of mode `queue` runs: from the app's queue on the host, which tries it again
   * when it fails (the worker), or right after the action, in the same call (the tests).
   */
  queued?: "host" | "inline";
  /** Names of the context replaced by a test (`{ pricing: fakePricing }`). */
  overrides?: () => Readonly<Record<string, unknown>>;
}

/** The attempt of a run the host handed over: its steps saved so far, by name. */
interface OwnRun {
  id: string;
  attempt: number;
  steps: Map<string, unknown>;
}

interface Scope {
  caller: Caller;
  /** The run this code is the work of, when the host keeps it. */
  run?: OwnRun | undefined;
  session: HostSession;
  writes: Writes;
  /** Events this code may emit; undefined: any event the app declares. */
  emits?: readonly string[];
  syncWork: Promise<unknown>[];
  /** What to tell once the writes are saved: a run that saved nothing emitted nothing. */
  onCommit: (() => void)[];
  afterCommit: (() => Promise<void>)[];
  /** Why this code may use `ctx.asApp`, when it said so. */
  asApp?: string | undefined;
  /** What `ctx.asApp` gives: nothing is closed. */
  inside?: true;
  /** The action that the history names. */
  action: string;
  /** Business events (`ctx.audit.record`): kept once the writes are. */
  records: BusinessRecord[];
  /** The settings and flags of whoever calls, read before the code runs. */
  known?: Known;
}

const WINDOW_UNITS = { s: 1, m: 60, h: 3600, d: 86_400 };

/** The seconds of a window as `rateLimit` writes it: `30s`, `10m`, `1h`, `1d`. */
function windowSeconds(window: string): number {
  const [, count, unit] = /^([1-9][0-9]*)([smhd])$/.exec(window) ?? [];
  if (count === undefined)
    throw new StackforgeError(
      "INTERNAL",
      `A rate limit's window is a number and s, m, h or d ("10m"), not "${window}".`,
    );
  return Number(count) * WINDOW_UNITS[unit as keyof typeof WINDOW_UNITS];
}

/** How many times code runs when others keep changing what it read, the first time included. */
const MAX_RUNS = 10;
/** The longest wait before running again. */
const MAX_WAIT_MS = 200;

/** A random wait that grows with each run, so that callers in conflict spread out. */
const pause = (run: number) =>
  new Promise<void>((done) => {
    setTimeout(done, Math.random() * Math.min(5 * 2 ** (run - 1), MAX_WAIT_MS));
  });

/** The longest a run waits for its turn: one before it may be waiting for this very run. */
const MAX_TURN_MS = 2000;

/** Who a run is for, as the host keeps it with the run. */
const personOf = ({ person: { kind, id, levels, name, teams } }: Caller) => ({
  // Later, it is the work of the app: nobody is left to answer.
  kind: kind === "user" || kind === "job" ? kind : ("none" as const),
  id,
  levels: [...levels],
  name: name ?? null,
  teams: [...(teams ?? [])],
});

const randomId = (prefix: string) => {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `${prefix}_${Array.from(bytes, (b) => (b % 36).toString(36)).join("")}`;
};

/** What the host keeps of a result. */
const toStored = (value: unknown) => (value === undefined ? null : (toJson(value) as Json));

const savedIn = (steps: ReadonlyMap<string, unknown>, id: string) =>
  steps.has(id) ? { value: steps.get(id) } : undefined;

export class Engine {
  readonly registry: Registry;
  readonly #options: EngineOptions;
  /** Ends when the last run that waits for its turn is done (`#turn`). */
  #lastTurn: Promise<void> = Promise.resolve();
  readonly #grants: Set<string>;
  /** What a batch that deletes rows deletes as well. */
  readonly #closing: ReturnType<typeof afterDeletes>;
  readonly #known = new WeakMap<Caller, Promise<Known>>();
  /** Steps of jobs, only for a host that does not answer step.get / step.put (P1-17). */
  readonly #steps = new Map<string, unknown>();

  constructor(options: EngineOptions) {
    this.registry = new Registry(options.sources);
    this.#closing = afterDeletes(
      [...this.registry.texts].map(([name, { table }]) => ({ name, table })),
    );
    this.#options = options;
    this.#grants = new Set(options.grants ?? this.registry.permissions);
  }

  get transport(): HostTransport {
    return this.#options.transport;
  }

  now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  /** The id of a run: two of one id would be one run, so chance must never give the same twice. */
  #runId(prefix: string): string {
    return this.#options.newId?.(prefix) ?? `${prefix}_${crypto.randomUUID()}`;
  }

  granted(permission: string): boolean {
    return this.#grants.has(permission);
  }

  /** Runs an action or a query for `caller`: access, input, code, batch, output, then queued work. */
  async run(
    target: OperationDefinition | string,
    input: unknown,
    caller: Caller,
  ): Promise<unknown> {
    const { definition, given } = this.#asked(target, input, caller);
    return this.#operate(definition, given, caller);
  }

  /**
   * Runs an action once for `key`, chosen by the caller (`Idempotency-Key`): asked again within a
   * day, it gives the first answer and does nothing. The answer is saved with the writes, or
   * neither is; one that failed was not done, and runs again.
   */
  async runOnce(
    target: OperationDefinition | string,
    input: unknown,
    caller: Caller,
    key: string,
  ): Promise<{ value: unknown; again: boolean }> {
    const { definition, given } = this.#asked(target, input, caller);
    if (definition.effect !== "write")
      return { value: await this.#operate(definition, given, caller), again: false };
    const once = await takeOnce(this.#session(caller), definition.name, caller.person, key, input);
    if (once.state === "done") return { value: once.value, again: true };
    try {
      const value = await this.#operate(definition, given, caller, once.keep);
      return { value, again: false };
    } catch (error) {
      await once.drop();
      throw error;
    }
  }

  /** What is called, once `caller` may call it and the input is right. */
  #asked(target: OperationDefinition | string, input: unknown, caller: Caller) {
    const name = typeof target === "string" ? target : target.name;
    const definition = this.registry.operations.get(name);
    if (definition === undefined) {
      throw new StackforgeError("NOT_FOUND", `No action or query named \`${name}\`.`);
    }
    this.#allow(definition, caller, `No action or query named \`${name}\`.`);
    return { definition, given: this.#input(name, definition.options.input, input) };
  }

  async #operate(
    definition: OperationDefinition,
    given: unknown,
    caller: Caller,
    /** What is saved with the writes, from the answer. */
    keep?: (value: unknown) => Omit<Progress, "run">,
  ): Promise<unknown> {
    const { name, options } = definition;
    const { output } = options;
    const answer = (result: unknown) =>
      output === undefined ? result : output.parse(decode(result, output));
    if (options.rateLimit !== undefined) await this.#limit(name, options.rateLimit, caller);
    const { result, scope } = await this.#transact(
      name,
      () =>
        this.#scope(
          name,
          caller,
          definition.effect === "write" ? "batch" : "forbid",
          options.emits ?? [],
          undefined,
          options.asApp,
        ),
      async (own) => definition.run(given as never, this.context(own)),
      keep && ((own, done) => this.#commit(own, keep(answer(done)))),
    );
    const value = answer(result);
    await this.#after(scope);
    return value;
  }

  #allow(
    { name, options }: { name: string; options: Openness & { access: string } },
    caller: Caller,
    /** What is told to somebody it is not open to: the same as when it does not exist. */
    unknown: string,
  ): void {
    const { kind } = caller.person;
    if (options.audience === "public" && kind !== "none") return;
    if (options.audience === "guests") {
      if (kind === "guest") return;
      if (kind === "anyone")
        throw new StackforgeError("UNAUTHENTICATED", `\`${name}\` is for guests: sign in first.`);
    }
    if (kind === "anyone" || kind === "guest") throw new StackforgeError("NOT_FOUND", unknown);
    if (caller.person.levels.includes(options.access)) return;
    throw new StackforgeError(
      "FORBIDDEN",
      `\`${name}\` needs the access level \`${options.access}\`.`,
    );
  }

  #input(name: string, schema: z.ZodType, input: unknown): unknown {
    // JSON has no Date: an ISO string arrives where the schema wants one (as the JSON Schema says).
    const parsed = schema.safeParse(decode(input ?? {}, schema, true));
    if (parsed.success) return parsed.data;
    throw new StackforgeError("INVALID_INPUT", `Invalid input for \`${name}\`.`, {
      issues: parsed.error.issues.map((i) => ({
        path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
        message: i.message,
      })),
    });
  }

  /**
   * Answers a request by the `route()` of its path: access, input, code, batch, then the response.
   * Null when no route has this path.
   */
  async answer(request: Request, caller: Caller): Promise<Response | null> {
    const { pathname } = new URL(request.url);
    const found = routeFor(this.registry.routes.values(), request.method, pathname);
    if (found === null) return null;
    const { definition, params } = found;
    const { name, options } = definition;
    this.#allow(definition, caller, `Nothing at ${pathname}.`);
    const again = await readRequest(request);
    const input =
      options.input === undefined
        ? undefined
        : this.#input(name, options.input, await inputOf(again()));
    if (options.rateLimit !== undefined) await this.#limit(name, options.rateLimit, caller);
    const { result, scope } = await this.#transact(
      name,
      () =>
        this.#scope(
          name,
          caller,
          options.method === "GET" ? "forbid" : "batch",
          undefined,
          undefined,
          options.asApp,
        ),
      async (own) => {
        const call = (operation: OperationDefinition, given: unknown) => {
          // Its writes are its own: a second run of the route would do them again.
          if (operation.effect === "write") own.session.effects.add(operation.name);
          return this.run(operation, given, caller);
        };
        const response = await definition.run(
          { request: again(), params, input },
          this.context(own, { call }) as never,
        );
        if (response instanceof Response) return response;
        throw new StackforgeError("INTERNAL", `The route \`${name}\` must give a Response.`);
      },
    );
    scope.writes.end();
    await this.#after(scope);
    return finished(result, request.method);
  }

  /**
   * Counts this call against the action's `rateLimit`, or refuses it. The host counts, for every
   * process of the app; a call refused before (access, input) and a run again after a write
   * conflict count for nothing.
   */
  async #limit(name: string, limit: RateLimit, caller: Caller): Promise<void> {
    const { kind, id } = caller.person;
    const reply = await this.#session(caller).reply("rate.take", null, {
      key: limit.per === "app" ? name : `${name}:${kind}:${id}`,
      max: limit.max,
      window_seconds: windowSeconds(limit.window),
    });
    if (!reply.ok) {
      if (reply.error.kind !== "unknown_op") throw fromHostError("rate.take", reply.error);
      throw new StackforgeError(
        "UNAVAILABLE",
        `\`${name}\` has a rate limit, and this Stackforge host is too old to count calls: update it.`,
      );
    }
    const { allowed, retry_after } = reply.result as OpResult<"rate.take">;
    if (allowed) return;
    const whose = limit.per === "app" ? "for the whole app" : "per person";
    throw new StackforgeError(
      "RATE_LIMITED",
      `\`${name}\` allows ${limit.max} ${limit.max === 1 ? "call" : "calls"} every ${limit.window} ${whose}: try again in ${retry_after} s.`,
      { retryAfter: retry_after },
    );
  }

  /**
   * Renders a screen for `caller`: access, parameters, code (read only, nothing is written),
   * then the blocks are checked against blocks/1 so a bad tree never reaches a phone.
   */
  async renderScreen(name: string, params: unknown, caller: Caller): Promise<Screen> {
    const definition = this.registry.screens.get(name);
    if (definition === undefined)
      throw new StackforgeError("NOT_FOUND", `No screen named \`${name}\`.`);
    if (!caller.person.levels.includes(definition.options.access)) {
      throw new StackforgeError(
        "FORBIDDEN",
        `Screen \`${name}\` needs the access level \`${definition.options.access}\`.`,
      );
    }
    const schema = definition.options.params as z.ZodType | undefined;
    let input: unknown = undefined;
    if (schema !== undefined) {
      const parsed = schema.safeParse(decode(params ?? {}, schema));
      if (!parsed.success) {
        throw new StackforgeError("INVALID_INPUT", `Invalid parameters for screen \`${name}\`.`, {
          issues: parsed.error.issues.map((i) => ({
            path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
            message: i.message,
          })),
        });
      }
      input = parsed.data;
    }
    const scope = this.#scope(name, caller, "forbid", []);
    await this.#settings(scope);
    const body = await definition.run(input as never, this.context(scope));
    await this.#commit(scope);
    try {
      return parseScreen({ format: "blocks/1", ...body });
    } catch (error) {
      throw new StackforgeError("INTERNAL", (error as Error).message);
    }
  }

  /**
   * One attempt of a run (`run.advance`): a handler, a timer, a cron or a workflow, from where its
   * saved steps leave it. Its last writes end it, in one transaction: once it returns, the run is
   * over, or a workflow waits.
   */
  async advance({ run, steps }: Pick<RunAdvance, "run" | "steps">, caller: Caller): Promise<void> {
    const own: OwnRun = {
      id: run.id,
      attempt: run.attempt,
      steps: new Map(steps.map((s) => [s.name, s.value])),
    };
    const at = { runId: run.id, scheduledAt: new Date(run.scheduled_at) };
    if (run.kind === "cron") return this.runJob(run.name, at, caller, own);
    if (run.kind === "timer") return this.runSchedule(run.name, run.input, at, caller, own);
    if (run.kind === "webhook")
      return this.runWebhook(run.name, run.input as never, at, caller, own);
    if (run.kind === "mail") return this.runMail(run.name, run.input as never, at, caller, own);
    if (run.kind === "bridge") return this.#told(run.name, run.input, at, caller, own);
    const theirs = { ...caller, person: run.person ?? caller.person };
    if (run.name === SEND_RUN) return this.#sendKept(run.input, theirs, own);
    if (run.kind === "workflow") return this.#workflow(run, steps, theirs, own);
    await this.#queued(run.name, run.input, theirs, own);
  }

  /** How far a workflow goes with these steps (`run.replay`). It does nothing. */
  async replay({ run, steps }: Pick<RunReplay, "run" | "steps">): Promise<Replayed> {
    const definition = this.registry.workflows.get(run.name);
    if (definition === undefined)
      throw new StackforgeError("NOT_FOUND", `No workflow named \`${run.name}\`.`);
    const { options } = definition;
    const value = options.input.parse(decode(run.input, options.input));
    const never = () => Promise.reject(new Error("Nothing runs in a replay."));
    const course = new Course(
      { now: () => this.now(), isLastTry: () => true, run: never, giveUp: never, wait: never },
      run.id,
      options.waitsFor ?? [],
      steps,
      true,
    );
    const info = Object.freeze({ id: run.id, startedAt: new Date(run.scheduled_at) });
    await course.go((step) => definition.run(value, { step, run: info }));
    return course.replayed;
  }

  async #workflow(
    { id, name, input, tries, scheduled_at }: RunAdvance["run"],
    steps: RunAdvance["steps"],
    caller: Caller,
    own: OwnRun,
  ): Promise<void> {
    const definition = this.registry.workflows.get(name);
    if (definition === undefined)
      throw new StackforgeError("NOT_FOUND", `No workflow named \`${name}\`.`);
    this.#require("jobs.background", `workflow.${name}`, caller);
    const { options } = definition;
    const value = options.input.parse(decode(input, options.input));
    const open = () => this.#scope(name, caller, "batch", undefined, own);
    // Steps side by side are saved one by one: the order they are saved in is the one they keep.
    let last: Promise<unknown> = Promise.resolve();
    const inTurn = (save: () => Promise<void>): Promise<void> => {
      const saved = last.then(save);
      last = saved.catch(() => {});
      return saved;
    };
    const course = new Course(
      {
        now: () => this.now(),
        isLastTry: (retries = limits.run_tries) => tries > Math.min(retries, limits.run_tries - 1),
        run: async (key, body, saved) => {
          await this.#transact(
            `${name}/${key}`,
            open,
            async (scope) => toStored(await body(this.context(scope))),
            (scope, result) =>
              inTurn(async () => {
                await this.#commit(scope, { step: { name: key, value: result } });
                await this.#after(scope);
                saved(result);
              }),
          );
        },
        giveUp: (key, why, saved) =>
          inTurn(async () => {
            await this.#commit(open(), { step: { name: key, value: why, failed: true } });
            saved();
          }),
        wait: async (waits, stop) => {
          if (waits.some(({ compute }) => compute !== undefined))
            this.#require("compute.run", `workflow.${name}`, caller);
          await this.#commit(open(), { waits, ...(stop ? { park: true } : {}) });
        },
      },
      id,
      options.waitsFor ?? [],
      steps,
    );
    const run = Object.freeze({ id, startedAt: new Date(scheduled_at) });
    const outcome = await course.go((step) => definition.run(value, { step, run }));
    if (outcome.state === "waiting") return;
    const scope = open();
    if (outcome.state === "done") {
      const { output } = options;
      const given =
        output === undefined ? outcome.value : output.parse(decode(outcome.value, output));
      await this.#commit(scope, { end: true, output: toStored(given) });
      return;
    }
    const error = `${outcome.error.code}: ${outcome.error.message}`.slice(0, 4096);
    await this.#commit(scope, { end: true, error });
    this.#log(scope, "error", `The workflow \`${name}\` failed.`, { run: id, error });
    caller.recorder?.fail(outcome.error);
  }

  /** Deletes what was kept long enough: rows, trash, history, custom fields removed, guests gone. */
  async nightly(run: { scheduledAt: Date }, caller: Caller, own?: OwnRun): Promise<void> {
    const scope = this.#scope(NIGHTLY_JOB, caller, "batch", undefined, own);
    await eraseOver(this.registry.tables, scope.writes, run.scheduledAt, (table, what) => {
      if ("erased" in what)
        this.#log(scope, "info", `Erased the rows of \`${table}\` kept long enough.`, {
          rows: what.erased,
        });
      else
        this.#log(
          scope,
          "warn",
          `\`${table}\` asks to keep its rows a shorter time, which would erase some at once: an admin has to agree.`,
          { rows: what.waiting },
        );
    });
    await purge(this.registry.tables, scope.writes, run.scheduledAt, (table, rows) =>
      this.#log(scope, "info", `Emptied the trash of \`${table}\`.`, { rows }),
    );
    await forget(this.registry.tables, scope.writes, run.scheduledAt);
    await dropFields(this.registry.tables, scope.writes, run.scheduledAt);
    await this.#forgetGuests(scope, run.scheduledAt);
    await this.#commit(scope, own === undefined ? {} : { end: true });
  }

  /** What the app holds of a person, for the copy they ask for. */
  async copyPerson(person: string, caller: Caller): Promise<PersonCopy> {
    const { writes } = this.#scope(PERSON_JOB, caller, "forbid");
    return copyOf(this.registry.tables, writes, person);
  }

  /** Erases a person from the tables of the app; `plan`: says what that would do, and does nothing. */
  async erasePerson(
    person: string,
    caller: Caller,
    { plan = false }: { plan?: boolean } = {},
  ): Promise<PersonReport> {
    const { tables } = this.registry;
    const { writes } = this.#scope(PERSON_JOB, caller, "batch");
    const settle = async () => {
      // A read sees the writes that wait, and a refused one refuses it.
      if (plan) await select(writes, "SELECT 1", []);
      else {
        writes.forgetReads();
        await writes.flush();
      }
    };
    const texts = this.registry.texts.size > 0;
    return erasePerson(tables, writes, person, this.now().toISOString(), settle, texts);
  }

  /** Erases the guests who did not come for as long as the app keeps them, one by one. */
  async #forgetGuests(scope: Scope, at: Date): Promise<void> {
    const { guests } = this.registry.app;
    if (guests === undefined) return;
    const seen_before = keptSince(guests.keep, at).toISOString();
    let after: string | undefined;
    for (;;) {
      const gone = await scope.session.call<OpResult<"guests.list">>("guests.list", null, {
        seen_before,
        ...(after === undefined ? {} : { after }),
      });
      if (gone.guests.length === 0) return;
      for (const { id } of gone.guests) {
        after = id;
        scope.writes.forgetReads();
        await eraseRows(this.registry.tables, scope.writes, id, at.toISOString());
        try {
          await scope.writes.flush();
        } catch (error) {
          if (!(error instanceof StackforgeError) || error.code !== "CONFLICT") throw error;
          this.#log(scope, "error", "A guest is kept: other rows still point at theirs.", { id });
          continue;
        }
        await scope.session.call("guests.remove", null, { id });
      }
    }
  }

  /** Runs a cron job, as the host fires it. */
  async runJob(
    name: string,
    run: { runId: string; scheduledAt: Date },
    caller: Caller,
    own?: OwnRun,
  ): Promise<void> {
    if (name === NIGHTLY_JOB) return this.nightly(run, caller, own);
    const definition = this.registry.jobs.get(name);
    if (definition === undefined)
      throw new StackforgeError("NOT_FOUND", `No job named \`${name}\`.`);
    this.#require("jobs.background", `job.${name}`, caller);
    const { scope } = await this.#transact(
      name,
      () => this.#scope(name, caller, "batch", undefined, own),
      async (scoped) => definition.run(this.#jobRun(scoped, name, run), this.context(scoped)),
    );
    await this.#after(scope);
  }

  /** Runs a timer of a schedule, as the host fires it. */
  async runSchedule(
    name: string,
    input: unknown,
    run: { runId: string; scheduledAt: Date },
    caller: Caller,
    own?: OwnRun,
  ): Promise<void> {
    const definition = this.registry.schedules.get(name);
    if (definition === undefined)
      throw new StackforgeError("NOT_FOUND", `No schedule named \`${name}\`.`);
    this.#require("jobs.background", `schedule.${name}`, caller);
    const parsed = definition.options.input.parse(input);
    const { scope } = await this.#transact(
      name,
      () => this.#scope(name, caller, "batch", undefined, own),
      async (scoped) =>
        definition.run(
          parsed as never,
          this.context(scoped, { run: this.#jobRun(scoped, name, run) }) as never,
        ),
    );
    await this.#after(scope);
  }

  /** Runs the trigger of a webhook on a delivery the host checked and kept. */
  async runWebhook(
    name: string,
    delivery: Omit<WebhookDelivery, "run">,
    run: { runId: string; scheduledAt: Date },
    caller: Caller,
    own?: OwnRun,
  ): Promise<void> {
    const definition = this.registry.webhooks.get(name);
    if (definition === undefined)
      throw new StackforgeError("NOT_FOUND", `No webhook named \`${name}\`.`);
    this.#require("webhooks.receive", `webhook.${name}`, caller);
    const { scope } = await this.#transact(
      name,
      () => this.#scope(name, caller, "batch", undefined, own),
      async (scoped) =>
        definition.run({ ...delivery, run: this.#jobRun(scoped, name, run) }, this.context(scoped)),
    );
    await this.#after(scope);
  }

  /** Runs the trigger of a mail on what the host learned of it. */
  async runMail(
    name: string,
    data: MailStatusDelivery["data"] | ReceivedMail,
    run: { runId: string; scheduledAt: Date },
    caller: Caller,
    own?: OwnRun,
  ): Promise<void> {
    const definition = this.registry.mails.get(name);
    if (definition === undefined)
      throw new StackforgeError("NOT_FOUND", `No trigger of mails named \`${name}\`.`);
    const needed = definition.options.on === "status" ? "email.send" : "email.receive";
    this.#require(needed, `mail.${name}`, caller);
    const { scope } = await this.#transact(
      name,
      () => this.#scope(name, caller, "batch", undefined, own),
      async (scoped) =>
        definition.run({ data, run: this.#jobRun(scoped, name, run) }, this.context(scoped)),
    );
    await this.#after(scope);
  }

  /** Runs the trigger of an event another app published. */
  async #told(
    name: string,
    input: unknown,
    run: { runId: string; scheduledAt: Date },
    caller: Caller,
    own: OwnRun,
  ): Promise<void> {
    const definition = this.registry.bridgeHandlers.get(name);
    if (definition === undefined)
      throw new StackforgeError("NOT_FOUND", `No trigger of another app named \`${name}\`.`);
    this.#require("bridges.consume", `bridge.${name}`, caller);
    const { id, at, data } = TOLD.parse(input);
    const { payload } = definition;
    const value = payload.parse(decode(data, payload));
    const { scope } = await this.#transact(
      name,
      () => this.#scope(name, caller, "batch", undefined, own),
      async (scoped) =>
        definition.run(
          { id, at: new Date(at), data: value, run: this.#jobRun(scoped, name, run) },
          this.context(scoped),
        ),
    );
    await this.#after(scope);
  }

  #session(caller: Caller): HostSession {
    return new HostSession(
      caller.transport ?? this.#options.transport,
      caller.requestId,
      caller.ticket,
    );
  }

  #scope(
    name: string,
    caller: Caller,
    mode: "batch" | "forbid",
    emits?: readonly string[],
    run?: OwnRun,
    asApp?: string,
  ): Scope {
    const session = this.#session(caller);
    const scope: Scope = {
      caller,
      run,
      asApp,
      session,
      action: name,
      writes: new Writes(
        session,
        mode,
        opening(this.registry.tables, () => ({
          now: this.now().toISOString(),
          by: caller.person.id,
          action: scope.action,
        })),
        this.#closing,
      ),
      ...(emits === undefined ? {} : { emits }),
      syncWork: [],
      onCommit: [],
      afterCommit: [],
      records: [],
    };
    return scope;
  }

  /**
   * Runs `code` and saves its writes. When another caller changed what it read in the meantime,
   * nothing was saved and it runs again from the start, on the new rows and in a new scope. Code
   * that already did something outside the database that a second run would do twice (a POST, a
   * bridge call) is not run again: the caller gets the CONFLICT and decides.
   *
   * Callers in conflict take turns from their second run on: fifty at once on the same row all
   * pass, where fifty runs side by side undo each other until they give up.
   */
  async #transact<T>(
    name: string,
    open: () => Scope,
    code: (scope: Scope) => Promise<T>,
    save: (scope: Scope, result: T) => Promise<void> = (scope) =>
      this.#commit(scope, scope.run === undefined ? {} : { end: true }),
  ): Promise<{ result: T; scope: Scope }> {
    let leave = () => {};
    try {
      for (let run = 1; ; run += 1) {
        const scope = open();
        try {
          await this.#settings(scope);
          const result = await code(scope);
          await save(scope, result);
          return { result, scope };
        } catch (error) {
          const effects = [...scope.session.effects];
          if (!(error instanceof WriteConflict) || effects.length > 0 || run === MAX_RUNS) {
            if (error instanceof WriteConflict)
              this.#log(scope, "warn", `\`${name}\` gave up on a write conflict.`, {
                runs: run,
                ...(effects.length === 0 ? {} : { alreadyDone: effects }),
              });
            throw error;
          }
          this.#log(scope, "debug", `\`${name}\` runs again: what it read changed.`, { run });
          // Another copy of the app may be the other caller: then only time spreads them.
          if (run === 1) leave = await this.#turn();
          else await pause(run);
        }
      }
    } finally {
      leave();
    }
  }

  /**
   * Reads what was given to the app's settings and flags, so that the code reads them without
   * waiting: once for a caller, however many operations they go through.
   */
  async #settings(scope: Scope): Promise<void> {
    const { settings, flags, app } = this.registry;
    if (settings.size === 0 && flags.size === 0) return;
    const { caller } = scope;
    let known = this.#known.get(caller);
    if (known === undefined) {
      const read = async () => {
        const reply = await scope.session.reply("settings.read", null, {});
        // A host from before settings has none to give: the defaults of the code stand.
        if (!reply.ok && reply.error.kind !== "unknown_op")
          throw fromHostError("settings.read", reply.error);
        const { values } = reply.ok ? (reply.result as OpResult<"settings.read">) : { values: [] };
        const { kind, id } = caller.person;
        const who = kind === "user" || kind === "guest" ? id : null;
        const declared = (name: string) => settings.has(name) || flags.has(name);
        return settingsOf(app.id, values, declared, who, (name, to, why) =>
          this.#log(
            scope,
            "warn",
            `The value of \`${name}\` is passed over: this version refuses it.`,
            {
              to,
              why,
            },
          ),
        );
      };
      known = read();
      this.#known.set(caller, known);
      // A failure is this run's to tell; the next one asks again.
      known.catch(() => this.#known.delete(caller));
    }
    scope.known = await known;
  }

  /** Waits for the runs that asked before; gives what ends this turn. */
  async #turn(): Promise<() => void> {
    const before = this.#lastTurn;
    let leave!: () => void;
    this.#lastTurn = new Promise((done) => {
      leave = done;
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((done) => {
      timer = setTimeout(done, MAX_TURN_MS);
    });
    await Promise.race([before, late]);
    clearTimeout(timer);
    return leave;
  }

  #given({ known }: Scope): Known {
    if (known !== undefined) return known;
    throw new StackforgeError(
      "INTERNAL",
      "This app has no `setting()` nor `flag()`: declare one in a module before you read it.",
    );
  }

  /** Waits for the sync handlers: one may emit in turn, until no new work appears. */
  async #settle(scope: Scope): Promise<void> {
    while (scope.syncWork.length > 0) {
      const ends = await Promise.allSettled(scope.syncWork.splice(0));
      for (const end of ends) if (end.status === "rejected") throw end.reason;
    }
  }

  async #commit(scope: Scope, progress: Omit<Progress, "run"> = {}): Promise<void> {
    await this.#settle(scope);
    const { run } = scope;
    await scope.writes.flush(
      run === undefined ? progress : { run: { id: run.id, attempt: run.attempt }, ...progress },
    );
    for (const tell of scope.onCommit.splice(0)) tell();
    for (const record of scope.records.splice(0)) await this.#keep(scope, record);
  }

  /** Writes a business event in the host's audit log, which knows who acts and for which request. */
  async #keep(scope: Scope, record: BusinessRecord): Promise<void> {
    this.#options.sinks.business(record);
    const reply = await scope.session.reply("audit.record", null, {
      event: record.event,
      details: JSON.stringify(record.details),
    });
    // The writes are done: the action succeeded, and the loss of its event is told in the logs.
    if (!reply.ok)
      this.#log(scope, "error", `The audit event \`${record.event}\` was not kept.`, {
        error: reply.error.message,
      });
  }

  async #after(scope: Scope): Promise<void> {
    for (const work of scope.afterCommit.splice(0)) {
      try {
        await work();
      } catch (error) {
        this.#log(scope, "error", "A queued handler failed.", { error: describe(error) });
        scope.caller.recorder?.fail(error);
      }
    }
  }

  #jobRun(scope: Scope, owner: string, run: { runId: string; scheduledAt: Date }): JobRun {
    return {
      runId: run.runId,
      scheduledAt: run.scheduledAt,
      step: async <T>(id: string, body: () => Promise<T> | T): Promise<T> => {
        const own = scope.run;
        const keep = own === undefined ? this.#stepsApart(scope, owner, run.runId) : undefined;
        const saved = keep === undefined ? savedIn(own!.steps, id) : await keep.get(id);
        if (saved !== undefined) return saved.value as T;
        // What the job did between its steps goes out now, and no step remembers it: a second
        // run would do it again.
        const between =
          scope.writes.waits ||
          scope.syncWork.length +
            scope.onCommit.length +
            scope.records.length +
            scope.afterCommit.length >
            0;
        await this.#commit(scope);
        if (between) scope.session.effects.add("work outside steps");
        const before = new Set(scope.session.effects);
        const value = await body();
        const stored = toStored(value);
        // A saved step never runs again, even when the job does: all it started is saved with it.
        await this.#commit(scope, own === undefined ? {} : { step: { name: id, value: stored } });
        scope.writes.forgetReads();
        if (keep === undefined) own!.steps.set(id, stored);
        else await keep.put(id, stored);
        await this.#after(scope);
        for (const op of scope.session.effects)
          if (!before.has(op)) scope.session.effects.delete(op);
        return value;
      },
    };
  }

  /** The steps of a run the host does not keep in the app's database: an older host, a test. */
  #stepsApart(scope: Scope, owner: string, runId: string) {
    let hostKeeps = true;
    const keyOf = (id: string) => `${owner}\u0000${runId}\u0000${id}`;
    return {
      get: async (id: string): Promise<{ value: unknown } | undefined> => {
        const reply = await scope.session.reply("step.get", owner, { run_id: runId, step: id });
        hostKeeps = reply.ok || reply.error.kind !== "unknown_op";
        if (!hostKeeps) return savedIn(this.#steps, keyOf(id));
        if (!reply.ok) throw new StackforgeError("UNAVAILABLE", reply.error.message);
        const { found, value } = reply.result as { found: boolean; value: unknown };
        return found ? { value } : undefined;
      },
      put: async (id: string, value: unknown): Promise<void> => {
        if (hostKeeps)
          await scope.session.call("step.put", owner, { run_id: runId, step: id, value });
        else this.#steps.set(keyOf(id), value);
      },
    };
  }

  #require(permission: string, op: string, caller: Caller): void {
    if (this.granted(permission)) return;
    this.#options.sinks.trust({
      at: this.now().toISOString(),
      op,
      decision: "deny",
      reason: "permission_denied",
      permission,
      actor: { kind: caller.person.kind, id: caller.person.id },
      request_id: caller.requestId,
    });
    throw new StackforgeError(
      "FORBIDDEN",
      `The app does not have the permission \`${permission}\`.`,
      {
        permission,
        diagnostic: "SF4005",
      },
    );
  }

  /**
   * One call of an operation of another app: the input checked against this app's
   * copy of the contract, the call through the host, the output checked on the way back. The
   * provider runs at once, outside this action's batch: its writes are its own.
   */
  async #bridge(scope: Scope, consumed: Branded, input: unknown): Promise<unknown> {
    const info = definitionOf(consumed);
    if (info?.kind !== "consume")
      throw new StackforgeError("INTERNAL", "bridges.call takes a consume() declaration.");
    const schemas = info.schemas as { input?: z.ZodType; output?: z.ZodType };
    const parsed = schemas.input?.safeParse(input);
    if (parsed !== undefined && !parsed.success) {
      throw new StackforgeError("INVALID_INPUT", `Invalid input for the bridge \`${info.name}\`.`, {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
          message: i.message,
        })),
      });
    }
    const reply = await scope.session.call<{
      output?: unknown;
      error?: { code: string; message: string };
    }>("bridge.call", info.name, {
      input: toJson(parsed === undefined ? input : parsed.data) ?? null,
    });
    if (reply.error !== undefined) {
      const code = (reply.error.code in ERROR_CODES ? reply.error.code : "INTERNAL") as ErrorCode;
      throw new StackforgeError(code, reply.error.message, {
        data: { bridge: info.name, app: info.options["app"] },
      });
    }
    const output = schemas.output?.safeParse(reply.output);
    if (output !== undefined && !output.success) {
      throw new StackforgeError(
        "INTERNAL",
        `The answer of the bridge \`${info.name}\` does not match this app's copy of the contract.`,
        { data: { bridge: info.name } },
      );
    }
    return output === undefined ? reply.output : output.data;
  }

  #log(
    scope: Scope,
    level: LogEntry["level"],
    message: string,
    fields: Record<string, unknown> = {},
  ) {
    (scope.caller.recorder ?? this.#options.sinks).log({
      level,
      message,
      at: this.now().toISOString(),
      requestId: scope.caller.requestId,
      fields,
    });
  }

  /** Runs a piece of the app's work and keeps how long it took. */
  async #trace<T>(scope: Scope, name: string, body: () => Promise<T> | T): Promise<T> {
    const at = this.now();
    let ok = false;
    try {
      const value = await body();
      ok = true;
      return value;
    } finally {
      const ms = Math.max(0, this.now().getTime() - at.getTime());
      (scope.caller.recorder ?? this.#options.sinks).span({ name, at: at.toISOString(), ms, ok });
    }
  }

  #count(scope: Scope, name: string, n: number): void {
    if (!CounterName.safeParse(name).success || !Number.isFinite(n))
      throw new StackforgeError(
        "INTERNAL",
        `\`${name}\` is not a counter: lower case letters, digits, dots and dashes, and a number.`,
      );
    (scope.caller.recorder ?? this.#options.sinks).count(name, n);
  }

  /** The context of one call: built lazily, name by name. */
  context(scope: Scope, extra: Record<string, unknown> = {}): Context {
    const cache = new Map<string, unknown>();
    const registry = this.registry;
    const caller = scope.caller.person;
    const noMember = caller.kind === "anyone" || caller.kind === "guest";
    const outsider = noMember && scope.inside !== true;
    const person =
      noMember || caller.kind === "machine"
        ? { kind: "none" as const, id: "anonymous", levels: [] as string[] }
        : { ...caller, kind: caller.kind };
    const at = () => this.now().toISOString();
    // A job, like `asApp`, is the work of the app itself: no person, no rights to hold it to.
    const rights =
      person.kind === "job" || scope.inside === true
        ? undefined
        : new Rights(registry.tables, () => ctx.person);
    const builtins: Record<string, () => unknown> = {
      clock: () => ({
        now: () => this.now(),
        daysAgo: (days: number) => new Date(this.now().getTime() - days * 86_400_000),
        addDays: (days: number) => new Date(this.now().getTime() + days * 86_400_000),
      }),
      ids: () => ({ next: (prefix: string) => (this.#options.newId ?? randomId)(prefix) }),
      logger: () => ({
        debug: (m: string, f?: Record<string, unknown>) => this.#log(scope, "debug", m, f),
        info: (m: string, f?: Record<string, unknown>) => this.#log(scope, "info", m, f),
        warn: (m: string, f?: Record<string, unknown>) => this.#log(scope, "warn", m, f),
        error: (m: string, f?: Record<string, unknown>) => this.#log(scope, "error", m, f),
      }),
      telemetry: () => ({
        trace: <T>(name: string, body: () => Promise<T> | T) => this.#trace(scope, name, body),
        count: (name: string, n = 1) => this.#count(scope, name, n),
      }),
      audit: () => ({
        record: (event: string, details: Record<string, unknown> = {}) =>
          void scope.records.push({
            at: at(),
            event,
            details,
            actor: { kind: caller.kind, id: caller.id },
            requestId: scope.caller.requestId,
          }),
      }),
      person: () => {
        if (caller.kind === "machine" && scope.inside !== true)
          throw new StackforgeError(
            "FORBIDDEN",
            "This needs a person, and a machine is calling: read `ctx.caller` where both may call.",
          );
        return Object.freeze({
          kind: person.kind,
          id: person.id,
          name: person.name ?? null,
          teams: Object.freeze([...(person.teams ?? [])]),
          locale: person.locale ?? null,
          timeZone: person.timeZone ?? null,
          levels: [...person.levels],
          has: (l: string) => person.levels.includes(l),
          preferences: Object.freeze({
            get: async () =>
              (await scope.session.call<{ value: unknown }>("person.preferences.get", null, {}))
                .value,
            put: async (value: unknown) => {
              await scope.session.call("person.preferences.put", null, { value: value ?? null });
            },
          }),
        });
      },
      caller: () =>
        Object.freeze({
          kind: caller.kind,
          id: caller.id,
          levels: Object.freeze([...caller.levels]),
          has: (l: string) => caller.levels.includes(l),
          link: (page: string) => openedBy(caller.link, page),
        }),
      asApp: () => {
        if (scope.asApp === undefined)
          throw new StackforgeError(
            "INTERNAL",
            "Say why this code needs the context of the app: `asApp` in the options of the action, query or route.",
          );
        if (scope.inside === true) return ctx;
        scope.records.push({
          at: at(),
          event: "app.acts-as-itself",
          details: { reason: scope.asApp },
          actor: { kind: caller.kind, id: caller.id },
          requestId: scope.caller.requestId,
        });
        return this.context({ ...scope, inside: true }, extra);
      },
      instance: () => {
        const name = scope.caller.instance ?? "main";
        return Object.freeze({ name, main: name === "main" });
      },
      app: () => Object.freeze({ url: (path = "/") => ownAddress(scope.caller.origin, path) }),
      requestId: () => scope.caller.requestId,
      authorize: () => (rule: string, subject?: unknown) => {
        const dot = rule.lastIndexOf(".");
        const found = registry.policies.get(rule.slice(0, dot))?.rules[rule.slice(dot + 1)];
        if (found === undefined)
          throw new StackforgeError("INTERNAL", `No policy rule \`${rule}\`.`);
        // Each is read only when the rule asks: `person` refuses a machine, `caller` does not.
        const who = {
          get person() {
            return ctx.person;
          },
          get caller() {
            return ctx.caller;
          },
        };
        if (!found(who, subject)) {
          throw new StackforgeError("FORBIDDEN", `Not allowed by the policy \`${rule}\`.`);
        }
      },
      db: () => kyselyFor(scope.writes, rights?.checkSql),
      sequences: () => sequencesOf(scope.writes),
      events: () => ({
        emit: (name: string, payload: unknown) => this.#emit(scope, name, payload),
      }),
      notify:
        () => (to: string | { channel: string }, message: { name: string }, payload: unknown) =>
          this.#notify(scope, to, message, payload),
      email: () => {
        // An app that only receives still gives its addresses out.
        if (!this.granted("email.receive")) this.#require("email.send", "email.send", scope.caller);
        const send = (args: MailArgs) => {
          this.#require("email.send", "email.send", scope.caller);
          return { id: this.#mail(scope, args) };
        };
        return {
          send: async (mail: Mail) => send(mailArgs(mail)),
          reply: async (mail: ReceivedMail, answer: MailReply) =>
            send({
              ...mailArgs({
                to: mail.replyTo ?? mail.from,
                subject: (/^re\s*:/i.test(mail.subject)
                  ? mail.subject
                  : `Re: ${mail.subject}`
                ).slice(0, 998),
                ...(mail.thread === undefined ? {} : { thread: mail.thread }),
                ...answer,
                from: mail.address,
              }),
              in_reply_to: mail.id,
            }),
          address: async ({ to, thread }: { to: string; thread: string }) => {
            this.#require("email.receive", "email.address", scope.caller);
            const args = { to, thread };
            return (await scope.session.call<{ address: string }>("email.address", null, args))
              .address;
          },
          get: async (id: string) => {
            const { mail } = await scope.session.call<OpResult<"email.get">>("email.get", null, {
              id,
            });
            return mail === null ? null : sentMail(mail);
          },
        };
      },
      sms: () => {
        this.#require("sms.send", "sms.send", scope.caller);
        return {
          send: async ({ to, text, tag }: Sms) => ({ id: this.#sms(scope, { to, text, tag }) }),
          get: async (id: string): Promise<SentSms | null> => {
            const { sms } = await scope.session.call<OpResult<"sms.get">>("sms.get", null, { id });
            if (sms === null) return null;
            return {
              id: sms.id,
              at: new Date(sms.at),
              status: sms.status,
              ...(sms.tag === null ? {} : { tag: sms.tag }),
              ...(sms.reason === null ? {} : { reason: sms.reason }),
            };
          },
        };
      },
      enclave: () => enclaveClient(scope.session, (name) => resolve(name) as TableRepo<any>),
      directory: () => {
        this.#require("directory.members.read", "people.get", scope.caller);
        const person = (p: WirePerson): DirectoryPerson => ({
          id: p.id,
          kind: p.kind,
          name: p.name,
          avatar: p.avatar,
          locale: p.locale,
          timeZone: p.time_zone,
          ...(p.teams === undefined ? {} : { teams: p.teams }),
        });
        const get = async (ids: readonly string[]) => {
          if (ids.length === 0) return [];
          const found: DirectoryPerson[] = [];
          // host-api/1 takes 100 ids a call.
          for (let i = 0; i < ids.length; i += 100) {
            const reply = await scope.session.call<{ people: WirePerson[] }>("people.get", null, {
              ids: ids.slice(i, i + 100),
            });
            found.push(...reply.people.map(person));
          }
          return found;
        };
        return {
          get,
          find: async (id: string) => (await get([id]))[0] ?? null,
          search: async (query = "", options: { team?: string; limit?: number } = {}) =>
            (
              await scope.session.call<{ people: WirePerson[] }>("people.search", null, {
                query,
                ...(options.team === undefined ? {} : { team: options.team }),
                ...(options.limit === undefined ? {} : { limit: options.limit }),
              })
            ).people.map(person),
          teams: async () => {
            this.#require("directory.teams.read", "teams.list", scope.caller);
            return (
              await scope.session.call<{
                teams: { id: string; name: string; members: number }[];
              }>("teams.list", null, {})
            ).teams;
          },
        };
      },
      guests: () => {
        const call = <T>(op: string, args: Record<string, unknown>) => {
          this.#require("guests.sign-in", op, scope.caller);
          return scope.session.call<T>(op, null, args);
        };
        type View = OpResult<"guests.list">["guests"][number];
        const shown = ({ id, email, created_at, seen_at }: View) => ({
          id,
          email,
          createdAt: new Date(created_at),
          seenAt: new Date(seen_at),
        });
        const get = async (id: string) => {
          const { guest } = await call<OpResult<"guests.get">>("guests.get", { id });
          return guest === null ? null : shown(guest);
        };
        return {
          invite: (to: { email: string; path?: string }) =>
            call<OpResult<"guests.invite">>("guests.invite", { ...to }),
          get,
          list: async (options: { after?: string; limit?: number } = {}) =>
            (await call<OpResult<"guests.list">>("guests.list", options)).guests.map(shown),
          export: async (id: string) => {
            const guest = await get(id);
            if (guest === null) return null;
            return { guest, rows: await rowsOf(this.registry.tables, scope.writes, id) };
          },
          remove: async (id: string) => {
            if ((await get(id)) === null) return false;
            await eraseRows(this.registry.tables, scope.writes, id, at());
            // Until their rows are gone, the night still finds them.
            scope.afterCommit.push(async () => void (await call("guests.remove", { id })));
            return true;
          },
          link: (link: { to: string; params?: Record<string, string>; for: string }) =>
            call<OpResult<"guests.link">>("guests.link", linkTo(link)),
          unlink: async (id: string) =>
            (await call<OpResult<"guests.unlink">>("guests.unlink", { id })).removed,
        };
      },
      admin: () => {
        const call = async (op: string, args: Record<string, unknown> = {}) => {
          const permission = (permissionOps as Record<string, string>)[op] ?? op;
          this.#require(permission, op, scope.caller);
          return scope.session.call(op, null, args);
        };
        return {
          members: {
            list: () => call("admin.members.list"),
            invite: (email: string, teams: readonly string[] = []) =>
              call("admin.members.invite", { email, teams: [...teams] }),
            setDisabled: (person: string, disabled: boolean) =>
              call("admin.members.set_disabled", { person, disabled }),
            cancelInvitation: (invitation: string) =>
              call("admin.members.cancel_invitation", { invitation }),
            renewInvitation: (invitation: string) =>
              call("admin.members.renew_invitation", { invitation }),
            signOut: (person: string) => call("admin.members.sign_out", { person }),
          },
          signIn: {
            get: () => call("admin.sign_in.get"),
            set: ({ forgeron }: { forgeron: boolean }) => call("admin.sign_in.set", { forgeron }),
          },
          assistants: {
            list: () => call("admin.assistants.list"),
            disconnect: (connection: string) => call("admin.assistants.disconnect", { connection }),
          },
          teams: {
            list: () => call("admin.teams.list"),
            put: (id: string, name: string) => call("admin.teams.put", { id, name }),
            delete: (id: string) => call("admin.teams.delete", { id }),
            setMember: (team: string, person: string, member: boolean) =>
              call("admin.teams.set_member", { team, person, member }),
          },
          apps: {
            list: () => call("admin.apps.list"),
            setAccess: (app: string, subject: string, grant: unknown, until?: string) =>
              call("admin.apps.set_access", {
                app,
                subject,
                grant,
                ...(until === undefined ? {} : { until }),
              }),
            versions: (app: string) => call("admin.apps.versions", { app }),
            trust: () => call("admin.trust.get"),
            setTrust: (
              only_trusted: boolean,
              official_builds_only?: boolean,
              isolation?: { on: boolean; allow: string[] },
            ) =>
              call("admin.trust.set", {
                only_trusted,
                ...(official_builds_only === undefined ? {} : { official_builds_only }),
                ...(isolation === undefined ? {} : { isolation }),
              }),
            checkTrust: () => call("admin.trust.check"),
            approve: (app: string) => call("admin.apps.approve", { app }),
            decline: (app: string) => call("admin.apps.decline", { app }),
            rollback: (app: string, to: string, restore = "code-only") =>
              call("admin.apps.rollback", { app, to, restore }),
            secrets: (app: string) => call("admin.secrets.list", { app }),
            setSecret: (app: string, name: string, value: string) =>
              call("admin.secrets.set", { app, name, value }),
            deleteSecret: (app: string, name: string) =>
              call("admin.secrets.delete", { app, name }),
          },
          marketplace: {
            list: () => call("admin.marketplace.list"),
            install: (app: string) => call("admin.marketplace.install", { app_id: app }),
            request: (app: string, note = "") =>
              call("admin.marketplace.request", { app_id: app, note }),
            dismiss: (app: string) => call("admin.marketplace.dismiss", { app_id: app }),
          },
          logs: {
            search: (app: string, filter: Record<string, unknown> = {}) =>
              call("admin.logs.search", { ...filter, app }),
            run: async (app: string, run: string) =>
              ((await call("admin.logs.run", { app, run })) as { detail: unknown }).detail,
          },
          metrics: (app: string, filter: Record<string, unknown> = {}) =>
            call("admin.metrics.get", { ...filter, app }),
          errors: (app: string) => call("admin.errors.list", { app }),
          quotas: {
            get: (app: string) => call("admin.quotas.get", { app }),
            set: (app: string, name: string, limit: number | null) =>
              call("admin.quotas.set", { app, name, limit }),
          },
          embeds: {
            get: (app: string) => call("admin.embeds.get", { app }),
            set: (app: string, sites: string[]) => call("admin.embeds.set", { app, sites }),
          },
          mail: {
            blocked: (filter: Record<string, unknown> = {}) => call("admin.mail.blocked", filter),
            unblock: async (email: string) =>
              ((await call("admin.mail.unblock", { email })) as { unblocked: boolean }).unblocked,
          },
          audit: {
            search: (filter: Record<string, unknown> = {}) => call("admin.audit.search", filter),
          },
          ai: {
            get: () => call("admin.ai.get"),
            set: (patch: Record<string, unknown>) => call("admin.ai.set", patch),
            usage: (month?: string) => call("admin.ai.usage", month === undefined ? {} : { month }),
          },
        };
      },
      bridges: () => {
        this.#require("bridges.consume", "bridge.call", scope.caller);
        return {
          call: (consumed: Branded, input: unknown) => this.#bridge(scope, consumed, input),
        };
      },
      timers: () => ({
        set: async (
          schedule: { name: string },
          when: Date,
          input: unknown,
          options: { key?: string } = {},
        ) => {
          this.#require("jobs.background", `schedule.${schedule.name}`, scope.caller);
          const definition = registry.schedules.get(schedule.name) as
            | ScheduleDefinition
            | undefined;
          if (definition === undefined)
            throw new StackforgeError("INTERNAL", `No schedule \`${schedule.name}\`.`);
          const parsed = definition.options.input.parse(input);
          const { key } = options;
          const id = this.#runId("tmr");
          const waited = key !== undefined && (await this.#waits(scope, schedule.name, { key }));
          // It is set with the writes of this code: neither one happens without the other.
          const moved = scope.writes.start({
            id,
            kind: "timer",
            name: schedule.name,
            at: when.toISOString(),
            input: (toJson(parsed) ?? null) as Json,
            ...(key === undefined ? {} : { key, replace: true }),
          });
          return { id, replaced: moved || waited };
        },
        cancel: async (schedule: { name: string }, by: { id: string } | { key: string }) => {
          const waited = await this.#waits(scope, schedule.name, by);
          return scope.writes.cancel(schedule.name, by) || waited;
        },
      }),
      approvals: () => ({
        list: async () => {
          const { approvals } = await scope.session.call<OpResult<"approval.list">>(
            "approval.list",
            MAIN,
            {},
          );
          return approvals.map((found): PendingApproval => {
            const { name, asked_at, asked_by, until, answers, sign: _, sign_at, ...asked } = found;
            return {
              ...asked,
              workflow: name,
              askedBy: asked_by,
              askedAt: new Date(asked_at),
              until: until === null ? null : new Date(until),
              answers: answers.map(answerOf),
              signAt: sign_at ?? null,
            };
          });
        },
        answer: async (
          { run, step }: { run: string; step: string },
          { approved, comment }: { approved: boolean; comment?: string },
        ) => {
          if (scope.writes.mode === "forbid")
            throw new StackforgeError("FORBIDDEN", "A query reads only: answer from an action.");
          return scope.session.call("approval.answer", MAIN, {
            run,
            step,
            approved,
            ...(comment === undefined ? {} : { comment }),
          });
        },
      }),
      workflows: () => ({
        start: async (
          { name }: { name: string },
          input: unknown,
          { key, order, at: when }: { key?: string; order?: string; at?: Date } = {},
        ) => {
          this.#require("jobs.background", `workflow.${name}`, scope.caller);
          const { options } = this.#workflowOf(name);
          // The key makes the id: two starts at the same moment give the same one.
          const id = key === undefined ? this.#runId("wfl") : `${name}/${key}`;
          const value = options.input.parse(input);
          if (scope.writes.starts(id)) return { id, started: false };
          if (key !== undefined && (await this.#runOf(scope, name, { id })) !== null)
            return { id, started: false };
          scope.writes.start({
            id,
            kind: "workflow",
            name,
            input: toStored(value),
            person: personOf(scope.caller),
            ...(key === undefined ? {} : { key }),
            ...(order === undefined ? {} : { order }),
            ...(when === undefined ? {} : { at: when.toISOString() }),
          });
          return { id, started: true };
        },
        get: async ({ name }: { name: string }, by: { id: string } | { key: string }) => {
          const { output: schema } = this.#workflowOf(name).options;
          const run = await this.#runOf(scope, name, by);
          if (run === null) return null;
          const { id, state, output = null, error = null } = run;
          return {
            id,
            state,
            output:
              schema === undefined || state !== "done"
                ? output
                : schema.parse(decode(output, schema)),
            error,
          } satisfies RunState;
        },
        cancel: async ({ name }: { name: string }, by: { id: string } | { key: string }) => {
          const run = await this.#runOf(scope, name, by);
          const here = scope.writes.cancel(name, by, "workflow");
          return here || ["ready", "running", "waiting"].includes(run?.state ?? "");
        },
      }),
      secrets: () => ({
        get: async (name: string) => {
          if (!registry.secrets.includes(name) && !registry.personSecrets.includes(name)) {
            throw new StackforgeError(
              "INTERNAL",
              `The secret \`${name}\` is not declared in app.ts.`,
            );
          }
          return (await scope.session.call<{ value: string }>("secret.get", name, {})).value;
        },
      }),
      settings: () => this.#given(scope).settings,
      flags: () => this.#given(scope).flags,
      http: () => {
        this.#require("network.fetch", "http.fetch", scope.caller);
        // The host checks the address against the declared hosts, makes the call and audits it.
        return {
          fetch: (url: string | URL, init?: RequestInit) => hostFetch(scope.session, url, init),
        };
      },
      connectors: () => connectorsOf(scope.session, registry.connectors),
      kv: () => ({
        get: async (key: string) =>
          (await scope.session.call<{ value: string | null }>("kv.get", MAIN, { key })).value,
        put: async (key: string, value: string, o: { ttlSeconds?: number } = {}) => {
          await scope.session.call("kv.put", MAIN, {
            key,
            value,
            ...(o.ttlSeconds === undefined ? {} : { ttl_seconds: o.ttlSeconds }),
          });
        },
        delete: async (key: string) =>
          (await scope.session.call<{ deleted: boolean }>("kv.delete", MAIN, { key })).deleted,
        list: async (prefix = "") =>
          (
            await scope.session.call<{ keys: { key: string }[] }>("kv.list", MAIN, { prefix })
          ).keys.map((k) => k.key),
      }),
      files: () => filesOf(scope.session),
      images: () => imagesOf(scope.session),
      documents: () => documentsOf(scope.session),
      ai: () => {
        this.#require("ai.tokens", "ai.generate", scope.caller);
        return aiOf(scope.session, () => ctx.files);
      },
      realtime: () => ({
        publish: async (
          channel: string,
          event: string,
          data: unknown = null,
          options: { key?: string } = {},
        ) => this.#publish(scope, channel, event, data, options.key),
      }),
      modules: () =>
        new Proxy(
          {},
          {
            get: (_t, name) => {
              if (typeof name !== "string") return undefined;
              const api = registry.publicApis.get(name);
              if (api === undefined)
                throw new StackforgeError("INTERNAL", `The module \`${name}\` has no public API.`);
              return api.create(ctx);
            },
          },
        ),
    };
    const resolve = (name: string): unknown => {
      const overridden = this.#options.overrides?.();
      if (overridden && Object.hasOwn(overridden, name)) return overridden[name];
      if (Object.hasOwn(extra, name)) return extra[name];
      if (cache.has(name)) return cache.get(name);
      let value: unknown;
      const table = registry.tables.get(name);
      const service = registry.services.get(name);
      // These came after the first apps: a table or a service of that name keeps it.
      const own =
        [
          "telemetry",
          "workflows",
          "approvals",
          "ai",
          "caller",
          "asApp",
          "settings",
          "flags",
          "app",
        ].includes(name) &&
        (table !== undefined || service !== undefined);
      if (Object.hasOwn(builtins, name) && !own) {
        if (outsider && CLOSED_OUTSIDE.has(name))
          throw new StackforgeError(
            "FORBIDDEN",
            `\`${name}\` is closed to a caller who is no member: say why this code needs it with \`asApp\`, and use \`ctx.asApp\`.`,
          );
        value = builtins[name]!();
      } else if (table !== undefined) {
        const stamp = () => ({ now: at(), by: caller.id });
        // A visitor has what `outside` opens; the rights are those of a person.
        value = outsider
          ? outsideRepo(
              table,
              registry.tables,
              scope.writes,
              stamp,
              caller.kind === "guest" ? caller.id : undefined,
            )
          : tableRepo(table, registry.tables, scope.writes, stamp, rights);
      } else if (service !== undefined) value = service.create(ctx);
      else {
        throw new StackforgeError(
          "INTERNAL",
          `\`${name}\` is not in the context: no built-in, table or service has this name.`,
        );
      }
      cache.set(name, value);
      return value;
    };
    const ctx = new Proxy({} as Context, {
      get: (_target, name) =>
        typeof name === "string" && name !== "then" ? resolve(name) : undefined,
      has: (_target, name) => typeof name === "string",
    });
    giveInside(ctx, {
      tables: registry.tables,
      writes: scope.writes,
      settle: () => this.#settle(scope),
      save: async () => {
        await this.#commit(scope);
        await this.#after(scope);
        // What was done outside is saved with the rows: nothing would do it twice.
        scope.session.effects.clear();
      },
      mark: () => {
        const writes = scope.writes.mark();
        const lists = [scope.onCommit, scope.afterCommit, scope.records];
        const lengths = lists.map((list) => list.length);
        return () => {
          writes();
          for (const [i, list] of lists.entries()) list.length = Math.min(list.length, lengths[i]!);
        };
      },
      dry: async (body) => {
        scope.session.dry = true;
        try {
          return await body();
        } finally {
          scope.session.dry = false;
        }
      },
      actAs: (action) => {
        scope.action = action;
      },
    });
    return ctx;
  }

  #workflowOf(name: string): WorkflowDefinition {
    const definition = this.registry.workflows.get(name);
    if (definition === undefined) throw new StackforgeError("INTERNAL", `No workflow \`${name}\`.`);
    return definition;
  }

  /** A run as the host has it now. */
  async #runOf(scope: Scope, name: string, by: { id: string } | { key: string }) {
    const args = { name, ...by };
    const { run } = await scope.session.call<OpResult<"database.run">>("database.run", MAIN, args);
    return run;
  }

  /** Whether a timer waits on the host, as of now. */
  async #waits(scope: Scope, name: string, by: { id: string } | { key: string }): Promise<boolean> {
    return (await this.#runOf(scope, name, by))?.state === "ready";
  }

  #emit(scope: Scope, name: string, payload: unknown): void {
    if (scope.emits !== undefined && !scope.emits.includes(name)) {
      throw new StackforgeError("INTERNAL", `The event \`${name}\` is not declared in \`emits\`.`);
    }
    const declared = this.registry.events.get(name);
    const value = declared === undefined ? payload : declared.payload.parse(payload);
    const event = { name, payload: value, at: this.now().toISOString() };
    scope.onCommit.push(() => this.#options.sinks.emitted(event));
    if (this.registry.awaited.has(name)) scope.writes.signal({ name, payload: toStored(value) });
    if (declared?.webhook === true)
      this.#send(scope, "webhook.send", {
        event: name,
        id: this.#runId("msg"),
        at: event.at,
        payload: toJson(value) ?? null,
      });
    for (const handler of this.registry.handlers.values()) {
      if (handler.options.event !== name) continue;
      if (handler.options.mode === "sync") {
        scope.syncWork.push(
          Promise.resolve(handler.run(value, this.context({ ...scope, emits: undefined }))),
        );
      } else {
        this.#queue(scope, handler, value);
      }
    }
    for (const [published, op] of this.registry.provides)
      if ("event" in op && op.event === name) this.#tell(scope, published, value, event.at);
  }

  /** Tells the apps that consume an event, once the writes are saved. */
  #tell(scope: Scope, name: string, value: unknown, at: string): void {
    const parsed = operations["bridge.publish"].args.safeParse({
      id: this.#runId("evt"),
      at,
      data: toStored(value),
    });
    const bytes = new TextEncoder().encode(JSON.stringify(parsed.data?.data)).length;
    if (!parsed.success || bytes > limits.queue_message_bytes)
      throw new StackforgeError(
        "INVALID_INPUT",
        `The event \`${name}\` told to other apps holds at most ${limits.queue_message_bytes} bytes of JSON: publish an id, and let them read the rest.`,
      );
    this.#send(scope, "bridge.publish", parsed.data, name);
  }

  /** The handler runs later, on its own: the event is saved with the writes that emit it. */
  #queue(scope: Scope, handler: HandlerDefinition, payload: unknown): void {
    if (this.#options.queued !== "host") {
      scope.afterCommit.push(() => this.#handle(handler, payload, scope.caller));
      return;
    }
    scope.writes.start({
      id: this.#runId("evt"),
      kind: "event",
      name: handler.name,
      input: (toJson(payload) ?? null) as Json,
      person: personOf(scope.caller),
    });
  }

  async #handle(
    handler: HandlerDefinition,
    payload: unknown,
    caller: Caller,
    run?: OwnRun,
  ): Promise<void> {
    const { scope } = await this.#transact(
      handler.name,
      () => this.#scope(handler.name, caller, "batch", undefined, run),
      async (own) => handler.run(payload, this.context(own)),
    );
    await this.#after(scope);
  }

  /**
   * Runs the handler a queue message names, from an app that emitted it before runs. The context's `person` is
   * who emitted the event; the host's calls are the job's own. A handler can run more than once
   * for one event, when it fails or its answer is lost.
   */
  async runQueued(body: unknown, caller: Caller): Promise<void> {
    const message = QUEUED.safeParse(body);
    if (!message.success) throw new StackforgeError("INVALID_INPUT", "Not a queued handler.");
    const { handler, payload, person } = message.data;
    await this.#queued(handler, payload, { ...caller, person });
  }

  async #queued(name: string, payload: unknown, caller: Caller, run?: OwnRun): Promise<void> {
    const handler = this.registry.handlers.get(name);
    if (handler === undefined) throw new StackforgeError("NOT_FOUND", `No handler \`${name}\`.`);
    const event = this.registry.events.get(handler.options.event);
    const value =
      event === undefined ? payload : event.payload.parse(decode(payload, event.payload));
    await this.#handle(handler, value, caller, run);
  }

  async #notify(
    scope: Scope,
    to: string | { channel: string },
    target: { name: string },
    payload: unknown,
  ): Promise<void> {
    const message =
      this.registry.messages.get(target.name) ??
      (definitionOf(target)?.kind === "message" ? (target as MessageDefinition) : undefined);
    if (message === undefined)
      throw new StackforgeError("INTERNAL", `No message \`${target.name}\`.`);
    const value = message.payload.parse(payload);
    if (typeof to === "object" && message.renders.chat === undefined)
      throw new StackforgeError(
        "INTERNAL",
        `The message \`${message.name}\` has no \`chat\` text for the channel \`${to.channel}\`.`,
      );
    // The mail says the same as the notification: with one id, it can wait to see it read.
    const said = { id: this.#runId("msg"), at: this.now().toISOString() };
    const shown =
      message.channels.includes("in-app") &&
      message.renders["in-app"] !== undefined &&
      this.granted(CHANNEL_PERMISSIONS["in-app"]);
    for (const channel of message.channels) {
      // A channel gets the chat text and nothing else; a person, every other one.
      if ((channel === "chat") !== (typeof to === "object")) continue;
      const permission = CHANNEL_PERMISSIONS[channel];
      if (!this.granted(permission)) {
        this.#options.sinks.trust({
          at: this.now().toISOString(),
          op: `message.${channel}`,
          decision: "deny",
          reason: "permission_denied",
          permission,
          actor: { kind: scope.caller.person.kind, id: scope.caller.person.id },
          request_id: scope.caller.requestId,
        });
        continue;
      }
      const render = message.renders[channel] as ((p: unknown) => unknown) | undefined;
      if (render === undefined) continue;
      if (typeof to === "object") {
        const { fields, ...text } = render(value) as ChatText;
        this.#chat(scope, {
          ...text,
          channel: to.channel,
          ...(fields === undefined
            ? {}
            : {
                fields: Object.entries(fields).map(([name, field]) => ({
                  name,
                  value: String(field),
                })),
              }),
          tag: tagOf(message.name),
        });
        continue;
      }
      if (channel === "email") {
        // Mail has its host op: the host resolves the person and keeps or sends the mail.
        const { subject, body } = render(value) as { subject: string; body: unknown };
        this.#mail(scope, {
          to: [{ person: to }],
          subject,
          ...mailBody(body),
          tag: tagOf(message.name),
          message: { ...said, wait: shown },
        });
        continue;
      }
      // It goes with the notification it opens.
      if (channel === "push") continue;
      if (channel === "in-app") {
        const text = render(value) as { title: string; body?: string; link?: string };
        const { push } = message.renders;
        const device =
          push === undefined || !this.granted(CHANNEL_PERMISSIONS.push)
            ? undefined
            : push === true
              ? // A device shows less than the inbox, which keeps it whole.
                { title: text.title.slice(0, 100), body: text.body?.slice(0, 300) }
              : push(value);
        this.#notifyInApp(scope, {
          person: to,
          ...text,
          ...(scope.caller.person.kind === "user" ? { by: scope.caller.person.id } : {}),
          tag: tagOf(message.name),
          message: said.id,
          ...(device && {
            push: { ...device, urgent: definitionOf(message)?.options["urgent"] === true },
          }),
        });
        continue;
      }
      this.#sms(scope, {
        to: { person: to },
        ...(render(value) as { text: string }),
        tag: tagOf(message.name),
        message: { ...said, wait: shown },
      });
    }
  }

  /**
   * Checks a realtime message now and hands it to the host once the scope's writes are saved, so
   * that a page reading again on it sees them; a failed action publishes nothing. Outside a
   * batch (a job, a handler) it is the same: after its writes.
   */
  async #publish(
    scope: Scope,
    channel: string,
    event: string,
    data: unknown,
    key: string | undefined,
  ): Promise<void> {
    if (scope.writes.mode === "forbid") {
      throw new StackforgeError("INTERNAL", "A query cannot publish: publish from an action.");
    }
    if (!this.registry.channels.includes(channel)) {
      throw new StackforgeError(
        "INTERNAL",
        `The realtime channel \`${channel}\` is not declared in app.ts.`,
      );
    }
    const args = { ...(key === undefined ? {} : { key }), event, data: data ?? null };
    const parsed = PUBLISH_ARGS.safeParse(args);
    if (!parsed.success || JSON.stringify(args.data).length > limits.realtime_message_bytes) {
      throw new StackforgeError("INVALID_INPUT", "Invalid realtime message.", {
        issues: (parsed.success ? [] : parsed.error.issues).map((i) => ({
          path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
          message: i.message,
        })),
      });
    }
    scope.afterCommit.push(async () => {
      try {
        await scope.session.call("realtime.publish", channel, args);
      } catch (error) {
        this.#log(scope, "warn", "A realtime message could not be published.", {
          channel,
          error: describe(error),
        });
      }
    });
  }

  /** Checks a notification now, and leaves it in the person's inbox once the writes are saved. */
  #notifyInApp(scope: Scope, args: Record<string, unknown>): void {
    if (scope.writes.mode === "forbid") {
      throw new StackforgeError("INTERNAL", "A query cannot notify: do it from an action.");
    }
    const parsed = operations["notification.send"].args.safeParse(args);
    if (!parsed.success) {
      throw new StackforgeError("INVALID_INPUT", "Invalid notification.", {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
          message: i.message,
        })),
      });
    }
    this.#send(scope, "notification.send", parsed.data);
  }

  /** Checks a message for a chat channel now, and posts it once the writes are saved. */
  #chat(scope: Scope, args: Record<string, unknown>): void {
    if (scope.writes.mode === "forbid") {
      throw new StackforgeError("INTERNAL", "A query cannot notify: do it from an action.");
    }
    // Its id goes with it: a send whose answer was lost does not post twice.
    const parsed = operations["chat.send"].args.safeParse({ ...args, id: this.#runId("cht") });
    if (!parsed.success) {
      throw new StackforgeError("INVALID_INPUT", "Invalid chat message.", {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
          message: i.message,
        })),
      });
    }
    this.#send(scope, "chat.send", parsed.data);
  }

  /** Checks a text message now, and sends it once the writes are saved. Its id is known at once. */
  #sms(scope: Scope, given: Record<string, unknown>): string {
    if (scope.writes.mode === "forbid") {
      throw new StackforgeError("INTERNAL", "A query cannot send a text message.");
    }
    const id = this.#runId("sms");
    const parsed = operations["sms.send"].args.safeParse({ ...given, id });
    if (!parsed.success) {
      throw new StackforgeError("INVALID_INPUT", "Invalid text message.", {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
          message: i.message,
        })),
      });
    }
    this.#send(scope, "sms.send", parsed.data);
    return id;
  }

  /**
   * Checks a mail now, so that a wrong one fails in the code that wrote it, and sends it once
   * the scope's writes are saved: a failed action or job sends nothing. Its id is known at once.
   */
  #mail(scope: Scope, given: MailArgs): string {
    if (scope.writes.mode === "forbid") {
      throw new StackforgeError("INTERNAL", "A query cannot send mail: send it from an action.");
    }
    const id = this.#runId("eml");
    const parsed = operations["email.send"].args.safeParse({ ...given, id });
    if (!parsed.success) {
      throw new StackforgeError("INVALID_INPUT", "Invalid mail.", {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.filter((p): p is string | number => typeof p !== "symbol"),
          message: i.message,
        })),
      });
    }
    this.#send(scope, "email.send", parsed.data);
    return id;
  }

  /** Where nothing is sent for real, says that a text will cost more than one message. */
  #weigh(scope: Scope, sent: Sent | null): void {
    if (sent?.status === "captured" && (sent.parts ?? 1) > 1)
      this.#log(scope, "warn", `This text message is long: it is billed as ${sent.parts}.`);
  }

  /**
   * Sends once the scope's writes are saved. The host keeps it with them, as a run of its own: a
   * process that stops in between loses nothing, and a send that fails is tried again. One too big
   * to be kept (a mail with files) leaves from here, right after the writes.
   */
  #send(scope: Scope, op: SendOp, given: unknown, resource: string | null = null): void {
    const args = JSON.parse(JSON.stringify(given)) as Record<string, Json>;
    const input = { op, args, ...(resource === null ? {} : { resource }) };
    const bytes = new TextEncoder().encode(JSON.stringify(input)).length;
    if (this.#options.queued === "host" && bytes <= limits.queue_message_bytes) {
      const id = this.#runId("evt");
      scope.writes.start({
        id,
        kind: "event",
        name: SEND_RUN,
        input,
        person: personOf(scope.caller),
      });
      return;
    }
    // Nothing would come back for it: it does not wait.
    if (args["message"] !== null && typeof args["message"] === "object")
      args["message"] = { ...(args["message"] as Record<string, Json>), wait: false };
    scope.afterCommit.push(async () => {
      try {
        const sent = await scope.session.call<Sent | null>(op, resource, args);
        this.#weigh(scope, sent);
        if (op !== "webhook.send") return;
        await Promise.all(
          (sent?.to ?? []).map((one) => scope.session.call(op, null, { ...args, to: one })),
        );
      } catch (error) {
        this.#log(scope, "error", NOT_SENT[op], { error: describe(error) });
      }
    });
  }

  /** Does what {@link #send} left with the writes. A refusal that would stay the same ends it. */
  async #sendKept(input: unknown, caller: Caller, own: OwnRun): Promise<void> {
    const { op, args, resource } = KEPT.parse(input);
    const scope = this.#scope(SEND_RUN, caller, "batch", undefined, own);
    try {
      // It carries its id: a mail or an event whose answer was lost does not leave twice.
      const sent = await scope.session.call<Sent | null>(op, resource, args);
      this.#weigh(scope, sent);
      if (sent?.status === "held" && sent.retry_at !== undefined) {
        const waits = [{ step: `held-${Date.parse(sent.retry_at)}`, at: sent.retry_at }];
        return await this.#commit(scope, { waits, park: true });
      }
      // One run for each address: one that does not answer does not hold the others.
      if (op === "webhook.send" && args.to === undefined)
        for (const one of sent?.to ?? [])
          scope.writes.start({
            id: `${own.id}.${one}`,
            kind: "event",
            name: SEND_RUN,
            input: { op, args: { ...args, to: one } } as Json,
            person: personOf(caller),
          });
    } catch (error) {
      if (!isFinal(error)) throw error;
      this.#log(scope, "error", NOT_SENT[op], { error: describe(error) });
      caller.recorder?.fail(error);
    }
    await this.#commit(scope, { end: true });
  }
}

/** What a host answers to a send. */
interface Sent {
  status?: string;
  retry_at?: string;
  parts?: number;
  /** The addresses an event goes to, one send for each (`webhook.send`). */
  to?: string[];
}

const NOT_SENT = {
  "email.send": "A mail could not be sent.",
  "notification.send": "A notification could not be delivered.",
  "bridge.publish": "An event could not be told to the other apps.",
  "webhook.send": "A webhook could not be sent.",
  "chat.send": "A chat message could not be posted.",
  "sms.send": "A text message could not be sent.",
} as const;
type SendOp = keyof typeof NOT_SENT;

/** What a run of the name `SEND_RUN` carries. */
const KEPT = z.object({
  op: z.enum([
    "email.send",
    "notification.send",
    "webhook.send",
    "chat.send",
    "sms.send",
    "bridge.publish",
  ]),
  resource: z.string().nullable().default(null),
  args: z.record(z.string(), z.unknown()),
});

/** What a run of the kind `bridge` carries. */
const TOLD = z.object({ id: z.string(), at: z.string(), data: z.unknown() });

/** A message's name as the short label a host keeps with what it sends. */
export const tagOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9_.-]/g, "-")
    .slice(0, 64);

type MailArgs = Record<string, unknown>;

/** What a handler of mode `queue` leaves in the app's queue. */
const QUEUED = z.object({
  handler: z.string(),
  payload: z.unknown(),
  person: RunPerson,
});

/** realtime.publish's own checks, run in the code that publishes. */
const PUBLISH_ARGS = operations["realtime.publish"].args;

const recipient = (address: MailAddress) =>
  typeof address === "string" ? { email: address } : address;
const recipients = (list: MailAddress | readonly MailAddress[] | undefined) =>
  list === undefined
    ? undefined
    : (Array.isArray(list) ? (list as readonly MailAddress[]) : [list as MailAddress]).map(
        recipient,
      );

/** A mail of the context as the arguments of `email.send`. */
function mailArgs(mail: Mail): MailArgs {
  const args: MailArgs = {
    to: recipients(mail.to),
    cc: recipients(mail.cc),
    bcc: recipients(mail.bcc),
    reply_to: mail.replyTo === undefined ? undefined : recipient(mail.replyTo),
    from_name: mail.fromName,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    attachments: mail.attachments?.map((a) => ({
      filename: a.filename,
      content_type: a.contentType,
      content: toBase64(
        typeof a.content === "string" ? new TextEncoder().encode(a.content) : a.content,
      ),
      ...(a.inlineId === undefined ? {} : { inline_id: a.inlineId }),
    })),
    tag: mail.tag,
    thread: mail.thread,
    from: mail.from,
    idempotency_key: mail.idempotencyKey,
  };
  return Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
}

/** The answer of `email.get` as the context gives it. */
function sentMail(mail: NonNullable<OpResult<"email.get">["mail"]>): SentMail {
  const { tag, thread } = mail;
  return {
    id: mail.id,
    at: new Date(mail.at),
    subject: mail.subject,
    status: mail.status,
    ...(tag === null ? {} : { tag }),
    ...(thread === null ? {} : { thread }),
    recipients: mail.recipients.map(({ email, person, status, at, reason }) => ({
      ...(email === undefined ? {} : { email }),
      ...(person === undefined ? {} : { person }),
      status,
      at: new Date(at),
      ...(reason === null ? {} : { reason }),
    })),
  };
}

/** The body a message renders for email: text, `{ text, html }`, or anything else as JSON text. */
function mailBody(body: unknown): { text?: string; html?: string } {
  if (typeof body === "string") return { text: body };
  if (body !== null && typeof body === "object" && ("text" in body || "html" in body)) {
    const { text, html } = body as { text?: unknown; html?: unknown };
    return {
      ...(typeof text === "string" ? { text } : {}),
      ...(typeof html === "string" ? { html } : {}),
    };
  }
  return { text: JSON.stringify(body, null, 2) };
}

function describe(error: unknown): Record<string, unknown> {
  if (isStackforgeError(error)) return error.toJSON();
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { message: String(error) };
}
