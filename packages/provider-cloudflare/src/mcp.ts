/**
 * The MCP address of an Organization on Forgeron Cloud: `<org>.<domain>/mcp`, one address for the
 * apps of the Organization, in code mode (`search` and `execute` over a typed view of every app the
 * person may open, run in QuickJS inside this Worker). The Rust server's address (sf-serve mcp.rs)
 * does the same on a self-hosted runtime, and the two answer alike.
 *
 * - Authorization: the Organization's address is the OAuth 2.1 authorization server of its own
 *   MCP resource (oauth.ts): metadata (RFC 9728, RFC 8414), clients by CIMD or registered
 *   (RFC 7591), PKCE S256, `resource` (RFC 8707), `iss` in the response (RFC 9207). The person
 *   signs in on the same address (the Organization cookie), then agrees on a consent screen.
 * - Tools: each call goes to the app's own `/mcp` through the dispatcher, with the person's ticket
 *   and levels, so the app keeps only what they may do and writes its own `mcp.call` audit line.
 * - Stateless, as MCP revision 2026-07-28 is: one POST per request, JSON answers, no session.
 */
import {
  CARD_URI,
  CODE_MODE_TOOLS,
  EXECUTE_TOOL,
  OPEN_TOOL,
  PANEL_URI,
  SEARCH_TOOL,
  SHOW_TOOL,
  UI_MIME,
  VIEW_SOURCE_TOOL,
  VIEW_TOOLS,
  CALL_TOOL,
  buildCatalog,
  callCodeMode,
  instructions,
  loaderHtml,
  parseViewIndex,
  shownResult,
  toToolResult,
  viewsInstructions,
  type AppTools,
  type AppViews,
  type ViewEntry,
  type Bridge,
  type McpTool,
  type Operation,
  type ToolResult,
} from "@stackforge/codemode";
import { APPROVAL_GRANT, APPROVAL_PROFILE, sha256, type Assurance } from "@stackforge/host-core";

import { orgOrigin, type Place } from "./address.ts";
import type { AssetReader } from "./assets.ts";
import { dispatch } from "./dispatch.ts";
import type { AppCode, AppHostObject, CapabilityProps } from "./hosts.ts";
import type { OrgHostObject } from "./org.ts";
import { NO_STORE, ORG_COOKIE, cookie, html, redirect, sameOrigin } from "./http.ts";
import {
  clientFromDocument,
  redirectMatches,
  addressOf,
  type OAuthClient,
  type Refused,
} from "./oauth.ts";
import { useWorkerQuickJS } from "./quickjs.ts";
import { consentPage, refusedPage } from "./sign-in-page.tsx";

const MCP_PATH = "/mcp";
/** The one scope: the member's apps, with the member's rights. */
const SCOPE = "mcp";
/** The revisions this address speaks, newest first. */
const PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25", "2025-06-18", "2025-03-26"];
/** The revision used with the apps behind (the SDK's stateless endpoint). */
const APP_PROTOCOL = "2026-07-28";
/** What the address answers a 2025 client that asks for a revision it does not know. */
const LEGACY_DEFAULT = "2025-11-25";
/** A client's metadata document is read again after a day. */
const DOCUMENT_SECONDS = 24 * 60 * 60;
const BODY_BYTES = 4 * 1024 * 1024;
const FORM_BYTES = 16 * 1024;
const DOCUMENT_BYTES = 64 * 1024;
/** What a tool name is at most, as the Claude API takes it. */
const MAX_TOOL_NAME = 64;
/** Where the build writes the list of an app's sealed views, in the app's assets. */
const VIEWS_INDEX = "_sf/views/index.json";
const viewFile = (name: string) => `_sf/views/${name}.html`;

/** The paths of `<org>.<domain>` that are the MCP address's, never an app's. */
const PATHS = new Set([
  MCP_PATH,
  "/authorize",
  "/token",
  "/register",
  "/revoke",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/.well-known/oauth-authorization-server/mcp",
  "/.well-known/openid-configuration",
  "/.well-known/openid-configuration/mcp",
]);

export const isMcpPath = (pathname: string): boolean => PATHS.has(pathname);

/** What the MCP address needs of the front door. */
export interface McpDoor {
  domain: string;
  orgHost(org: string): DurableObjectStub<OrgHostObject>;
  appHost(name: string): DurableObjectStub<AppHostObject>;
  /** The code of an installed app: the bundle `digest` names. */
  code(org: string, app: string, digest: string | null): AppCode | Promise<AppCode>;
  capability(props: CapabilityProps): unknown;
  /** Keeps the platform running once the answer left (`ctx.waitUntil`). */
  later(work: Promise<unknown>): void;
  /** Reads a client's metadata document (CIMD); tests give their own. */
  readDocument?: (url: string) => Promise<unknown>;
  /** The kept files of installed versions: where the sealed views are read. */
  assets?: AssetReader;
  /** The Organization's name, for the consent screen and the server's title. */
  nameOf?: (org: string) => Promise<string | null>;
}

const now = () => Math.floor(Date.now() / 1000);

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, mcp-protocol-version, mcp-method, mcp-name, last-event-id",
  "access-control-expose-headers": "www-authenticate, mcp-protocol-version",
};

const jsonReply = (status: number, body: unknown, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...NO_STORE, ...CORS, ...headers },
  });

const oauthError = (status: number, error: string, description = "") =>
  jsonReply(status, description === "" ? { error } : { error, error_description: description });

const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

/** A form body (`application/x-www-form-urlencoded`), at most `FORM_BYTES`. */
async function readForm(request: Request): Promise<URLSearchParams | null> {
  const text = await request.text();
  return text.length > FORM_BYTES ? null : new URLSearchParams(text);
}

/** Serves the paths of `isMcpPath`. */
export async function mcpService(
  request: Request,
  url: URL,
  door: McpDoor,
  place: Place,
): Promise<Response> {
  const site = new McpSite(door, place);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const path = url.pathname;
  if (path === MCP_PATH) {
    if (request.method !== "POST")
      return new Response(null, { status: 405, headers: { ...CORS, allow: "POST, OPTIONS" } });
    return site.mcp(request);
  }
  if (path.startsWith("/.well-known/")) {
    if (request.method !== "GET") return new Response(null, { status: 405 });
    return path.includes("protected-resource")
      ? jsonReply(200, await site.resourceMetadata())
      : jsonReply(200, await site.serverMetadata());
  }
  if (path === "/authorize") {
    if (request.method === "GET") return site.authorize(request, url, url.searchParams, false);
    if (request.method === "POST") {
      // A form posted from this address only.
      if (!sameOrigin(request, url))
        return site.refused("This form did not come from this address.");
      const form = await readForm(request);
      return form === null
        ? site.refused("This form is too large.")
        : site.authorize(request, url, form, true);
    }
    return new Response(null, { status: 405 });
  }
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (path === "/register") return site.register(request);
  if (path === "/token") return site.token(request);
  return site.revoke(request);
}

class McpSite {
  readonly #origin: string;

  constructor(
    readonly door: McpDoor,
    readonly place: Place,
  ) {
    this.#origin = orgOrigin(place.address, door.domain);
  }

  get host() {
    return this.door.orgHost(this.place.storage);
  }

  get issuer(): string {
    return this.#origin;
  }

  get resource(): string {
    return `${this.#origin}${MCP_PATH}`;
  }

  async #name(): Promise<string> {
    return (await this.door.nameOf?.(this.place.address)) ?? this.place.address;
  }

  // What the address publishes.

  async resourceMetadata() {
    return {
      resource: this.resource,
      authorization_servers: [this.issuer],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: `${await this.#name()} apps`,
    };
  }

  async serverMetadata() {
    const issuer = this.issuer;
    const approves = await this.host.companyApproves();
    return {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      registration_endpoint: `${issuer}/register`,
      revocation_endpoint: `${issuer}/revoke`,
      scopes_supported: [SCOPE],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: [
        "authorization_code",
        "refresh_token",
        ...(approves ? [APPROVAL_GRANT] : []),
      ],
      ...(approves ? { authorization_grant_profiles_supported: [APPROVAL_PROFILE] } : {}),
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
    };
  }

  // Authorization.

  /** A refusal that cannot go back to the client: shown. */
  refused(text: string): Response {
    const nonce = crypto.randomUUID().replaceAll("-", "");
    return html(refusedPage(text, nonce), nonce);
  }

  /** The client a `client_id` names: a document read (again after a day), or a client that registered. */
  async #client(id: string): Promise<OAuthClient | string> {
    const known = await this.host.oauthClient(id);
    if (!id.startsWith("https://")) return known ?? "This app is not known to the server.";
    if (known !== null && now() - known.fetched < DOCUMENT_SECONDS) return known;
    let document: unknown;
    try {
      document = await (this.door.readDocument ?? readDocument)(id);
    } catch (error) {
      return `The app's description could not be read (${error instanceof Error ? error.message : "error"}).`;
    }
    const read = clientFromDocument(id, document, now());
    if (!read.ok) return `The app's description is not valid: ${read.description ?? read.error}.`;
    await this.host.oauthRemember(read.value);
    return read.value;
  }

  /** Sends the browser back to the client with `params`, its `state` and this issuer. */
  #back(redirectUri: string, state: string, params: [string, string][]): Response {
    const to = new URL(redirectUri);
    for (const [name, value] of params) to.searchParams.set(name, value);
    if (state !== "") to.searchParams.set("state", state);
    to.searchParams.set("iss", this.issuer);
    return redirect(to.toString(), NO_STORE);
  }

  async authorize(
    request: Request,
    url: URL,
    params: URLSearchParams,
    posted: boolean,
  ): Promise<Response> {
    const field = (name: string) => params.get(name) ?? "";
    const token = cookie(request, ORG_COOKIE);
    const who = token === undefined ? null : await this.host.orgSessionOf(token);
    // Signed in first: nothing is read from elsewhere for someone who is not a member.
    if (token === undefined || who === null) {
      if (posted)
        return this.refused("Your session has ended: go back to your app and connect again.");
      const back = new URL(`${this.issuer}/`);
      back.searchParams.set("return", `${url.pathname}${url.search}`);
      return redirect(back.toString(), NO_STORE);
    }
    const client = await this.#client(field("client_id"));
    if (typeof client === "string") return this.refused(client);
    const redirectUri = field("redirect_uri");
    if (!redirectMatches(client.redirectUris, redirectUri))
      return this.refused("The app asked to go back to an address it did not declare.");
    const back = (error: string) => this.#back(redirectUri, field("state"), [["error", error]]);
    if (field("response_type") !== "code") return back("unsupported_response_type");
    if (field("code_challenge_method") !== "S256" || field("code_challenge").length !== 43)
      return back("invalid_request");
    const asked = trimSlashes(field("resource")).toLowerCase();
    if (
      asked !== "" &&
      asked !== this.resource.toLowerCase() &&
      asked !== this.issuer.toLowerCase()
    )
      return back("invalid_target");
    const csrf = sha256(`${token}\nmcp-consent`);
    if (!posted) return this.#consent(client, who.person, params, csrf);
    if (field("csrf") !== csrf)
      return this.refused("This form has expired: go back to your app and connect again.");
    if (field("decision") !== "allow") return back("access_denied");
    const code = await this.host.oauthCode({
      client: client.id,
      person: who.person,
      redirectUri,
      challenge: field("code_challenge"),
      resource: this.resource,
      scope: SCOPE,
      assurance: who.assurance,
    });
    return code === null
      ? back("server_error")
      : this.#back(redirectUri, field("state"), [["code", code]]);
  }

  async #consent(
    client: OAuthClient,
    person: string,
    params: URLSearchParams,
    csrf: string,
  ): Promise<Response> {
    const apps = await this.host.mcpApps(person);
    const hidden = Object.fromEntries(
      [
        "client_id",
        "redirect_uri",
        "response_type",
        "code_challenge",
        "code_challenge_method",
        "state",
        "resource",
        "scope",
      ].flatMap((name) => {
        const value = params.get(name);
        return value === null ? [] : [[name, value] as const];
      }),
    );
    const from = client.id.startsWith("https://") ? (addressOf(client.id)?.host ?? "") : "";
    const nonce = crypto.randomUUID().replaceAll("-", "");
    return html(
      consentPage(
        { name: client.name, from, to: destination(params.get("redirect_uri") ?? "") },
        await this.#name(),
        apps.map((a) => a.name),
        hidden,
        csrf,
        nonce,
      ),
      nonce,
      {},
      // The form lands on the client's address through a redirect, which a browser checks.
      formTargets(client.redirectUris),
    );
  }

  async register(request: Request): Promise<Response> {
    let metadata: unknown;
    try {
      const text = await request.text();
      if (text.length > FORM_BYTES) return oauthError(413, "invalid_client_metadata", "too large");
      metadata = JSON.parse(text);
    } catch {
      return oauthError(400, "invalid_client_metadata", "not JSON");
    }
    const registered = await this.host.oauthRegister(metadata);
    if (!registered.ok) return oauthError(400, registered.error, registered.description);
    const client = registered.value;
    return jsonReply(201, {
      client_id: client.id,
      client_id_issued_at: client.fetched,
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  }

  async token(request: Request): Promise<Response> {
    const form = await readForm(request);
    if (form === null) return oauthError(413, "invalid_request", "too large");
    const field = (name: string) => form.get(name) ?? "";
    const asked = trimSlashes(field("resource"));
    const resource =
      asked === ""
        ? null
        : asked.toLowerCase() === this.issuer.toLowerCase()
          ? this.resource
          : asked;
    const client = field("client_id");
    if (field("grant_type") === APPROVAL_GRANT)
      return this.#approved(field("assertion"), client, resource);
    if (client === "" || (await this.host.oauthClient(client)) === null)
      return oauthError(401, "invalid_client", "unknown client");
    let tokens: Awaited<ReturnType<typeof this.host.oauthRedeem>>;
    switch (field("grant_type")) {
      case "authorization_code":
        tokens = await this.host.oauthRedeem(
          field("code"),
          client,
          field("redirect_uri"),
          field("code_verifier"),
          resource,
        );
        break;
      case "refresh_token":
        tokens = await this.host.oauthRefresh(field("refresh_token"), client, resource);
        break;
      default:
        return oauthError(400, "unsupported_grant_type");
    }
    if (!tokens.ok) return oauthError(400, (tokens as Refused).error);
    return jsonReply(200, { ...tokens.value, token_type: "Bearer" });
  }

  /**
   * What the company approved, for a token. The client need not be known here: the company says
   * which it is. Its description is read for the name the member sees in their connections.
   */
  async #approved(assertion: string, client: string, resource: string | null): Promise<Response> {
    if (resource !== null && resource !== this.resource) return oauthError(400, "invalid_target");
    const asks = { client, issuer: this.issuer, resource: this.resource };
    const tokens = await this.host.oauthApproved(assertion, asks, SCOPE);
    if (!tokens.ok) {
      const { error, description } = tokens as Refused;
      return oauthError(error === "temporarily_unavailable" ? 503 : 400, error, description);
    }
    if (client.startsWith("https://")) await this.#client(client);
    return jsonReply(200, { ...tokens.value, token_type: "Bearer" });
  }

  async revoke(request: Request): Promise<Response> {
    const form = await readForm(request);
    if (form === null) return oauthError(413, "invalid_request", "too large");
    await this.host.oauthRevoke(form.get("token") ?? "");
    return new Response(null, { status: 200, headers: CORS });
  }

  // The MCP server.

  #unauthorized(error?: string): Response {
    let challenge = `Bearer resource_metadata="${this.issuer}/.well-known/oauth-protected-resource${MCP_PATH}", scope="${SCOPE}"`;
    if (error !== undefined) challenge += `, error="${error}"`;
    return jsonReply(401, { error: error ?? "unauthorized" }, { "www-authenticate": challenge });
  }

  async mcp(request: Request): Promise<Response> {
    const header = request.headers.get("authorization") ?? "";
    const token = /^bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
    if (token === undefined || token === "") return this.#unauthorized();
    const checked = await this.host.oauthBearer(token, this.resource);
    if (!checked.ok) return this.#unauthorized("invalid_token");
    const caller: Caller = {
      person: checked.value.person,
      session: sessionOf(checked.value.grant),
      assurance: checked.value.assurance,
    };
    const version = request.headers.get("mcp-protocol-version");
    if (version !== null && !PROTOCOL_VERSIONS.includes(version))
      return jsonReply(400, rpcError(null, -32600, `Unsupported protocol version ${version}`));
    const text = await request.text();
    if (text.length > BODY_BYTES)
      return jsonReply(413, rpcError(null, -32600, "Request too large"));
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return jsonReply(400, rpcError(null, -32700, "Parse error"));
    }
    if (typeof message !== "object" || message === null || Array.isArray(message))
      return jsonReply(400, rpcError(null, -32600, "One JSON-RPC message per request"));
    const m = message as { id?: unknown; method?: unknown; params?: unknown };
    // A notification (`notifications/initialized`, a cancel): nothing to answer.
    if (m.id === undefined) return new Response(null, { status: 202, headers: CORS });
    const method = typeof m.method === "string" ? m.method : "";
    const params = (typeof m.params === "object" && m.params !== null ? m.params : {}) as Record<
      string,
      unknown
    >;
    const answer = await this.#answer(m.id, method, params, caller);
    return jsonReply(200, answer);
  }

  async #answer(
    id: unknown,
    method: string,
    params: Record<string, unknown>,
    caller: Caller,
  ): Promise<unknown> {
    switch (method) {
      case "initialize": {
        const asked =
          typeof params["protocolVersion"] === "string" ? params["protocolVersion"] : "";
        return rpcResult(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : LEGACY_DEFAULT,
          capabilities: { tools: {}, resources: {} },
          serverInfo: await this.#serverInfo(),
          instructions: await this.#instructions(caller),
        });
      }
      case "server/discover":
        return rpcResult(id, {
          supportedVersions: PROTOCOL_VERSIONS,
          capabilities: { tools: {}, resources: {} },
          serverInfo: await this.#serverInfo(),
          instructions: await this.#instructions(caller),
        });
      case "ping":
        return rpcResult(id, {});
      case "tools/list":
        return rpcResult(id, {
          tools: [
            ...(await this.#toolsOf(caller)),
            ...((await this.#views(caller)).length > 0 ? VIEW_TOOLS : []),
          ],
        });
      case "resources/list":
        return rpcResult(id, {
          resources: [
            { uri: CARD_URI, name: "Forgeron card", mimeType: UI_MIME },
            { uri: PANEL_URI, name: "Forgeron panel", mimeType: UI_MIME },
          ],
        });
      case "resources/read": {
        const uri = typeof params["uri"] === "string" ? params["uri"] : "";
        if (uri !== CARD_URI && uri !== PANEL_URI)
          return rpcError(id, -32002, `Unknown resource: ${uri}`);
        const panel = uri === PANEL_URI;
        return rpcResult(id, {
          contents: [
            {
              uri,
              mimeType: UI_MIME,
              text: loaderHtml(panel ? "panel" : "card"),
              // No network, no outside domain: a view reaches data only through the host.
              _meta: { ui: { csp: {}, ...(panel ? { preferredDisplayMode: "fullscreen" } : {}) } },
            },
          ],
        });
      }
      case "tools/call":
        return this.#callTool(id, params, caller);
      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  }

  async #serverInfo() {
    return { name: "stackforge", title: `${await this.#name()} apps`, version: "0.0.0" };
  }

  /**
   * What `tools/list` answers: code mode's two tools, or with the admin setting "classic" one tool
   * per operation of every app the person may open, named `<app>_<tool>`.
   */
  async #toolsOf(caller: Caller): Promise<unknown[]> {
    if (!(await this.host.mcpClassic())) return CODE_MODE_TOOLS;
    return (await this.#lists(caller)).flatMap((l) =>
      l.tools.map((t) => ({ ...t, name: `${l.app}_${t.name}` })),
    );
  }

  /** A line of the Organization's MCP log: who, through which connection, and what. */
  async #record(caller: Caller, op: string, detail: Record<string, unknown>): Promise<void> {
    await this.host
      .mcpRecord(caller.person, caller.session, op, JSON.stringify(detail))
      .catch(() => undefined);
  }

  async #instructions(caller: Caller): Promise<string> {
    const base = instructions(await this.#name(), buildCatalog(await this.#lists(caller)));
    const views = viewsInstructions(await this.#views(caller));
    return views === "" ? base : `${base}\n${views}`;
  }

  /** The views of every app the person may open, with the levels the person has in each. */
  async #views(caller: Caller): Promise<AppViews[]> {
    const assets = this.door.assets;
    if (assets === undefined) return [];
    const apps = await this.host.mcpApps(caller.person);
    const found = await Promise.all(
      apps.map(async (a): Promise<AppViews | null> => {
        const person = await this.host.mcpPerson(
          caller.person,
          a.app,
          caller.session,
          caller.assurance,
        );
        if (person === null) return null;
        const file = await assets.file(a.digest, VIEWS_INDEX).catch(() => null);
        if (file === null) return null;
        const views = parseViewIndex(new TextDecoder().decode(file)).filter((v) =>
          person.levels.includes(v.access),
        );
        return views.length === 0 ? null : { app: a.slug, name: a.name, views };
      }),
    );
    return found.filter((v): v is AppViews => v !== null);
  }

  /** One view the person may open, or why not. */
  async #view(
    caller: Caller,
    args: unknown,
  ): Promise<
    | {
        ok: true;
        app: { app: string; slug: string; digest: string };
        view: ViewEntry;
        params: Record<string, unknown>;
      }
    | { ok: false; reason: string }
  > {
    const a = (typeof args === "object" && args !== null ? args : {}) as Record<string, unknown>;
    const slug = typeof a["app"] === "string" ? a["app"] : "";
    const name = typeof a["view"] === "string" ? a["view"] : "";
    const listed = (await this.#views(caller)).find((v) => v.app === slug);
    const view = listed?.views.find((v) => v.name === name);
    const app = (await this.host.mcpApps(caller.person)).find((x) => x.slug === slug);
    if (app === undefined || view === undefined)
      return { ok: false, reason: `No view ${name} in ${slug} for you.` };
    const params = a["params"];
    return {
      ok: true,
      app,
      view,
      params:
        typeof params === "object" && params !== null ? (params as Record<string, unknown>) : {},
    };
  }

  /** The tools of every app the person may open, each app keeping only what their levels allow. */
  async #lists(caller: Caller): Promise<AppTools[]> {
    const apps = await this.host.mcpApps(caller.person);
    const lists = await Promise.all(
      apps.map(async (a): Promise<AppTools | null> => {
        const answer = await this.#ask(a, caller, "tools/list", {}).catch(() => null);
        const result = (answer as { result?: { tools?: unknown } } | null)?.result;
        return Array.isArray(result?.tools)
          ? {
              app: a.slug,
              name: a.name,
              summary: a.summary ?? "",
              tools: result.tools as McpTool[],
            }
          : null;
      }),
    );
    return lists.filter((l): l is AppTools => l !== null);
  }

  /** One MCP request to an app, for the person; its JSON-RPC answer. */
  async #ask(
    app: { app: string; slug: string; digest: string },
    caller: Caller,
    method: string,
    params: Record<string, unknown>,
    name?: string,
  ): Promise<unknown> {
    const person = await this.host.mcpPerson(
      caller.person,
      app.app,
      caller.session,
      caller.assurance,
    );
    if (person === null) throw new Error("no access");
    const hostName = `${this.place.storage}/${app.app}`;
    const headers = new Headers({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": APP_PROTOCOL,
      "mcp-method": method,
    });
    if (name !== undefined) headers.set("mcp-name", name);
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": APP_PROTOCOL,
          "io.modelcontextprotocol/clientInfo": {
            name: "stackforge-mcp-address",
            version: "0.0.0",
          },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    });
    const response = await dispatch({
      request: new Request(`https://${app.slug}.internal${MCP_PATH}`, {
        method: "POST",
        headers,
        body,
      }),
      host: this.door.appHost(hostName),
      hostName,
      address: this.place.address,
      capability: this.door.capability,
      code: await this.door.code(this.place.storage, app.app, app.digest),
      person,
      later: (work) => this.door.later(work),
    });
    if (response.status === 404) throw new Error("the app offers no MCP");
    try {
      return await response.json();
    } catch {
      throw new Error(`the app answered ${response.status} without JSON`);
    }
  }

  async #callTool(id: unknown, params: Record<string, unknown>, caller: Caller): Promise<unknown> {
    const name = typeof params["name"] === "string" ? params["name"] : "";
    if (
      (name === SEARCH_TOOL.name || name === EXECUTE_TOOL.name) &&
      !(await this.host.mcpClassic())
    ) {
      const calls: string[] = [];
      const started = Date.now();
      try {
        useWorkerQuickJS();
        const catalog = buildCatalog(await this.#lists(caller));
        const bridge: Bridge = {
          call: (operation, input) => {
            if (calls.length < MAX_LOGGED_CALLS) calls.push(`${operation.app}.${operation.tool}`);
            return this.#bridged(operation, input, caller);
          },
        };
        const report = await callCodeMode(name, params["arguments"], { catalog, bridge });
        if (report !== undefined) {
          if (name === EXECUTE_TOOL.name)
            await this.#record(caller, "mcp.execute", {
              calls,
              ms: Date.now() - started,
              failed: toToolResult(report).isError === true,
            });
          return rpcResult(id, toToolResult(report));
        }
      } catch (error) {
        if (name === EXECUTE_TOOL.name)
          await this.#record(caller, "mcp.execute", {
            calls,
            ms: Date.now() - started,
            failed: true,
          });
        return rpcResult(id, {
          content: [
            {
              type: "text",
              text: `The script could not run: ${error instanceof Error ? error.message : "error"}`,
            },
          ],
          isError: true,
        });
      }
    }
    if (VIEW_TOOLS.some((t) => t.name === name))
      return rpcResult(id, await this.#viewTool(name, params, caller));
    // A tool of one app by its own name, `<app>_<tool>`: the form of the classic address.
    const at = name.indexOf("_");
    const apps = await this.host.mcpApps(caller.person);
    const target = at > 0 ? apps.find((a) => a.slug === name.slice(0, at)) : undefined;
    const tool = name.slice(at + 1);
    if (target === undefined || tool === "" || name.length > MAX_TOOL_NAME)
      return rpcError(id, -32602, `Unknown tool: ${name}`);
    try {
      const arguments_ = params["arguments"];
      const answer = (await this.#ask(
        target,
        caller,
        "tools/call",
        arguments_ === undefined ? { name: tool } : { name: tool, arguments: arguments_ },
        tool,
      )) as Record<string, unknown>;
      await this.#record(caller, "mcp.call", { tool: name });
      return { ...answer, id };
    } catch (error) {
      return rpcError(
        id,
        -32603,
        `The app ${target.slug} could not answer: ${error instanceof Error ? error.message : "error"}`,
      );
    }
  }

  /** The four tools of the views: show, open, the view's file, and a view's call. */
  async #viewTool(
    name: string,
    params: Record<string, unknown>,
    caller: Caller,
  ): Promise<ToolResult> {
    const fail = (text: string): ToolResult => ({
      content: [{ type: "text", text }],
      isError: true,
    });
    if (name === CALL_TOOL.name) {
      const args = (params["arguments"] ?? {}) as Record<string, unknown>;
      const app = typeof args["app"] === "string" ? args["app"] : "";
      const operation = typeof args["operation"] === "string" ? args["operation"] : "";
      if (!/^[a-z][a-zA-Z0-9-]*(\.[a-z][a-zA-Z0-9-]*){1,2}$/.test(operation))
        return fail("UNKNOWN_TOOL: not an operation name.");
      return this.#bridged(
        {
          call: `${app}.${operation}`,
          app,
          tool: operation.replaceAll(".", "_"),
          access: "read",
          summary: "",
          description: "",
          signature: "",
        },
        args["input"] ?? {},
        caller,
      );
    }
    const found = await this.#view(caller, params["arguments"]);
    if (!found.ok) return fail(`UNKNOWN_VIEW: ${found.reason}`);
    if (name === SHOW_TOOL.name || name === OPEN_TOOL.name) {
      const kind = name === SHOW_TOOL.name ? "card" : "panel";
      if (found.view.kind !== kind)
        return fail(
          `${found.view.name} is a ${found.view.kind}: use ${found.view.kind === "card" ? SHOW_TOOL.name : OPEN_TOOL.name}.`,
        );
      return shownResult(kind, found.app.slug, found.view, found.params);
    }
    if (name === VIEW_SOURCE_TOOL.name) {
      const file = await this.door.assets?.file(found.app.digest, viewFile(found.view.name));
      if (file === null || file === undefined) return fail("UNKNOWN_VIEW: the file is missing.");
      return {
        content: [{ type: "text", text: "Loaded." }],
        structuredContent: { html: new TextDecoder().decode(file) },
      };
    }
    return fail(`Unknown tool: ${name}`);
  }

  /** One call of a script: the app's tool result, or its refusal as a tool error with a code. */
  async #bridged(operation: Operation, input: unknown, caller: Caller): Promise<ToolResult> {
    const apps = await this.host.mcpApps(caller.person);
    const target = apps.find((a) => a.slug === operation.app);
    const fail = (code: string, message: string): ToolResult => ({
      content: [{ type: "text", text: `${code}: ${message}` }],
      structuredContent: { error: { code, message } },
      isError: true,
    });
    if (target === undefined) return fail("UNKNOWN_TOOL", `No app ${operation.app} for you.`);
    try {
      const answer = (await this.#ask(
        target,
        caller,
        "tools/call",
        { name: operation.tool, arguments: input ?? {} },
        operation.tool,
      )) as { result?: ToolResult; error?: { code?: number; message?: string } };
      if (answer.result !== undefined) return answer.result;
      const code = answer.error?.code === -32602 ? "UNKNOWN_TOOL" : "ERROR";
      return fail(code, answer.error?.message ?? "The call failed.");
    } catch (error) {
      return fail("UNAVAILABLE", error instanceof Error ? error.message : "The call failed.");
    }
  }
}

/**
 * The session an app sees for a connection: a ticket names one by `ses_` id, and the connection's
 * own id (`mcg_`) has the same ULID, so the audit of an app tells its calls apart from a browser's.
 */
/** How many calls of a script one log line names. */
const MAX_LOGGED_CALLS = 20;

const sessionOf = (grant: string): string => `ses_${grant.slice("mcg_".length)}`;

interface Caller {
  person: string;
  /** The grant's id: the session the app sees for this person. */
  session: string;
  assurance: Assurance;
}

/** Where a client's address leads, as the consent screen says it: a name anyone may take. */
function destination(uri: string): string {
  const a = addressOf(uri);
  if (a?.scheme === "https") return a.host;
  return a === null || a.scheme === "http" ? "an app on this computer" : `an app (${a.scheme}://)`;
}

/** The CSP `form-action` sources a consent form needs: where the client's addresses are. */
function formTargets(redirectUris: string[]): string {
  const sources = new Set<string>();
  for (const uri of redirectUris) {
    const a = addressOf(uri);
    if (a === null) continue;
    if (a.scheme === "https")
      sources.add(`https://${a.host}${a.port === null ? "" : `:${a.port}`}`);
    else if (a.scheme === "http") sources.add(`http://${a.host}:*`);
    else sources.add(`${a.scheme}:`);
  }
  return [...sources].join(" ");
}

/** Reads a client's metadata document (CIMD) from its `https` address, public hosts only. */
async function readDocument(url: string): Promise<unknown> {
  const a = addressOf(url);
  if (a === null || a.scheme !== "https" || a.rest === "" || a.rest === "/")
    throw new Error("not an https address with a path");
  // A Worker's fetch reaches the public Internet only; a literal address or `localhost` is no client.
  if (a.host === "localhost" || /^[\d.]+$/.test(a.host) || a.host.startsWith("["))
    throw new Error("not a public name");
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    redirect: "manual", // Workers refuse "error"; a 3xx comes back as is and the status check below refuses it
    signal: AbortSignal.timeout(5000),
  });
  if (response.status !== 200) throw new Error(`status ${response.status}`);
  const text = await response.text();
  if (text.length > DOCUMENT_BYTES) throw new Error("too large");
  return JSON.parse(text) as unknown;
}

/** Drops the slashes at the end of a string, in one pass (no regular expression on input we do not control). */
function trimSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(0, end);
}
