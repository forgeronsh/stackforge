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
import {
  APP_COOKIE,
  LABEL,
  NO_STORE,
  SIGN_IN,
  cookie,
  json,
  redirect,
  safeReturn,
  sameOrigin,
} from "./http.ts";
import { ACCOUNT, accountService, type AccountDoor } from "./account.ts";
import type { ControlObject } from "./control.ts";
import { signIn, type SignInDoor } from "./sign-in.ts";

export { APP_COOKIE, ORG_COOKIE, type PlatformMail } from "./http.ts";

/** The label of an Organization's hub: `hub.<org>.<domain>`. */
const HUB = "hub";

export interface Door extends SignInDoor, Partial<Omit<AccountDoor, "mail">> {
  /** The control plane: where present, an Organization it does not list answers 404. */
  control?(): DurableObjectStub<ControlObject>;
  appHost(name: string): DurableObjectStub<AppHostObject>;
  /** The code of an installed app: the bundle `digest` names, `null` before any install. */
  code(org: string, app: string, digest: string | null): AppCode | Promise<AppCode>;
  capability(props: CapabilityProps): unknown;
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
  const hostname = url.hostname.toLowerCase();
  // The developer accounts of Forgeron Cloud, outside every Organization.
  if (hostname === `${ACCOUNT}.${door.domain}` && door.accounts)
    return accountService(request, url, {
      accounts: door.accounts,
      ...(door.control ? { control: door.control } : {}),
      ...(door.deploys ? { deploys: door.deploys } : {}),
      mail: door.mail,
    });
  const address = addressOf(hostname, door.domain);
  if (!address) return json(404, "NOT_FOUND", "Nothing is served at this address.");
  // An Organization answers only while the control plane lists it: deleted, it is gone.
  if (door.control && !(await door.control().exists(address.org)))
    return json(404, "NOT_FOUND", "No such Organization.");
  const org = door.orgHost(address.org);

  if (address.label === SIGN_IN) return signIn(request, url, door, address.org);
  // The hub (P2-15 builds it): until then, the sign-in address, where a person sees who they are.
  if (address.label === HUB)
    return redirect(`https://${SIGN_IN}.${address.org}.${door.domain}/`, NO_STORE);
  const installed = await org.appAt(address.label);
  if (!installed) return json(404, "NOT_FOUND", "No such app in this Organization.");

  if (url.pathname === "/_sf/sign-out") {
    // Signing out from an app ends the Organization session, so every app's.
    if (request.method !== "POST" || !sameOrigin(request, url))
      return json(405, "METHOD_NOT_ALLOWED", "Sign out with a POST from this address.");
    const token = cookie(request, APP_COOKIE);
    if (token !== undefined) await org.signOutFromApp(token, installed.app);
    return redirect(
      `https://${SIGN_IN}.${address.org}.${door.domain}/signed-out`,
      {
        "cache-control": "no-store",
        "set-cookie": `${APP_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0`,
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
      "set-cookie": `${APP_COOKIE}=${traded.token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
    });
  }

  const token = cookie(request, APP_COOKIE);
  const resolved = token === undefined ? null : await org.resolve(token, installed.app);
  if (!resolved?.ok) {
    const there = new URL(`https://${SIGN_IN}.${address.org}.${door.domain}/`);
    there.searchParams.set("app", address.label);
    there.searchParams.set("return", `${url.pathname}${url.search}`);
    // A page is sent to sign in; an API call is told why.
    const page =
      request.method === "GET" && (request.headers.get("accept") ?? "").includes("text/html");
    return page
      ? redirect(there.toString(), { "cache-control": "no-store" })
      : json(401, "UNAUTHENTICATED", "Sign in to use this app.", {
          "x-stackforge-sign-in": there.toString(),
        });
  }

  const hostName = `${address.org}/${installed.app}`;
  return dispatch({
    request: new Request(request, { headers: withoutPlatformCookies(request) }),
    host: door.appHost(hostName),
    hostName,
    capability: door.capability,
    code: await door.code(address.org, installed.app, installed.digest),
    person: resolved.person,
  });
}
