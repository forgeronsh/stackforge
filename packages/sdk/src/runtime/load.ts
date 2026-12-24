import type { SqlValue } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import type { Relation } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { decodeRow } from "./codec.ts";
import { invalid, joined, quote, type Columns, type Sql } from "./columns.ts";
import { condition, orderSql, sortKeys } from "./filter.ts";

/*
 * `with`: the rows of the relations, in the same query as the rows that hold them. Each relation
 * is one more column, which holds its rows as JSON.
 */

/** Rows one relation may give without a `limit`: beyond, the code must say how many it wants. */
const RELATED_CAP = 1000;
/** Values of one json_array: Cloudflare allows 32 arguments to a function. */
const ARGUMENTS = 30;
const OPTIONS = new Set(["where", "orderBy", "limit", "with"]);

interface Loaded extends Sql {
  name: string;
  /** The rows, from the JSON of the column. */
  read(value: unknown): unknown;
}

export interface Loads {
  /** The columns to add to the SELECT, a comma first. */
  sql: string;
  params: SqlValue[];
  /** Takes the columns of the relations off a raw row; the rows they hold, by relation. */
  take(raw: Record<string, unknown>): Record<string, unknown>;
}

export function loads(columns: Columns, options: unknown): Loads {
  const all = loaded(columns, options);
  return {
    sql: all.map((l, i) => `, ${l.sql} AS ${quote(`_with${i}`)}`).join(""),
    params: all.flatMap((l) => l.params),
    take(raw) {
      const out: Record<string, unknown> = {};
      for (const [i, l] of all.entries()) {
        const column = `_with${i}`;
        const text = raw[column] as string | null;
        delete raw[column];
        out[l.name] = l.read(text === null ? null : JSON.parse(text));
      }
      return out;
    },
  };
}

function loaded(columns: Columns, options: unknown): Loaded[] {
  if (options === undefined) return [];
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw invalid("`with` is an object: `{ company: true, notes: { limit: 3 } }`.");
  }
  return Object.entries(options).flatMap(([name, asked]) => {
    const relation = columns.relation(name);
    if (relation === undefined) {
      const known = Object.keys(columns.table.relations).join("`, `");
      throw invalid(
        `Table \`${columns.table.name}\` has no relation \`${name}\`${known === "" ? "" : `: it has \`${known}\``}.`,
      );
    }
    if (asked === undefined || asked === false) return [];
    if (asked !== true && (typeof asked !== "object" || asked === null))
      throw invalid(`\`with.${name}\` is true or an object.`);
    const given = (asked === true ? {} : asked) as Record<string, unknown>;
    for (const key of Object.keys(given)) {
      if (!OPTIONS.has(key) || (relation.kind === "one" && key !== "with"))
        throw invalid(`\`with.${name}\` has no option \`${key}\`.`);
    }
    return [{ name, ...(relation.kind === "one" ? one : many)(columns, relation, name, given) }];
  });
}

type Given = Record<string, unknown>;

function one(columns: Columns, relation: Relation, _name: string, given: Given) {
  const { from, on, target } = joined(columns, relation);
  const row = record(target, given["with"]);
  return {
    sql: `(SELECT ${row.sql} FROM ${from} WHERE ${on})`,
    params: row.params,
    read: (value: unknown) => (value === null ? null : row.read(value)),
  };
}

function many(columns: Columns, relation: Relation, name: string, given: Given) {
  const { from, on, target } = joined(columns, relation);
  const row = record(target, given["with"]);
  const filter = given["where"] === undefined ? undefined : condition(target, given["where"]);
  const { limit } = given;
  if (limit !== undefined && !(Number.isInteger(limit) && (limit as number) >= 0))
    throw invalid(`\`with.${name}.limit\` is a whole number.`);
  const keys = sortKeys(target, given["orderBy"]);
  // The same rows in the same order each time: a conflict is told by comparing them.
  keys.push({ sql: target.sql("id"), name: "id", desc: false, nullable: false });
  const rows =
    `SELECT ${row.sql} AS "_row" FROM ${from} WHERE ${on}` +
    `${filter === undefined ? "" : ` AND ${filter.sql}`}${orderSql(keys)}` +
    ` LIMIT ${(limit as number | undefined) ?? RELATED_CAP + 1}`;
  return {
    sql: `(SELECT json_group_array(json("_row")) FROM (${rows}))`,
    params: [...row.params, ...(filter?.params ?? [])],
    read(value: unknown) {
      const found = value as unknown[];
      if (limit === undefined && found.length > RELATED_CAP) {
        throw new StackforgeError(
          "TOO_LARGE",
          `A row of \`${columns.table.name}\` has more than ${RELATED_CAP} \`${name}\`: give \`with.${name}\` a \`limit\`, or read them by page.`,
        );
      }
      return found.map((r) => row.read(r));
    },
  };
}

/** A row as JSON: its columns, by groups, then the rows of its own relations. */
function record(columns: Columns, options: unknown): Sql & { read(value: unknown): unknown } {
  const fields = Object.keys(columns.shape);
  const row = columns.table.row as z.ZodType<Record<string, unknown>>;
  const nested = loaded(columns, options);
  const groups: string[] = [];
  for (let i = 0; i < fields.length; i += ARGUMENTS) {
    const cells = fields.slice(i, i + ARGUMENTS).map((f) => columns.sql(f));
    groups.push(`json_array(${cells.join(", ")})`);
  }
  if (nested.length > 0)
    groups.push(`json_array(${nested.map((n) => `json(${n.sql})`).join(", ")})`);
  return {
    sql: `json_array(${groups.join(", ")})`,
    params: nested.flatMap((n) => n.params),
    read(value) {
      const parts = [...(value as unknown[][])];
      const inner = nested.length > 0 ? parts.pop()! : [];
      const cells = parts.flat(1);
      const raw = Object.fromEntries(fields.map((f, i) => [f, cells[i]]));
      return {
        ...row.parse(decodeRow(raw, row)),
        ...Object.fromEntries(nested.map((n, i) => [n.name, n.read(inner[i])])),
      };
    },
  };
}
