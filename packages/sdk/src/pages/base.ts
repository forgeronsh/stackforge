/*
 * Where an app's pages live. At its own address, at the root; an app cleared for a path of the
 * Organization's address (`system.address`, Administration at `/admin`) lives under that path,
 * which the front door writes in its index.html as `<meta name="stackforge-base">`. The router,
 * the links and the calls to the app add it and take it off, so that a page never names it.
 */

const BASE = /^\/[a-z][a-z0-9-]{0,38}$/;

/** The path the app lives under: `/admin`, or `""` at the root. */
function basePath(): string {
  if (typeof document === "undefined") return "";
  const content = document.querySelector('meta[name="stackforge-base"]')?.getAttribute("content");
  return content != null && BASE.test(content) ? content : "";
}

/** A path of the app (`/members`) as the address bar and the network see it (`/admin/members`). */
export function withBase(path: string, base = basePath()): string {
  if (base === "" || !path.startsWith("/") || path.startsWith("//")) return path;
  return `${base}${path === "/" ? "/" : path}`;
}

/** The address bar's path as the app sees it: `/admin/members` is `/members`. */
export function withoutBase(path: string, base = basePath()): string {
  if (base === "") return path;
  if (path === base) return "/";
  return path.startsWith(`${base}/`) ? path.slice(base.length) : path;
}
