import type { Connector, ConnectorInit, ConnectorStatus } from "../context.ts";
import { StackforgeError } from "../errors.ts";
import { toBase64, type HostSession } from "./host.ts";
import { responseOf, unlessAborted, type HostAnswer } from "./http.ts";

/*
 * `ctx.connectors.<name>`: fetch, over the host's `connector.fetch` (host-api/1). The host knows
 * the address and what proves who calls; this side only ever holds a path.
 */

/** A request needs a whole address to be read; the host never sees this one. */
const NOWHERE = "https://connector.invalid";

async function connectorFetch(
  session: HostSession,
  name: string,
  path: string,
  { json, ...init }: ConnectorInit = {},
): Promise<Response> {
  if (!/^(\/|https?:\/\/)/.test(path))
    throw new StackforgeError(
      "INVALID_INPUT",
      `A path of a connector starts with a slash: \`/${path}\`.`,
    );
  const headers = new Headers(init.headers);
  if (json !== undefined && !headers.has("content-type"))
    headers.set("content-type", "application/json");
  const request = new Request(NOWHERE, {
    ...init,
    headers,
    ...(json === undefined ? {} : { method: init.method ?? "POST", body: JSON.stringify(json) }),
  });
  const body =
    request.body === null ? undefined : toBase64(new Uint8Array(await request.arrayBuffer()));
  const call = session.call<HostAnswer>("connector.fetch", name, {
    path,
    method: request.method,
    headers: [...request.headers].map(([header, value]) => ({ name: header, value })),
    ...(body === undefined ? {} : { body }),
  });
  return responseOf(await unlessAborted(call, request.signal), path, false);
}

export const connectorsOf = (
  session: HostSession,
  names: readonly string[],
): Record<string, Connector> =>
  Object.fromEntries(
    names.map((name) => [
      name,
      {
        fetch: (path, init) => connectorFetch(session, name, path, init),
        status: async () => {
          const { connect, ...status } = await session.call<
            Omit<ConnectorStatus, "connectUrl"> & { connect: string | null }
          >("connector.status", name, {});
          return { ...status, connectUrl: connect };
        },
      } satisfies Connector,
    ]),
  );
