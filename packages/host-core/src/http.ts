/**
 * An app's calls outside (`http.fetch`): where they may go, and how a host on a `fetch` makes
 * them. `crates/sf-host/src/http.rs` holds the same rules for the Rust host; the conformance
 * group `http` keeps both in step.
 */
import { hostError, limits } from "@stackforge/contracts/host-api";

import { Failure } from "./failure.ts";

export interface HttpHeader {
  name: string;
  value: string;
}

/** A call that passed the checks: header names in lower case, the connection's own left out. */
export interface OutsideRequest {
  url: string;
  method: string;
  headers: HttpHeader[];
  body: Uint8Array | null;
}

export interface OutsideReply {
  status: number;
  headers: HttpHeader[];
  body: Uint8Array;
}

/** Makes one call outside, without following a redirect. Throws a `Failure` when it fails. */
export type Outside = (request: OutsideRequest) => Promise<OutsideReply>;

/** Names that only mean something inside a private network: never outside, even declared. */
const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

/**
 * Why the app may not call `url`, or null when it may. `targets` are the hosts its manifest
 * names under `network.fetch`, approved by the Organization; `ownDomains` are the platform's
 * domains, which no app reaches from inside (another app is called through a bridge).
 */
export function refusedAddress(
  url: URL,
  targets: readonly string[],
  options: { development: boolean; ownDomains?: readonly string[] },
): string | null {
  const host = url.hostname;
  const declared = targets.some((target) => {
    const t = target.toLowerCase();
    return t.startsWith("*.") ? host.endsWith(t.slice(1)) : host === t;
  });
  if (!declared) return `\`${host}\` is not among the hosts of network.fetch.`;
  return refusedHost(url, options);
}

/**
 * Why no app may reach `url`, whoever chose the address, or null. `anyPort`: an admin chose it,
 * and says on which port the service listens.
 */
export function refusedHost(
  url: URL,
  options: { development: boolean; ownDomains?: readonly string[]; anyPort?: boolean },
): string | null {
  const host = url.hostname;
  // A developer's own services: only a development host has a machine of its own to call.
  if (options.development && (host === "localhost" || host === "127.0.0.1")) return null;
  if (url.protocol !== "https:") return "An app calls https addresses only.";
  if (url.port !== "" && options.anyPort !== true)
    return "An app calls an address on its usual port only.";
  if (host.startsWith("[") || /^[\d.]+$/.test(host))
    return "An app calls a host by its name, never by its IP address.";
  // `printer.local.` is `printer.local` for a resolver, not for the checks below.
  if (host.endsWith(".")) return "An app calls a host by its name, without a final dot.";
  if (!host.includes(".") || PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix)))
    return `\`${host}\` is a name of a private network.`;
  const own = (options.ownDomains ?? []).map((d) => d.toLowerCase()).filter((d) => d !== "");
  if (own.some((d) => host === d || host.endsWith(`.${d}`)))
    return `\`${host}\` belongs to this platform: call another app through a bridge.`;
  return null;
}

/** Headers of the connection or of the network in between: the host's to set, never the app's. */
const CONNECTION_HEADERS = new Set([
  "accept-encoding",
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** The headers an app's call goes out with. */
export function outgoingHeaders(headers: readonly HttpHeader[]): HttpHeader[] {
  return headers
    .map(({ name, value }) => ({ name: name.toLowerCase(), value }))
    .filter(
      ({ name }) =>
        !CONNECTION_HEADERS.has(name) && !name.startsWith("proxy-") && !name.startsWith("cf-"),
    );
}

const tooLarge = () =>
  new Failure(
    hostError("too_large", `The answer is larger than ${limits.http_body_bytes} bytes of body.`),
  );

/** The bytes of an answer, given up as soon as they pass the limit. */
async function readBody(response: Response): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array();
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    size += next.value.length;
    if (size > limits.http_body_bytes) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(next.value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return body;
}

/** Calls outside with a runtime's `fetch`, under the time limit of a host call. */
export function outsideFetch(
  send: (url: string, init: RequestInit) => Promise<Response>,
  timeoutMs: number = limits.call_timeout_ms,
): Outside {
  return async (request) => {
    const host = new URL(request.url).hostname;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const response = await send(request.url, {
        method: request.method,
        headers: request.headers.map(({ name, value }): [string, string] => [name, value]),
        // A copy, whose buffer is its own: what every runtime's types take as a body.
        ...(request.body === null ? {} : { body: new Uint8Array(request.body) }),
        redirect: "manual",
        signal,
      });
      const body = await readBody(response);
      const headers: HttpHeader[] = [];
      // fetch gave the text of a compressed answer: these two describe what it was before.
      response.headers.forEach((value, name) => {
        if (name !== "content-encoding" && name !== "content-length" && name !== "set-cookie")
          headers.push({ name, value });
      });
      for (const value of response.headers.getSetCookie())
        headers.push({ name: "set-cookie", value });
      return { status: response.status, headers, body };
    } catch (error) {
      if (Failure.is(error)) throw error;
      if (signal.aborted)
        throw new Failure(
          hostError("timeout", `\`${host}\` did not answer in ${timeoutMs / 1000} seconds.`),
        );
      throw new Failure(hostError("unavailable", `\`${host}\` cannot be reached.`));
    }
  };
}
