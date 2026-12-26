/**
 * The front door of Forgeron Cloud (C10): every request of an Organization comes through here.
 * The address says which Organization and which app (`<app>-<org>.<domain>`; `<org>.<domain>`
 * is the sign-in's own, see address.ts), or is a domain of the Organization's (own-domains.ts).
 * A person is let in by an app session in that app's own cookie, made by the handshake: the app's
 * address sends the browser to the sign-in address, which holds the Organization session and
 * answers with a one-time code; the app's address trades it for its cookie. The app never sees a cookie of the platform, nor a header it did not get from here.
 */
import { RESERVED_PAGE_PATHS } from "@stackforge/contracts/manifest";
import { REALTIME_PATH } from "@stackforge/contracts/realtime";
import {
  AGENT_PATH,
  CONNECT_PATH,
  COMPANY_PATH,
  MACHINE_TOKEN_PATH,
  PASS_BODY_MAX,
  PASS_SECONDS,
  SCIM_BODY_MAX,
  SCIM_PATH,
  ScimRefusal,
  CONNECTED_PATH,
  PUSH_PATH,
  WEBHOOK_BYTES,
  WEBHOOKS_PATH,
  bearerKey,
  isMachineKey,
} from "@stackforge/host-core";
import { pauseText } from "@stackforge/host-core/install";

import {
  APPROVE_PATH,
  addressOf,
  consoleOrigin,
  mainPlace,
  ofPlatform,
  orgOrigin,
  type Place,
} from "./address.ts";
import { REALTIME_PERSON_HEADER } from "./realtime.ts";
import { serveAsset, servePublicPage, type AssetReader } from "./assets.ts";
import { ORG_ICON_PATH, iconResponse } from "./icon.ts";
import { guestDoor, guestToken } from "./guest-door.ts";
import { hubAnswer, isHubPath } from "./hub.ts";
import { isMcpPath, mcpService } from "./mcp.ts";
import { PAUSED_RETRY_SECONDS, dispatch, nothingOpen, pausedAnswer } from "./dispatch.ts";
import type { AppCode, AppHostObject, CapabilityProps } from "./hosts.ts";
import {
  appCookie,
  cookie,
  NO_STORE,
  fromOwnPages,
  html,
  json,
  ownCookies,
  redirect,
  safeReturn,
  sameOrigin,
} from "./http.ts";
import { accountService, type AccountDoor } from "./account.ts";
import type { ControlObject } from "./control.ts";
import type { InstalledApp, Resolution } from "./org.ts";
import { pausedPage } from "./sign-in-page.tsx";
import { placeOfDomain } from "./own-domains.ts";
import { signIn, type SignInDoor } from "./sign-in.ts";
import { FILE_URL_PATH, openFileUrl, serveFileUrl } from "./file-url.ts";

export { APP_COOKIE, ORG_COOKIE, type PlatformMail } from "./http.ts";

export interface Door
  extends SignInDoor, Partial<Omit<AccountDoor, "domain" | "mail" | "orgHost">> {
  /**
   * The control plane: where present, an Organization or an instance it does not list answers
   * 404. Without it, each address is an Organization of its own.
   */
  control?(): DurableObjectStub<ControlObject>;
  appHost(name: string): DurableObjectStub<AppHostObject>;
  /** The code of an installed app: the bundle `digest` names, `null` before any install. */
  code(org: string, app: string, digest: string | null): AppCode | Promise<AppCode>;
  capability(props: CapabilityProps): unknown;
  /** Keeps the platform running once the answer left (`ctx.waitUntil`). */
  later(work: Promise<unknown>): void;
  /** How often the session of an answer still being sent is read again, in ms (the tests). */
  againEvery?: number;
  /** The pages and public files of installed versions, where they are kept. */
  assets?: AssetReader;
  /** Serves the addresses `blob.url` hands out: the platform's secret and the files' bucket. */
  files?: { secret: string; bucket: R2Bucket };
}

/** The request's cookies, without the platform's own. */
function withoutPlatformCookies(request: Request): Headers {
  const headers = new Headers(request.headers);
  const kept = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((p) => p.trim())
    .filter((p) => p !== "" && !p.startsWith("__Host-sf_"));
  if (kept.length > 0) headers.set("cookie", kept.join("; "));
  else headers.delete("cookie");
  return headers;
}

/**
 * How long an Organization the control plane listed is taken as listed without asking again. The
 * control plane is one object for every Organization, so asking it on each request is a hop for
 * nothing; a deleted Organization goes on answering for this long, in each isolate.
 */
const LISTED_FOR_MS = 15_000;
const listed = new Map<string, { place: Place; until: number }>();

/** What the instance at the label `address` goes by, `null` when none answers there. */
export async function placeAt(door: Door, address: string): Promise<Place | null> {
  if (door.control === undefined) return mainPlace(address);
  const now = Date.now();
  const known = listed.get(address);
  if (known !== undefined && known.until > now) return known.place;
  const place = await door.control().place(address);
  if (place !== null) {
    if (listed.size > 1000) listed.clear();
    listed.set(address, { place, until: now + LISTED_FOR_MS });
  } else listed.delete(address);
  return place;
}

export async function frontDoor(request: Request, door: Door): Promise<Response> {
  const url = new URL(request.url);
  const hostname = url.hostname.toLowerCase();
  const address = addressOf(hostname, door) ?? ({ kind: "domain" } as const);
  // The developer accounts of Forgeron Cloud, outside every Organization.
  if (address.kind === "console") {
    if (!door.accounts) return json(404, "NOT_FOUND", "Nothing is served at this address.");
    return accountService(request, url, {
      domain: door.domain,
      accounts: door.accounts,
      ...(door.control ? { control: door.control } : {}),
      ...(door.deploys ? { deploys: door.deploys } : {}),
      ...(door.operatorToken === undefined ? {} : { operatorToken: door.operatorToken }),
      orgHost: door.orgHost,
      mail: door.mail,
    });
  }
  if (address.kind === "apex")
    return redirect(consoleOrigin(door), { "cache-control": "no-store" });
  // A domain of an Organization's own (own-domains.ts), or a name that is nobody's.
  const place =
    address.kind === "domain"
      ? door.control === undefined || ofPlatform(hostname, door)
        ? null
        : await placeOfDomain(door.control(), hostname)
      : // An Organization answers only while the control plane lists it: deleted, it is gone.
        await placeAt(door, address.org);
  if (place === null)
    return json(
      404,
      "NOT_FOUND",
      address.kind === "domain" ? "Nothing is served at this address." : "No such Organization.",
    );
  if (address.kind === "domain" && url.protocol === "http:") {
    const secure = new URL(url);
    secure.protocol = "https:";
    return redirect(secure.toString(), { "cache-control": "no-store" }, 308);
  }
  if (address.kind === "moved") return movedAnswer(request, url, address.hostname);
  const org = door.orgHost(place.storage);

  // The Organization's own icon, for its tabs: before any session is asked for, so that the
  // signed-out pages have it too.
  const reads = request.method === "GET" || request.method === "HEAD";
  if (url.pathname === ORG_ICON_PATH && reads)
    return iconResponse(door.control ? await door.control().iconOf(place.organization) : null);
  // A browser asks for /favicon.* on its own, signed out too: nobody has an app's own file
  // to show yet, so the Organization's icon answers (signed in, the app's file comes first).
  if (
    FAVICON.test(url.pathname) &&
    reads &&
    !(request.headers.get("cookie") ?? "").includes("__Host-sf_")
  )
    return iconResponse(door.control ? await door.control().iconOf(place.organization) : null);

  if (address.kind === "org") {
    // An agent calls from the Organization's network (agents.ts); it gives a token, no cookie.
    if (url.pathname === AGENT_PATH) return org.fetch(request);
    // The company's directory keeps the members; it gives a token, no cookie.
    if (url.pathname === SCIM_PATH || url.pathname.startsWith(`${SCIM_PATH}/`))
      return directoryService(request, url, org);
    // A program shows what the service it runs on says of it; no cookie counts.
    if (url.pathname === MACHINE_TOKEN_PATH) return machinePass(request, url, org);
    // The MCP address of the Organization: its tools, and the OAuth that opens them.
    if (isMcpPath(url.pathname))
      return mcpService(
        request,
        url,
        {
          domain: door.domain,
          orgHost: door.orgHost,
          appHost: door.appHost,
          code: door.code,
          capability: door.capability,
          later: door.later,
          ...(door.assets ? { assets: door.assets } : {}),
          nameOf: async (name) => (door.control ? await door.control().nameOf(name) : null),
        },
        place,
      );
    // Apps cleared for the Organization's own address answer there, around the sign-in's own
    // paths: the hub at the root, Administration under /admin.
    if (!signInPath(url)) {
      const routed = await org.routePath(url.pathname, request.headers.get("cookie"));
      // The Organization's default app: its address opens it, through the sign-in handshake.
      if (url.pathname === "/" && (request.method === "GET" || request.method === "HEAD")) {
        const { chosen, root } = routed;
        if (chosen !== null && chosen !== root?.installed.slug) {
          const to = new URL(`${orgOrigin(address.org, door.domain)}/`);
          to.searchParams.set("app", chosen);
          to.searchParams.set("return", "/");
          return redirect(to.toString(), { "cache-control": "no-store" });
        }
      }
      if (routed.found !== null)
        return app(
          request,
          url,
          door,
          place,
          routed.found.installed,
          routed.found.base,
          routed.resolved,
        );
    }
    return signIn(request, url, door, place);
  }
  if (address.kind === "public") return publicApp(request, url, door, place, address.app);
  const key = bearerKey(request.headers.get("authorization"));
  if (key !== null) {
    const slug =
      address.kind === "domain"
        ? (await org.routeDomain(hostname, null)).installed?.slug
        : address.app;
    if (slug === undefined) return json(404, "NOT_FOUND", "No such app in this Organization.");
    return machineCall(request, url, door, place, slug, key);
  }
  const cookies = request.headers.get("cookie");
  const routed =
    address.kind === "domain"
      ? await org.routeDomain(hostname, cookies)
      : await org.routeApp(address.app, cookies);
  const installed = routed.installed;
  if (!installed) return json(404, "NOT_FOUND", "No such app in this Organization.");
  // An app that opens at the Organization's address has that address alone: the same pages there.
  const moved = installed.paths.includes("/") ? "" : installed.paths[0];
  if (moved !== undefined && (request.method === "GET" || request.method === "HEAD"))
    return redirect(
      `${orgOrigin(place.address, door.domain)}${moved}${url.pathname}${url.search}`,
      { "cache-control": "no-store" },
    );
  // Its people are at one address: a page opened at another leads there. What a page or another
  // service calls stays where it was asked, and works there too.
  const { domain } = installed;
  const elsewhere = domain !== undefined && domain !== hostname;
  if (elsewhere && opensPage(request) && !url.pathname.startsWith("/_sf/"))
    return redirect(`https://${domain}${url.pathname}${url.search}`, {
      "cache-control": "no-store",
    });
  return app(request, url, door, place, installed, "", routed.resolved);
}

/**
 * An Organization's address of before: a page leads to the same page at the new address. A call
 * is refused rather than sent on, for its session and its body would not follow; so are the MCP
 * address and its OAuth, whose tokens name the address they were made for.
 */
function movedAnswer(request: Request, url: URL, hostname: string): Response {
  const to = new URL(url);
  to.hostname = hostname;
  const page = request.method === "GET" || request.method === "HEAD";
  if (page && !isMcpPath(url.pathname))
    return redirect(to.toString(), { "cache-control": "no-store" });
  return json(410, "MOVED", `This address moved: use ${to.origin}${to.pathname} instead.`, {
    "cache-control": "no-store",
  });
}

/** Whether a browser asks for a page, rather than a page or a program for its data. */
const opensPage = (request: Request) =>
  request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");

/** What a request carries, to send it on at another URL. */
const requestInit = (request: Request): RequestInit => ({
  method: request.method,
  body: request.body,
  redirect: "manual",
});

/** The paths of `<org>.<domain>` that are the sign-in's, never an app's. */
const SIGN_IN_PATHS = new Set([
  "/signed-out",
  APPROVE_PATH,
  "/invite",
  "/code",
  "/verify",
  "/sign-out",
  "/forgeron/start",
  "/forgeron/callback",
  "/company/start",
  COMPANY_PATH,
  CONNECTED_PATH,
  PUSH_PATH,
]);

/** The body of a request, read no further than just past `most` bytes. */
async function bodyUpTo(request: Request, most: number): Promise<Uint8Array> {
  const pieces: Uint8Array[] = [];
  let size = 0;
  if (request.body !== null)
    for await (const piece of request.body as ReadableStream<Uint8Array>) {
      pieces.push(piece);
      size += piece.length;
      if (size > most) break;
    }
  const body = new Uint8Array(size);
  let at = 0;
  for (const piece of pieces) {
    body.set(piece, at);
    at += piece.length;
  }
  return body;
}

/** Gives a machine a key of one hour for a token it trusts (RFC 6749 section 4.4, RFC 7523). */
async function machinePass(
  request: Request,
  url: URL,
  org: ReturnType<Door["orgHost"]>,
): Promise<Response> {
  const answer = (status: number, body: object) =>
    Response.json(body, { status, headers: NO_STORE });
  const refused = (status: number, error: string, description: string) =>
    answer(status, { error, error_description: description });
  if (request.method !== "POST") return refused(405, "invalid_request", "POST a form.");
  const body = await bodyUpTo(request, PASS_BODY_MAX);
  if (body.length > PASS_BODY_MAX)
    return refused(413, "invalid_request", "The request is too big.");
  const form = new URLSearchParams(new TextDecoder().decode(body));
  if ((form.get("grant_type") ?? "client_credentials") !== "client_credentials")
    return refused(400, "unsupported_grant_type", "Only client_credentials.");
  const [machine, token] = [form.get("client_id"), form.get("client_assertion")];
  if (!machine || !token)
    return refused(400, "invalid_request", "Give client_id, the machine, and client_assertion.");
  const given = await org.machinePass(machine, token, url.origin);
  if ("key" in given)
    return answer(200, { access_token: given.key, token_type: "Bearer", expires_in: PASS_SECONDS });
  return given.later
    ? refused(503, "temporarily_unavailable", given.refused)
    : refused(401, "invalid_client", given.refused);
}

/** Answers the company's directory (SCIM 2.0). */
async function directoryService(
  request: Request,
  url: URL,
  org: ReturnType<Door["orgHost"]>,
): Promise<Response> {
  const [, token] = /^Bearer +(\S+)$/i.exec(request.headers.get("authorization") ?? "") ?? [];
  const refused = (status: number, detail: string, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(new ScimRefusal(status, null, detail).reply().body), {
      status,
      headers: { ...SCIM_HEADERS, ...headers },
    });
  const nobody = () =>
    refused(401, "This is not the token of this Organization's directory.", {
      "www-authenticate": "Bearer",
    });
  if (token === undefined) return nobody();
  const body = await bodyUpTo(request, SCIM_BODY_MAX);
  if (body.length > SCIM_BODY_MAX) return refused(413, "The request is too big.");
  const answer = await org.directoryAsks(token, {
    method: request.method,
    path: url.pathname.slice(SCIM_PATH.length),
    search: url.search,
    body: new TextDecoder().decode(body),
    base: `${url.origin}${SCIM_PATH}`,
  });
  if (answer === null) return nobody();
  return new Response(answer.body, { status: answer.status, headers: SCIM_HEADERS });
}

const SCIM_HEADERS = { "content-type": "application/scim+json", "cache-control": "no-store" };

/** The paths a browser asks for a tab icon at, when the page names none. */
const FAVICON = /^\/favicon\.(?:ico|png|svg)$/;

function signInPath(url: URL): boolean {
  if (SIGN_IN_PATHS.has(url.pathname) || /^\/(?:passkey|approve|_sf\/push)\//.test(url.pathname))
    return true;
  // The handshake's first half: `/?app=<slug>` hands a code to an app.
  return url.pathname === "/" && url.searchParams.has("app");
}

/** Where a visitor's browser gives the proof of work of an action. */
const PROOF_HEADER = "x-stackforge-proof";

/** Where a page gives the secret of the link that led to it. */
const LINK_HEADER = "x-stackforge-link";

/** What a visitor may send at most. */
const VISITOR_BYTES = 1 << 20;

/** The apps read a moment ago for a public address: no visitor makes the Org Host work. */
const opened = new Map<string, { installed: PublicApp | null; until: number }>();

/** An app that has a public address, and the sites that may show its `embed` pages in a frame. */
type PublicApp = InstalledApp & { sites: string[] };

async function openedApp(door: Door, place: Place, slug: string): Promise<PublicApp | null> {
  const key = `${place.storage}/${slug}`;
  const now = Date.now();
  const known = opened.get(key);
  if (known !== undefined && known.until > now) return known.installed;
  const found = await door.orgHost(place.storage).appAt(slug);
  const live = found !== null && (found.digest !== null || found.paused !== undefined);
  const open = live && found.open.length + found.guests.length > 0;
  // An admin may have closed it. Its pages are served from here, so the host is asked now.
  const own = open && (await door.appHost(`${place.storage}/${found.app}`).publicAddress());
  const closed = own !== false && own.closed;
  const embeds = open && [...found.open, ...found.guests].some((t) => t.startsWith("embed:/"));
  const installed = own && !closed ? { ...found, sites: embeds ? own.sites : [] } : null;
  if (opened.size > 1000) opened.clear();
  // Opened again, it answers at once.
  if (!closed) opened.set(key, { installed, until: now + LISTED_FOR_MS });
  return installed;
}

/**
 * A request at the public address of an app, for whoever asks. The one session there is that of
 * a guest of the app (guest-door.ts), which another site's page cannot use. Only what the live
 * version opens answers; the app checks it too, by who the ticket is for.
 */
async function publicApp(
  request: Request,
  url: URL,
  door: Door,
  place: Place,
  slug: string,
): Promise<Response> {
  const installed = await openedApp(door, place, slug);
  if (installed === null) return nothingOpen();
  if (installed.paused !== undefined) return pausedAnswer("This app is paused: try again later.");
  const { pathname } = url;
  const { digest, open, guests, sites } = installed;
  const hostName = `${place.storage}/${installed.app}`;
  const signing = await guestDoor(request, url, {
    app: slug,
    host: door.appHost(hostName),
    targets: guests,
    sites,
    mail: (message) => door.mail(place.address, message),
    later: door.later,
  });
  if (signing !== null) return signing;
  const opens = [...open, ...guests];
  const page = await servePublicPage(request, pathname, digest, opens, door.assets, sites);
  if (page !== null) return page;
  const reserved = RESERVED_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (reserved && !opens.some((name) => pathname === `/api/${name}`)) return nothingOpen();
  const guest = guests.length === 0 ? undefined : guestToken(request);
  if (guest !== undefined && !fromOwnPages(request, url))
    return json(403, "FORBIDDEN", "Not from this address.", NO_STORE);
  let body: Uint8Array | null = null;
  if (request.body !== null) {
    body = await bodyUpTo(request, VISITOR_BYTES);
    if (body.length > VISITOR_BYTES)
      return json(413, "TOO_LARGE", "A visitor sends 1 MiB at most.", NO_STORE);
  }
  const headers = withoutPlatformCookies(request);
  const given = headers.get(PROOF_HEADER);
  headers.delete(PROOF_HEADER);
  const link = headers.get(LINK_HEADER);
  headers.delete(LINK_HEADER);
  const called = reserved ? pathname.slice("/api/".length) : null;
  const proof = called !== null &&
    open.includes(called) &&
    request.method === "POST" && { action: called, given };
  return ownCookies(
    await dispatch({
      request: new Request(url, {
        method: request.method,
        headers,
        body: body as Uint8Array<ArrayBuffer> | null,
        redirect: "manual",
      }),
      host: door.appHost(hostName),
      hostName,
      address: place.address,
      capability: door.capability,
      code: door.code(place.storage, installed.app, installed.digest),
      // Cloudflare writes it, whatever the client sent; without it, all are one visitor.
      person: {
        visitor: request.headers.get("cf-connecting-ip") ?? "",
        ...(guest === undefined ? {} : { guest }),
        ...(link === null ? {} : { link }),
        ...(proof && { proof }),
      },
      later: door.later,
    }),
  );
}

/** What a machine calls of an app: its actions and its own routes, not what is made for people. */
const forMachines = (pathname: string) =>
  pathname.startsWith("/api/") ||
  !RESERVED_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));

/**
 * A request that carries the key of a machine, at an app's own address: no cookie counts, and the
 * app gets the machine's name and levels, never its key.
 */
async function machineCall(
  request: Request,
  url: URL,
  door: Door,
  place: Place,
  slug: string,
  key: string,
): Promise<Response> {
  const wrong = () =>
    json(401, "UNAUTHENTICATED", "This key opens nothing here: it is wrong, ended or expired.", {
      ...NO_STORE,
      "www-authenticate": "Bearer",
    });
  // A mistyped key is known without asking the Organization.
  if (!isMachineKey(key)) return wrong();
  const org = door.orgHost(place.storage);
  const { installed, machine } = await org.routeMachine(slug, key);
  if (installed === null)
    return json(404, "NOT_FOUND", "No such app in this Organization.", NO_STORE);
  if (machine === null) return wrong();
  if (machine.levels.length === 0)
    return json(403, "FORBIDDEN", `The machine ${machine.name} was not given this app.`, NO_STORE);
  if (!forMachines(url.pathname))
    return json(404, "NOT_FOUND", "A machine calls /api and the app's own routes.", NO_STORE);
  if (installed.paused !== undefined)
    return pausedAnswer(pauseText(installed.paused, installed.app));
  const headers = withoutPlatformCookies(request);
  headers.delete("authorization");
  const hostName = `${place.storage}/${installed.app}`;
  return ownCookies(
    await dispatch({
      request: new Request(request, { headers }),
      host: door.appHost(hostName),
      hostName,
      address: place.address,
      capability: door.capability,
      code: door.code(place.storage, installed.app, installed.digest),
      person: machine,
      later: door.later,
      again: async () => door.orgHost(place.storage).machineIn(key, installed.app),
      ...(door.againEvery === undefined ? {} : { againEvery: door.againEvery }),
    }),
  );
}

/**
 * A request to an installed app: at its own address, or at the Organization's under `base`
 * (`""` at the root, `/admin`). The app sees its own paths, the base taken off; on the
 * Organization's address each app there has its own cookie.
 */
async function app(
  request: Request,
  full: URL,
  door: Door,
  place: Place,
  installed: InstalledApp,
  base = "",
  known?: Resolution | null,
): Promise<Response> {
  const org = door.orgHost(place.storage);
  if (base !== "" && full.pathname === base)
    return redirect(`${base}/${full.search}`, { "cache-control": "no-store" });
  const url = new URL(full);
  if (base !== "") url.pathname = full.pathname.slice(base.length);
  const sessionCookie = appCookie(base);
  if (url.pathname === "/_sf/sign-out") {
    // Signing out from an app ends the Organization session, so every app's.
    if (request.method !== "POST" || !sameOrigin(request, url))
      return json(405, "METHOD_NOT_ALLOWED", "Sign out with a POST from this address.");
    const token = cookie(request, sessionCookie);
    if (token !== undefined) await org.signOutFromApp(token, installed.app);
    return redirect(
      `${orgOrigin(place.address, door.domain)}/signed-out`,
      {
        "cache-control": "no-store",
        "set-cookie": `${sessionCookie}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
      },
      303,
    );
  }

  if (url.pathname === "/_sf/session") {
    // The handshake's second half: the code becomes this app's cookie.
    const traded = await org.exchange(url.searchParams.get("code") ?? "", installed.app);
    if (!traded.ok) return json(401, "UNAUTHENTICATED", "This sign-in link is used or too old.");
    const maxAge = Math.max(0, traded.expires - Math.floor(Date.now() / 1000));
    return redirect(safeReturn(url.searchParams.get("return")), {
      "cache-control": "no-store",
      "set-cookie": `${sessionCookie}=${traded.token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
    });
  }

  // Paused, it answers nothing: without a session, only that.
  const { paused } = installed;
  const open = url.pathname.startsWith(FILE_URL_PATH) || url.pathname.startsWith(WEBHOOKS_PATH);
  if (paused !== undefined && open) return pausedAnswer("This app is paused: try again later.");

  // An address `blob.url` signed carries its own right: no session, just the token.
  if (url.pathname.startsWith(FILE_URL_PATH) && door.files !== undefined) {
    const claims = await openFileUrl(
      door.files.secret,
      url.pathname.slice(FILE_URL_PATH.length),
      Date.now(),
    );
    if (claims === null)
      return json(403, "FORBIDDEN", "This file address is wrong or has expired.");
    if (claims.m !== "UPLOAD") return serveFileUrl(request, claims, door.files.bucket);
    const host = door.appHost(`${place.storage}/${installed.app}`);
    return host.id.toString() === claims.h
      ? serveFileUrl(request, claims, door.files.bucket, host)
      : json(403, "FORBIDDEN", "This file address is another app's.");
  }

  // Another service posts here: no session either, its signature says who it is.
  if (url.pathname.startsWith(WEBHOOKS_PATH)) {
    const body = await bodyUpTo(request, WEBHOOK_BYTES);
    const { status, text } = await door
      .appHost(`${place.storage}/${installed.app}`)
      .webhook(url.pathname.slice(WEBHOOKS_PATH.length), {
        method: request.method,
        query: url.search.slice(1),
        headers: Object.fromEntries(request.headers),
        body,
      });
    return new Response(text, {
      status,
      headers: {
        ...NO_STORE,
        "content-type": "text/plain; charset=utf-8",
        // It can repeat what the caller wrote (`validationToken`).
        "x-content-type-options": "nosniff",
      },
    });
  }

  const token = cookie(request, sessionCookie);
  // The Org Host already read the session in the routing call; it is asked again only otherwise.
  const resolved =
    known !== undefined
      ? known
      : token === undefined
        ? null
        : await org.resolve(token, installed.app);
  if (!resolved?.ok) {
    const there = new URL(`${orgOrigin(place.address, door.domain)}/`);
    there.searchParams.set("app", installed.slug);
    there.searchParams.set("return", `${full.pathname}${full.search}`);
    // A page is sent to sign in; an API call is told why.
    return opensPage(request)
      ? redirect(there.toString(), { "cache-control": "no-store" })
      : json(401, "UNAUTHENTICATED", "Sign in to use this app.", {
          "x-stackforge-sign-in": there.toString(),
        });
  }

  // Before anything acts for the person.
  if (!fromOwnPages(request, full))
    return json(403, "FORBIDDEN", "Send this from the app's own pages.");

  if (paused !== undefined && !isHubPath(url.pathname)) {
    const text = pauseText(paused, installed.app);
    if (!(request.headers.get("accept") ?? "").includes("text/html")) return pausedAnswer(text);
    const nonce = crypto.randomUUID().replaceAll("-", "");
    return html(pausedPage(text, paused.since, place.address, nonce), nonce, {
      "retry-after": String(PAUSED_RETRY_SECONDS),
    });
  }

  // A person connects an account of their own to the app: off to the service, which sends them
  // back to the Organization's address, then here.
  if (url.pathname.startsWith(CONNECT_PATH)) {
    if (request.method !== "GET") return json(405, "METHOD_NOT_ALLOWED", "Open this with a GET.");
    const started = await org.startConnecting(
      installed.app,
      url.pathname.slice(CONNECT_PATH.length),
      resolved.person.id,
      `${full.origin}${base}${safeReturn(url.searchParams.get("return"))}`,
    );
    return started.ok
      ? redirect(started.url, { "cache-control": "no-store", "referrer-policy": "no-referrer" })
      : json(409, "NOT_CONNECTED", started.why);
  }

  // The app's realtime: the socket goes to its App Host, with who it is for (M03).
  if (url.pathname === REALTIME_PATH) {
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket")
      return json(426, "UPGRADE_REQUIRED", "Open this address as a WebSocket.");
    // Another site's page never opens a socket in a person's name.
    if (!sameOrigin(request, full))
      return json(403, "FORBIDDEN", "Open the socket from the app's own pages.");
    const p = resolved.person;
    return door.appHost(`${place.storage}/${installed.app}`).fetch(
      new Request(`https://app-host.internal${REALTIME_PATH}`, {
        headers: {
          upgrade: "websocket",
          [REALTIME_PERSON_HEADER]: JSON.stringify({
            id: p.id,
            levels: p.levels,
            session: p.session,
            assurance: p.assurance,
          }),
        },
      }),
    );
  }

  // What the shared bar and the hub read: the door's own answers, with this app's cookie.
  if (isHubPath(url.pathname))
    return hubAnswer(request, url, {
      org: place.address,
      domain: door.domain,
      host: org,
      appHost: (app) => door.appHost(`${place.storage}/${app}`),
      installed,
      person: resolved.person,
      name: async () => (door.control ? await door.control().nameOf(place.address) : null),
      assets: door.assets,
      ask: (target, asked) =>
        dispatch({
          request: asked,
          host: door.appHost(target.host),
          hostName: target.host,
          address: target.address,
          capability: door.capability,
          code: door.code(
            place.storage,
            target.host.slice(place.storage.length + 1),
            target.digest,
          ),
          person: target.person,
          later: door.later,
          run: { kind: "bridge", name: target.action },
        }),
    });

  // Its pages and public files, by the rules of the Local Runtime's front.
  const served = await serveAsset(request, url, installed.digest, door.assets, base);
  if (served !== null) return served;
  // An app without a favicon of its own shows the Organization's icon in the tab.
  if (FAVICON.test(url.pathname) && (request.method === "GET" || request.method === "HEAD")) {
    const icon = door.control ? await door.control().iconOf(place.organization) : null;
    if (icon !== null) return iconResponse(icon);
  }

  const hostName = `${place.storage}/${installed.app}`;
  const answer = await dispatch({
    request:
      base === ""
        ? new Request(request, { headers: withoutPlatformCookies(request) })
        : new Request(url, { ...requestInit(request), headers: withoutPlatformCookies(request) }),
    host: door.appHost(hostName),
    hostName,
    address: place.address,
    capability: door.capability,
    code: door.code(place.storage, installed.app, installed.digest),
    person: resolved.person,
    later: door.later,
    ...(token === undefined
      ? {}
      : {
          again: async () => {
            const now = await door.orgHost(place.storage).resolve(token, installed.app);
            return now.ok ? now.person : null;
          },
        }),
    ...(door.againEvery === undefined ? {} : { againEvery: door.againEvery }),
  });
  return ownCookies(answer);
}
