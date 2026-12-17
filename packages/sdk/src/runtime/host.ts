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
  too_large: "TOO_LARGE",
  rate_limited: "RATE_LIMITED",
  timeout: "UNAVAILABLE",
  unavailable: "UNAVAILABLE",
  integrity_degraded: "UNAVAILABLE",
};

/** A refusal of the host, as the code of the app sees it. */
function fromHostError(op: string, error: HostError): StackforgeError {
  return new StackforgeError(
    KINDS[error.kind] ?? "INTERNAL",
    error.message,
    {
      diagnostic: error.code,
      ...(error.permission === undefined ? {} : { permission: error.permission }),
      ...(error.data_domain === undefined ? {} : { data: { dataDomain: error.data_domain, op } }),
    },
    error,
  );
}

/** The calls of one request, job or delivery: they carry its request id and ticket. */
export class HostSession {
  readonly #transport: HostTransport;
  readonly #ctx: { request_id: string; ticket?: string };

  constructor(transport: HostTransport, requestId: string, ticket?: string) {
    this.#transport = transport;
    this.#ctx =
      ticket === undefined ? { request_id: requestId } : { request_id: requestId, ticket };
  }

  /** The raw reply, for the callers that handle a refusal themselves. */
  reply(op: string, resource: string | null, args: unknown): Promise<HostReply> {
    return this.#transport.call({ op, resource, args, ctx: this.#ctx });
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
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/**
 * The SDK's own client of the HTTP binding of host-api/1: `POST /host-api/1/{op}`. Bun reaches a
 * Unix socket with fetch's `unix` option; on Node, pass a transport (`connect`) instead.
 */
export function httpTransport(host: { url: string; token: string }): HostTransport {
  const unix = host.url.startsWith("unix:") ? host.url.slice("unix:".length) : undefined;
  const base = unix === undefined ? host.url.replace(/\/$/, "") : "http://localhost";
  return {
    async call(call) {
      if (unix !== undefined && !("Bun" in globalThis)) {
        throw new StackforgeError(
          "UNAVAILABLE",
          "Reaching the host over a Unix socket needs Bun; on Node, give createWorker a `connect`.",
        );
      }
      const response = await fetch(`${base}/host-api/1/${call.op}`, {
        method: "POST",
        headers: { authorization: `Bearer ${host.token}`, "content-type": "application/json" },
        body: JSON.stringify({ resource: call.resource, args: call.args, ctx: call.ctx }),
        ...(unix === undefined ? {} : { unix }),
      } as RequestInit);
      return (await response.json()) as HostReply;
    },
  };
}
