/**
 * The front door of Forgeron Cloud (C10): every request of an Organization comes through here.
 * The address says which Organization and which app (`<app>-<org>.<domain>`; `<org>.<domain>`
 * is the sign-in's own, see address.ts). A person is let in by an app session in that app's own cookie, made by
 * the handshake: the app's address sends the browser to the sign-in address, which holds the
 * Organization session and answers with a one-time code; the app's address trades it for its
 * cookie. The app never sees a cookie of the platform, nor a header it did not get from here.
 */
import { addressOf, orgOrigin } from "./address.ts";
import { serveAsset, type AssetReader } from "./assets.ts";
import { hubAnswer, isHubPath } from "./hub.ts";
import { dispatch } from "./dispatch.ts";
import type { AppCode, AppHostObject, CapabilityProps } from "./hosts.ts";
import { APP_COOKIE, cookie, json, redirect, safeReturn, sameOrigin } from "./http.ts";
import { accountService, type AccountDoor } from "./account.ts";
import type { ControlObject } from "./control.ts";
import type { InstalledApp } from "./org.ts";
import { signIn, type SignInDoor } from "./sign-in.ts";

export { APP_COOKIE, ORG_COOKIE, type PlatformMail } from "./http.ts";

export interface Door extends SignInDoor, Partial<Omit<AccountDoor, "mail" | "orgHost">> {
  /** The control plane: where present, an Organization it does not list answers 404. */
  control?(): DurableObjectStub<ControlObject>;
  appHost(name: string): DurableObjectStub<AppHostObject>;
  /** The code of an installed app: the bundle `digest` names, `null` before any install. */
  code(org: string, app: string, digest: string | null): AppCode | Promise<AppCode>;
  capability(props: CapabilityProps): unknown;
  /** The pages and public files of installed versions, where they are kept. */
  assets?: AssetReader;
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

export async function frontDoor(request: Request, door: Door): Promise<Response> {
  const url = new URL(request.url);
  const hostname = url.hostname.toLowerCase();
  const address = addressOf(hostname, door.domain);
  if (!address) return json(404, "NOT_FOUND", "Nothing is served at this address.");
  // The developer accounts of Forgeron Cloud, outside every Organization.
  if (address.kind === "console") {
    if (!door.accounts) return json(404, "NOT_FOUND", "Nothing is served at this address.");
    return accountService(request, url, {
      accounts: door.accounts,
      ...(door.control ? { control: door.control } : {}),
      ...(door.deploys ? { deploys: door.deploys } : {}),
      ...(door.operatorToken === undefined ? {} : { operatorToken: door.operatorToken }),
      orgHost: door.orgHost,
      mail: door.mail,
    });
  }
  // An Organization answers only while the control plane lists it: deleted, it is gone.
  if (door.control && !(await door.control().exists(address.org)))
    return json(404, "NOT_FOUND", "No such Organization.");
  const org = door.orgHost(address.org);

  if (address.kind === "org") {
    // An app cleared for the Organization's own address (the hub) answers there, around the
    // sign-in's own paths.
    if (!signInPath(url)) {
      const root = await org.appMountedAt("/");
      if (root !== null) return app(request, url, door, address.org, root);
    }
    return signIn(request, url, door, address.org);
  }
  const installed = await org.appAt(address.app);
  if (!installed) return json(404, "NOT_FOUND", "No such app in this Organization.");
  // An app that opens at the Organization's root has that address alone: the same pages there.
  if (installed.paths.includes("/") && (request.method === "GET" || request.method === "HEAD"))
    return redirect(`${orgOrigin(address.org, door.domain)}${url.pathname}${url.search}`, {
      "cache-control": "no-store",
    });
  return app(request, url, door, address.org, installed);
}

/** The paths of `<org>.<domain>` that are the sign-in's, never an app's. */
const SIGN_IN_PATHS = new Set([
  "/signed-out",
  "/invite",
  "/code",
  "/verify",
  "/sign-out",
  "/forgeron/start",
  "/forgeron/callback",
]);

function signInPath(url: URL): boolean {
  if (SIGN_IN_PATHS.has(url.pathname) || url.pathname.startsWith("/passkey/")) return true;
  // The handshake's first half: `/?app=<slug>` hands a code to an app.
  return url.pathname === "/" && url.searchParams.has("app");
}

/** A request to an installed app: at its own address, or at the Organization's root. */
async function app(
  request: Request,
  url: URL,
  door: Door,
  orgName: string,
  installed: InstalledApp,
): Promise<Response> {
  const org = door.orgHost(orgName);
  if (url.pathname === "/_sf/sign-out") {
    // Signing out from an app ends the Organization session, so every app's.
    if (request.method !== "POST" || !sameOrigin(request, url))
      return json(405, "METHOD_NOT_ALLOWED", "Sign out with a POST from this address.");
    const token = cookie(request, APP_COOKIE);
    if (token !== undefined) await org.signOutFromApp(token, installed.app);
    return redirect(
      `${orgOrigin(orgName, door.domain)}/signed-out`,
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
    const there = new URL(`${orgOrigin(orgName, door.domain)}/`);
    there.searchParams.set("app", installed.slug);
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

  // What the shared bar and the hub read: the door's own answers, with this app's cookie.
  if (isHubPath(url.pathname))
    return hubAnswer(request, url, {
      org: orgName,
      domain: door.domain,
      host: org,
      installed,
      person: resolved.person,
      name: async () => (door.control ? await door.control().nameOf(orgName) : null),
      assets: door.assets,
    });

  // Its pages and public files, by the rules of the Local Runtime's front.
  const served = await serveAsset(request, url, installed.digest, door.assets);
  if (served !== null) return served;

  const hostName = `${orgName}/${installed.app}`;
  return dispatch({
    request: new Request(request, { headers: withoutPlatformCookies(request) }),
    host: door.appHost(hostName),
    hostName,
    capability: door.capability,
    code: await door.code(orgName, installed.app, installed.digest),
    person: resolved.person,
  });
}
