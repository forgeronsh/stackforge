/**
 * An app's connectors: where a call through one goes, and what the host adds to it. The app gives
 * a path; the address and the proof of who calls come from the Vault, and the app sees neither.
 *
 * `crates/sf-host/src/connectors.rs` holds the same rules in Rust; `fixtures/connectors/` holds
 * both to the same answers.
 */
import { Connection, type ConnectionAuth } from "@stackforge/contracts/host-api";

import { toBase64, utf8 } from "./bytes.ts";
import { refusedHost, type HttpHeader } from "./http.ts";

/** A connector the manifest declares, with what the Administration shows of it. */
export interface ConnectorDeclaration {
  name: string;
  type: string;
  why: string;
  /** Absent on versions kept from before: the whole app's, with no scopes. */
  mode?: "application" | "delegated";
  scopes?: string[];
}

/** The name the Vault keeps a connector under: no secret of an app can be called this. */
export const connectionKey = (connector: string): string => `connector/${connector}`;

/** What the Vault kept, or null when it is not a connection. */
export function readConnection(kept: string): Connection | null {
  let value: unknown;
  try {
    value = JSON.parse(kept);
  } catch {
    return null;
  }
  return Connection.safeParse(value).data ?? null;
}

/** The address of a connector, or null: http(s), with no user name, query or fragment in it. */
export function connectionBase(text: string): URL | null {
  if (!/^https?:\/\//i.test(text) || !URL.canParse(text)) return null;
  const url = new URL(text);
  return url.username === "" && url.password === "" && !/[?#]/.test(text) ? url : null;
}

/** Why an admin cannot connect to this address, or null when they can. */
export function refusedConnection(
  text: string,
  options: { development: boolean; ownDomains?: readonly string[] },
): string | null {
  const base = connectionBase(text);
  return base === null || climbs(base.pathname)
    ? "Write an address such as `https://erp.example.com/api`: no user name, query nor fragment."
    : refusedHost(base, { ...options, anyPort: true });
}

/** Whether a server that decodes a path before it reads it would climb out of a folder. */
const climbs = (pathname: string): boolean =>
  pathname
    .replace(/%2e/gi, ".")
    .replace(/%2f|%5c/gi, "/")
    .split("/")
    .includes("..");

/**
 * Where a call goes: `path` after the connector's address, or a whole address under it. Null when
 * it would lead anywhere else, whatever its spelling: the proof of who calls goes nowhere else.
 * `hosts`: the other hosts the connected account opens, each at any path.
 */
export function connectionAddress(
  base: URL,
  path: string,
  hosts: readonly string[] = [],
): URL | null {
  let end = base.pathname.length;
  while (base.pathname[end - 1] === "/") end -= 1;
  const folder = base.pathname.slice(0, end);
  // Joined as text: the host is closed by its slash, so nothing in `path` can change it.
  const text = path.startsWith("/") ? `${base.origin}${folder}${path}` : path;
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  const under = url.pathname === folder || url.pathname.startsWith(`${folder}/`);
  const elsewhere =
    url.protocol === "https:" &&
    url.port === "" &&
    hosts.some((h) =>
      h.startsWith("*.") ? url.hostname.endsWith(h.slice(1)) : url.hostname === h,
    );
  if (url.username !== "" || url.password !== "" || climbs(url.pathname)) return null;
  if (!elsewhere && !(url.origin === base.origin && under)) return null;
  url.hash = "";
  return url;
}

/** The header that proves who calls, if the service asks for one. */
function proof(auth: ConnectionAuth): HttpHeader | null {
  switch (auth.kind) {
    case "none":
      return null;
    case "bearer":
      return { name: "authorization", value: `Bearer ${auth.token}` };
    case "basic":
      return {
        name: "authorization",
        value: `Basic ${toBase64(utf8(`${auth.username}:${auth.password}`))}`,
      };
    case "header":
      return { name: auth.name.toLowerCase(), value: auth.value };
    // A client of the Organization's, never what a call carries: `accounts.ts` gives a bearer.
    case "oauth2":
      return null;
  }
}

/** The app's headers, with the proof in the place of whatever the app wrote there. */
export function withProof(headers: readonly HttpHeader[], auth: ConnectionAuth): HttpHeader[] {
  const added = proof(auth);
  if (added === null) return [...headers];
  return [...headers.filter((h) => h.name !== added.name), added];
}

/** What a run's logs must never show of a connection. */
export function hiddenOf(auth: ConnectionAuth): string[] {
  switch (auth.kind) {
    case "none":
      return [];
    case "bearer":
      return [auth.token];
    case "basic":
      return [auth.password, toBase64(utf8(`${auth.username}:${auth.password}`))];
    case "header":
      return [auth.value];
    case "oauth2":
      return [auth.client_secret];
  }
}
