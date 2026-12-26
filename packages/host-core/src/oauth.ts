/**
 * OAuth 2.0 (RFC 6749) with PKCE (RFC 7636), as a client: the address a person says yes at, the
 * two calls that give tokens, and how their answer reads. No I/O here: `accounts.ts` makes the
 * calls and keeps the tokens.
 *
 * `crates/sf-host/src/oauth.rs` holds the same rules in Rust; `fixtures/connectors/oauth.json`
 * holds both to the same answers.
 */
import type { Connection, OAuthClient, OAuthProvider } from "@stackforge/contracts/host-api";

import { toBase64, utf8 } from "./bytes.ts";
import type { OutsideReply, OutsideRequest } from "./http.ts";

/** A service accounts are connected at, and the client the Organization has there. */
export interface OAuthService {
  authorize: string;
  token: string;
  client: { id: string; secret: string; auth: "body" | "basic" };
  /** Where the calls of the app go. */
  url: string;
  /** The other hosts its tokens open. */
  hosts: string[];
  /** Asked on top of the app's scopes: to be told whose account it is, and to be renewed. */
  scopes: string[];
  /** What this service needs in the address a person says yes at. */
  params: Record<string, string>;
  /** Whether its answer names the scopes as they were asked, so that a missing one shows. */
  namesScopes: boolean;
}

/** Google or Microsoft, with the Organization's client. */
export function providerService(provider: OAuthProvider, given: OAuthClient): OAuthService {
  const client = { id: given.client_id, secret: given.client_secret, auth: "body" as const };
  if (provider === "google")
    return {
      authorize: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      client,
      url: "https://www.googleapis.com",
      hosts: ["*.googleapis.com"],
      scopes: ["openid", "email"],
      // Google gives a token to renew with only when it asks again.
      params: { access_type: "offline", prompt: "consent" },
      namesScopes: true,
    };
  const tenant = `https://login.microsoftonline.com/${given.tenant ?? "organizations"}`;
  return {
    authorize: `${tenant}/oauth2/v2.0/authorize`,
    token: `${tenant}/oauth2/v2.0/token`,
    client,
    url: "https://graph.microsoft.com/v1.0",
    hosts: ["graph.microsoft.com"],
    scopes: ["openid", "email", "profile", "offline_access"],
    params: { prompt: "select_account" },
    namesScopes: true,
  };
}

/** A service of the admin's choice, or null when the connection is no OAuth one. */
export function ownService({ url, auth }: Connection): OAuthService | null {
  if (auth.kind !== "oauth2") return null;
  return {
    authorize: auth.authorize_url,
    token: auth.token_url,
    client: { id: auth.client_id, secret: auth.client_secret, auth: auth.client_auth },
    url,
    hosts: [],
    scopes: [],
    params: {},
    namesScopes: false,
  };
}

/** Where a person says yes. `challenge`: the S256 of the verifier that stays here. */
export function authorizeAddress(
  service: OAuthService,
  ask: { scopes: readonly string[]; redirect: string; state: string; challenge: string },
): string {
  const url = new URL(service.authorize);
  const params = {
    response_type: "code",
    client_id: service.client.id,
    redirect_uri: ask.redirect,
    scope: [...new Set([...service.scopes, ...ask.scopes])].join(" "),
    state: ask.state,
    code_challenge: ask.challenge,
    code_challenge_method: "S256",
    ...service.params,
  };
  for (const [name, value] of Object.entries(params))
    if (value !== "") url.searchParams.set(name, value);
  return url.toString();
}

function tokenCall(service: OAuthService, form: Record<string, string>): OutsideRequest {
  const { id, secret, auth } = service.client;
  const body = new URLSearchParams(form);
  const headers = [
    { name: "accept", value: "application/json" },
    { name: "content-type", value: "application/x-www-form-urlencoded" },
  ];
  if (auth === "body") {
    body.set("client_id", id);
    body.set("client_secret", secret);
  } else {
    // RFC 6749, 2.3.1: each half written as in a form, then together in base64.
    const half = (text: string) => new URLSearchParams({ "": text }).toString().slice(1);
    const pair = toBase64(utf8(`${half(id)}:${half(secret)}`));
    headers.push({ name: "authorization", value: `Basic ${pair}` });
  }
  return { url: service.token, method: "POST", headers, body: utf8(body.toString()) };
}

/** The call that trades the code a person came back with. */
export const codeCall = (
  service: OAuthService,
  given: { code: string; verifier: string; redirect: string },
): OutsideRequest =>
  tokenCall(service, {
    grant_type: "authorization_code",
    code: given.code,
    redirect_uri: given.redirect,
    code_verifier: given.verifier,
  });

/** The call that renews an access. */
export const renewalCall = (service: OAuthService, refreshToken: string): OutsideRequest =>
  tokenCall(service, { grant_type: "refresh_token", refresh_token: refreshToken });

export interface Tokens {
  access: string;
  /** Absent: the one in use goes on, or there is none. */
  refresh: string | null;
  /** Milliseconds since the epoch. */
  expires: number | null;
  /** The scopes given, when the service says them. */
  scopes: string[] | null;
  /** The identity token as it came, for who checks it. */
  identity: string | null;
}

export type TokenAnswer =
  | { ok: true; tokens: Tokens }
  /** `over`: the person has to say yes again; otherwise the same call may work later. */
  | { ok: false; over: boolean; code: string };

/** The refusals a new call never lifts: only the person does. */
const OVER = new Set(["invalid_grant", "interaction_required", "consent_required"]);

/** What the token address answered. `now` in milliseconds. */
export function readTokens(reply: OutsideReply, now: number): TokenAnswer {
  let body: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(reply.body));
    if (typeof value === "object" && value !== null) body = value as Record<string, unknown>;
  } catch {
    // Read below as an answer without a token.
  }
  const text = (key: string) => {
    const value = body[key];
    return typeof value === "string" && value !== "" ? value : null;
  };
  const access = text("access_token");
  const kind = text("token_type")?.toLowerCase() ?? "bearer";
  // A refusal may come with a 200 (GitHub). What the host adds to a header stays on one line.
  if (reply.status !== 200 || access === null || !/^[ -~]+$/.test(access) || kind !== "bearer") {
    const code = text("error") ?? `http_${reply.status}`;
    return { ok: false, over: OVER.has(code), code: code.slice(0, 100) };
  }
  const seconds = Number(body.expires_in);
  return {
    ok: true,
    tokens: {
      access,
      refresh: text("refresh_token"),
      expires: Number.isFinite(seconds) && seconds > 0 ? now + seconds * 1000 : null,
      scopes: text("scope")?.split(/[\s,]+/) ?? null,
      identity: text("id_token"),
    },
  };
}

/** `https://graph.microsoft.com/Mail.Read` and `Mail.Read` are the same scope. */
const shortScope = (scope: string) => scope.slice(scope.lastIndexOf("/") + 1).toLowerCase();

/** The scopes the person left out, when the service says what they gave. */
export function missingScopes(
  service: OAuthService,
  asked: readonly string[],
  given: readonly string[] | null,
): string[] {
  if (!service.namesScopes || given === null) return [];
  const had = new Set(given.map(shortScope));
  return asked.filter((scope) => shortScope(scope) !== ".default" && !had.has(shortScope(scope)));
}

/**
 * Whose account it is, from the identity token. Its signature is not checked: it came from the
 * token address itself, over TLS, and only names the account to people.
 */
export function accountLabel(identity: string | null): string | null {
  try {
    const part = (identity ?? "").split(".")[1] ?? "";
    const bytes = Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) =>
      c.charCodeAt(0),
    );
    const claims = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
    const label = claims.email ?? claims.preferred_username;
    return typeof label === "string" && label !== "" && label.length <= 320 ? label : null;
  } catch {
    return null;
  }
}
