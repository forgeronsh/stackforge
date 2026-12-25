import { compareRoutePaths, matchRoutePath } from "@stackforge/contracts/manifest";

import { StackforgeError } from "../errors.ts";
import type { RouteDefinition } from "../route.ts";

/* What `route()` needs around its code: which one answers, what it is given, what leaves. */

/** The body a route reads is kept in memory, for the code may run twice. Files go by `files.upload`. */
const BODY_BYTES = 10 * 1024 * 1024;

export interface FoundRoute {
  definition: RouteDefinition;
  params: Record<string, string>;
}

/** The route that answers a request; null when no path is its own. */
export function routeFor(
  routes: Iterable<RouteDefinition>,
  method: string,
  pathname: string,
): FoundRoute | null {
  // A HEAD is a GET without its body.
  const wanted = method === "HEAD" ? "GET" : method;
  const found = [...routes]
    .map((definition) => ({
      definition,
      params: matchRoutePath(definition.options.path, pathname),
    }))
    .filter((r): r is FoundRoute => r.params !== null)
    .sort((a, b) => compareRoutePaths(a.definition.options.path, b.definition.options.path));
  const own = found.find((r) => r.definition.options.method === wanted);
  if (own !== undefined || found.length === 0) return own ?? null;
  const methods = [...new Set(found.map((r) => r.definition.options.method))].join(", ");
  throw new StackforgeError("METHOD_NOT_ALLOWED", `${pathname} takes ${methods} only.`);
}

/** A request as the code of the app sees it, as many times as it runs. */
export async function readRequest(request: Request): Promise<() => Request> {
  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()])
    if (name.startsWith("x-stackforge-")) headers.delete(name);
  const { method, signal, url } = request;
  const body = method === "GET" || method === "HEAD" ? null : await bodyOf(request);
  return () => new Request(url, { method, headers, signal, body });
}

async function bodyOf(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  if (request.body === null) return null;
  const pieces: Uint8Array[] = [];
  let size = 0;
  for await (const piece of request.body as unknown as AsyncIterable<Uint8Array>) {
    size += piece.length;
    if (size > BODY_BYTES)
      throw new StackforgeError(
        "TOO_LARGE",
        `A route reads ${BODY_BYTES / 1024 / 1024} MB at most: send a file with \`files.upload\`.`,
      );
    pieces.push(piece);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    body.set(piece, at);
    at += piece.length;
  }
  return body;
}

/** The input of a route: the query string of a GET, else the body, JSON or a form. */
export async function inputOf(request: Request): Promise<unknown> {
  if (request.method === "GET" || request.method === "HEAD")
    return fieldsOf(new URL(request.url).searchParams);
  const type = request.headers.get("content-type") ?? "";
  if (/^(application\/x-www-form-urlencoded|multipart\/form-data)\b/i.test(type))
    return fieldsOf(await request.formData());
  const text = await request.text();
  if (text.trim() === "") return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new StackforgeError("INVALID_INPUT", "The body is not valid JSON.");
  }
}

/** A field given twice is a list. */
function fieldsOf(given: URLSearchParams | FormData): Record<string, unknown> {
  const fields = new Map<string, unknown>();
  for (const name of new Set(given.keys())) {
    const values = given.getAll(name);
    fields.set(name, values.length === 1 ? values[0] : values);
  }
  return Object.fromEntries(fields);
}

/** An error as every interface over HTTP says it. */
export function refusal(error: StackforgeError): Response {
  const { retryAfter } = error.details;
  return Response.json(
    { ok: false, error: error.toJSON() },
    {
      status: error.status,
      ...(retryAfter === undefined
        ? {}
        : { headers: { "retry-after": String(Math.ceil(retryAfter)) } }),
    },
  );
}

/** What a browser would run as a page of the app's own address. */
const ACTIVE = /^\s*(text\/html|application\/xhtml\+xml|image\/svg\+xml|(text|application)\/xml)/i;

/**
 * The response that leaves: kept by no cache unless the code says so, never read as another type,
 * and a page written by hand has no access to the session of who opens it.
 */
export function finished(response: Response, method: string): Response {
  const headers = new Headers(response.headers);
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  headers.set("x-content-type-options", "nosniff");
  if (ACTIVE.test(headers.get("content-type") ?? ""))
    headers.append(
      "content-security-policy",
      "sandbox allow-scripts allow-forms allow-popups allow-downloads; frame-ancestors 'self'",
    );
  const { status, statusText } = response;
  if (method === "HEAD") void response.body?.cancel();
  return new Response(method === "HEAD" ? null : response.body, { status, statusText, headers });
}

/** A body that calls `end` once, when it was read to its end, failed or was left. */
export function followed(
  response: Response,
  { within, end }: { within: <T>(body: () => T) => T; end: (error?: unknown) => void },
): Response {
  if (response.body === null) return response;
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await within(() => reader.read());
          if (!done) return controller.enqueue(value);
          controller.close();
          end();
        } catch (error) {
          controller.error(error);
          end(error);
        }
      },
      async cancel(reason) {
        try {
          await within(() => reader.cancel(reason));
        } finally {
          end();
        }
      },
    },
    { highWaterMark: 0 },
  );
  const { status, statusText, headers } = response;
  return new Response(body, { status, statusText, headers });
}
