/*
 * How a page calls the app it belongs to: a query on GET /api/<name>?input=<json>, an action on
 * POST /api/<name>, the same routes the CLI and the tests use. The reply is
 * `{ ok: true, result }` or `{ ok: false, error: { code, message } }`; an error becomes an
 * {@link ApiError} with the code, so a page can tell FORBIDDEN from INVALID_INPUT.
 */

import { withBase } from "./base.ts";
import { answerTo, PROOF_HEADER } from "./proof.ts";

/** What travels as JSON: a date arrives as its RFC 3339 text. */
export type Wire<T> = T extends Date
  ? string
  : T extends ReadonlyArray<infer U>
    ? Wire<U>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;

/** What a caller sends to an operation, from its type (`typeof listGreetings`). */
export type InputOf<D> = D extends { readonly __input?: infer I } ? I : unknown;
/** What a caller gets back from an operation, as JSON. */
export type ResultOf<D> = D extends { readonly __result?: infer R } ? Wire<R> : unknown;

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

async function reply(response: Response): Promise<unknown> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new ApiError(
      "BAD_REPLY",
      `The app answered ${response.status} without JSON.`,
      response.status,
    );
  }
  const record = (typeof body === "object" && body !== null ? body : {}) as {
    ok?: unknown;
    result?: unknown;
    error?: { code?: unknown; message?: unknown };
  };
  if (record.ok === true) return record.result;
  throw new ApiError(
    typeof record.error?.code === "string" ? record.error.code : "ERROR",
    typeof record.error?.message === "string" ? record.error.message : "The call failed.",
    response.status,
  );
}

/**
 * The secret of the link that led here (`ctx.guests.link`), read once: the browser sends no
 * fragment, so each call gives it.
 */
const linked: Record<string, string> = (() => {
  const secret = /^#link=([\w-]{43})$/.exec(globalThis.location?.hash ?? "")?.[1];
  return secret === undefined ? ({} as Record<string, string>) : { "x-stackforge-link": secret };
})();

/** Runs a query. `query<typeof listGreetings>("greetings.list", { limit: 5 })`. */
export async function query<D = unknown>(
  name: string,
  input?: InputOf<D>,
  init: { signal?: AbortSignal } = {},
): Promise<ResultOf<D>> {
  const search = input === undefined ? "" : `?input=${encodeURIComponent(JSON.stringify(input))}`;
  const response = await fetch(withBase(`/api/${encodeURIComponent(name)}${search}`), {
    headers: { accept: "application/json", ...linked },
    credentials: "same-origin",
    ...(init.signal ? { signal: init.signal } : {}),
  });
  return (await reply(response)) as ResultOf<D>;
}

/** The challenge of an action open to anyone (see `proof.ts`), if this is what came back. */
async function challengeOf(response: Response): Promise<string | undefined> {
  if (response.status !== 428) return undefined;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { error?: { challenge?: unknown } } | null;
  const challenge = body?.error?.challenge;
  return typeof challenge === "string" ? challenge : undefined;
}

/**
 * Runs an action. `action<typeof sayHello>("greetings.sayHello", { name: "Ada" })`. At the public
 * address of the app it first gives the proof of work the door asks for, about a second. With
 * `{ keepalive: true }` the call outlives the page: for what is sent while the person leaves it.
 */
export async function action<D = unknown>(
  name: string,
  input?: InputOf<D>,
  init: { keepalive?: boolean } = {},
): Promise<ResultOf<D>> {
  const send = (proof?: string) =>
    fetch(withBase(`/api/${encodeURIComponent(name)}`), {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        ...linked,
        ...(proof === undefined ? {} : { [PROOF_HEADER]: proof }),
      },
      credentials: "same-origin",
      body: JSON.stringify(input ?? {}),
      ...(init.keepalive ? { keepalive: true } : {}),
    });
  let response = await send();
  const challenge = await challengeOf(response);
  const proof = challenge === undefined ? null : await answerTo(challenge);
  if (proof !== null) response = await send(proof);
  return (await reply(response)) as ResultOf<D>;
}
