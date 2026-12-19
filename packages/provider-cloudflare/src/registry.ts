/**
 * What a builder's container may fetch while it installs dependencies (P2-19): it has no
 * Internet, and its HTTPS calls to the hosts below come here instead. Only reads go through, and
 * only of packages: the npm registry, and the release tarballs of Forgeron's own repositories on
 * GitHub (the UI kit is installed from there, not from npm). Anything else is a 403.
 */

/** The GitHub owner whose release downloads a build may fetch. */
const GITHUB_OWNER = "forgeronsh";

/** Whether `url` is something a build may read. */
export function mayFetch(url: URL): boolean {
  if (url.protocol !== "https:") return false;
  if (url.hostname === "registry.npmjs.org") return true;
  if (url.hostname === "github.com") {
    const [, owner, , kind, what] = url.pathname.split("/");
    return owner === GITHUB_OWNER && kind === "releases" && what === "download";
  }
  return false;
}

/**
 * Answers one call of a builder: the registry's answer as it is, a GitHub download after its
 * redirect to the file (followed here, since the builder could not reach the file's own host).
 */
export async function registryFetch(
  request: Request,
  upstream: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD")
    return new Response("Only reads of packages go through.", { status: 405 });
  const url = new URL(request.url);
  if (!mayFetch(url)) return new Response("A build may not fetch this address.", { status: 403 });
  const headers = new Headers();
  for (const name of [
    "accept",
    "accept-encoding",
    "if-none-match",
    "if-modified-since",
    "user-agent",
  ]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return upstream(url.toString(), { method: request.method, headers, redirect: "follow" });
}
