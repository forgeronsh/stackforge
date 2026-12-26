/**
 * The OAuth 2.1 authorization server of an Organization's MCP address, the tables and rules of
 * sf-members (crates/sf-members/src/oauth.rs) in TypeScript: clients known by their metadata
 * document (CIMD) or registered (RFC 7591), authorization codes with PKCE S256, grants with their
 * access and refresh tokens (a refresh token used twice ends its grant), and the connections a
 * person can end. Only sha256 of a token is kept.
 */
import { sha256, toBase64Url, ulid } from "@stackforge/host-core";
import type { Assurance, Method } from "@stackforge/host-core";

const nowSeconds = () => Math.floor(Date.now() / 1000);
const randomToken = () => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

export const OAUTH_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS oauth_client (id TEXT PRIMARY KEY, name TEXT NOT NULL,
    redirect_uris TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL,
    fetched INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS oauth_grant (id TEXT PRIMARY KEY, client TEXT NOT NULL,
    person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, resource TEXT NOT NULL,
    scope TEXT NOT NULL, method TEXT NOT NULL, authenticated_at INTEGER NOT NULL,
    created INTEGER NOT NULL, used INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS oauth_code (code_sha256 TEXT PRIMARY KEY, client TEXT NOT NULL,
    person TEXT NOT NULL REFERENCES person(id) ON DELETE CASCADE, redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL, resource TEXT NOT NULL, scope TEXT NOT NULL, method TEXT NOT NULL,
    authenticated_at INTEGER NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0,
    grant_id TEXT)`,
  `CREATE TABLE IF NOT EXISTS oauth_token (token_sha256 TEXT PRIMARY KEY,
    grant_id TEXT NOT NULL REFERENCES oauth_grant(id) ON DELETE CASCADE, kind TEXT NOT NULL,
    expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)`,
  // The grants the company made for its people, and the approvals already taken.
  `CREATE TABLE IF NOT EXISTS oauth_company_grant (
    grant_id TEXT PRIMARY KEY REFERENCES oauth_grant(id) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS oauth_approval (id_sha256 TEXT PRIMARY KEY, expires INTEGER NOT NULL)`,
];

/** An authorization code works one minute, once. */
const CODE_SECONDS = 60;
/** An access token works one hour. */
const ACCESS_SECONDS = 60 * 60;
/** A refresh token waits 30 days to be used, renewed at each use. */
const REFRESH_SECONDS = 30 * 24 * 60 * 60;
/** A client registered without a document and never used is forgotten after a day. */
const UNUSED_CLIENT_SECONDS = 24 * 60 * 60;
const MAX_REDIRECT_URIS = 10;

type OAuthRefusal =
  | "invalid_grant"
  | "invalid_target"
  | "invalid_token"
  | "unsupported_grant_type"
  | "temporarily_unavailable"
  | "invalid_client_metadata"
  | "invalid_redirect_uri";

export interface OAuthClient {
  id: string;
  name: string;
  redirectUris: string[];
  kind: "document" | "registered";
  fetched: number;
}

export interface Consent {
  client: string;
  person: string;
  redirectUri: string;
  challenge: string;
  resource: string;
  scope: string;
  assurance: Assurance;
}

export interface Tokens {
  access_token: string;
  /** None for what the company approved: it approves again. */
  refresh_token?: string;
  expires_in: number;
  scope: string;
}

export interface Bearer {
  grant: string;
  client: string;
  person: string;
  scope: string;
  assurance: Assurance;
}

/** A member's MCP connection, for their account and the administration. */
export interface McpConnection {
  id: string;
  person: string;
  client: string;
  clientName: string;
  created: number;
  used: number;
}

export type Refused = { ok: false; error: OAuthRefusal; description?: string };
export type Result<T> = { ok: true; value: T } | Refused;

const refuse = (error: OAuthRefusal, description?: string): Refused => ({
  ok: false,
  error,
  ...(description === undefined ? {} : { description }),
});

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** Whether `verifier` answers the S256 `challenge` (RFC 7636). */
export async function pkceMatches(challenge: string, verifier: string): Promise<boolean> {
  if (verifier.length < 43 || verifier.length > 128 || !/^[A-Za-z0-9\-._~]+$/.test(verifier))
    return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest)) === challenge;
}

interface Address {
  scheme: string;
  host: string;
  port: string | null;
  /** The path and query, from the first `/` or `?` after the authority. */
  rest: string;
}

/** Splits `scheme://host[:port]rest`; `null` for anything else, or with a fragment or credentials. */
export function addressOf(uri: string): Address | null {
  if (uri.includes("#") || [...uri].some((c) => /\s/.test(c) || isControl(c))) return null;
  const at = uri.indexOf("://");
  if (at < 0) return null;
  const scheme = uri.slice(0, at);
  if (!/^[A-Za-z][A-Za-z0-9+.-]*$/.test(scheme)) return null;
  const after = uri.slice(at + 3);
  const end = after.search(/[/?]/);
  const authority = end < 0 ? after : after.slice(0, end);
  const rest = end < 0 ? "" : after.slice(end);
  if (authority.includes("@")) return null;
  let host = authority;
  let port: string | null = null;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close < 0) return null;
    host = authority.slice(0, close + 1);
    const tail = authority.slice(close + 1);
    if (tail !== "") {
      if (!tail.startsWith(":")) return null;
      port = tail.slice(1);
    }
  } else {
    const colon = authority.lastIndexOf(":");
    if (colon >= 0) {
      host = authority.slice(0, colon);
      port = authority.slice(colon + 1);
    }
  }
  if (port !== null && !/^[0-9]+$/.test(port)) return null;
  // The characters of a name or of an address, and no other: the host goes into a page's policy.
  if (!/^(?:[A-Za-z0-9._-]*|\[[0-9A-Fa-f:.]+\])$/.test(host)) return null;
  return { scheme: scheme.toLowerCase(), host: host.toLowerCase(), port, rest };
}

const loopback = (host: string) => host === "localhost" || host === "127.0.0.1" || host === "[::1]";

/**
 * Whether a client may declare `uri` as where its codes go: `https`, `http` on this machine only
 * (a desktop app's listener), or an app's own scheme (`cursor://`); never a fragment, nor a scheme
 * a browser runs.
 */
export function redirectUriAllowed(uri: string): boolean {
  if (uri.length > 2000) return false;
  const a = addressOf(uri);
  if (a === null) return false;
  switch (a.scheme) {
    case "https":
      return a.host !== "";
    case "http":
      return loopback(a.host);
    case "javascript":
    case "data":
    case "file":
    case "vbscript":
    case "blob":
    case "about":
      return false;
    default:
      return true;
  }
}

/**
 * Whether `given` is one of the client's addresses: the same string, except the port of an `http`
 * address on this machine, which an app picks when it listens (RFC 8252 section 7.3).
 */
export function redirectMatches(registered: string[], given: string): boolean {
  if (registered.includes(given)) return true;
  const g = addressOf(given);
  if (g === null || g.scheme !== "http" || !loopback(g.host)) return false;
  return registered.some((r) => {
    const a = addressOf(r);
    return a !== null && a.scheme === "http" && a.host === g.host && a.rest === g.rest;
  });
}

function redirectUrisOf(document: Record<string, unknown>): string[] | Refused {
  const list = document["redirect_uris"];
  const uris = Array.isArray(list) ? list.filter((u): u is string => typeof u === "string") : [];
  if (uris.length === 0 || uris.length > MAX_REDIRECT_URIS)
    return refuse("invalid_redirect_uri", `between 1 and ${MAX_REDIRECT_URIS} redirect_uris`);
  const bad = uris.find((u) => !redirectUriAllowed(u));
  if (bad !== undefined)
    return refuse(
      "invalid_redirect_uri",
      `${bad} is not allowed: https, http on localhost, or an app's own scheme`,
    );
  return uris;
}

export const isControl = (c: string): boolean => {
  const code = c.codePointAt(0) ?? 0;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f);
};

/** The name the consent screen shows: the client's, at most 100 characters, else a fallback. */
function nameOf(document: Record<string, unknown>, fallback: string): string {
  const raw = typeof document["client_name"] === "string" ? document["client_name"] : "";
  const name = [...raw]
    .filter((c) => !isControl(c))
    .slice(0, 100)
    .join("")
    .trim();
  return name === "" ? fallback : name;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Reads a client's metadata document (CIMD): its `client_id` must be the address it was read
 * from, with a name and redirect addresses this server allows.
 */
export function clientFromDocument(
  url: string,
  document: unknown,
  now: number,
): Result<OAuthClient> {
  if (!isObject(document) || document["client_id"] !== url)
    return refuse("invalid_client_metadata", "client_id is not the address of the document");
  const auth = document["token_endpoint_auth_method"] ?? "none";
  if (auth !== "none")
    return refuse(
      "invalid_client_metadata",
      "only public clients (token_endpoint_auth_method none)",
    );
  const uris = redirectUrisOf(document);
  if (!Array.isArray(uris)) return uris;
  return {
    ok: true,
    value: {
      id: url,
      name: nameOf(document, url),
      redirectUris: uris,
      kind: "document",
      fetched: now,
    },
  };
}

interface Sql {
  exec(query: string, ...params: unknown[]): { raw(): IterableIterator<unknown[]> };
}

/** The OAuth tables of an Organization's Org Host. */
export class OAuthStore {
  constructor(
    private readonly sql: Sql,
    /** Whether a person exists and is not disabled. */
    private readonly active: (person: string) => boolean,
  ) {}

  #rows(query: string, ...params: unknown[]): unknown[][] {
    return Array.from(this.sql.exec(query, ...params).raw());
  }

  #id(prefix: string): string {
    return `${prefix}${ulid(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`;
  }

  /** Registers a client from its metadata (RFC 7591): it gets an `mcl_` id. */
  register(metadata: unknown, now = nowSeconds()): Result<OAuthClient> {
    if (!isObject(metadata)) return refuse("invalid_client_metadata", "not JSON");
    const auth = metadata["token_endpoint_auth_method"] ?? "none";
    if (auth !== "none")
      return refuse(
        "invalid_client_metadata",
        "only public clients (token_endpoint_auth_method none)",
      );
    const uris = redirectUrisOf(metadata);
    if (!Array.isArray(uris)) return uris;
    this.sql.exec(
      `DELETE FROM oauth_client WHERE kind = 'registered' AND created < ?
         AND id NOT IN (SELECT client FROM oauth_grant) AND id NOT IN (SELECT client FROM oauth_code)`,
      now - UNUSED_CLIENT_SECONDS,
    );
    const client: OAuthClient = {
      id: this.#id("mcl_"),
      name: nameOf(metadata, "Unnamed client"),
      redirectUris: uris,
      kind: "registered",
      fetched: now,
    };
    this.remember(client, now);
    return { ok: true, value: client };
  }

  /** Keeps a client read from its document, until it is read again. */
  remember(client: OAuthClient, now = nowSeconds()): void {
    this.sql.exec(
      `INSERT INTO oauth_client (id, name, redirect_uris, kind, created, fetched)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name,
           redirect_uris = excluded.redirect_uris, fetched = excluded.fetched`,
      client.id,
      client.name,
      JSON.stringify(client.redirectUris),
      client.kind,
      now,
      client.fetched,
    );
  }

  client(id: string): OAuthClient | null {
    const row = this.#rows(
      "SELECT id, name, redirect_uris, kind, fetched FROM oauth_client WHERE id = ?",
      id,
    )[0];
    if (!row) return null;
    return {
      id: String(row[0]),
      name: String(row[1]),
      redirectUris: JSON.parse(String(row[2])) as string[],
      kind: row[3] === "document" ? "document" : "registered",
      fetched: Number(row[4]),
    };
  }

  /** The code the consent screen sends back to the client, valid one minute, once. */
  authorizationCode(consent: Consent, now = nowSeconds()): string | null {
    if (!this.active(consent.person)) return null;
    const code = randomToken();
    this.sql.exec(
      `INSERT INTO oauth_code (code_sha256, client, person, redirect_uri, challenge, resource,
         scope, method, authenticated_at, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      sha256(code),
      consent.client,
      consent.person,
      consent.redirectUri,
      consent.challenge,
      consent.resource,
      consent.scope,
      consent.assurance.method,
      consent.assurance.at,
      now + CODE_SECONDS,
    );
    return code;
  }

  /**
   * The token request of the authorization code grant: a new grant with its first tokens. A code
   * presented twice ends the grant it made (OAuth 2.1 section 4.1.3).
   */
  async redeemCode(
    code: string,
    client: string,
    redirectUri: string,
    verifier: string,
    resource: string | null,
    now = nowSeconds(),
  ): Promise<Result<Tokens>> {
    const key = sha256(code);
    const row = this.#rows(
      `SELECT client, person, redirect_uri, challenge, resource, scope, method, authenticated_at,
         expires, used, grant_id FROM oauth_code WHERE code_sha256 = ?`,
      key,
    )[0];
    if (!row) return refuse("invalid_grant");
    const [forClient, person, forUri, challenge, forResource, scope, method, at, expires, used] =
      row;
    if (Number(used) !== 0) {
      if (row[10] !== null) this.revokeConnection(String(row[10]));
      return refuse("invalid_grant");
    }
    this.sql.exec("UPDATE oauth_code SET used = 1 WHERE code_sha256 = ?", key);
    if (forClient !== client || forUri !== redirectUri || now >= Number(expires))
      return refuse("invalid_grant");
    if (!(await pkceMatches(String(challenge), verifier))) return refuse("invalid_grant");
    if (resource !== null && resource !== forResource) return refuse("invalid_target");
    if (!this.active(String(person))) return refuse("invalid_grant");
    const grant = this.#grant([client, person, forResource, scope, method, at], now);
    this.sql.exec("UPDATE oauth_code SET grant_id = ? WHERE code_sha256 = ?", grant, key);
    this.sql.exec(
      "DELETE FROM oauth_code WHERE expires < ? AND grant_id IS NULL",
      now - CODE_SECONDS,
    );
    return { ok: true, value: this.#tokens(grant, String(scope), now) };
  }

  /** A new grant: its client, person, resource, scope, and how the person proved who they are. */
  #grant(of: unknown[], now: number): string {
    const id = this.#id("mcg_");
    this.sql.exec(
      `INSERT INTO oauth_grant (id, client, person, resource, scope, method, authenticated_at,
         created, used) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      ...of,
      now,
      now,
    );
    return id;
  }

  #token(grant: string, kind: "access" | "refresh", expires: number): string {
    const token = randomToken();
    this.sql.exec(
      "INSERT INTO oauth_token (token_sha256, grant_id, kind, expires) VALUES (?, ?, ?, ?)",
      sha256(token),
      grant,
      kind,
      expires,
    );
    return token;
  }

  #tokens(grant: string, scope: string, now: number): Tokens {
    this.sql.exec("DELETE FROM oauth_token WHERE expires < ?", now);
    return {
      access_token: this.#token(grant, "access", now + ACCESS_SECONDS),
      refresh_token: this.#token(grant, "refresh", now + REFRESH_SECONDS),
      expires_in: ACCESS_SECONDS,
      scope,
    };
  }

  /** Takes an approval of the company; false when it was taken already. */
  takeApproval(id: string, until: number, now = nowSeconds()): boolean {
    this.sql.exec("DELETE FROM oauth_approval WHERE expires < ?", now);
    const key = sha256(id);
    if (this.#rows("SELECT 1 FROM oauth_approval WHERE id_sha256 = ?", key).length > 0)
      return false;
    this.sql.exec("INSERT INTO oauth_approval (id_sha256, expires) VALUES (?, ?)", key, until);
    return true;
  }

  /**
   * The token of a member whose company approved `client`: one connection for both, however many
   * times it approves, and no refresh token.
   */
  approved(
    given: Pick<Consent, "client" | "person" | "resource" | "scope" | "assurance">,
    now = nowSeconds(),
  ): Result<Tokens> {
    const { client, person, resource, scope, assurance } = given;
    if (!this.active(person)) return refuse("invalid_grant", "this member is turned off");
    const known = this.#rows(
      `SELECT g.id FROM oauth_grant g JOIN oauth_company_grant c ON c.grant_id = g.id
         WHERE g.client = ? AND g.person = ? AND g.resource = ? AND g.revoked = 0`,
      client,
      person,
      resource,
    )[0];
    let grant: string;
    if (known === undefined) {
      const { method, at } = assurance;
      grant = this.#grant([client, person, resource, scope, method, at], now);
      this.sql.exec("INSERT INTO oauth_company_grant (grant_id) VALUES (?)", grant);
    } else {
      grant = String(known[0]);
      this.sql.exec(
        "UPDATE oauth_grant SET authenticated_at = ?, used = ? WHERE id = ?",
        assurance.at,
        now,
        grant,
      );
    }
    this.sql.exec("DELETE FROM oauth_token WHERE expires < ?", now);
    const access_token = this.#token(grant, "access", now + ACCESS_SECONDS);
    return { ok: true, value: { access_token, expires_in: ACCESS_SECONDS, scope } };
  }

  /** Ends every connection the company approved. */
  endApproved(): void {
    for (const [grant] of this.#rows("SELECT grant_id FROM oauth_company_grant"))
      this.revokeConnection(String(grant));
    this.sql.exec("DELETE FROM oauth_company_grant");
  }

  /**
   * The refresh token grant: new tokens, the old refresh token used. A refresh token presented
   * twice means it was stolen: the whole grant ends.
   */
  refresh(
    refreshToken: string,
    client: string,
    resource: string | null,
    now = nowSeconds(),
  ): Result<Tokens> {
    const key = sha256(refreshToken);
    const row = this.#rows(
      `SELECT t.grant_id, t.expires, t.used, g.client, g.person, g.resource, g.scope, g.revoked
         FROM oauth_token t JOIN oauth_grant g ON g.id = t.grant_id
         WHERE t.token_sha256 = ? AND t.kind = 'refresh'`,
      key,
    )[0];
    if (!row) return refuse("invalid_grant");
    const [grant, expires, used, forClient, person, forResource, scope, revoked] = row;
    if (Number(used) !== 0) {
      this.revokeConnection(String(grant));
      return refuse("invalid_grant");
    }
    if (Number(revoked) !== 0 || now >= Number(expires) || forClient !== client)
      return refuse("invalid_grant");
    if (resource !== null && resource !== forResource) return refuse("invalid_target");
    if (!this.active(String(person))) return refuse("invalid_grant");
    this.sql.exec("UPDATE oauth_token SET used = 1 WHERE token_sha256 = ?", key);
    return { ok: true, value: this.#tokens(String(grant), String(scope), now) };
  }

  /** Who an access token acts for, if it is for `resource`, still valid, and its person active. */
  bearer(accessToken: string, resource: string, now = nowSeconds()): Result<Bearer> {
    const row = this.#rows(
      `SELECT t.grant_id, t.expires, g.client, g.person, g.resource, g.scope, g.method,
         g.authenticated_at, g.revoked, g.used FROM oauth_token t
         JOIN oauth_grant g ON g.id = t.grant_id
         WHERE t.token_sha256 = ? AND t.kind = 'access'`,
      sha256(accessToken),
    )[0];
    if (!row) return refuse("invalid_token");
    const [grant, expires, client, person, forResource, scope, method, at, revoked, used] = row;
    if (Number(revoked) !== 0 || now >= Number(expires) || forResource !== resource)
      return refuse("invalid_token");
    if (!this.active(String(person))) return refuse("invalid_token");
    if (now - Number(used) >= 60)
      this.sql.exec("UPDATE oauth_grant SET used = ? WHERE id = ?", now, grant);
    return {
      ok: true,
      value: {
        grant: String(grant),
        client: String(client),
        person: String(person),
        scope: String(scope),
        assurance: { method: method as Method, at: Number(at) },
      },
    };
  }

  /** Token revocation (RFC 7009): a token ends its whole grant. An unknown token is no error. */
  revokeToken(token: string): void {
    const row = this.#rows(
      "SELECT grant_id FROM oauth_token WHERE token_sha256 = ?",
      sha256(token),
    )[0];
    if (row) this.revokeConnection(String(row[0]));
  }

  /** The MCP connections of a person (or of everyone), newest first. */
  connections(person: string | null = null): McpConnection[] {
    return this.#rows(
      `SELECT g.id, g.person, g.client, COALESCE(c.name, g.client), g.created, g.used
         FROM oauth_grant g LEFT JOIN oauth_client c ON c.id = g.client
         WHERE g.revoked = 0 AND (? IS NULL OR g.person = ?)
         ORDER BY g.created DESC, g.id DESC`,
      person,
      person,
    ).map((r) => ({
      id: String(r[0]),
      person: String(r[1]),
      client: String(r[2]),
      clientName: String(r[3]),
      created: Number(r[4]),
      used: Number(r[5]),
    }));
  }

  /** Ends an MCP connection: its tokens stop working at once. */
  revokeConnection(id: string): void {
    this.sql.exec("UPDATE oauth_grant SET revoked = 1 WHERE id = ?", id);
    this.sql.exec("DELETE FROM oauth_token WHERE grant_id = ?", id);
  }
}
