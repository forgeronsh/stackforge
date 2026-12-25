import { z } from "zod";

import type { TableRepo } from "../context.ts";
import type { TableDefinition } from "../data.ts";
import { shapeOf } from "./codec.ts";
import { closed, type Tables } from "./columns.ts";
import type { Writes } from "./database.ts";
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
  "files",
  "kv",
]);

/** A table, for somebody who is no member. */
export function outsideRepo(
  table: TableDefinition,
  tables: Tables,
  writes: Writes,
  stamp: () => { now: string; by: string },
): TableRepo<any> {
  const { insert, read, columns } = table.outside?.public ?? {};
  const allowed: Partial<TableRepo<any>> = {};
  if (insert === true) allowed.insert = tableRepo(table, tables, writes, stamp).insert;
  if (read !== undefined && columns !== undefined) {
    const seen = seenFrom(table, columns);
    const repo = tableRepo(seen, tables, writes, stamp, undefined, { filter: read, table });
    for (const method of READS) allowed[method] = repo[method].bind(repo) as never;
  }
  return new Proxy(allowed as TableRepo<any>, {
    get(target, method) {
      if (typeof method !== "string" || method === "then") return undefined;
      if (Object.hasOwn(target, method)) return target[method as keyof TableRepo<any>];
      throw closed(table.name, `\`${method}\``);
    },
  });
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
