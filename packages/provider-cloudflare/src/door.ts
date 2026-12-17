/**
 * The front door of Forgeron Cloud (C10): every request of an Organization comes through here.
 * The address says which Organization and which app (`<app>.<org>.<domain>`; `sign-in.<org>`
 * is the sign-in's own). A person is let in by an app session in that app's own cookie, made by
 * the handshake: the app's address sends the browser to the sign-in address, which holds the
 * Organization session and answers with a one-time code; the app's address trades it for its
 * cookie. The app never sees a cookie of the platform, nor a header it did not get from here.
 */
import { dispatch } from "./dispatch.ts";
import type { AppCode, AppHostObject, CapabilityProps } from "./hosts.ts";
import type { OrgHostObject } from "./org.ts";

/** The cookie of an app session: host-only, so each app address has its own. */
export const APP_COOKIE = "__Host-sf_session";
/** The cookie of the Organization session, on the sign-in address only. */
export const ORG_COOKIE = "__Host-sf_org";

const SIGN_IN = "sign-in";
const LABEL = /^[a-z][a-z0-9-]{0,38}$/;

export interface Door {
  /** The domain under which every Organization has its addresses (`forgeron.example`). */
  domain: string;
  orgHost(org: string): DurableObjectStub<OrgHostObject>;
  appHost(name: string): DurableObjectStub<AppHostObject>;
  /** The code of an installed app. */
  code(org: string, app: string): AppCode | Promise<AppCode>;
  capability(props: CapabilityProps): unknown;
}

const json = (status: number, code: string, message: string, headers: HeadersInit = {}) =>
  Response.json({ ok: false, error: { code, message } }, { status, headers });

function cookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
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

/** A path of the same address to go back to: never another site. */
const safeReturn = (value: string | null): string =>
  value !== null && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")
    ? value
    : "/";

const redirect = (location: string, headers: HeadersInit = {}) =>
  new Response(null, { status: 302, headers: { location, ...headers } });

/** Reads `<label>.<org>.<domain>`; `null` for any other address. */
function addressOf(host: string, domain: string): { label: string; org: string } | null {
  const suffix = `.${domain}`;
  if (!host.endsWith(suffix)) return null;
  const parts = host.slice(0, -suffix.length).split(".");
  if (parts.length !== 2) return null;
  const [label = "", org = ""] = parts;
  return LABEL.test(label) && LABEL.test(org) ? { label, org } : null;
}

export async function frontDoor(request: Request, door: Door): Promise<Response> {
  const url = new URL(request.url);
  const address = addressOf(url.hostname.toLowerCase(), door.domain);
  if (!address) return json(404, "NOT_FOUND", "Nothing is served at this address.");
  const org = door.orgHost(address.org);

  if (address.label === SIGN_IN) {
    // The handshake's first half: the Organization session gives a code for one app.
    if (url.pathname !== "/_sf/handoff") return json(404, "NOT_FOUND", "Nothing here yet.");
    const slug = url.searchParams.get("app") ?? "";
    const installed = LABEL.test(slug) ? await org.appAt(slug) : null;
    if (!installed) return json(404, "NOT_FOUND", "No such app in this Organization.");
    const token = cookie(request, ORG_COOKIE);
    const handed = token === undefined ? null : await org.handoff(token, installed.app);
    // Signing in (passkey, mail code, company sign-in) is the sign-in page's work (P2-17).
    if (!handed?.ok) return json(401, "UNAUTHENTICATED", "Sign in to this Organization first.");
    const back = new URL(`https://${slug}.${address.org}.${door.domain}/_sf/session`);
    back.searchParams.set("code", handed.code);
    back.searchParams.set("return", safeReturn(url.searchParams.get("return")));
    return redirect(back.toString(), { "cache-control": "no-store" });
  }

  const installed = await org.appAt(address.label);
  if (!installed) return json(404, "NOT_FOUND", "No such app in this Organization.");

  if (url.pathname === "/_sf/session") {
    // The handshake's second half: the code becomes this app's cookie.
    const traded = await org.exchange(url.searchParams.get("code") ?? "", installed.app);
    if (!traded.ok) return json(401, "UNAUTHENTICATED", "This sign-in link is used or too old.");
    const maxAge = Math.max(0, traded.expires - Math.floor(Date.now() / 1000));
    return redirect(safeReturn(url.searchParams.get("return")), {
      "cache-control": "no-store",
      "set-cookie": `${APP_COOKIE}=${traded.token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
    });
  }

  const token = cookie(request, APP_COOKIE);
  const resolved = token === undefined ? null : await org.resolve(token, installed.app);
  if (!resolved?.ok) {
    const signIn = new URL(`https://${SIGN_IN}.${address.org}.${door.domain}/_sf/handoff`);
    signIn.searchParams.set("app", address.label);
    signIn.searchParams.set("return", `${url.pathname}${url.search}`);
    // A page is sent to sign in; an API call is told why.
    const page =
      request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
    return page
      ? redirect(signIn.toString(), { "cache-control": "no-store" })
      : json(401, "UNAUTHENTICATED", "Sign in to use this app.", {
          "x-stackforge-sign-in": signIn.toString(),
        });
  }

  const hostName = `${address.org}/${installed.app}`;
  return dispatch({
    request: new Request(request, { headers: withoutPlatformCookies(request) }),
    host: door.appHost(hostName),
    hostName,
    capability: door.capability,
    code: await door.code(address.org, installed.app),
    person: resolved.person,
  });
}
