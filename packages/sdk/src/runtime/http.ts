import { StackforgeError } from "../errors.ts";
import { fromBase64, toBase64 } from "./base64.ts";
import type { HostSession } from "./host.ts";

/*
 * `ctx.http.fetch`: the shape of fetch, over the host's `http.fetch` (host-api/1). The app's code
 * has no network of its own on Forgeron Cloud: the host checks each address against the hosts
 * `network.fetch` names, makes the call and audits it. It never follows a redirect; this does,
 * as fetch would, each hop being a call of its own that the host checks again.
 */

/** Redirects followed before giving up; fetch allows 20, an API seldom needs two. */
const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Statuses whose Response takes no body at all. */
const EMPTY = new Set([101, 204, 205, 304]);
/** What is only for the origin the app wrote it for. */
const FOR_ORIGIN = ["authorization", "cookie", "proxy-authorization"];

export interface HostAnswer {
  status: number;
  headers: { name: string; value: string }[];
  body: string;
}

/** The answer of the host, unless the caller gave up first: the host's call then goes on alone. */
export function unlessAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason as Error);
    signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** The answer of the host, as fetch gives one. */
export function responseOf(answer: HostAnswer, url: string, redirected: boolean): Response {
  const response = new Response(
    EMPTY.has(answer.status) ? null : new Uint8Array(fromBase64(answer.body)),
    {
      status: answer.status,
      headers: answer.headers.map(({ name, value }): [string, string] => [name, value]),
    },
  );
  Object.defineProperties(response, { url: { value: url }, redirected: { value: redirected } });
  return response;
}

export async function hostFetch(
  session: HostSession,
  input: string | URL,
  init: RequestInit = {},
): Promise<Response> {
  const redirect = init.redirect ?? "follow";
  // Request reads every form of body and headers fetch takes, and writes their content type.
  const request = new Request(input, { ...init, redirect: "manual" });
  const headers = new Headers(request.headers);
  let { method } = request;
  let body =
    request.body === null ? undefined : toBase64(new Uint8Array(await request.arrayBuffer()));
  let url = new URL(request.url);
  for (let hops = 0; ; hops += 1) {
    const call = session.call<HostAnswer>("http.fetch", null, {
      url: url.href,
      method,
      headers: [...headers].map(([name, value]) => ({ name, value })),
      ...(body === undefined ? {} : { body }),
    });
    const answer = await unlessAborted(call, request.signal);
    const location = answer.headers.find((h) => h.name === "location")?.value;
    if (REDIRECTS.has(answer.status) && location !== undefined && redirect !== "manual") {
      if (redirect === "error")
        throw new StackforgeError("UNAVAILABLE", `\`${url.hostname}\` answered with a redirect.`);
      if (hops === MAX_REDIRECTS)
        throw new StackforgeError("UNAVAILABLE", `\`${url.hostname}\` redirects without end.`);
      const next = new URL(location, url);
      if (next.origin !== url.origin) for (const name of FOR_ORIGIN) headers.delete(name);
      // As fetch: a 303, or a POST that moved, goes on as a GET.
      const reads = method === "GET" || method === "HEAD";
      if ((answer.status === 303 && !reads) || (answer.status < 303 && method === "POST")) {
        method = "GET";
        body = undefined;
        for (const name of [...headers.keys()])
          if (name.startsWith("content-")) headers.delete(name);
      }
      url = next;
      continue;
    }
    return responseOf(answer, url.href, hops > 0);
  }
}
