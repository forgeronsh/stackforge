import {
  callbackPaths,
  type RunAdvance,
  type RunAdvanceReply as RunAdvanceReplySchema,
  type PersonAsk,
  type PersonAskReply,
  type RunReplay,
  type RunReplayReply,
} from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { definitionOf, type Branded } from "./definition.ts";
import { StackforgeError, isStackforgeError } from "./errors.ts";
import { Engine, PERSON_JOB, type Caller, type Delivery, type Sinks } from "./runtime/engine.ts";
import { httpTransport, type HostTransport } from "./runtime/host.ts";
import { MCP_PATH, mcpEndpoint, offersMcp } from "./runtime/mcp.ts";
import { OPENAPI_PATH, openApiFor } from "./runtime/openapi.ts";

export type { HostCallInput, HostTransport } from "./runtime/host.ts";
import { followed, refusal as fail } from "./runtime/routes.ts";
import type { Source } from "./runtime/registry.ts";
import { RunRecorder, inRun, print, printLine } from "./runtime/telemetry.ts";

/*
 * The app's server. The entry of a bundle (worker/index.js, written by the build worker) is
 * `export default createWorker({ definitions })`; the Local Runtime calls its fetch, as workerd
 * would, with env = { host: { url, token }, dev }.
 *
 * - POST /api/<module.verb>: an action (or a query), the input as the JSON body.
 * - GET /api/<module.verb>?input=<json>: a query.
 *   Reply: { ok: true, result } or { ok: false, error: { code, message, ... } }, with the HTTP
 *   status of the code.
 * - GET /api/openapi.json: what a caller may call, described in OpenAPI (runtime/openapi.ts).
 * - Any other path: the `route()` that has it, which gives its own response.
 * - POST /mcp: the actions and queries offered over MCP, as tools (runtime/mcp.ts), when app.ts
 *   lists the interface "mcp". Same actor, access and engine as the API.
 * - POST /__stackforge/host/run: the host hands over one attempt of a run, an event for a
 *   handler, a timer or a cron (contract C4); /schedule and /queue: the same from an older host.
 * - POST /__stackforge/host/person: the host asks for the copy or the erasure of a person.
 *
 * The front door sets x-stackforge-request-id, x-stackforge-ticket and x-stackforge-actor
 * (JSON { kind, id, levels, name?, teams?, locale?, time_zone? }) and strips them from what a client sends. In dev, a request
 * without an actor runs as the local admin, with every level.
 *
 * On Forgeron Cloud the platform calls fetch(request, env, ctx) with ctx.props.host: host-api/1
 * for this request only, an RPC stub that holds the ticket. It serves every host call of the
 * request; the ticket never reaches the app.
 */

type RunAdvanceReply = z.infer<typeof RunAdvanceReplySchema>;

/** What the platform puts in the props of one request on Forgeron Cloud. */
interface CloudProps {
  host?: {
    call(call: unknown): Promise<unknown>;
    stream(call: unknown): Promise<unknown>;
  };
  /** Where people reach the app. */
  origin?: string;
}

/** A transport that has no host: outside a request on Forgeron Cloud, nothing reaches one. */
const noHost: HostTransport = {
  call: async () => ({
    ok: false,
    error: {
      kind: "unavailable",
      code: "SF4015",
      message: "No host outside a request.",
      retryable: true,
    },
  }),
};

function capabilityOf(ctx: unknown): HostTransport | undefined {
  const props = (ctx as { props?: CloudProps } | undefined)?.props;
  const host = props?.host;
  if (host === undefined || typeof host.call !== "function") return undefined;
  return {
    call: (call) => host.call(call) as ReturnType<HostTransport["call"]>,
    stream: (call) => host.stream(call) as ReturnType<NonNullable<HostTransport["stream"]>>,
  };
}

export interface WorkerEnv {
  host?: { url: string; token: string };
  dev?: boolean;
  /** Where people reach the app; on Forgeron Cloud, in the props of each request. */
  origin?: string;
}

export interface WorkerOptions {
  definitions: readonly (Branded | Source)[];
  /** The host-api/1 client; default: the SDK's own client of env.host (Bun). */
  connect?: (env: WorkerEnv) => HostTransport;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** What runs outside a run, or without a host op of its own yet, is printed as JSON lines. */
function consoleSinks(outbox: Delivery[]): Sinks {
  return {
    log: print,
    span: () => {},
    count: () => {},
    trust: (record) => printLine("audit", record),
    // Kept by the host, in the audit log.
    business: () => {},
    deliver: (delivery) => {
      outbox.push(delivery);
      if (outbox.length > 200) outbox.shift();
      printLine("delivery", delivery);
    },
    emitted: () => {},
  };
}

const KINDS = ["job", "none", "anyone", "guest"] as const;

/**
 * A machine comes without `id`, on purpose: an SDK from before machines finds nobody in such a
 * header and refuses the call, where an `id` would have made the machine a person.
 */
function machineOf(actor: Record<string, unknown>, levels: string[]): Caller["person"] | null {
  if (actor.kind !== "machine" || typeof actor.machine !== "string") return null;
  const name = typeof actor.name === "string" ? actor.name : null;
  return { kind: "machine", id: actor.machine, levels, name };
}

/** What the link they hold opens, as the front door found it. */
function linkOf(link: unknown): Pick<Caller["person"], "link"> {
  return typeof link === "object" && link !== null
    ? { link: link as NonNullable<Caller["person"]["link"]> }
    : {};
}

function actorOf(request: Request, levels: string[], dev: boolean): Caller["person"] {
  const raw = request.headers.get("x-stackforge-actor");
  if (raw !== null) {
    try {
      const actor = JSON.parse(raw) as Record<string, unknown>;
      const strings = (v: unknown) =>
        Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
      const text = (v: unknown) => (typeof v === "string" ? v : null);
      const machine = machineOf(actor, strings(actor.levels));
      if (machine !== null) return machine;
      if (typeof actor.id === "string") {
        return {
          kind: KINDS.find((kind) => kind === actor.kind) ?? "user",
          id: actor.id,
          levels: strings(actor.levels),
          name: text(actor.name),
          teams: strings(actor.teams),
          locale: text(actor.locale),
          timeZone: text(actor.time_zone),
          ...linkOf(actor.link),
        };
      }
    } catch {
      // A front door that sends something else is a bug; treat it as no actor.
    }
  }
  return dev ? { kind: "user", id: "dev", levels } : { kind: "none", id: "anonymous", levels: [] };
}

export function createWorker(options: WorkerOptions) {
  const outbox: Delivery[] = [];
  const sinks = consoleSinks(outbox);
  let engine: Engine | undefined;
  const engineFor = (env: WorkerEnv, capability: HostTransport | undefined) => {
    if (engine !== undefined) return engine;
    const transport =
      options.connect?.(env) ??
      (env.host ? httpTransport(env.host) : capability === undefined ? undefined : noHost);
    if (transport === undefined) {
      throw new StackforgeError(
        "UNAVAILABLE",
        "No host: env.host is missing and no `connect` was given.",
      );
    }
    engine = new Engine({ sources: options.definitions, transport, sinks, queued: "host" });
    return engine;
  };

  const answer = async (
    request: Request,
    env: WorkerEnv,
    capability: HostTransport | undefined,
    recorder: RunRecorder,
    record: (requestId: string, ticket: string | null) => RunRecorder,
    later: (work: Promise<unknown>) => void,
    origin: string | undefined,
  ): Promise<Response> => {
    const url = new URL(request.url);
    const dev = env.dev === true;
    const requestId = recorder.requestId;
    // Set by the platform only, for an instance beside the Organization's main one.
    const instance = request.headers.get("x-stackforge-instance");
    const where = {
      ...(instance === null ? {} : { instance }),
      ...(origin === undefined ? {} : { origin }),
    };
    try {
      const app = engineFor(env, capability);
      const callerOf = (from: Request): Caller => {
        const ticket = from.headers.get("x-stackforge-ticket");
        return {
          person: actorOf(from, app.registry.levels, dev),
          requestId,
          recorder,
          ...where,
          ...(ticket === null || capability !== undefined ? {} : { ticket }),
          ...(capability === undefined ? {} : { transport: capability }),
        };
      };
      const caller = () => callerOf(request);

      if (url.pathname === MCP_PATH) {
        if (!offersMcp(app) || ["anyone", "guest"].includes(caller().person.kind)) {
          throw new StackforgeError(
            "NOT_FOUND",
            'This app does not offer MCP: add "mcp" to the interfaces of app.ts.',
          );
        }
        // One endpoint per request: it holds this request's caller and capability, which a
        // Worker's isolate must not carry over to the next request.
        const mcp = mcpEndpoint({
          engine: app,
          caller: callerOf,
          audit: ({ tool, caller: who, outcome }) =>
            sinks.trust({
              at: app.now().toISOString(),
              op: "mcp.call",
              decision: outcome === "denied" ? "deny" : "allow",
              reason: outcome === "denied" ? `tool ${tool} refused` : `tool ${tool} ${outcome}`,
              permission: "mcp.expose",
              actor: { kind: who.person.kind, id: who.person.id },
              request_id: who.requestId,
            }),
        });
        return await mcp.fetch(request);
      }

      if (url.pathname === OPENAPI_PATH) {
        const { person } = caller();
        // The description is for members and machines, not for who comes from outside.
        if (["anyone", "guest"].includes(person.kind))
          throw new StackforgeError("NOT_FOUND", `Nothing at ${url.pathname}.`);
        if (person.kind === "none")
          throw new StackforgeError("UNAUTHENTICATED", "Sign in, or send the key of a machine.");
        if (request.method !== "GET" && request.method !== "HEAD")
          throw new StackforgeError("METHOD_NOT_ALLOWED", "Read the description with GET.");
        return json(200, openApiFor(app.registry, person.levels));
      }

      if (url.pathname.startsWith("/api/")) {
        const name = decodeURIComponent(url.pathname.slice("/api/".length));
        const definition = app.registry.operations.get(name);
        if (definition === undefined)
          throw new StackforgeError("NOT_FOUND", `No action or query named \`${name}\`.`);
        let input: unknown;
        if (request.method === "GET") {
          if (definition.effect === "write") {
            throw new StackforgeError(
              "METHOD_NOT_ALLOWED",
              `\`${name}\` is an action: call it with POST.`,
            );
          }
          const raw = url.searchParams.get("input");
          input = raw === null ? {} : parseJson(raw);
        } else if (request.method === "POST") {
          const text = await request.text();
          input = text.trim() === "" ? {} : parseJson(text);
        } else {
          throw new StackforgeError(
            "METHOD_NOT_ALLOWED",
            "Use GET for a query, POST for an action.",
          );
        }
        return json(200, { ok: true, result: await app.run(definition, input, caller()) });
      }

      if (url.pathname === callbackPaths["run.advance"] && request.method === "POST") {
        const advance = (await request.json()) as RunAdvance;
        const { run, ticket } = advance;
        const job: Caller = {
          person: { kind: "job", id: run.name, levels: [] },
          requestId,
          recorder,
          ...where,
          ...(capability !== undefined
            ? { transport: capability }
            : ticket === undefined
              ? {}
              : { ticket }),
        };
        try {
          await app.advance(advance, job);
          return json(200, { state: "done" } satisfies RunAdvanceReply);
        } catch (error) {
          recorder.fail(error);
          const why = isStackforgeError(error) ? `${error.code}: ${error.message}` : String(error);
          return json(200, { state: "failed", error: why } satisfies RunAdvanceReply);
        }
      }

      if (url.pathname === callbackPaths["run.replay"] && request.method === "POST") {
        try {
          const replayed = await app.replay((await request.json()) as RunReplay);
          return json(200, { state: "replayed", ...replayed } satisfies RunReplayReply);
        } catch (error) {
          const why = isStackforgeError(error) ? `${error.code}: ${error.message}` : String(error);
          return json(200, { state: "failed", error: why } satisfies RunReplayReply);
        }
      }

      if (url.pathname === callbackPaths["person.ask"] && request.method === "POST") {
        const { ask, person, ticket } = (await request.json()) as PersonAsk;
        const host: Caller = {
          person: { kind: "job", id: PERSON_JOB, levels: [] },
          requestId,
          recorder,
          ...where,
          ...(capability !== undefined
            ? { transport: capability }
            : ticket === undefined
              ? {}
              : { ticket }),
        };
        try {
          if (ask === "export") {
            const copy = await app.copyPerson(person, host);
            return json(200, { state: "copy", ...copy });
          }
          const report = await app.erasePerson(person, host, { plan: ask === "plan" });
          return json(200, { state: "report", ...report } satisfies PersonAskReply);
        } catch (error) {
          recorder.fail(error);
          const why = isStackforgeError(error) ? `${error.code}: ${error.message}` : String(error);
          return json(200, { state: "failed", error: why } satisfies PersonAskReply);
        }
      }

      // From here to the health check: how a host from before runs calls the app.
      if (url.pathname === "/__stackforge/host/schedule" && request.method === "POST") {
        const fire = (await request.json()) as {
          schedule: string;
          ticket: string;
          source: "cron" | "timer";
          timer_id: string | null;
          scheduled_at: string;
          payload: { input?: unknown } | null;
          run_id?: string;
        };
        const job: Caller = {
          person: { kind: "job", id: fire.schedule, levels: [] },
          requestId,
          recorder,
          ...where,
          ...(capability === undefined ? { ticket: fire.ticket } : { transport: capability }),
        };
        const run = {
          runId: fire.run_id ?? fire.timer_id ?? `${fire.schedule}@${fire.scheduled_at}`,
          scheduledAt: new Date(fire.scheduled_at),
        };
        if (fire.source === "cron") await app.runJob(fire.schedule, run, job);
        else await app.runSchedule(fire.schedule, fire.payload?.input, run, job);
        return json(200, { ok: true });
      }

      if (url.pathname === "/__stackforge/host/queue" && request.method === "POST") {
        const delivery = (await request.json()) as {
          queue: string;
          ticket: string;
          messages: { id: string; body: unknown; attempts?: number }[];
        };
        const ack: string[] = [];
        const retry: { id: string; delay_seconds: number }[] = [];
        for (const { id, body, attempts = 1 } of delivery.messages) {
          // Each message is a run of its own, with its own log.
          const log = record(`${requestId}:${id}`, delivery.ticket);
          const job: Caller = {
            person: { kind: "job", id: `queue:${delivery.queue}`, levels: [] },
            requestId: `${requestId}:${id}`,
            recorder: log,
            ...where,
            ...(capability === undefined ? { ticket: delivery.ticket } : { transport: capability }),
          };
          try {
            await inRun(log, () => app.runQueued(body, job));
            ack.push(id);
          } catch (error) {
            log.log({
              level: "error",
              message: "A queued handler failed.",
              at: app.now().toISOString(),
              requestId: job.requestId,
              fields: { message: id, attempts, error: String(error) },
            });
            log.fail(error);
            // The host gives it up after a few attempts.
            retry.push({ id, delay_seconds: 10 * 2 ** Math.min(attempts - 1, 10) });
          }
        }
        return json(200, { ack, retry });
      }

      if (url.pathname === "/__stackforge/health") {
        return json(200, { ok: true, app: app.registry.app.id });
      }

      if (dev && url.pathname === "/__stackforge/dev/outbox")
        return json(200, { ok: true, result: outbox });

      if (!url.pathname.startsWith("/__stackforge/")) {
        const response = await app.answer(request, caller());
        if (response !== null)
          return followed(response, {
            within: (body) => inRun(recorder, body),
            // A stream goes on after its first bytes: so does its log.
            end: (error) => {
              if (error !== undefined) recorder.fail(error);
              later(recorder.flush());
            },
          });
      }

      throw new StackforgeError("NOT_FOUND", `Nothing at ${url.pathname}.`);
    } catch (error) {
      recorder.fail(error);
      if (isStackforgeError(error)) return fail(error);
      return fail(new StackforgeError("INTERNAL", "Internal error."));
    }
  };

  return {
    definitions: options.definitions.filter((d) => definitionOf(d) !== undefined),

    fetch(request: Request, env: WorkerEnv = {}, ctx?: unknown): Promise<Response> {
      const capability = capabilityOf(ctx);
      const recorders: RunRecorder[] = [];
      /** The log of one run of this request, sent once the answer is ready. */
      const record = (requestId: string, ticket: string | null): RunRecorder => {
        const recorder = new RunRecorder({
          transport: {
            call: (call) => (capability ?? engineFor(env, capability).transport).call(call),
          },
          requestId,
          ...(ticket === null || capability !== undefined ? {} : { ticket }),
          echo: capability === undefined,
        });
        recorders.push(recorder);
        return recorder;
      };
      const own = record(
        request.headers.get("x-stackforge-request-id") ?? crypto.randomUUID(),
        request.headers.get("x-stackforge-ticket"),
      );
      // The person does not wait for the log.
      const later = (work: Promise<unknown>) =>
        (ctx as { waitUntil?(work: Promise<unknown>): void } | undefined)?.waitUntil?.(work);
      const origin = (ctx as { props?: CloudProps } | undefined)?.props?.origin ?? env.origin;
      return inRun(own, () => answer(request, env, capability, own, record, later, origin)).finally(
        () => later(Promise.all(recorders.map((recorder) => recorder.flush()))),
      );
    },
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new StackforgeError("INVALID_INPUT", "The input is not valid JSON.");
  }
}
