/*
 * The HTTP binding of host-api/1. One transport for every runtime that runs app code: Bun and
 * Node reach it with `fetch(url, { unix })`, workerd through an external service bound to the
 * same socket. HTTP/1.1 with keep-alive, on a Unix socket the host creates per app (mode 0600),
 * or 127.0.0.1 on Windows.
 *
 * - `POST /host-api/1/{op}` with a JSON body `{ resource, args, ctx }`: the reply is a
 *   HostReply in JSON. The status mirrors the error kind (`hostErrors[kind].status`), 200 on
 *   success; the body is authoritative.
 * - Blobs stream instead of base64: `GET|PUT|HEAD|DELETE /host-api/1/blob/{resource}/{key}`,
 *   metadata in `x-sf-meta-*` headers, `content-type`, `etag`, `if-match`, `if-none-match`
 *   and `range` with their usual HTTP meaning. A recording writes them in their JSON form.
 * - `authorization: Bearer <token>`: the token the host gave the app process at start
 *   (`STACKFORGE_HOST_TOKEN`), which names the app and version. `STACKFORGE_HOST_URL` gives
 *   the address (`unix:/path/to.sock` or `http://127.0.0.1:port`).
 */

export const hostApiBasePath = "/host-api/1";
export const hostEnv = { url: "STACKFORGE_HOST_URL", token: "STACKFORGE_HOST_TOKEN" } as const;
