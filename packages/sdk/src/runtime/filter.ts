import type { SqlValue } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { FRAMEWORK_COLUMNS, type TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { encode, shapeOf, storageOf, typeOf, unwrap } from "./codec.ts";
import { sqlParam } from "./host.ts";

/*
 * A `where` and an `orderBy` as SQL. A filter is an object, so that the same one is written in
 * code, sent by a page or by Claude, and saved with a view. Two rules keep it from surprising:
 * `undefined` is refused (a forgotten id would match every row), and an empty value never makes a
 * row disappear in silence (`ne` and `notIn` keep the rows that have no value).
 */

export interface Sql {
  sql: string;
  params: SqlValue[];
}

export const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

const invalid = (message: string) => new StackforgeError("INVALID_INPUT", message);

/** Beyond this many values, a list goes as one JSON parameter: a statement binds 100 at most. */
const INLINE_VALUES = 10;

const COMPARISONS = { gt: ">", gte: ">=", lt: "<", lte: "<=" } as const;
const OPERATORS = new Set([
  ...["eq", "ne", "in", "notIn", "gt", "gte", "lt", "lte"],
  ...["contains", "startsWith", "has", "hasAny", "hasAll"],
]);

const LETTERS: Record<string, string> = {
  a: "àáâãäåÀÁÂÃÄÅ",
  c: "çÇ",
  e: "èéêëÈÉÊË",
  i: "ìíîïÌÍÎÏ",
  n: "ñÑ",
  o: "òóôõöøÒÓÔÕÖØ",
  u: "ùúûüÙÚÛÜ",
  y: "ýÿÝŸ",
  ae: "æÆ",
  oe: "œŒ",
  ss: "ß",
};
const FOLDS = Object.entries(LETTERS).flatMap(([to, from]) => [...from].map((l) => [l, to]));

/** Text without accents or capitals, as a person looks for it and as a dictionary sorts it. */
const folded = (sql: string) =>
  `lower(${FOLDS.reduce((inner, [from, to]) => `replace(${inner}, '${from}', '${to}')`, sql)})`;

const fold = (text: string) =>
  FOLDS.reduce((inner, [from, to]) => inner.replaceAll(from!, to!), text).replace(/[A-Z]/g, (l) =>
    l.toLowerCase(),
  );

/** The columns of a table, and how a value of each is stored. */
export class Columns {
  readonly shape: Record<string, z.ZodType>;
  readonly #known: Set<string>;

  constructor(readonly table: TableDefinition) {
    this.shape = shapeOf(table.row) ?? {};
    this.#known = new Set([...Object.keys(this.shape), ...FRAMEWORK_COLUMNS]);
  }

  sql(name: string): string {
    if (!this.#known.has(name)) {
      const near = [...this.#known].join("`, `");
      throw invalid(`Table \`${this.table.name}\` has no field \`${name}\`: it has \`${near}\`.`);
    }
    return `${quote(this.table.name)}.${quote(name)}`;
  }

  nullable(name: string): boolean {
    const schema = this.shape[name];
    return schema === undefined ? name === "createdBy" : unwrap(schema).nullable;
  }

  value(name: string, value: unknown): SqlValue {
    // A date of a page or of Claude comes as text, a day alone included.
    if (typeof value === "string" && this.#type(name) === "date") {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) throw invalid(`\`${value}\` is not a date (\`${name}\`).`);
      return date.toISOString();
    }
    return sqlParam(encode(value, this.shape[name]));
  }

  /** Whether the field holds a list. */
  list(name: string): boolean {
    return this.#type(name) === "array";
  }

  #type(name: string): string {
    const schema = this.shape[name];
    if (schema === undefined) return name === "createdBy" ? "string" : "date";
    return typeOf(schema);
  }

  json(name: string): boolean {
    const schema = this.shape[name];
    return schema !== undefined && storageOf(schema) === "JSON";
  }
}

const TRUE: Sql = { sql: "1", params: [] };
const FALSE: Sql = { sql: "0", params: [] };

/**
 * All or any of the conditions, paired two by two: SQLite reads a flat list as one nested in the
 * next, and a Durable Object refuses an expression nested more than 100 times.
 */
function join(parts: Sql[], word: "AND" | "OR"): Sql {
  if (parts.length === 0) return word === "AND" ? TRUE : FALSE;
  if (parts.length === 1) return parts[0]!;
  const middle = Math.ceil(parts.length / 2);
  const left = join(parts.slice(0, middle), word);
  const right = join(parts.slice(middle), word);
  return {
    sql: `(${left.sql} ${word} ${right.sql})`,
    params: [...left.params, ...right.params],
  };
}

/** `where` as one SQL condition on the table. */
export function condition(columns: Columns, where: unknown): Sql {
  if (typeof where !== "object" || where === null || Array.isArray(where)) {
    throw invalid('A filter is an object: `{ stage: "new", amount: { gte: 1000 } }`.');
  }
  return join(
    Object.entries(where).map(([name, wanted]) => {
      if (wanted === undefined) {
        throw invalid(
          `The filter on \`${name}\` is undefined, which would match every row: leave it out, or use null for an empty value.`,
        );
      }
      if (name === "AND" || name === "OR") {
        if (!Array.isArray(wanted)) throw invalid(`\`${name}\` takes a list of filters.`);
        return join(
          wanted.map((w) => condition(columns, w)),
          name,
        );
      }
      if (name === "NOT") {
        const inner = condition(columns, wanted);
        // A comparison with an empty value is neither true nor false: it is "not true".
        return { sql: `(${inner.sql}) IS NOT TRUE`, params: inner.params };
      }
      return field(columns, name, wanted);
    }),
    "AND",
  );
}

function field(columns: Columns, name: string, wanted: unknown): Sql {
  const column = columns.sql(name);
  if (wanted === null) return { sql: `${column} IS NULL`, params: [] };
  const plain =
    typeof wanted !== "object" ||
    wanted instanceof Date ||
    Array.isArray(wanted) ||
    (columns.json(name) && !Object.keys(wanted).some((key) => OPERATORS.has(key)));
  if (plain) return { sql: `${column} = ?`, params: [columns.value(name, wanted)] };
  const operators = Object.entries(wanted);
  if (operators.length === 0) throw invalid(`The filter on \`${name}\` is empty.`);
  return join(
    operators.map(([operator, value]) => {
      if (value === undefined) {
        throw invalid(`\`${operator}\` of the filter on \`${name}\` is undefined: leave it out.`);
      }
      return operation(columns, name, column, operator, value);
    }),
    "AND",
  );
}

function operation(
  columns: Columns,
  name: string,
  column: string,
  operator: string,
  value: unknown,
): Sql {
  const needs = (ok: boolean, what: string) => {
    if (!ok) throw invalid(`\`${operator}\` on \`${name}\` takes ${what}.`);
  };
  switch (operator) {
    case "eq":
      return { sql: `${column} IS ?`, params: [columns.value(name, value)] };
    case "ne":
      return { sql: `${column} IS NOT ?`, params: [columns.value(name, value)] };
    case "in":
    case "notIn": {
      needs(Array.isArray(value), "a list");
      const values = value as unknown[];
      if (values.includes(undefined)) needs(false, "a list without undefined");
      const empty = values.includes(null);
      const among = oneOf(
        column,
        values.filter((v) => v !== null).map((v) => columns.value(name, v)),
      );
      if (operator === "in") {
        return empty ? { sql: `(${among.sql} OR ${column} IS NULL)`, params: among.params } : among;
      }
      const none = { sql: `(${among.sql}) IS NOT TRUE`, params: among.params };
      return empty ? { sql: `(${none.sql} AND ${column} IS NOT NULL)`, params: none.params } : none;
    }
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      needs(value !== null && !columns.json(name), "a number, a date or a text");
      return { sql: `${column} ${COMPARISONS[operator]} ?`, params: [columns.value(name, value)] };
    case "contains":
      needs(typeof value === "string" && !columns.json(name), "a text, on a text field");
      return { sql: `instr(${folded(column)}, ?) > 0`, params: [fold(value as string)] };
    case "startsWith": {
      needs(typeof value === "string" && !columns.json(name), "a text, on a text field");
      return { sql: `instr(${folded(column)}, ?) = 1`, params: [fold(value as string)] };
    }
    case "has":
      needs(columns.list(name) && isScalar(value), "one value, on a list field");
      return holds(column, [value]);
    case "hasAny":
      needs(
        columns.list(name) && Array.isArray(value) && value.every(isScalar),
        "a list of values, on a list field",
      );
      return holds(column, value as unknown[]);
    case "hasAll":
      needs(
        columns.list(name) && Array.isArray(value) && value.every(isScalar),
        "a list of values, on a list field",
      );
      return join(
        [...new Set(value as unknown[])].map((one) => holds(column, [one])),
        "AND",
      );
    default:
      throw invalid(
        `The filter on \`${name}\` has no operator \`${operator}\`: it has \`${[...OPERATORS].join("`, `")}\`.`,
      );
  }
}

const isScalar = (value: unknown) =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  value instanceof Date;

function oneOf(sql: string, values: SqlValue[]): Sql {
  if (values.length === 0) return FALSE;
  return values.length <= INLINE_VALUES
    ? { sql: `${sql} IN (${values.map(() => "?").join(", ")})`, params: values }
    : { sql: `${sql} IN (SELECT value FROM json_each(?))`, params: [JSON.stringify(values)] };
}

/** Whether the list of a column holds one of the values. */
function holds(column: string, values: unknown[]): Sql {
  const among = oneOf(
    "value",
    values.map((v) => sqlParam(encode(v))),
  );
  return {
    sql: `EXISTS (SELECT 1 FROM json_each(${column}) WHERE ${among.sql})`,
    params: among.params,
  };
}

const DIRECTIONS = { asc: false, desc: true, "a-z": false, "z-a": true } as const;

export interface SortKey {
  /** What it sorts on: the column, or its text without accents. */
  sql: string;
  /** Its name among the columns of a page query, where it is not a column of the table. */
  as?: string;
  name: string;
  desc: boolean;
  nullable: boolean;
}

/** The keys of an `orderBy`. Rows without a value come last, whatever the direction. */
export function sortKeys(columns: Columns, orderBy: unknown): SortKey[] {
  if (orderBy === undefined) return [];
  if (typeof orderBy !== "object" || orderBy === null || Array.isArray(orderBy)) {
    throw invalid('`orderBy` is an object: `{ closeAt: "asc", name: "a-z" }`.');
  }
  return Object.entries(orderBy).map(([name, direction], index) => {
    if (typeof direction !== "string" || !Object.hasOwn(DIRECTIONS, direction)) {
      throw invalid(`\`orderBy.${name}\` is "asc", "desc", "a-z" or "z-a".`);
    }
    const text = direction === "a-z" || direction === "z-a";
    const column = columns.sql(name);
    return {
      sql: text ? folded(column) : column,
      ...(text ? { as: `_sort${index}` } : {}),
      name: text ? `${name}:a-z` : name,
      desc: DIRECTIONS[direction as keyof typeof DIRECTIONS],
      nullable: columns.nullable(name),
    };
  });
}

export function orderSql(keys: SortKey[]): string {
  if (keys.length === 0) return "";
  const terms = keys.map((k) => {
    // Descending, SQLite already puts them last.
    const last = k.nullable && !k.desc ? " NULLS LAST" : "";
    return `${k.sql} ${k.desc ? "DESC" : "ASC"}${last}`;
  });
  return ` ORDER BY ${terms.join(", ")}`;
}

/** The rows that come after the one whose sort values are given. */
export function afterSql(keys: SortKey[], values: SqlValue[]): Sql {
  const same = (k: SortKey, i: number): Sql => ({
    sql: `${k.sql} IS ?`,
    params: [values[i] ?? null],
  });
  const beyond = (k: SortKey, i: number): Sql => {
    const value = values[i] ?? null;
    if (value === null) return FALSE;
    const next = { sql: `${k.sql} ${k.desc ? "<" : ">"} ?`, params: [value] };
    return k.nullable ? { sql: `(${next.sql} OR ${k.sql} IS NULL)`, params: next.params } : next;
  };
  const steps = keys.map((key, i) =>
    join([...keys.slice(0, i).map((k, j) => same(k, j)), beyond(key, i)], "AND"),
  );
  const first = keys[0];
  // Said again on the first key alone, so that its index gives the place to start from.
  const start: Sql[] =
    first === undefined || first.nullable
      ? []
      : [{ sql: `${first.sql} ${first.desc ? "<=" : ">="} ?`, params: [values[0] ?? null] }];
  return join([...start, join(steps, "OR")], "AND");
}

/** A cursor says where a page stopped, and for which sort. */
export function writeCursor(keys: SortKey[], values: SqlValue[]): string {
  const text = JSON.stringify([sortName(keys), ...values]);
  return btoa(String.fromCodePoint(...new TextEncoder().encode(text)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function readCursor(keys: SortKey[], cursor: string): SqlValue[] {
  let read: unknown;
  try {
    const bytes = atob(cursor.replaceAll("-", "+").replaceAll("_", "/"));
    read = JSON.parse(new TextDecoder().decode(Uint8Array.from(bytes, (c) => c.codePointAt(0)!)));
  } catch {
    throw invalid("`after` is not a cursor: give the `next` of the previous page.");
  }
  if (!Array.isArray(read) || read.length !== keys.length + 1 || read[0] !== sortName(keys)) {
    throw invalid("`after` comes from a page with another `orderBy`: start again without it.");
  }
  const values = read.slice(1) as unknown[];
  if (!values.every((v) => v === null || typeof v === "string" || typeof v === "number")) {
    throw invalid("`after` is not a cursor: give the `next` of the previous page.");
  }
  return values as SqlValue[];
}

const sortName = (keys: SortKey[]) =>
  keys.map((k) => `${k.name} ${k.desc ? "desc" : "asc"}`).join();
