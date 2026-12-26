import { z } from "zod";

import type { TableRepo } from "../context.ts";
import type { TableDefinition } from "../data.ts";
import { shapeOf } from "./codec.ts";
import { closed, type Tables } from "./columns.ts";
import type { Writes } from "./database.ts";
import { Rights } from "./rights.ts";
import { tableRepo } from "./table-repo.ts";

/*
 * What the code of the app reaches when it runs for somebody who is no member: closed, but for
 * what `outside` of a table opens. A forgotten filter then shows nothing.
 */

const READS = ["get", "find", "list", "page", "each", "search", "count", "aggregate"] as const;

/** What holds the data of everyone and has no filter to go through. */
export const CLOSED_OUTSIDE: ReadonlySet<string> = new Set([
  "admin",
  "ai",
  "approvals",
  "bridges",
  "db",
  "directory",
  "enclave",
  "files",
  "guests",
  "kv",
]);

/**
 * A table, for somebody who is no member: a guest has their own rows where it says so, and what
 * anyone has elsewhere.
 */
export function outsideRepo(
  table: TableDefinition,
  tables: Tables,
  writes: Writes,
  stamp: () => { now: string; by: string },
  guest?: string,
): TableRepo<any> {
  const own = guest === undefined ? undefined : table.outside?.guests?.own;
  const allowed: Partial<TableRepo<any>> =
    own === undefined
      ? openToAll(table, tables, writes, stamp)
      : ownRows(table, tables, writes, stamp, { [own]: guest! });
  return new Proxy(allowed as TableRepo<any>, {
    get(target, method) {
      if (typeof method !== "string" || method === "then") return undefined;
      if (Object.hasOwn(target, method)) return target[method as keyof TableRepo<any>];
      throw closed(table.name, `\`${method}\``);
    },
  });
}

/** The rows of one guest: read, added and changed as theirs, and never given to another. */
function ownRows(
  table: TableDefinition,
  tables: Tables,
  writes: Writes,
  stamp: () => { now: string; by: string },
  mine: Record<string, string>,
): Partial<TableRepo<any>> {
  // The rights of a table do it all; its own are those of the members. Its relations lead to the
  // rows of others.
  const theirs = {
    ...table,
    relations: {},
    rights: { read: () => mine, write: () => mine },
  } as unknown as TableDefinition;
  const rights = new Rights(tables, () => undefined as never);
  const repo = tableRepo(theirs, tables, writes, stamp, rights);
  const allowed: Partial<TableRepo<any>> = {
    insert: (row: object) => repo.insert({ ...row, ...mine }),
    update: repo.update.bind(repo),
    patch: repo.patch.bind(repo),
  };
  for (const method of READS) allowed[method] = repo[method].bind(repo) as never;
  return allowed;
}

function openToAll(
  table: TableDefinition,
  tables: Tables,
  writes: Writes,
  stamp: () => { now: string; by: string },
): Partial<TableRepo<any>> {
  const { insert, read, columns } = table.outside?.public ?? {};
  const allowed: Partial<TableRepo<any>> = {};
  if (insert === true) allowed.insert = tableRepo(table, tables, writes, stamp).insert;
  if (read !== undefined && columns !== undefined) {
    const seen = seenFrom(table, columns);
    const repo = tableRepo(seen, tables, writes, stamp, undefined, { filter: read, table });
    for (const method of READS) allowed[method] = repo[method].bind(repo) as never;
  }
  return allowed;
}

/**
 * The table with its open columns alone: a filter, a sort or a search on another one, or on a
 * relation, is refused as if it did not exist, since the rows found would tell what it holds.
 */
function seenFrom(table: TableDefinition, columns: readonly string[]): TableDefinition {
  const shape = shapeOf(table.row) ?? {};
  const kept = new Set(["id", ...columns]);
  const searched = Object.keys(table.search);
  return {
    ...table,
    row: z.object(
      Object.fromEntries(Object.entries(shape).filter(([field]) => kept.has(field))),
    ) as never,
    relations: {},
    search: searched.every((field) => kept.has(field)) ? table.search : {},
    customFields: table.customFields && kept.has("custom"),
  };
}
