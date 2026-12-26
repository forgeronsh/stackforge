/** What the front door and the sign-in share: cookies, redirects, the platform's mails. */
import { isControl } from "./oauth.ts";

/** The cookie of an app session: host-only, so each app address has its own. */
export const APP_COOKIE = "__Host-sf_session";

/** The app session's cookie: one name per app on the Organization's address (`base` is `/admin`). */
export const appCookie = (base: string): string =>
  base === "" ? APP_COOKIE : `${APP_COOKIE}_${base.slice(1)}`;
/** The cookie of the Organization session, on the sign-in address only. */
export const ORG_COOKIE = "__Host-sf_org";

/** A mail the platform sends itself, in plain text. */
export interface PlatformMail {
  to: string;
  subject: string;
  text: string;
}

export const json = (status: number, code: string, message: string, headers: HeadersInit = {}) =>
  Response.json({ ok: false, error: { code, message } }, { status, headers });

export function cookie(request: Request, name: string): string | undefined {
  return cookieIn(request.headers.get("cookie"), name);
}

/** The value of cookie `name` in a `Cookie` header. */
export function cookieIn(header: string | null, name: string): string | undefined {
  for (const part of (header ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return undefined;
}

/** A path of the same address to go back to: never another site. */
export const safeReturn = (value: string | null): string =>
  value !== null &&
  value.startsWith("/") &&
  !value.startsWith("//") &&
  !value.includes("\\") &&
  // A browser drops a tab or a new line from an address before it reads it.
  ![...value].some(isControl)
    ? value
    : "/";

export const redirect = (location: string, headers: HeadersInit = {}, status = 302) =>
  new Response(null, { status, headers: { location, ...headers } });

/**
 * An app's answer with cookies of its own address only: without `Domain`, a cookie never reaches
 * another Organization's app under the same domain; and none takes a name of the platform's.
 */
export function ownCookies(response: Response): Response {
  const set = response.headers.getSetCookie();
  if (set.length === 0) return response;
  const own = new Response(response.body, response);
  own.headers.delete("set-cookie");
  for (const line of set) {
    if (line.trimStart().toLowerCase().startsWith("__host-sf_")) continue;
    const [pair = "", ...attributes] = line.split(";");
    const kept = attributes.filter((a) => !/^\s*domain\s*(?:=|$)/i.test(a));
    own.headers.append("set-cookie", [pair, ...kept].join(";"));
  }
  return own;
}

/** A POST of the platform comes from a page of the same address, never from another site. */
export const sameOrigin = (request: Request, url: URL): boolean =>
  request.headers.get("origin") === url.origin;

/**
 * Whether a request that changes something was made by a page of this very address. Browsers say
 * where a request comes from (`Sec-Fetch-Site`; the older ones, `Origin`) and no page can forge
 * either; a client that is no browser sends neither, and holds the session itself.
 */
export function fromOwnPages(request: Request, url: URL): boolean {
  if (request.method === "GET" || request.method === "HEAD") return true;
  const site = request.headers.get("sec-fetch-site");
  if (site !== null) return site === "same-origin" || site === "none";
  return request.headers.get("origin") === null || sameOrigin(request, url);
}

/** The policy of a page that its own address and `sites` may show in a frame. */
export const frameAncestors = (sites: readonly string[]): string =>
  ["frame-ancestors 'self'", ...sites].join(" ");

export const NO_STORE = { "cache-control": "no-store" };

/** A page of the platform: never cached, framed by no site but `sites`, one script and style by nonce, fonts
 * from data: URLs (our three faces, inline in the kit's stylesheet). */
export function html(
  { status, html: body }: { status: number; html: string },
  nonce: string,
  headers: HeadersInit = {},
  formTargets = "",
  /** The other sites that may show it in a frame; without any, nobody does. */
  sites: readonly string[] = [],
) {
  const framed = sites.length > 0;
  return new Response(body, {
    status,
    headers: {
      ...NO_STORE,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        // The kit's components size their icons and avatars with a style attribute.
        "style-src-attr 'unsafe-inline'",
        "font-src data:",
        // The tab's icon and the avatar of an Organization that set its own.
        "img-src 'self' data:",
        "connect-src 'self'",
        // A form may land elsewhere only through a redirect to `formTargets`: browsers apply
        // form-action to the redirects of a form too.
        `form-action 'self'${formTargets === "" ? "" : ` ${formTargets}`}`,
        framed ? frameAncestors(sites) : "frame-ancestors 'none'",
        "base-uri 'none'",
      ].join("; "),
      ...(framed ? {} : { "x-frame-options": "DENY" }),
      "x-content-type-options": "nosniff",
      // Not `no-referrer`: under it a browser posts a form with `Origin: null`, and `sameOrigin`
      // refuses every form of the pages. `same-origin` sends nothing to another site.
      "referrer-policy": "same-origin",
      ...headers,
    },
  });
}
