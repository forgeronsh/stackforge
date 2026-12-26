import type { HostError, HostReply, SqlValue } from "@stackforge/contracts/host-api";

import { StackforgeError, type ErrorCode } from "../errors.ts";

/*
 * How the SDK reaches the host: host-api/1 (contract C4). A transport sends one call and returns
 * the host's reply; a refusal is a reply, never an exception. The Local Runtime gives the
 * address and token in env.host; tests plug the in-memory HostFake.
 */

export interface HostCallInput {
  op: string;
  resource: string | null;
  args: unknown;
  ctx?: { request_id: string; ticket?: string };
}

export interface HostTransport {
  call(call: HostCallInput): Promise<HostReply>;
  /** The answer as it comes: one JSON object per line, the last `{ type: "reply", reply }`. */
  stream?(call: HostCallInput): Promise<ReadableStream<Uint8Array>>;
}

/** The resource name of the app's own database, kv, blob and queue on the host. */
export const MAIN = "main";

const KINDS: Partial<Record<HostError["kind"], ErrorCode>> = {
  permission_denied: "FORBIDDEN",
  resource_not_declared: "FORBIDDEN",
  data_agreement_missing: "FORBIDDEN",
  forbidden_statement: "FORBIDDEN",
  unauthenticated: "UNAUTHENTICATED",
  ticket_invalid: "UNAUTHENTICATED",
  constraint_failed: "CONFLICT",
  precondition_failed: "PRECONDITION_FAILED",
  not_connected: "NOT_CONNECTED",
  too_large: "TOO_LARGE",
  rate_limited: "RATE_LIMITED",
  timeout: "UNAVAILABLE",
  unavailable: "UNAVAILABLE",
  integrity_degraded: "UNAVAILABLE",
  budget_exhausted: "RATE_LIMITED",
  model_refused: "FORBIDDEN",
  ai_not_configured: "UNAVAILABLE",
};

/** `UNIQUE constraint failed: labels.teamId, labels.name`, as every SQLite says it. */
const UNIQUE = /UNIQUE constraint failed: ((?:[^\s.,:]+\.[^\s,:]+(?:, )?)+)/;

/** A row refused because another holds the same values: which table, which fields. */
function duplicate(error: HostError): StackforgeError | undefined {
  const columns = UNIQUE.exec(error.message)?.[1]?.split(", ");
  if (error.kind !== "constraint_failed" || columns === undefined) return undefined;
  const table = columns[0]!.slice(0, columns[0]!.indexOf("."));
  const fields = columns.map((c) => c.slice(c.indexOf(".") + 1));
  return new StackforgeError(
    "CONFLICT",
    `Another row of \`${table}\` already has this ${fields.map((f) => `\`${f}\``).join(" and ")}.`,
    { diagnostic: error.code, data: { table, fields } },
    error,
  );
}

/** A refusal of the host, as the code of the app sees it. */
export function fromHostError(op: string, error: HostError): StackforgeError {
  const repeated = duplicate(error);
  if (repeated !== undefined) return repeated;
  return new StackforgeError(
    KINDS[error.kind] ?? "INTERNAL",
    error.message,
    {
      diagnostic: error.code,
      ...(error.permission === undefined ? {} : { permission: error.permission }),
      ...(error.retry_after === undefined ? {} : { retryAfter: error.retry_after }),
      ...(error.data_domain === undefined ? {} : { data: { dataDomain: error.data_domain, op } }),
    },
    error,
  );
}

/** The calls outside. */
const CALLS = new Set(["http.fetch", "connector.fetch"]);
/** The methods of a call outside that change nothing there. */
const READING = new Set(["GET", "HEAD"]);

/**
 * Whether running a call again leaves things as one run would: a read, a write under a key (the
 * last one wins), a timer with a key (it moves). The others add something each time.
 */
function repeatable(op: string, args: unknown): boolean {
  if (op === "schedule.at") return (args as { key?: string }).key !== undefined;
  if (CALLS.has(op)) return READING.has((args as { method?: string }).method ?? "GET");
  if (op === "ai.generate") return (args as { key?: string }).key !== undefined;
  if (op.startsWith("admin.")) return /\.(list|get|search|versions)$/.test(op);
  // An event is told once for its id.
  return !["queue.send", "queue.send_batch", "bridge.call", "approval.answer"].includes(op);
}

/** Whether a call changes nothing. The writes of the database wait, and are taken back. */
const harmless = (op: string, args: unknown): boolean =>
  CALLS.has(op)
    ? READING.has((args as { method?: string }).method ?? "GET")
    : /\.(get|head|list|search|query|run|status|url|upload_status)$/.test(op);

/** The calls of one request, job or delivery: they carry its request id and ticket. */
export class HostSession {
  readonly #transport: HostTransport;
  readonly #ctx: { request_id: string; ticket?: string };
  /** Refuses the calls that change something, but for the app's database. */
  dry = false;
  /** What reached outside the database and would happen twice if the code ran again. */
  readonly effects = new Set<string>();

  constructor(transport: HostTransport, requestId: string, ticket?: string) {
    this.#transport = transport;
    this.#ctx =
      ticket === undefined ? { request_id: requestId } : { request_id: requestId, ticket };
  }

  /** The raw reply, for the callers that handle a refusal themselves. */
  reply(op: string, resource: string | null, args: unknown): Promise<HostReply> {
    if (this.dry && !harmless(op, args))
      throw new StackforgeError(
        "FORBIDDEN",
        `\`${op}\` would change something in a try that saves nothing: look at \`dryRun\` first.`,
      );
    if (!repeatable(op, args)) this.effects.add(op);
    return this.#transport.call({ op, resource, args, ctx: this.#ctx });
  }

  /** The answer as it comes; from a host that cannot, its reply alone. */
  async stream(op: string, resource: string | null, args: unknown) {
    if (!repeatable(op, args)) this.effects.add(op);
    const call = { op, resource, args, ctx: this.#ctx };
    if (this.#transport.stream !== undefined) return this.#transport.stream(call);
    const reply = await this.#transport.call(call);
    const line = new TextEncoder().encode(`${JSON.stringify({ type: "reply", reply })}\n`);
    return new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(line);
        controller.close();
      },
    });
  }

  async call<T = any>(op: string, resource: string | null, args: unknown): Promise<T> {
    const reply = await this.reply(op, resource, args);
    if (!reply.ok) throw fromHostError(op, reply.error);
    return reply.result as T;
  }
}

/** A parameter as host-api/1 carries it. */
export function sqlParam(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "bigint") return { $bigint: value.toString() };
  if (value instanceof Uint8Array) return { $blob: toBase64(value) };
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean")
    return value;
  return JSON.stringify(value);
}

/** A value read back from host-api/1. */
export function sqlValue(value: SqlValue): unknown {
  if (value !== null && typeof value === "object") {
    if ("$bigint" in value) return BigInt(value.$bigint);
    if ("$blob" in value) return fromBase64(value.$blob);
  }
  return value;
}

export function toBase64(bytes: Uint8Array): string {
  // Ten times faster where the engine has it (Bun, workerd); Node 22 does not.
  const native = (bytes as { toBase64?: () => string }).toBase64;
  if (native !== undefined) return native.call(bytes);
  let binary = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/**
 * The SDK's own client of the HTTP binding of host-api/1: `POST /host-api/1/{op}`, and
 * `POST /host-api/1/stream/{op}` for an answer as it comes. Bun reaches a
 * Unix socket with fetch's `unix` option; on Node, pass a transport (`connect`) instead.
 */
export function httpTransport(host: { url: string; token: string }): HostTransport {
  const unix = host.url.startsWith("unix:") ? host.url.slice("unix:".length) : undefined;
  const base = unix === undefined ? host.url.replace(/\/$/, "") : "http://localhost";
  const post = async (path: string, call: HostCallInput) => {
    if (unix !== undefined && !("Bun" in globalThis)) {
      throw new StackforgeError(
        "UNAVAILABLE",
        "Reaching the host over a Unix socket needs Bun; on Node, give createWorker a `connect`.",
      );
    }
    const response = await fetch(`${base}/host-api/1/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json" },
      body: JSON.stringify({ resource: call.resource, args: call.args, ctx: call.ctx }),
      ...(unix === undefined ? {} : { unix }),
      // The host says when it gave up: Bun's own limit would cut a long answer.
      timeout: false,
    } as RequestInit);
    return response;
  };
  return {
    call: async (call) => (await (await post(call.op, call)).json()) as HostReply,
    async stream(call) {
      const response = await post(`stream/${call.op}`, call);
      if (response.ok && response.body !== null) return response.body;
      const reply = (await response.json()) as HostReply;
      throw reply.ok
        ? new StackforgeError("UNAVAILABLE", "The host gave no stream.")
        : fromHostError(call.op, reply.error);
    },
  };
}
