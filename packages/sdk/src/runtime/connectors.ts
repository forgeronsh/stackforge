import type {
  Connector,
  ConnectorInit,
  ConnectorStatus,
  SqlConnector,
  SqlInput,
} from "../context.ts";
import { StackforgeError } from "../errors.ts";
import { fromBase64, toBase64 } from "./base64.ts";
import type { HostSession } from "./host.ts";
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

interface HostRows {
  columns: string[];
  rows: unknown[][];
  affected: number;
  inserted: number | string | null;
}

/** A value of a statement, in the form the host takes. */
export function sqlParam(value: SqlInput | undefined): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value instanceof Uint8Array) return { $blob: toBase64(value) };
  return typeof value === "object" ? { $json: value } : value;
}

const statement = (
  session: HostSession,
  name: string,
  sql: string,
  params: readonly SqlInput[] = [],
): Promise<HostRows> =>
  session.call<HostRows>("connector.query", name, { sql, params: params.map(sqlParam) });

/** A row as an object; bytes come out of the form the host gives them. */
const rowOf = (columns: readonly string[], values: readonly unknown[]) =>
  Object.fromEntries(
    columns.map((column, i) => {
      const value = values[i];
      const bytes = (value as { $blob?: unknown } | null)?.$blob;
      return [column, typeof bytes === "string" ? fromBase64(bytes) : value];
    }),
  );

export const connectorsOf = (
  session: HostSession,
  names: readonly string[],
): Record<string, Connector & SqlConnector> =>
  Object.fromEntries(
    names.map((name) => [
      name,
      {
        fetch: (path, init) => connectorFetch(session, name, path, init),
        query: async <Row>(sql: string, params?: readonly SqlInput[]) => {
          const { columns, rows } = await statement(session, name, sql, params);
          return rows.map((values) => rowOf(columns, values) as Row);
        },
        execute: async (sql, params) => {
          const { affected, inserted } = await statement(session, name, sql, params);
          return { affected, insertId: inserted };
        },
        status: async () => {
          const { connect, ...status } = await session.call<
            Omit<ConnectorStatus, "connectUrl"> & { connect: string | null }
          >("connector.status", name, {});
          return { ...status, connectUrl: connect };
        },
      } satisfies Connector & SqlConnector,
    ]),
  );
