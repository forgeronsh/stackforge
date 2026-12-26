import type { SqlValue } from "@stackforge/contracts/host-api";
import type { z } from "zod";

import { addedColumns, type One, type Relation, type TableDefinition } from "../data.ts";
import { StackforgeError } from "../errors.ts";
import { encode, shapeOf, storageOf, typeOf, unwrap } from "./codec.ts";
import { sqlParam } from "./host.ts";

/*
 * What the SQL of a read is made of: the columns of a table, and the way from a row to the rows
 * its relations give.
 */

export interface Sql {
  sql: string;
  params: SqlValue[];
}

/** The tables of the app, by name. */
export type Tables = ReadonlyMap<string, TableDefinition>;

export const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

export const invalid = (message: string) => new StackforgeError("INVALID_INPUT", message);

/** What a caller who is no member finds shut (`outside.ts`). */
export const closed = (name: string, what: string) =>
  new StackforgeError(
    "FORBIDDEN",
    `${what} of \`${name}\` is closed to a caller who is no member: open it with \`outside\` in the table, or say why this code needs it with \`asApp\` and use \`ctx.asApp\`.`,
  );

/** Of the columns a row schema does not name, those that hold a moment. */
const DATES = new Set(["createdAt", "updatedAt", "deletedAt"]);

/** The definitions of the custom fields, read already; refuses an id that the table has not. */
interface Customs {
  field(table: string, id: string): { readonly id: string; readonly type: string };
}

/** The rights of the person the code runs for (`rights.ts`), as conditions in SQL. */
export interface Guard {
  /** Holds for the rows of the table that are read; undefined when all are. */
  row(columns: Columns): string | undefined;
  /** Holds for the rows where the field is read; undefined when it is in all. */
  field(columns: Columns, name: string): string | undefined;
}

/** What a filter or a sort says of a field: a column, or a custom field. */
export interface Fields {
  sql(name: string): string;
  value(name: string, value: unknown): SqlValue;
  nullable(name: string): boolean;
  list(name: string): boolean;
  json(name: string): boolean;
}

/** The columns of a table, and how a value of each is stored. */
export class Columns implements Fields {
  readonly shape: Record<string, z.ZodType>;
  readonly #known: Set<string>;

  /** `alias` is the table's name in the SQL, `depth` how many relations led here. */
  constructor(
    readonly table: TableDefinition,
    readonly tables: Tables,
    readonly alias: string = table.name,
    readonly depth: number = 0,
    readonly customs?: Customs,
    readonly guard?: Guard,
  ) {
    this.shape = shapeOf(table.row) ?? {};
    this.#known = new Set([...Object.keys(this.shape), ...addedColumns(table)]);
  }

  sql(name: string): string {
    if (!this.#known.has(name)) {
      const near = [...this.#known, ...Object.keys(this.table.relations)].join("`, `");
      throw invalid(`Table \`${this.table.name}\` has no field \`${name}\`: it has \`${near}\`.`);
    }
    const column = `${quote(this.alias)}.${quote(name)}`;
    const read = this.guard?.field(this, name);
    return read === undefined ? column : `(CASE WHEN ${read} THEN ${column} END)`;
  }

  /** Holds for the rows that the person may read; nothing when that is all of them. */
  readable(): string[] {
    const read = this.guard?.row(this);
    return read === undefined ? [] : [read];
  }

  relation(name: string): Relation | undefined {
    const { relations } = this.table;
    return Object.hasOwn(relations, name) ? relations[name] : undefined;
  }

  /** Holds for the rows that are not in the trash; nothing where the table has none. */
  live(): string[] {
    return this.table.trash === undefined ? [] : [`${this.sql("deletedAt")} IS NULL`];
  }

  nullable(name: string): boolean {
    const schema = this.shape[name];
    return schema === undefined
      ? !DATES.has(name) || name === "deletedAt"
      : unwrap(schema).nullable;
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

  /** The custom fields of the table, by id: their definitions are read already. */
  custom(): Fields {
    const { customs, table } = this;
    if (customs === undefined) throw new TypeError("The custom fields were not read.");
    const typeOfField = (id: string) => customs.field(table.name, id).type;
    return {
      // Written as in the index of a `fast` field, or SQLite would not use it.
      sql: (id) => `${this.sql("custom")} ->> '$.${customs.field(table.name, id).id}'`,
      value(id, value) {
        const type = typeOfField(id);
        if (type === "date" && value instanceof Date) return value.toISOString().slice(0, 10);
        const wanted = type === "number" || type === "boolean" ? type : "string";
        const given = Array.isArray(value) ? "list" : typeof value;
        if (value !== null && given !== (type === "choices" && given === "list" ? "list" : wanted))
          throw invalid(`The custom field \`${id}\` is compared with a ${wanted}.`);
        return sqlParam(encode(value));
      },
      nullable: () => true,
      list: (id) => typeOfField(id) === "choices",
      json: (id) => typeOfField(id) === "choices",
    };
  }

  /** Whether the field holds a list. */
  list(name: string): boolean {
    return this.#type(name) === "array";
  }

  #type(name: string): string {
    const schema = this.shape[name];
    if (schema === undefined) return DATES.has(name) ? "date" : "string";
    return typeOf(schema);
  }

  json(name: string): boolean {
    const schema = this.shape[name];
    return schema !== undefined && storageOf(schema) === "JSON";
  }
}

/**
 * The rows a relation gives, for the row its reader is on: `FROM <from> WHERE <on>`. Those in the
 * trash are not among them, nor those the person may not read.
 */
export function joined(
  columns: Columns,
  relation: Relation,
): { from: string; on: string; target: Columns } {
  const depth = columns.depth + 1;
  const table = tableNamed(columns.tables, relation.to);
  const target = new Columns(
    table,
    columns.tables,
    `_${depth}`,
    depth,
    columns.customs,
    columns.guard,
  );
  const from = `${quote(table.name)} AS ${quote(target.alias)}`;
  const all = (...conditions: string[]) =>
    [...conditions, ...target.live(), ...target.readable()].join(" AND ");
  switch (relation.kind) {
    case "one":
      return { from, on: all(`${target.sql("id")} = ${columns.sql(relation.by)}`), target };
    case "many":
      return { from, on: all(`${target.sql(relation.by)} = ${columns.sql("id")}`), target };
    case "through": {
      const { link, here, there } = links(columns.tables, columns.table, relation);
      const middle = new Columns(
        link,
        columns.tables,
        `_l${depth}`,
        depth,
        undefined,
        columns.guard,
      );
      return {
        from: `${quote(link.name)} AS ${quote(middle.alias)} JOIN ${from} ON ${target.sql("id")} = ${middle.sql(there.by)}`,
        on: all(
          `${middle.sql(here.by)} = ${columns.sql("id")}`,
          ...middle.live(),
          ...middle.readable(),
        ),
        target,
      };
    }
  }
}

function tableNamed(tables: Tables, name: string): TableDefinition {
  const table = tables.get(name);
  if (table === undefined) throw new TypeError(`No table is named \`${name}\`.`);
  return table;
}

/** The two keys of a table of links. */
function links(
  tables: Tables,
  table: TableDefinition,
  relation: Extract<Relation, { kind: "through" }>,
): { link: TableDefinition; here: One; there: One } {
  const link = tableNamed(tables, relation.through);
  const key = (to: string, named: string | undefined, option: string): One => {
    const found = Object.entries(link.relations).flatMap(([name, r]) =>
      r.kind === "one" && r.to === to && (named === undefined || name === named) ? [r] : [],
    );
    if (found.length === 1) return found[0]!;
    throw new TypeError(
      found.length === 0
        ? `\`${link.name}\` has no relation ${named === undefined ? "" : `\`${named}\` `}\`one("${to}", ...)\`.`
        : `\`${link.name}\` has several relations to \`${to}\`: name the right one with \`${option}\`.`,
    );
  };
  return {
    link,
    here: key(table.name, relation.from, "from"),
    there: key(relation.to, relation.target, "target"),
  };
}

/** Refuses relations that lead nowhere, when the app starts: in its tests, then at its build. */
export function checkRelations(tables: Tables): void {
  for (const table of tables.values()) {
    const shape = shapeOf(table.row) ?? {};
    for (const [name, relation] of Object.entries(table.relations)) {
      const wrong = (why: string) =>
        new TypeError(`The relation \`${name}\` of table \`${table.name}\`: ${why}`);
      if (name in shape || addedColumns(table).includes(name))
        throw wrong("a field already has this name.");
      const target = tables.get(relation.to);
      if (target === undefined) throw wrong(`no table is named \`${relation.to}\`.`);
      if (relation.kind === "one") {
        const field = shape[relation.by];
        if (field === undefined) throw wrong(`the row has no field \`${relation.by}\`.`);
        if (relation.onDelete === "setNull" && !unwrap(field).nullable)
          throw wrong(`onDelete "setNull" needs \`${relation.by}\` to be nullable.`);
      } else if (relation.kind === "many") {
        const back = Object.values(target.relations).some(
          (r) => r.kind === "one" && r.to === table.name && r.by === relation.by,
        );
        if (!back) {
          throw wrong(
            `\`${target.name}\` needs the other side, \`one("${table.name}", { by: "${relation.by}" })\`.`,
          );
        }
      } else {
        try {
          links(tables, table, relation);
        } catch (error) {
          throw wrong((error as Error).message);
        }
      }
    }
  }
}
